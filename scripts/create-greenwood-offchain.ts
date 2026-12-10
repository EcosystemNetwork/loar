/**
 * Greenwood Outlaws — OFF-CHAIN universe + canon, written straight to Firestore.
 *
 * No UniverseManager mint and no token: the universe exists only in
 * `cinematicUniverses`, so the characters can be built and reviewed before
 * anything goes on-chain (target chain: Robinhood Chain, later).
 *
 * Ownership:
 *   - universe `creator`  = the OWNER_EMAIL account's LOAR wallet (userAccounts/<email>)
 *     → it shows up under that account's universes.
 *   - entity `creator`    = the PRIVATE_KEY wallet (the script operator), so
 *     scripts/seed-greenwood-wiki.ts can draw art and run Tripo on them through
 *     the API (canManageEntity: entity creator OR universe admin).
 *
 * The universe starts PUBLIC (`isPrivate: false`, type `fun`) because private
 * universes hide their entities from everyone but the creator, including the
 * operator wallet. The owner can switch it to private afterwards.
 *
 * Usage (dry run by default — prints the plan, writes nothing):
 *   OWNER_EMAIL=you@example.com pnpm tsx scripts/create-greenwood-offchain.ts --live
 *   OWNER_EMAIL=you@example.com pnpm tsx scripts/create-greenwood-offchain.ts --live --commit
 *   pnpm tsx scripts/create-greenwood-offchain.ts --live --commit --cover=<imageUrl>   # set hero art
 *
 *   --live    target production Firestore (drops FIRESTORE_EMULATOR_HOST from .env)
 *   --commit  actually write
 *
 * Credentials: FIREBASE_SERVICE_ACCOUNT / _PATH (see scripts/lib/firebase-admin.ts),
 * default ~/.config/loar/loar-db-sa.json.
 */
import dotenv from 'dotenv';
import path from 'path';
import os from 'os';
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const args = process.argv.slice(2);
const LIVE = args.includes('--live');
const COMMIT = args.includes('--commit');
const COVER = args.find((a) => a.startsWith('--cover='))?.slice('--cover='.length);
if (LIVE) {
  // .env targets the local emulator (host + emulator SA key); --live means prod.
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH =
    process.env.LIVE_SERVICE_ACCOUNT_PATH ??
    path.join(os.homedir(), '.config/loar/loar-db-sa.json');
}

import { randomUUID } from 'crypto';
import { keccak256, toBytes } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { initFirebaseAdmin } from './lib/firebase-admin';
import { ALL_SEEDS } from './lib/greenwood-canon';

const UNIVERSE_NAME = 'Greenwood Outlaws';
/** Deterministic, contract-free id so re-runs hit the same doc. */
const UNIVERSE_ID = (
  '0x' + keccak256(toBytes('loar:offchain:greenwood-outlaws')).slice(-40)
).toLowerCase();
const ZERO = '0x0000000000000000000000000000000000000000';

const DESCRIPTION = [
  "The kingdom of Aldmere is ruled in the king's absence by Sheriff Morcant Vell, inventor of the Stripping Tithe: whoever cannot pay is taxed down to their smallclothes. Coin, boots, tools, even the shirt off your back go to his counting-house in Thornbury Keep.",
  "The stripped do not starve quietly. They walk barefoot into the Greenwood, an ancient forest the Sheriff's men fear to enter, and become outlaws. Led by Wren Ashby, the finest archer in Aldmere, they ambush tax convoys on the Kingsroad, raid the Sheriff's armouries, and give the coin back to the villages.",
  'Every outlaw arrives in the Greenwood with nothing but their linen. Every hood, bow, mail shirt and pair of boots they wear afterwards was taken back from the Sheriff.',
].join('\n\n');

