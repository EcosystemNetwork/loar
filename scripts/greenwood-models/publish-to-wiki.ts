/**
 * Greenwood Outlaws — publish generated item models to the universe wiki.
 *
 * For every assets/greenwood/models/<id>/ with model.glb + meta.json (written by
 * scripts/greenwood-models/generate.py), uploads the GLB and preview to Firebase
 * Storage and creates a `thing` entity in the Greenwood universe whose
 * metadata.model3d points at them — the same shape entityModelPipeline writes,
 * so the wiki's 3D viewer (Entity3DStudio) shows it.
 *
 * Re-runnable: items already in the wiki (matched by metadata.greenwood.id) are skipped.
 *
 *   pnpm tsx scripts/greenwood-models/publish-to-wiki.ts            # dry run, emulator
 *   pnpm tsx scripts/greenwood-models/publish-to-wiki.ts --live     # dry run, production
 *   pnpm tsx scripts/greenwood-models/publish-to-wiki.ts --live --commit
 *
 * --characters publishes assets/greenwood/characters instead: each model is attached
 * to the existing canon outlaw entity of the same name (created from the canon
 * if missing), keeping its other metadata.
 *
 * --rigged uploads each <dir>/<id>/rigged.glb (from rig.py) and sets the entity's
 * metadata.puppet (riggedModelUrl, rigType, rigTaskId), the fields rigModelPipeline
 * writes, on the entity matched by metadata.greenwood.id. Default dir: characters.
 *
 * --characters --dir=lore-characters publishes the named lore cast (Wren Ashby, ...) from
 * lore-characters.json onto their existing wiki entities.
 */
import dotenv from 'dotenv';
import path from 'path';
import os from 'os';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs';
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const args = process.argv.slice(2);
const LIVE = args.includes('--live');
const COMMIT = args.includes('--commit');
const RIGGED = args.includes('--rigged');
const CHARACTERS = args.includes('--characters') || RIGGED;
// --replace=gw-char-036-archer-m,...: re-point entities that already have a model
// to the model now on disk, and refresh their traits/description from the roster.
const REPLACE = new Set(
  (args.find((a) => a.startsWith('--replace='))?.slice('--replace='.length) ?? '')
    .split(',')
    .filter(Boolean)
);
// --replace=all re-points every entity (e.g. after regenerating the bodies).
const replacing = (id: string) => REPLACE.has('all') || REPLACE.has(id);
if (LIVE) {
  // Same switch as scripts/create-greenwood-offchain.ts: .env targets the emulator.
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH =
    process.env.LIVE_SERVICE_ACCOUNT_PATH ??
    path.join(os.homedir(), '.config/loar/loar-db-sa.json');
}

import { randomUUID } from 'crypto';
import { keccak256, toBytes } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { initFirebaseAdmin } from '../lib/firebase-admin';
import { sampleSeed } from '../lib/greenwood-canon';
import { ROSTER } from '../lib/greenwood-roster';

const UNIVERSE_ID = (
  '0x' + keccak256(toBytes('loar:offchain:greenwood-outlaws')).slice(-40)
).toLowerCase();
// --dir=lore-characters: publish another assets/greenwood/<dir> (e.g. the named lore cast).
const DIR = args.find((a) => a.startsWith('--dir='))?.slice('--dir='.length);
const MODELS_DIR = path.resolve(
  process.cwd(),
  'assets/greenwood',
  DIR ?? (CHARACTERS ? 'characters' : 'models')
);

interface ItemMeta {
  id: string;
  name: string;
  category: string;
  slot: string;
  faction: string;
  rarity: string;
  prompt: string;
  task_id: string;
  credits_consumed?: number;
  /** Written by rig.py. */
  rig?: { task_id: string; rig_type: string; model: string; spec: string };
  rigged_glb_url?: string;
  /** Firebase Storage URLs, written back after upload. */
  glb_url?: string;
  thumbnail_url?: string | null;
}

const FACTION_LORE: Record<string, string> = {
  outlaw: 'Made in the Greenwood by outlaw hands from whatever could be scavenged or stolen.',
  'tithe-men':
    "Issued to the Sheriff's Tithe-Men and marked with his black key. Every one the outlaws take back is a small victory.",
  abbey:
    'Bought with tithe coin by the Abbey of St. Wendel, more for show than use. The outlaws prize it for what it sells for in Millbrook.',
  village:
    'Honest Millbrook work, plain and sturdy, the kind the Stripping Tithe seized by the cartload.',
  knight:
    "Champion's gear in the style of Sir Garrick Thorne's household, engraved with thorn vines.",
};

function describe(m: ItemMeta): string {
  const what =
    m.slot === 'prop'
      ? `A ${m.rarity} prop found around the Greenwood and Aldmere.`
      : `${m.rarity[0].toUpperCase()}${m.rarity.slice(1)} ${m.category} gear for the ${m.slot.replace('_', ' ')} slot.`;
  return `${what} ${FACTION_LORE[m.faction] ?? ''}`.trim();
}

