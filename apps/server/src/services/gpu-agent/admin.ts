/**
 * Everything about GPUs an admin can look at: every connected machine, recent
 * jobs (own and shared), balances, host earnings and payouts. Read-only.
 * Agent token hashes are never returned.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { idleReason, limitsOf } from './hosting';
import { kindOfWorkflow, sharedModel, LOCAL_MODELS } from './models';
import { ONLINE_WINDOW_MS } from './store';

const millis = (v: any): number =>
  v == null ? 0 : typeof v.toMillis === 'function' ? v.toMillis() : new Date(v).getTime();
const iso = (v: any): string | null => (millis(v) ? new Date(millis(v)).toISOString() : null);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

const labelOf = (workflow: string) =>
  sharedModel(workflow)?.label ??
  LOCAL_MODELS.find((m) => m.id === workflow)?.label ??
  (workflow.startsWith('wan22-5b') ? `Wan 2.2 (${workflow.replace('wan22-5b-', '')})` : workflow);

export type JobStatus = 'queued' | 'leased' | 'completed' | 'failed' | 'cancelled';

export async function gpuAdminFleet(db: Firestore, opts: { jobLimit?: number } = {}) {
  const jobLimit = Math.min(500, Math.max(1, opts.jobLimit ?? 200));
  const [agentSnap, jobSnap, walletSnap, earnSnap, payoutSnap, hostSnap] = await Promise.all([
    db.collection('gpuAgents').get(),
    db.collection('gpuJobs').orderBy('createdAt', 'desc').limit(jobLimit).get(),
    db.collection('gpuWallets').get(),
    db.collection('gpuEarnings').get(),
    db.collection('gpuPayouts').orderBy('createdAt', 'desc').limit(100).get(),
    db.collection('gpuHosts').get(),
  ]);
  const now = Date.now();

  const agents = agentSnap.docs
    .map((doc) => {
      const d = doc.data();
      const seen = millis(d.lastSeenAt);
      const online = seen > now - ONLINE_WINDOW_MS;
      return {
        id: doc.id,
        ownerUid: String(d.ownerUid ?? ''),
        name: (d.name ?? null) as string | null,
        gpuName: (d.gpuName ?? null) as string | null,
        vramMb: (d.vramMb ?? null) as number | null,
        version: (d.version ?? null) as string | null,
        workflows: ((d.workflows ?? []) as string[]).map((w) => ({ id: w, label: labelOf(w) })),
        online,
        busy: d.busy === true,
        shared: d.shared === true,
        idle: d.shared === true ? idleReason(d) : null,
        limits: limitsOf(d),
        completedJobs: (d.completedJobs ?? 0) as number,
        sharedDone: (d.sharedDone ?? 0) as number,
        sharedFailed: (d.sharedFailed ?? 0) as number,
        failuresInARow: (d.failuresInARow ?? 0) as number,
        lastFailure: (d.lastFailure ?? null) as string | null,
        lastRender: (d.lastRender ?? null) as null | {
          renderMs: number;
          workflow: string;
          width: number | null;
          height: number | null;
          seconds: number | null;
        },
        lastSeenAt: iso(d.lastSeenAt),
        createdAt: iso(d.createdAt),
      };
    })
    .sort(
      (a, b) => Number(b.online) - Number(a.online) || millis(b.lastSeenAt) - millis(a.lastSeenAt)
    );

  const jobs = jobSnap.docs.map((doc) => {
    const d = doc.data();
    const p = (d.params ?? {}) as Record<string, unknown>;
    const started = millis(d.createdAt);
    const settled = millis(d.settledAt);
    return {
      id: doc.id,
      ownerUid: String(d.ownerUid ?? ''),
      workflow: String(d.workflow ?? ''),
      label: labelOf(String(d.workflow ?? '')),
      kind: kindOfWorkflow(String(d.workflow ?? '')),
      status: d.status as JobStatus,
      shared: Boolean(d.community),
      priceMicros: (d.community?.priceMicros ?? 0) as number,
      hostUid: (d.hostUid ?? null) as string | null,
      agentId: (d.agentId ?? null) as string | null,
      attempts: (d.attempts ?? 0) as number,
      progress: (d.progress ?? 0) as number,
      error: (d.error ?? null) as string | null,
      prompt: String(p.prompt ?? p.tags ?? p.text ?? '').slice(0, 300),
      size: typeof p.width === 'number' ? `${p.width}×${p.height}` : null,
      resultUrl: (d.resultUrl ?? null) as string | null,
      createdAt: iso(d.createdAt),
      settledAt: iso(d.settledAt),
      /** Queue plus render time, for finished jobs. */
      totalMs: settled && started ? settled - started : null,
    };
  });

  const wallets = walletSnap.docs
    .map((doc) => ({
      uid: doc.id,
      availableMicros: (doc.data().available ?? 0) as number,
      heldMicros: (doc.data().held ?? 0) as number,
    }))
    .filter((w) => w.availableMicros || w.heldMicros)
    .sort((a, b) => b.availableMicros + b.heldMicros - (a.availableMicros + a.heldMicros));

  const earnings = earnSnap.docs.map((doc) => doc.data());
  const earned = (status: string) =>
    sum(earnings.filter((e) => e.status === status).map((e) => Number(e.micros) || 0));
  const payouts = payoutSnap.docs.map((doc) => {
    const d = doc.data();
    return {
      id: doc.id,
      hostUid: String(d.hostUid ?? ''),
      micros: (d.micros ?? 0) as number,
      reference: String(d.reference ?? ''),
      adminUid: String(d.adminUid ?? ''),
      createdAt: iso(d.createdAt),
    };
  });

  const count = (status: JobStatus) => jobs.filter((j) => j.status === status).length;
  const hostStatuses = hostSnap.docs.map((d) => String(d.data().status ?? ''));
  return {
    totals: {
      machines: agents.length,
      online: agents.filter((a) => a.online).length,
      sharing: agents.filter((a) => a.shared && a.online && !a.idle).length,
      owners: new Set(agents.map((a) => a.ownerUid)).size,
      hosts: hostStatuses.length,
      approvedHosts: hostStatuses.filter((s) => s === 'approved').length,
      /** Counts below cover the `jobs` list only (the newest `jobLimit`). */
      jobsShown: jobs.length,
      queued: count('queued'),
      rendering: count('leased'),
      completed: count('completed'),
      failed: count('failed'),
      cancelled: count('cancelled'),
      walletAvailableMicros: sum(wallets.map((w) => w.availableMicros)),
      walletHeldMicros: sum(wallets.map((w) => w.heldMicros)),
      hostPendingMicros: earned('pending'),
      hostDisputedMicros: earned('disputed'),
      hostPaidMicros: earned('paid'),
      /** LOAR's share of settled shared clips (price minus host), excluding reversed ones. */
      platformMicros: sum(
        earnings
          .filter((e) => e.status !== 'reversed')
          .map((e) => (Number(e.priceMicros) || 0) - (Number(e.micros) || 0))
      ),
    },
    agents,
    jobs,
    wallets,
    payouts,
  };
}

export type GpuAdminFleet = Awaited<ReturnType<typeof gpuAdminFleet>>;
