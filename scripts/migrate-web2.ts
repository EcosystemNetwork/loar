/**
 * One-off data move for the release that removes blockchain code.
 *
 * Run it on the live database BEFORE that release goes out, while the old
 * indexer still answers. Until then the site reads story scenes from it.
 *
 *   1. Scenes. Universes created on-chain keep their scenes in the indexer only.
 *      Copies them into `offChainNodes`, with `nodeMediaOverrides` applied:
 *      replaced videos use the replacement, hidden scenes are left out.
 *      Universes in RESTORE have no database record, so it creates a private one.
 *   2. Solana universes. Rewrites a Solana `creator` to the owner's account ID,
 *      because nobody can sign in with a Solana wallet any more.
 *   3. Multi-sig universes. Hands them back to the account that set them up.
 *   4. Prints universes whose access rules relied on tokens or crypto payments.
 *      Those are closed to everyone but the owner after the release.
 *
 * Nothing is deleted, existing scenes are never overwritten, and running it
 * twice changes nothing the second time.
 *
 *   pnpm exec tsx scripts/migrate-web2.ts            # show what would change
 *   pnpm exec tsx scripts/migrate-web2.ts --apply    # write it
 *
 * Options: --indexer-url=URL (default https://idx.loar.fun),
 *          --service-account=PATH (see scripts/lib/firebase-admin.ts)
 */
import { offChainNodeDocId } from '../apps/server/src/lib/offchain-nodes';
import { normalizeUniverseId } from '../apps/server/src/lib/universe-id';
import { initFirebaseAdmin } from './lib/firebase-admin';

const flag = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const APPLY = process.argv.includes('--apply');
const INDEXER = (flag('indexer-url') ?? 'https://idx.loar.fun').replace(/\/$/, '');

const ACCOUNT_ID = /^0x[0-9a-f]{40}$/i;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const { db, projectId } = initFirebaseAdmin(flag('service-account') ?? null);

// ── Indexer ────────────────────────────────────────────────────────────

interface IndexedNode {
  id: string;
  universeAddress: string;
  nodeId: number;
  previousNodeId: number;
  creator: string;
  createdAt: number;
  contentHash: string | null;
  plotHash: string | null;
}
interface IndexedContent {
  id: string;
  videoLink: string;
  plot: string;
}

/**
 * Universes that only the indexer knows about, and the account that gets them.
 * Their on-chain owner is a deployer wallet that nobody can sign in with.
 */
const RESTORE: Record<string, string> = {
  // The first Voidborn Saga. Goes to the owner of the current one.
  '0xf5c6f8f56f69898c42fbbc58754b9b45c5fad3b2': '0x80baf7fffc430cdaced4f1d673f4138d6d493077',
};

async function restoreUniverse(id: string, creator: string) {
  const res = await fetch(`${INDEXER}/universe/${id}`);
  const { universe } = (await res.json()) as {
    universe?: { name: string; description: string; imageURL: string; createdAt: number };
  };
  if (!res.ok || !universe?.name) throw new Error(`Indexer universe ${id}: HTTP ${res.status}`);
  console.log(`   ${id}: create private universe "${universe.name}" for ${creator}`);
  if (!APPLY) return;
  await db
    .collection('cinematicUniverses')
    .doc(id)
    .create({
      address: id,
      creator,
      name: universe.name,
      description: universe.description ?? '',
      image_url: universe.imageURL ?? '',
      portrait_image_url: null,
      hasPrivateSection: true,
      universeType: 'fun',
      accessModel: 'open',
      isPrivate: true,
      created_at: new Date(universe.createdAt * 1000),
      updated_at: new Date(),
      importedFrom: 'indexer',
    });
}

