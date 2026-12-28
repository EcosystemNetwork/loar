/**
 * Set `userCredits.paidBalance` for accounts that bought credits before that
 * field existed. Without it their credits count as free ones, which share a daily
 * allowance (apps/server/src/services/credits/funds.ts). Run it before
 * CREDITS_ENABLED is turned on.
 *
 * paidBalance = min(current balance, all unrefunded card / ETH / plan credits).
 * Accounts that already have the field are left alone, so it is safe to rerun.
 *
 * Usage:
 *   pnpm tsx scripts/backfill-paid-credits.ts           # dry run, prints changes
 *   WRITE=1 pnpm tsx scripts/backfill-paid-credits.ts   # write
 */
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const PURCHASE_TYPES = ['purchase', 'subscription_purchase', 'subscription_refresh'];

async function main() {
  const write = process.env.WRITE === '1';
  const firebase = await import('../apps/server/src/lib/firebase');
  firebase.initFirebase();
  const { db } = firebase;
  if (!db) throw new Error('Firebase is not configured');

  const paid = new Map<string, { credits: number; first: Date }>();
  const rows = await db.collection('creditTransactions').where('type', 'in', PURCHASE_TYPES).get();
  for (const row of rows.docs) {
    const d = row.data();
    // 'balance' purchases swapped existing credits; no money came in.
    if (!d.uid || d.refunded || d.paymentMethod === 'balance') continue;
    const credits = Number(d.totalCredits ?? d.credits ?? 0);
    if (!(credits > 0)) continue;
    const at: Date = d.createdAt?.toDate?.() ?? new Date();
    const prev = paid.get(d.uid);
    paid.set(d.uid, {
      credits: (prev?.credits ?? 0) + credits,
      first: prev && prev.first < at ? prev.first : at,
    });
  }

  let changed = 0;
  for (const [uid, p] of paid) {
    const ref = db.collection('userCredits').doc(uid);
    const result = await db.runTransaction(async (tx) => {
      const doc = (await tx.get(ref)).data();
      if (!doc || doc.paidBalance !== undefined) return null;
      const paidBalance = Math.min(Math.max(0, Number(doc.balance) || 0), p.credits);
      if (write) tx.set(ref, { paidBalance, firstPaidAt: p.first }, { merge: true });
      return paidBalance;
    });
    if (result === null) continue;
    changed++;
    console.log(`${uid}: bought ${p.credits}, paidBalance ${result}`);
  }
  console.log(`${write ? 'Updated' : 'Would update'} ${changed} of ${paid.size} buyers.`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