async function main() {
  const rawKey = process.env.PRIVATE_KEY ?? '';
  const operator = privateKeyToAccount(
    (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`
  ).address.toLowerCase();

  const { db, projectId } = initFirebaseAdmin();
  const target = process.env.FIRESTORE_EMULATOR_HOST
    ? `EMULATOR ${process.env.FIRESTORE_EMULATOR_HOST}`
    : `LIVE FIRESTORE (${projectId})`;

  const uniRef = db.collection('cinematicUniverses').doc(UNIVERSE_ID);
  const uniSnap = await uniRef.get();

  console.log('='.repeat(64));
  console.log(`  ${UNIVERSE_NAME} — off-chain seed  [${COMMIT ? 'COMMIT' : 'DRY RUN'}]`);
  console.log('='.repeat(64));
  console.log(`  Target:    ${target}`);
  console.log(`  Universe:  ${UNIVERSE_ID} (${uniSnap.exists ? 'exists' : 'new'})`);
  console.log(`  Operator:  ${operator} (entity creator)`);

  // ── Cover-only mode ────────────────────────────────────────────────
  if (COVER) {
    if (!uniSnap.exists) throw new Error('Universe does not exist yet — seed it first');
    console.log(`  Cover:     ${COVER}`);
    if (COMMIT) {
      await uniRef.update({ image_url: COVER, updated_at: new Date() });
      console.log('  ✔ cover set');
    }
    return;
  }

  // ── Owner ───────────────────────────────────────────────────────────
  let owner = (uniSnap.data()?.creator as string | undefined) ?? null;
  if (!owner) {
    const email = (process.env.OWNER_EMAIL ?? '').trim().toLowerCase();
    if (!email) throw new Error('Set OWNER_EMAIL to the LOAR account that should own the universe');
    const acct = await db.collection('userAccounts').doc(email).get();
    owner = (acct.data()?.walletAddress as string | undefined)?.toLowerCase() ?? null;
    if (!owner) throw new Error(`No LOAR account (userAccounts/${email}) with a wallet`);
  }
  console.log(`  Owner:     ${owner} (universe creator)`);

  // ── Entities plan ──────────────────────────────────────────────────
  const existing = await db
    .collection('entities')
    .where('universeAddress', '==', UNIVERSE_ID)
    .get();
  const have = new Set(existing.docs.map((d) => d.data().name as string));
  const toCreate = ALL_SEEDS.filter((s) => !have.has(s.name));
  console.log(`  Entities:  ${existing.size} existing, ${toCreate.length} to create`);
  for (const s of toCreate) console.log(`    + ${s.kind.padEnd(12)} ${s.name}`);

  if (!COMMIT) {
    console.log('\n  Dry run — re-run with --commit to write.');
    return;
  }

  const now = new Date();
  if (!uniSnap.exists) {
    await uniRef.set({
      address: UNIVERSE_ID,
      creator: owner,
      name: UNIVERSE_NAME,
      tokenAddress: ZERO,
      governanceAddress: ZERO,
      image_url: null,
      portrait_image_url: null,
      description: DESCRIPTION,
      onChainUniverseId: null,
      mintTxHash: null,
      unstoppableDomain: null,
      chainId: null,
      chainNamespace: 'eip155',
      solanaCluster: null,
      hasPrivateSection: true,
      isMultiSig: false,
      multiSigAddress: null,
      accessModel: 'open',
      universeType: 'fun',
      isPrivate: false,
      offChain: true,
      targetChain: 'robinhood',
      created_at: now,
      updated_at: now,
    });
    console.log('  ✔ universe created');
  }

  for (let i = 0; i < toCreate.length; i += 400) {
    const batch = db.batch();
    for (const s of toCreate.slice(i, i + 400)) {
      const id = randomUUID();
      batch.set(db.collection('entities').doc(id), {
        id,
        name: s.name,
        description: s.description,
        kind: s.kind,
        universeAddress: UNIVERSE_ID,
        parentId: null,
        nodeIds: [],
        imageUrl: null,
        metadata: s.metadata ?? {},
        creator: operator,
        monetized: false,
        rightsDeclaration: null,
        unstoppableDomain: null,
        referenceBundle: null,
        visualDescriptor: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    await batch.commit();
  }
  console.log(`  ✔ ${toCreate.length} entities created`);
  console.log(
    `\n  Next: GREENWOOD_UNIVERSE=${UNIVERSE_ID} VITE_SERVER_URL=https://api.loar.fun \\`
  );
  console.log('        pnpm tsx scripts/seed-greenwood-wiki.ts --puppet');
  console.log(`  Canvas: https://loar.fun/universe/${UNIVERSE_ID}`);
}

main().catch((err) => {
  console.error('FAILED:', err.message ?? err);
  process.exit(1);
});