/** Every row of one indexer table. Throws rather than return a partial list. */
async function readAll<T>(table: string, fields: string): Promise<T[]> {
  const rows: T[] = [];
  let after: string | null = null;
  do {
    const query = `query($after: String) { ${table}(limit: 100, after: $after) {
      items { ${fields} } pageInfo { hasNextPage endCursor } } }`;
    const res = await fetch(`${INDEXER}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables: { after } }),
    });
    const body = (await res.json()) as {
      data?: Record<
        string,
        { items: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
      >;
      errors?: { message: string }[];
    };
    const page = body.data?.[table];
    if (!res.ok || !page) {
      throw new Error(`Indexer ${table}: HTTP ${res.status} ${body.errors?.[0]?.message ?? ''}`);
    }
    rows.push(...page.items);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return rows;
}

// ── 1. Scenes ──────────────────────────────────────────────────────────

async function moveScenes() {
  const [nodes, contents, canonized] = await Promise.all([
    readAll<IndexedNode>(
      'nodes',
      'id universeAddress nodeId previousNodeId creator createdAt contentHash plotHash'
    ),
    readAll<IndexedContent>('nodeContents', 'id videoLink plot'),
    readAll<{ universeAddress: string; nodeId: number }>(
      'nodeCanonizations',
      'universeAddress nodeId'
    ),
  ]);
  const contentById = new Map(contents.map((c) => [c.id.toLowerCase(), c]));
  const canonIds = new Set(canonized.map((c) => `${c.universeAddress}:${c.nodeId}`.toLowerCase()));

  const byUniverse = new Map<string, IndexedNode[]>();
  for (const node of nodes) {
    const id = normalizeUniverseId(node.universeAddress);
    byUniverse.set(id, [...(byUniverse.get(id) ?? []), node]);
  }
  console.log(`\n1. Scenes: ${nodes.length} in ${byUniverse.size} universe(s) on the indexer`);

  for (const [universeId, list] of byUniverse) {
    const [universe, existing, overrides] = await Promise.all([
      db.collection('cinematicUniverses').doc(universeId).get(),
      db.collection('offChainNodes').where('universeId', '==', universeId).get(),
      db.collection('nodeMediaOverrides').where('universeAddress', '==', universeId).get(),
    ]);
    const restoreTo = RESTORE[universeId];
    if (!universe.exists && restoreTo) {
      await restoreUniverse(universeId, restoreTo);
    } else if (!universe.exists) {
      console.log(`   ${universeId}: skipped, no such universe in the database`);
      continue;
    }

    const override = new Map(overrides.docs.map((d) => [Number(d.get('nodeId')), d.data()]));
    const all = new Map(list.map((n) => [n.nodeId, n]));
    const isHidden = (id: number) => override.get(id)?.hidden === true;
    // A scene whose parent is hidden hangs off the nearest visible ancestor.
    const parentOf = (node: IndexedNode): number => {
      const seen = new Set<number>();
      let id = node.previousNodeId;
      while (id > 0 && isHidden(id) && !seen.has(id)) {
        seen.add(id);
        id = all.get(id)?.previousNodeId ?? 0;
      }
      return all.has(id) && !isHidden(id) ? id : 0;
    };

    const visible = list.filter((n) => !isHidden(n.nodeId));
    const taken = new Map(existing.docs.map((d) => [Number(d.get('nodeId')), d]));
    // Scenes already here that this script did not write: same number, different scene.
    const clashes = visible.filter((n) => {
      const doc = taken.get(n.nodeId);
      return doc && doc.get('importedFrom') !== 'indexer';
    });
    if (clashes.length > 0) {
      console.log(
        `   ${universeId}: SKIPPED, it already has its own scenes numbered ` +
          `${clashes.map((n) => n.nodeId).join(', ')}. Needs a manual decision.`
      );
      continue;
    }

    const todo = visible.filter((n) => !taken.has(n.nodeId));
    const noVideo = todo.filter(
      (n) => !override.get(n.nodeId)?.videoLink && !contentById.get(n.id.toLowerCase())?.videoLink
    );
    console.log(
      `   ${universeId}: ${todo.length} to copy, ${visible.length - todo.length} already copied, ` +
        `${list.length - visible.length} hidden, ${noVideo.length} without a video`
    );
    if (!APPLY || todo.length === 0) continue;

    const batch = db.batch(); // A universe has at most a few dozen on-chain scenes.
    if (todo.length > 450) throw new Error(`${universeId}: too many scenes for one batch`);
    for (const node of todo) {
      const content = contentById.get(node.id.toLowerCase());
      const previousNodeId = parentOf(node);
      const id = offChainNodeDocId(universeId, node.nodeId);
      batch.create(db.collection('offChainNodes').doc(id), {
        id,
        universeId,
        nodeId: node.nodeId,
        creator: node.creator.toLowerCase(),
        contentHash: node.contentHash ?? '',
        plotHash: node.plotHash ?? '',
        videoUrl: override.get(node.nodeId)?.videoLink || content?.videoLink || '',
        plot: content?.plot ?? '',
        title: '',
        sceneId: null,
        previousNodeId,
        children: visible.filter((n) => parentOf(n) === node.nodeId).map((n) => n.nodeId),
        canon: previousNodeId === 0 || canonIds.has(node.id.toLowerCase()),
        createdAt: new Date(node.createdAt * 1000),
        updatedAt: new Date(),
        importedFrom: 'indexer',
      });
    }
    const counter = db.collection('offChainNodeCounters').doc(universeId);
    const latest = Math.max(
      Number((await counter.get()).get('latest') ?? 0),
      ...list.map((n) => n.nodeId),
      ...taken.keys()
    );
    batch.set(counter, { latest, updatedAt: new Date() }, { merge: true });
    await batch.commit();
  }
}

// ── 2 and 3. Owners ────────────────────────────────────────────────────

async function accountForSolana(address: string): Promise<string | null> {
  const link = await db.collection('walletLinks').doc(address).get();
  const wallet = link.get('evmAddress')
    ? null
    : await db.collection('circleSolanaWallets').where('address', '==', address).limit(1).get();
  const id = link.get('evmAddress') ?? wallet?.docs[0]?.get('userId');
  return typeof id === 'string' && ACCOUNT_ID.test(id) ? id.toLowerCase() : null;
}

async function fixOwners(universes: FirebaseFirestore.QueryDocumentSnapshot[]) {
  console.log('\n2. Universes owned by a Solana wallet');
  for (const doc of universes) {
    const creator = doc.get('creator');
    if (typeof creator !== 'string' || !SOLANA_ADDRESS.test(creator)) continue;
    const owner = await accountForSolana(creator);
    console.log(`   ${doc.id}: ${creator} → ${owner ?? 'NO ACCOUNT FOUND, needs a manual owner'}`);
    if (APPLY && owner) await doc.ref.update({ creator: owner, creatorSolanaAddress: creator });
  }

  console.log('\n3. Universes owned by a multi-sig');
  for (const doc of universes) {
    if (!doc.get('isMultiSig')) continue;
    const previous = doc.get('previousCreatorEoa');
    const owner =
      typeof previous === 'string' && ACCOUNT_ID.test(previous) ? previous.toLowerCase() : null;
    console.log(`   ${doc.id}: → ${owner ?? 'NO PREVIOUS OWNER, needs a manual owner'}`);
    if (APPLY && owner) {
      await doc.ref.update({
        creator: owner,
        isMultiSig: false,
      });
    }
  }
}

// ── 4. Report ──────────────────────────────────────────────────────────

async function reportClosedAccess(universes: FirebaseFirestore.QueryDocumentSnapshot[]) {
  console.log('\n4. Access rules that stop working (nothing is changed)');
  const [gates, holderRules, tiers] = await Promise.all([
    db.collection('tokenGates').get(),
    db.collection('universeGenConfigs').where('accessType', '==', 'HOLDERS').get(),
    db.collection('subscriptionTiers').get(),
  ]);
  for (const doc of universes) {
    if (['token_gate', 'both'].includes(doc.get('accessModel'))) {
      console.log(`   ${doc.id}: access model "${doc.get('accessModel')}"`);
    }
  }
  for (const doc of gates.docs) {
    if (doc.get('enabled') !== false) console.log(`   ${doc.id}: token gate`);
  }
  for (const doc of holderRules.docs) {
    console.log(`   ${doc.id}: generation open to token holders`);
  }
  for (const doc of tiers.docs) {
    const price = Number(doc.get('pricePerMonth') ?? 0);
    if (price > 0) console.log(`   ${doc.get('universeId')}: paid tier "${doc.get('tier')}"`);
  }
}

async function main() {
  const target = process.env.FIRESTORE_EMULATOR_HOST
    ? `emulator ${process.env.FIRESTORE_EMULATOR_HOST}`
    : `LIVE project ${projectId ?? 'unknown'}`;
  console.log(`${APPLY ? 'APPLYING to' : 'Dry run on'} ${target}`);
  const universes = (await db.collection('cinematicUniverses').get()).docs;
  await moveScenes();
  await fixOwners(universes);
  await reportClosedAccess(universes);
  console.log(APPLY ? '\nDone.' : '\nDry run: nothing was written. Add --apply to write.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