async function main() {
  const rawKey = process.env.PRIVATE_KEY ?? '';
  const operator = privateKeyToAccount(
    (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`
  ).address.toLowerCase();

  const { db, projectId } = initFirebaseAdmin();
  // Imported after Firebase Admin is initialised: the service binds the default app.
  const { firebaseStorageService: storage } =
    await import('../../apps/server/src/services/firebase-storage');

  const items: { dir: string; meta: ItemMeta }[] = readdirSync(MODELS_DIR)
    .map((d) => path.join(MODELS_DIR, d))
    .filter((d) => existsSync(path.join(d, 'model.glb')) && existsSync(path.join(d, 'meta.json')))
    .map((dir) => ({ dir, meta: JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8')) }));

  const uni = await db.collection('cinematicUniverses').doc(UNIVERSE_ID).get();
  if (!uni.exists) throw new Error(`Greenwood universe ${UNIVERSE_ID} not found in this Firestore`);

  const existing = await db
    .collection('entities')
    .where('universeAddress', '==', UNIVERSE_ID)
    .get();
  const have = new Set(
    existing.docs.map((d) => (d.data().metadata?.greenwood?.id as string | undefined) ?? '')
  );
  if (RIGGED) {
    await publishRigged(items, existing.docs, storage, LIVE ? `LIVE (${projectId})` : 'EMULATOR');
    return;
  }
  // Characters: the canon outlaw entity with the same name, if any.
  const byName = new Map(
    existing.docs.filter((d) => d.data().kind === 'person').map((d) => [d.data().name as string, d])
  );
  const todo = items.filter((i) =>
    CHARACTERS
      ? replacing(i.meta.id) || !byName.get(i.meta.name)?.data().metadata?.model3d?.glbUrl
      : !have.has(i.meta.id)
  );

  console.log(
    `Target:   ${LIVE ? `LIVE (${projectId})` : `EMULATOR ${process.env.FIRESTORE_EMULATOR_HOST}`}`
  );
  console.log(`Universe: ${UNIVERSE_ID} (${uni.data()?.name})`);
  console.log(
    `Models:   ${items.length} on disk, ${items.length - todo.length} already in wiki, ${todo.length} to publish`
  );
  for (const { meta } of todo)
    console.log(
      `  + ${meta.id}  ${meta.name}${CHARACTERS ? (byName.has(meta.name) ? ' (attach to existing entity)' : ' (new entity)') : ` [${meta.rarity}]`}`
    );
  if (!COMMIT) {
    console.log('\nDry run: re-run with --commit to upload and create entities.');
    return;
  }

  for (const { dir, meta } of todo) {
    const glbKey = await storage.upload(
      readFileSync(path.join(dir, 'model.glb')),
      `${meta.id}.glb`
    );
    const glbUrl = storage.getPublicUrl(glbKey);
    const previewFile = readdirSync(dir).find((f) => f.startsWith('preview.'));
    const thumbnailUrl = previewFile
      ? storage.getPublicUrl(
          await storage.upload(
            readFileSync(path.join(dir, previewFile)),
            `${meta.id}-${previewFile}`
          )
        )
      : null;
    // GLBs are not kept in git (see .gitignore): Firebase Storage is the source
    // of truth, and meta.json records where each model lives.
    writeFileSync(
      path.join(dir, 'meta.json'),
      JSON.stringify({ ...meta, glb_url: glbUrl, thumbnail_url: thumbnailUrl }, null, 2) + '\n'
    );

    const now = new Date();
    const model3d = {
      glbUrl,
      thumbnailUrl,
      quality: 'hifi',
      provider: 'tripo',
      tripoTaskId: meta.task_id,
      generatedAt: now,
    };
    if (CHARACTERS) {
      const doc = byName.get(meta.name);
      if (doc) {
        const rosterSample = replacing(meta.id) ? ROSTER.find((r) => r.name === meta.name) : null;
        const rosterSeed = rosterSample ? sampleSeed(rosterSample) : null;
        await doc.ref.update({
          ...(rosterSeed
            ? {
                description: rosterSeed.description,
                'metadata.traits': (rosterSeed.metadata as { traits: unknown }).traits,
                imageUrl: thumbnailUrl,
              }
            : {}),
          'metadata.modelUrl': glbUrl,
          'metadata.model3d': model3d,
          'metadata.greenwood': { id: meta.id, category: 'character' },
          ...(rosterSeed || doc.data().imageUrl ? {} : { imageUrl: thumbnailUrl }),
          updatedAt: now,
        });
        console.log(`  ✔ ${meta.name} → updated entity ${doc.id}`);
        continue;
      }
      const sample = ROSTER.find((s) => s.name === meta.name);
      if (!sample) throw new Error(`${meta.name}: not in the Greenwood roster`);
      const seed = sampleSeed(sample);
      const id = randomUUID();
      await db
        .collection('entities')
        .doc(id)
        .set({
          id,
          name: seed.name,
          description: seed.description,
          kind: 'person',
          universeAddress: UNIVERSE_ID,
          parentId: null,
          nodeIds: [],
          imageUrl: thumbnailUrl,
          metadata: {
            ...(seed.metadata ?? {}),
            modelUrl: glbUrl,
            model3d,
            greenwood: { id: meta.id, category: 'character' },
          },
          creator: operator,
          monetized: false,
          rightsDeclaration: null,
          unstoppableDomain: null,
          referenceBundle: null,
          visualDescriptor: null,
          createdAt: now,
          updatedAt: now,
        });
      console.log(`  ✔ ${meta.name} → new entity ${id}`);
      continue;
    }

    const id = randomUUID();
    await db
      .collection('entities')
      .doc(id)
      .set({
        id,
        name: meta.name,
        description: describe(meta),
        kind: 'thing',
        universeAddress: UNIVERSE_ID,
        parentId: null,
        nodeIds: [],
        imageUrl: thumbnailUrl,
        metadata: {
          modelUrl: glbUrl,
          model3d,
          greenwood: {
            id: meta.id,
            category: meta.category,
            slot: meta.slot,
            faction: meta.faction,
            rarity: meta.rarity,
          },
        },
        creator: operator,
        monetized: false,
        rightsDeclaration: null,
        unstoppableDomain: null,
        referenceBundle: null,
        visualDescriptor: null,
        createdAt: now,
        updatedAt: now,
      });
    console.log(`  ✔ ${meta.name} → entity ${id}`);
  }
  console.log(`\nDone. Wiki: https://loar.fun/universe/${UNIVERSE_ID}`);
}

type Doc = FirebaseFirestore.QueryDocumentSnapshot;

async function publishRigged(
  items: { dir: string; meta: ItemMeta }[],
  docs: Doc[],
  storage: {
    upload(buf: Buffer, name: string): Promise<string>;
    getPublicUrl(key: string): string;
  },
  target: string
) {
  // By metadata.greenwood.id, else the person entity with the same name (lore cast).
  const ids = new Map(docs.map((d) => [d.data().metadata?.greenwood?.id as string, d]));
  const names = new Map(
    docs.filter((d) => d.data().kind === 'person').map((d) => [d.data().name as string, d])
  );
  const nameOf = new Map(items.map((i) => [i.meta.id, i.meta.name]));
  const byGwId = {
    get: (id: string) => ids.get(id) ?? names.get(nameOf.get(id) ?? ''),
    has: (id: string) => !!(ids.get(id) ?? names.get(nameOf.get(id) ?? '')),
  };
  const rigged = items.filter((i) => i.meta.rig && existsSync(path.join(i.dir, 'rigged.glb')));
  const todo = rigged.filter(
    (i) =>
      replacing(i.meta.id) ||
      byGwId.get(i.meta.id)?.data().metadata?.puppet?.rigTaskId !== i.meta.rig!.task_id
  );
  const orphans = todo.filter((i) => !byGwId.has(i.meta.id));
  console.log(`Target:   ${target}`);
  console.log(
    `Rigged:   ${rigged.length} on disk, ${rigged.length - todo.length} already in wiki, ${todo.length} to publish`
  );
  for (const { meta } of todo)
    console.log(
      `  + ${meta.id}  ${meta.name}${byGwId.has(meta.id) ? '' : '  (NO ENTITY: publish --characters first)'}`
    );
  if (!COMMIT) {
    console.log('\nDry run: re-run with --commit to upload and update entities.');
    return;
  }
  for (const { dir, meta } of todo) {
    const doc = byGwId.get(meta.id);
    if (!doc) continue;
    const url =
      meta.rigged_glb_url ??
      storage.getPublicUrl(
        await storage.upload(readFileSync(path.join(dir, 'rigged.glb')), `${meta.id}-rigged.glb`)
      );
    writeFileSync(
      path.join(dir, 'meta.json'),
      JSON.stringify({ ...meta, rigged_glb_url: url }, null, 2) + '\n'
    );
    const now = new Date();
    await doc.ref.update({
      'metadata.puppet.riggedModelUrl': url,
      'metadata.puppet.webRiggedModelUrl': null,
      'metadata.puppet.rigType': meta.rig!.rig_type,
      'metadata.puppet.rigSpec': meta.rig!.spec,
      'metadata.puppet.rigTaskId': meta.rig!.task_id,
      'metadata.puppet.provider': 'tripo',
      'metadata.puppet.riggedFrom': meta.glb_url ?? null,
      'metadata.puppet.generatedAt': now,
      updatedAt: now,
    });
    console.log(`  ✔ ${meta.name} → rigged (${doc.id})`);
  }
  if (orphans.length)
    console.log(`\n${orphans.length} rigged models had no wiki entity (skipped).`);
}

main().catch((err) => {
  console.error('FAILED:', err?.message ?? err);
  process.exit(1);
});
