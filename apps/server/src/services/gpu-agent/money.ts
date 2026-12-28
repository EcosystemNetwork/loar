/**
 * Money for shared GPUs: creators' prepaid balances and hosts' earnings.
 *
 * All amounts are integer micro-dollars ($1 = 1_000_000). Collections:
 *   gpuWallets/{uid}     available + held
 *   gpuLedger/{id}       append-only; `available` always equals the sum of a
 *                        user's `micros`. Ids are derived from the event
 *                        (`topup:<payment>`, `hold:<job>`…) and written with
 *                        `create`, so replaying an event aborts instead of
 *                        moving money twice.
 *   gpuEarnings/{jobId}  what one clip earned its host
 *   gpuHosts/{uid}       who may host, and whether they may be paid
 *   gpuPayouts/{id}      payouts an admin sent by hand and recorded
 */
import { createHash } from 'node:crypto';
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { GpuAgentError } from './errors';

export const MICROS = 1_000_000;
const centsToMicros = (cents: number) => cents * 10_000;
/** Time a creator has to report a bad clip before the host can be paid. */
export const EARNING_HOLD_MS = 7 * 24 * 60 * 60_000;
/** Keeps a payout inside Firestore's 500-write transaction limit. */
const MAX_EARNINGS_PER_PAYOUT = 400;

export type HostStatus = 'requested' | 'approved' | 'suspended';
export interface CommunityTerms {
  priceMicros: number;
  hostMicros: number;
}

const millis = (v: any): number =>
  v == null ? 0 : typeof v.toMillis === 'function' ? v.toMillis() : new Date(v).getTime();
const iso = (v: any) => (v ? new Date(millis(v)).toISOString() : null);

export function assertBalance(availableMicros: number, priceMicros: number): void {
  if (availableMicros >= priceMicros) return;
  throw new GpuAgentError(
    402,
    `This clip costs $${priceMicros / MICROS} and your shared-GPU balance is $${(availableMicros / MICROS).toFixed(2)}. Add balance in Settings → My GPU.`
  );
}

/** The earnings one payout covers: past the hold, oldest first. */
function payable(docs: FirebaseFirestore.QueryDocumentSnapshot[]) {
  const now = Date.now();
  const due = docs
    .filter((d) => d.data().status === 'pending' && millis(d.data().availableAt) <= now)
    .sort((a, b) => millis(a.data().availableAt) - millis(b.data().availableAt))
    .slice(0, MAX_EARNINGS_PER_PAYOUT);
  return { due, micros: due.reduce((sum, d) => sum + d.data().micros, 0) };
}

