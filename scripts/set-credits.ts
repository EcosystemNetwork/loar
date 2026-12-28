/**
 * Set everyone's credits to 100, and universe pools and AI agent budgets to 0.
 * Accounts with no credit record yet get one. Self-registered agents get none.
 *
 * Someone who bought more than that keeps what they bought. To know what was
 * bought, run scripts/backfill-paid-credits.ts first; this script refuses to
 * write while a buyer is missing `paidBalance`. Safe to rerun.
 *
 * Every old value is saved to a JSON file before the first write, and each
 * user gets a `reset` row in creditTransactions.
 *
 * Usage:
 *   pnpm tsx scripts/set-credits.ts                 # preview only
 *   WRITE=1 pnpm tsx scripts/set-credits.ts         # write
 *   CREDITS_EACH=50 pnpm tsx scripts/set-credits.ts # another amount
 */
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const PURCHASE_TYPES = ['purchase', 'subscription_purchase', 'subscription_refresh'];
const num = (v: unknown) => Number(v) || 0;

async function main() {
  const write = process.env.WRITE === '1';
  const each = Number(process.env.CREDITS_EACH ?? 100);
  if (!Number.isInteger(each) || each < 0) throw new Error('CREDITS_EACH must be a whole number');
  const firebase = await import('../apps/server/src/lib/firebase');
  const { paidBalanceOf } = await import('../apps/server/src/services/credits/funds');
  firebase.initFirebase();
  const { db } = firebase;
  if (!db) throw new Error('Firebase is not configured');
  console.log(`Database: ${process.env.FIRESTORE_EMULATOR_HOST ? 'EMULATOR' : 'LIVE'}`);

  const [users, accounts, pools, agents, purchases] = await Promise.all([
    db.collection('userCredits').get(),
    db.collection('users').get(),
    db.collection('universeCredits').get(),
    db.collection('aiAgentCredits').get(),
    db.collection('creditTransactions').where('type', 'in', PURCHASE_TYPES).get(),
  ]);

  const have = new Set(users.docs.map((d) => d.id));
  const bots = new Set(accounts.docs.filter((d) => d.data().kind === 'agent').map((d) => d.id));
  const targets = [
    ...users.docs.map((d) => d.ref),
    ...accounts.docs
      .filter((d) => !have.has(d.id))
      .map((d) => db.collection('userCredits').doc(d.id)),
  ].filter((ref) => !bots.has(ref.id));

  const buyers = new Set<string>();
  let soldUsd = 0;
  for (const row of purchases.docs) {
    const d = row.data();
    if (!d.uid || d.refunded || d.paymentMethod === 'balance') continue;
    buyers.add(d.uid);
    soldUsd += num(d.pricePaidUsd);
  }
  const sum = (docs: typeof users.docs) => docs.reduce((n, d) => n + num(d.data().balance), 0);
  const paid = users.docs.reduce((n, d) => n + paidBalanceOf(d.data()), 0);
  const unknown = users.docs.filter(
    (d) => buyers.has(d.id) && d.data().paidBalance === undefined && num(d.data().balance) > 0
  );
  console.log(`People: ${users.size}, holding ${sum(users.docs)} credits (${paid} marked bought)`);
  console.log(`Buyers: ${buyers.size}, who paid $${soldUsd.toFixed(2)}`);
  console.log(`Universe pools: ${pools.size}, holding ${sum(pools.docs)}`);
  console.log(`AI agents: ${agents.size}, holding ${sum(agents.docs)}`);
  if (unknown.length) console.log(`Buyers not yet backfilled: ${unknown.length}`);
  console.log(`Accounts to set to ${each}: ${targets.length} (${bots.size} agents skipped)`);

  if (!write) return console.log('Preview only. Nothing changed.');
  if (unknown.length) {
    throw new Error('Run scripts/backfill-paid-credits.ts with WRITE=1 first.');
  }

  const file = path.join(homedir(), `loar-credits-backup-${Date.now()}.json`);
  const dump = (docs: typeof users.docs) => docs.map((d) => ({ id: d.id, ...d.data() }));
  writeFileSync(
    file,
    JSON.stringify(
      {
        userCredits: dump(users.docs),
        universeCredits: dump(pools.docs),
        aiAgentCredits: dump(agents.docs),
      },
      null,
      1
    ),
    { mode: 0o600, flag: 'wx' }
  );
  console.log(`Backup: ${file}`);

  let changed = 0;
  for (const ref of targets) {
    changed += await db.runTransaction(async (tx) => {
      const doc = (await tx.get(ref)).data();
      const before = num(doc?.balance);
      const paidBalance = paidBalanceOf(doc);
      const balance = Math.max(each, paidBalance);
      if (doc && before === balance) return 0;
      const now = new Date();
      tx.set(
        ref,
        {
          balance,
          paidBalance,
          updatedAt: now,
          ...(doc ? {} : { uid: ref.id, totalSpent: 0, createdAt: now }),
        },
        { merge: true }
      );
      tx.set(db.collection('creditTransactions').doc(), {
        uid: ref.id,
        type: 'reset',
        credits: balance - before,
        reason: 'Credit reset',
        createdAt: now,
      });
      return 1;
    });
  }
  for (const { ref } of [...pools.docs, ...agents.docs]) {
    await ref.update({ balance: 0, updatedAt: new Date() });
  }
  console.log(`Done. ${changed} people changed, pools and agents set to 0.`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
