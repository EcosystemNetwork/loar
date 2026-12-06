/**
 * Firestore-backed Arc USDC balances. Missing Firebase fails closed:
 * a payment must not fall through to the platform signer.
 */
import { db, firebaseAvailable } from './firebase';
import {
  ArcPayError,
  dailyPayCapRaw,
  debitWithDailyCap,
  utcDay,
  type ArcBalanceStore,
} from './arc-ledger';

function balanceRef(uid: string) {
  if (!firebaseAvailable || !db) {
    throw new ArcPayError('LEDGER_UNAVAILABLE', 'Arc ledger is not available');
  }
  return db.collection('arcBalances').doc(uid);
}

export const firestoreArcBalanceStore: ArcBalanceStore = {
  async getBalanceRaw(uid: string): Promise<bigint> {
    const snap = await balanceRef(uid).get();
    const raw = snap.data()?.balanceRaw;
    return raw ? BigInt(raw) : 0n;
  },

  async debit(uid: string, amount: bigint): Promise<void> {
    const ref = balanceRef(uid);
    const day = utcDay();
    const dailyCap = dailyPayCapRaw();
    await db!.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data();
      const next = debitWithDailyCap(
        {
          balanceRaw: BigInt(data?.balanceRaw ?? '0'),
          spentDay: String(data?.spentDay ?? ''),
          spentRaw: BigInt(data?.spentRaw ?? '0'),
        },
        amount,
        day,
        dailyCap
      );
      tx.set(
        ref,
        {
          balanceRaw: next.balanceRaw.toString(),
          spentDay: next.spentDay,
          spentRaw: next.spentRaw.toString(),
          updatedAt: new Date(),
        },
        { merge: true }
      );
    });
  },

  async credit(uid: string, amount: bigint): Promise<void> {
    const ref = balanceRef(uid);
    await db!.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = BigInt(snap.data()?.balanceRaw ?? '0');
      tx.set(
        ref,
        { balanceRaw: (current + amount).toString(), updatedAt: new Date() },
        { merge: true }
      );
    });
  },
};

/** Credit a verified inbound USDC transfer once. A second user cannot claim it. */
export async function creditVerifiedArcDeposit(
  uid: string,
  txHash: string,
  amountRaw: bigint
): Promise<void> {
  if (!firebaseAvailable || !db) {
    throw new ArcPayError('LEDGER_UNAVAILABLE', 'Arc ledger is not available');
  }
  const depRef = db.collection('arcDeposits').doc(txHash.toLowerCase());
  const balRef = db.collection('arcBalances').doc(uid);
  await db.runTransaction(async (tx) => {
    const prev = await tx.get(depRef);
    if (prev.exists) {
      if (prev.data()?.uid !== uid) {
        throw new ArcPayError('FORBIDDEN', 'deposit already claimed');
      }
      return;
    }
    const snap = await tx.get(balRef);
    const current = BigInt(snap.data()?.balanceRaw ?? '0');
    tx.set(depRef, { uid, amountRaw: amountRaw.toString(), createdAt: new Date() });
    tx.set(
      balRef,
      { balanceRaw: (current + amountRaw).toString(), updatedAt: new Date() },
      { merge: true }
    );
  });
}

/** In-memory store for tests and for crediting a verified deposit in-process. */
export function memoryArcBalanceStore(initial: Record<string, bigint> = {}): ArcBalanceStore & {
  balances: Map<string, bigint>;
} {
  const rows = new Map<string, { balanceRaw: bigint; spentDay: string; spentRaw: bigint }>();
  for (const [uid, balanceRaw] of Object.entries(initial)) {
    rows.set(uid, { balanceRaw, spentDay: '', spentRaw: 0n });
  }
  const balances = {
    get(uid: string) {
      return rows.get(uid)?.balanceRaw ?? 0n;
    },
    set(uid: string, balanceRaw: bigint) {
      const row = rows.get(uid) ?? { balanceRaw: 0n, spentDay: '', spentRaw: 0n };
      rows.set(uid, { ...row, balanceRaw });
    },
  } as Map<string, bigint>;
  return {
    balances,
    async getBalanceRaw(uid: string) {
      return rows.get(uid)?.balanceRaw ?? 0n;
    },
    async debit(uid: string, amount: bigint) {
      const row = rows.get(uid) ?? { balanceRaw: 0n, spentDay: '', spentRaw: 0n };
      rows.set(uid, debitWithDailyCap(row, amount, utcDay(), dailyPayCapRaw()));
    },
    async credit(uid: string, amount: bigint) {
      const row = rows.get(uid) ?? { balanceRaw: 0n, spentDay: '', spentRaw: 0n };
      rows.set(uid, { ...row, balanceRaw: row.balanceRaw + amount });
    },
  };
}