export function createGpuMoney(db: Firestore) {
  const wallets = db.collection('gpuWallets');
  const ledger = db.collection('gpuLedger');
  const earnings = db.collection('gpuEarnings');
  const hosts = db.collection('gpuHosts');
  const payouts = db.collection('gpuPayouts');

  /** Move `available` by `micros` (and `held` by `held`) with a ledger line. Writes only. */
  function move(
    tx: Transaction,
    id: string,
    uid: string,
    kind: string,
    micros: number,
    { held = 0, ...extra }: { held?: number } & Record<string, unknown> = {}
  ) {
    tx.create(ledger.doc(id), { uid, kind, micros, createdAt: new Date(), ...extra });
    tx.set(
      wallets.doc(uid),
      { available: FieldValue.increment(micros), held: FieldValue.increment(held) },
      { merge: true }
    );
  }

  // ── Used inside job transactions (see store.ts) ─────────────────────

  async function assertCanAfford(tx: Transaction, uid: string, priceMicros: number) {
    const available = (await tx.get(wallets.doc(uid))).data()?.available ?? 0;
    assertBalance(available, priceMicros);
  }

  const hold = (tx: Transaction, jobId: string, uid: string, price: number) =>
    move(tx, `hold:${jobId}`, uid, 'hold', -price, { held: price, jobId });

  const refundHold = (tx: Transaction, jobId: string, uid: string, price: number) =>
    move(tx, `refund:${jobId}`, uid, 'refund', price, { held: -price, jobId });

  function settle(
    tx: Transaction,
    jobId: string,
    creatorUid: string,
    hostUid: string,
    { priceMicros, hostMicros }: CommunityTerms,
    clip: { agentId: string; renderMs: number; width: number | null; height: number | null }
  ) {
    move(tx, `settle:${jobId}`, creatorUid, 'settle', 0, {
      held: -priceMicros,
      jobId,
      priceMicros,
      hostMicros,
    });
    tx.create(earnings.doc(jobId), {
      hostUid,
      creatorUid,
      micros: hostMicros,
      ...clip,
      priceMicros,
      status: 'pending',
      availableAt: new Date(Date.now() + EARNING_HOLD_MS),
      createdAt: new Date(),
    });
  }

  // ── Balance ─────────────────────────────────────────────────────────

  async function wallet(uid: string) {
    const d = (await wallets.doc(uid).get()).data();
    return { availableMicros: (d?.available ?? 0) as number, heldMicros: (d?.held ?? 0) as number };
  }

  /** Credit a card payment once. Returns false if it was already credited. */
  async function creditTopup(paymentIntentId: string, uid: string, cents: number) {
    return db.runTransaction(async (tx) => {
      const id = `topup:${paymentIntentId}`;
      const claimRef = db.collection('claimedPaymentIntents').doc(paymentIntentId);
      const claimSnap = await tx.get(claimRef);
      const ledgerSnap = await tx.get(ledger.doc(id));
      if (claimSnap.exists) {
        const claimed = claimSnap.data() ?? {};
        if (claimed.purpose === 'gpu:topup' && claimed.callerUid === uid) return false;
        throw new Error(
          `PaymentIntent ${paymentIntentId} has already been used for "${String(claimed.purpose ?? 'unknown')}". Each payment can only be claimed once.`
        );
      }
      if (ledgerSnap.exists) return false;
      tx.set(claimRef, {
        paymentIntentId,
        purpose: 'gpu:topup',
        callerUid: uid,
        claimedAt: new Date(),
      });
      move(tx, id, uid, 'topup', centsToMicros(cents), { clawedMicros: 0 });
      return true;
    });
  }

  /**
   * Take back a refunded or disputed payment. `totalCents` is the cumulative
   * amount returned so far, as the payment provider reports it; null means all of it. The
   * balance may go negative, which blocks new shared clips until it is repaid.
   * Returns false if the payment was not a top-up.
   */
  async function clawbackTopup(paymentIntentId: string, totalCents: number | null) {
    return db.runTransaction(async (tx) => {
      const ref = ledger.doc(`topup:${paymentIntentId}`);
      const d = (await tx.get(ref)).data();
      if (!d) return false;
      const target = totalCents === null ? d.micros : Math.min(d.micros, centsToMicros(totalCents));
      const delta = target - d.clawedMicros;
      if (delta > 0) {
        tx.update(ref, { clawedMicros: target });
        move(tx, `clawback:${paymentIntentId}:${target}`, d.uid, 'clawback', -delta);
      }
      return true;
    });
  }

  /** Admin correction or trial grant. `requestId` makes a double click harmless. */
  async function grant(
    requestId: string,
    uid: string,
    cents: number,
    adminUid: string,
    note: string
  ) {
    return db.runTransaction(async (tx) => {
      const id = `grant:${requestId}`;
      if ((await tx.get(ledger.doc(id))).exists) return false;
      move(tx, id, uid, 'grant', centsToMicros(cents), { adminUid, note });
      return true;
    });
  }

  // ── Bad clips ───────────────────────────────────────────────────────

  /** Freeze a clip's earning until an admin decides. */
  async function reportClip(jobId: string, creatorUid: string, reason: string) {
    await db.runTransaction(async (tx) => {
      const ref = earnings.doc(jobId);
      const d = (await tx.get(ref)).data();
      if (!d || d.creatorUid !== creatorUid) throw new GpuAgentError(404, 'Clip not found');
      if (d.reportedAt) throw new GpuAgentError(409, 'You already reported this clip.');
      if (d.status !== 'pending' || millis(d.availableAt) <= Date.now()) {
        throw new GpuAgentError(409, 'Clips can only be reported within 7 days.');
      }
      tx.update(ref, { status: 'disputed', reportReason: reason, reportedAt: new Date() });
    });
  }

  /** Returns the host, so they can be told. */
  async function resolveReport(jobId: string, outcome: 'refund' | 'release', adminUid: string) {
    return db.runTransaction(async (tx) => {
      const ref = earnings.doc(jobId);
      const d = (await tx.get(ref)).data();
      if (d?.status !== 'disputed') throw new GpuAgentError(409, 'This report is already closed.');
      const by = { resolvedBy: adminUid, resolvedAt: new Date() };
      const hostUid = d.hostUid as string;
      if (outcome === 'release') {
        tx.update(ref, { status: 'pending', ...by });
        return hostUid;
      }
      tx.update(ref, { status: 'reversed', ...by });
      move(tx, `reversal:${jobId}`, d.creatorUid, 'reversal', d.priceMicros, { jobId, adminUid });
      return hostUid;
    });
  }

  /** Clips a creator paid for, newest first. */
  async function paidClips(creatorUid: string, limit = 20) {
    const snap = await earnings.where('creatorUid', '==', creatorUid).get();
    return snap.docs
      .sort((a, b) => millis(b.data().createdAt) - millis(a.data().createdAt))
      .slice(0, limit)
      .map((doc) => {
        const d = doc.data();
        return {
          jobId: doc.id,
          priceMicros: d.priceMicros as number,
          createdAt: iso(d.createdAt),
          state: d.reportedAt ? (d.status === 'reversed' ? 'refunded' : 'reported') : 'paid',
          canReport: !d.reportedAt && d.status === 'pending' && millis(d.availableAt) > Date.now(),
        };
      });
  }

  // ── Hosts ───────────────────────────────────────────────────────────

  async function requestHosting(uid: string, contact: string) {
    await db.runTransaction(async (tx) => {
      const ref = hosts.doc(uid);
      if ((await tx.get(ref)).exists) {
        tx.update(ref, { contact });
        return;
      }
      tx.set(ref, {
        status: 'requested',
        contact,
        termsAcceptedAt: new Date(),
        taxFormAt: null,
        sanctionsCheckAt: null,
      });
    });
  }

  async function hostStatus(uid: string): Promise<HostStatus | null> {
    return (await hosts.doc(uid).get()).data()?.status ?? null;
  }

  /** What a host sees about their own account. */
  async function hostAccount(uid: string) {
    const d = (await hosts.doc(uid).get()).data();
    if (!d) return null;
    return {
      status: d.status as HostStatus,
      contact: d.contact as string,
      taxForm: Boolean(d.taxFormAt),
      sanctionsCheck: Boolean(d.sanctionsCheckAt),
    };
  }

  async function updateHost(
    uid: string,
    change: { status?: 'approved' | 'suspended'; taxForm?: boolean; sanctionsCheck?: boolean },
    adminUid: string
  ) {
    const ref = hosts.doc(uid);
    if (!(await ref.get()).exists) throw new GpuAgentError(404, 'Host not found');
    const mark = (on: boolean) => (on ? new Date() : null);
    await ref.update({
      updatedBy: adminUid,
      ...(change.status && { status: change.status }),
      ...(change.taxForm !== undefined && { taxFormAt: mark(change.taxForm) }),
      ...(change.sanctionsCheck !== undefined && { sanctionsCheckAt: mark(change.sanctionsCheck) }),
    });
  }

  async function hostEarnings(hostUid: string) {
    // ponytail: sums every earning on read; keep running totals once hosts have thousands.
    const snap = await earnings.where('hostUid', '==', hostUid).get();
    const out = { clips: snap.size, waiting: 0, ready: 0, disputed: 0, paid: 0, hourly: 0 };
    let kept = 0;
    let renderMs = 0;
    for (const doc of snap.docs) {
      const d = doc.data();
      if (d.status === 'pending')
        out[millis(d.availableAt) > Date.now() ? 'waiting' : 'ready'] += d.micros;
      else if (d.status === 'disputed' || d.status === 'paid') out[d.status as 'paid'] += d.micros;
      // A refunded clip still used the GPU, so its time counts and its pay does not.
      if (d.status !== 'reversed') kept += d.micros;
      renderMs += d.renderMs ?? 0;
    }
    if (renderMs > 0) out.hourly = Math.round((kept / renderMs) * 3_600_000);
    return out;
  }

  /** A host's recent clips and payouts, newest first. Says nothing about the creator. */
  async function hostHistory(hostUid: string, limit = 50) {
    const [clips, paid] = await Promise.all([
      earnings.where('hostUid', '==', hostUid).get(),
      payouts.where('hostUid', '==', hostUid).get(),
    ]);
    const newest = (docs: FirebaseFirestore.QueryDocumentSnapshot[]) =>
      docs.sort((a, b) => millis(b.data().createdAt) - millis(a.data().createdAt)).slice(0, limit);
    return {
      clips: newest(clips.docs).map((doc) => {
        const d = doc.data();
        const held = d.status === 'pending' && millis(d.availableAt) > Date.now();
        return {
          jobId: doc.id,
          micros: d.micros as number,
          createdAt: iso(d.createdAt),
          availableAt: iso(d.availableAt),
          renderMs: (d.renderMs ?? 0) as number,
          width: (d.width ?? null) as number | null,
          height: (d.height ?? null) as number | null,
          agentId: (d.agentId ?? null) as string | null,
          state: (d.status === 'pending'
            ? held
              ? 'held'
              : 'ready'
            : d.status === 'disputed'
              ? 'under review'
              : d.status === 'reversed'
                ? 'refunded'
                : 'paid') as 'held' | 'ready' | 'under review' | 'refunded' | 'paid',
        };
      }),
      payouts: newest(paid.docs).map((doc) => {
        const d = doc.data();
        return {
          id: doc.id,
          micros: d.micros as number,
          reference: d.reference as string,
          createdAt: iso(d.createdAt),
        };
      }),
    };
  }

  // ── Admin ───────────────────────────────────────────────────────────

  async function adminOverview() {
    const [hostSnap, pending, disputed] = await Promise.all([
      hosts.get(),
      earnings.where('status', '==', 'pending').get(),
      earnings.where('status', '==', 'disputed').get(),
    ]);
    return {
      hosts: hostSnap.docs.map((doc) => {
        const d = doc.data();
        return {
          uid: doc.id,
          status: d.status as HostStatus,
          contact: d.contact as string,
          taxForm: Boolean(d.taxFormAt),
          sanctionsCheck: Boolean(d.sanctionsCheckAt),
          payableMicros: payable(pending.docs.filter((e) => e.data().hostUid === doc.id)).micros,
        };
      }),
      reports: disputed.docs.map((doc) => {
        const d = doc.data();
        return {
          jobId: doc.id,
          hostUid: d.hostUid as string,
          creatorUid: d.creatorUid as string,
          priceMicros: d.priceMicros as number,
          reason: d.reportReason as string,
        };
      }),
    };
  }

  /**
   * Record a payout an admin has sent. `expectedMicros` is the amount they were
   * shown and paid; if it no longer matches, nothing is marked paid.
   */
  async function recordPayout(input: {
    hostUid: string;
    expectedMicros: number;
    reference: string;
    adminUid: string;
  }) {
    const { hostUid, expectedMicros, reference, adminUid } = input;
    const id = createHash('sha256').update(`${hostUid}\n${reference}`).digest('hex');
    return db.runTransaction(async (tx) => {
      const [host, existing, snap] = await Promise.all([
        tx.get(hosts.doc(hostUid)),
        tx.get(payouts.doc(id)),
        tx.get(earnings.where('hostUid', '==', hostUid)),
      ]);
      const h = host.data();
      if (!h) throw new GpuAgentError(404, 'Host not found');
      if (existing.exists) throw new GpuAgentError(409, 'That payout is already recorded.');
      if (!h.taxFormAt || !h.sanctionsCheckAt) {
        throw new GpuAgentError(409, 'Collect a tax form and run a sanctions check first.');
      }
      const { due, micros } = payable(snap.docs);
      if (!due.length || micros !== expectedMicros) {
        throw new GpuAgentError(409, 'The amount owed has changed. Refresh and check it again.');
      }
      tx.create(payouts.doc(id), { hostUid, micros, reference, adminUid, createdAt: new Date() });
      for (const doc of due) tx.update(doc.ref, { status: 'paid', payoutId: id });
      return { payoutId: id, micros, clips: due.length };
    });
  }

  return {
    assertCanAfford,
    hold,
    refundHold,
    settle,
    wallet,
    creditTopup,
    clawbackTopup,
    grant,
    reportClip,
    resolveReport,
    paidClips,
    requestHosting,
    hostStatus,
    updateHost,
    hostEarnings,
    hostHistory,
    hostAccount,
    adminOverview,
    recordPayout,
  };
}

export type GpuMoney = ReturnType<typeof createGpuMoney>;
