/**
 * Firestore-backed Arc USDC balances. Missing Firebase fails closed:
 * a payment must not fall through to the platform signer.
 */
import { db, firebaseAvailable } from './firebase';
import { ArcPayError, type ArcBalanceStore } from './arc-ledger';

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
    await db!.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = BigInt(snap.data()?.balanceRaw ?? '0');
      if (current < amount) {
        throw new ArcPayError('INSUFFICIENT_BALANCE', 'insufficient Arc USDC balance');
      }
      tx.set(
        ref,
        { balanceRaw: (current - amount).toString(), updatedAt: new Date() },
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
  const balances = new Map<string, bigint>(Object.entries(initial));
  return {
    balances,
    async getBalanceRaw(uid: string) {
      return balances.get(uid) ?? 0n;
    },
    async debit(uid: string, amount: bigint) {
      const current = balances.get(uid) ?? 0n;
      if (current < amount) {
        throw new ArcPayError('INSUFFICIENT_BALANCE', 'insufficient Arc USDC balance');
      }
      balances.set(uid, current - amount);
    },
    async credit(uid: string, amount: bigint) {
      balances.set(uid, (balances.get(uid) ?? 0n) + amount);
    },
  };
}
