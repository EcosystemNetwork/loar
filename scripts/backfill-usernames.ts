/**
 * Give a username to every account that has none, so pages show a name instead
 * of an account ID. New accounts get one at sign-in
 * (apps/server/src/services/account-names.ts); this covers people who have not
 * signed in since. Nobody's existing username changes, so it is safe to rerun.
 *
 * Usage:
 *   pnpm tsx scripts/backfill-usernames.ts           # dry run, counts only
 *   WRITE=1 pnpm tsx scripts/backfill-usernames.ts   # write
 */
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

async function main() {
  const write = process.env.WRITE === '1';
  const firebase = await import('../apps/server/src/lib/firebase');
  firebase.initFirebase();
  const { db } = firebase;
  if (!db) throw new Error('Firebase is not configured');
  const { ensureUsername, getAccountNames } =
    await import('../apps/server/src/services/account-names');
  const { isAccountId } = await import('../apps/server/src/lib/account-id');

  const uids = new Set<string>();
  const add = (uid: unknown) => {
    if (typeof uid !== 'string' || !uid || uid.includes('/')) return;
    uids.add(isAccountId(uid) ? uid.toLowerCase() : uid);
  };
  const [users, profiles, universes, content] = await Promise.all([
    db.collection('users').select().get(),
    db.collection('profiles').select().get(),
    db.collection('cinematicUniverses').select('creator').get(),
    db.collection('content').select('creatorUid').get(),
  ]);
  users.docs.forEach((d) => add(d.id));
  profiles.docs.forEach((d) => add(d.id));
  universes.docs.forEach((d) => add(d.data().creator));
  content.docs.forEach((d) => add(d.data().creatorUid));

  const names = new Map<string, { username: string | null }>();
  const all = [...uids];
  for (let i = 0; i < all.length; i += 300) {
    for (const [uid, name] of await getAccountNames(all.slice(i, i + 300))) names.set(uid, name);
  }
  const missing = all.filter((uid) => !names.get(uid)?.username);
  console.log(`${all.length} accounts, ${missing.length} without a username`);
  if (!write) {
    console.log('Dry run. Set WRITE=1 to give them one.');
    return;
  }

  let failed = 0;
  for (const uid of missing) {
    try {
      console.log(`${uid} -> ${await ensureUsername(uid)}`);
    } catch (err) {
      failed++;
      console.error(`${uid} failed:`, err);
    }
  }
  console.log(`Named ${missing.length - failed}, failed ${failed}`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
