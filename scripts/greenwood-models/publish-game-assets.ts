/**
 * Greenwood Outlaws: store the game-ready assets in LOAR (Firebase Storage + the wiki entities).
 *
 * --game (default): every asset in assets/greenwood/game/manifest.json (from gameprep_all.py).
 *   Uploads each LOD (portable + web GLB), the FBX, its textures and the icon, and sets
 *   metadata.game on the entity with the same metadata.greenwood.id. Then uploads the manifest
 *   with every file URL filled in and points the universe's gameAssets.manifestUrl at it.
 * --dressed: every character in assets/greenwood/game/dressed/manifest.json (gameprep_dressed_all.py).
 *   Uploads the LODs, FBX, textures, review sheet and the full-detail dress.py source, sets
 *   metadata.dressed on the character entity, and points gameAssets.dressedManifestUrl at a manifest
 *   with storage URLs. glbUrl / webGlbUrl are LOD0.
 *
 * Re-runnable: an asset whose sourceHash already matches the entity is skipped, and
 * <asset dir>/urls.json remembers uploads so an interrupted run resumes without re-uploading.
 *
 *   pnpm tsx scripts/greenwood-models/publish-game-assets.ts                   # dry run, emulator
 *   pnpm tsx scripts/greenwood-models/publish-game-assets.ts --live            # dry run, production
 *   pnpm tsx scripts/greenwood-models/publish-game-assets.ts --live --commit
 *   ... --dressed --live --commit        ... --only=gw-018-dagger,...        ... --replace
 */
import dotenv from 'dotenv';
import path from 'path';
import os from 'os';
import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs';
dotenv.config({ path: process.env.LOAR_ENV ?? path.resolve(process.cwd(), '.env') });

const args = process.argv.slice(2);
const LIVE = args.includes('--live');
const COMMIT = args.includes('--commit');
const DRESSED = args.includes('--dressed');
const REPLACE = args.includes('--replace');
const ONLY = new Set(
  (args.find((a) => a.startsWith('--only='))?.slice('--only='.length) ?? '')
    .split(',')
    .filter(Boolean)
);
if (LIVE) {
  // Same switch as publish-to-wiki.ts: .env targets the emulator.
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH =
    process.env.LIVE_SERVICE_ACCOUNT_PATH ??
    path.join(os.homedir(), '.config/loar/loar-db-sa.json');
}

import { hashText } from '../../apps/server/src/lib/account-id';
import { initFirebaseAdmin } from '../lib/firebase-admin';

const UNIVERSE_ID = ('0x' + hashText('loar:offchain:greenwood-outlaws').slice(-40)).toLowerCase();
// LOAR_ROOT: same override as gameprep_all.py, so assets can live in a temp dir.
const GW = path.resolve(process.env.LOAR_ROOT ?? process.cwd(), 'assets/greenwood');
const GAME = path.join(GW, 'game');
const DRESS = path.join(GW, 'dress-full');

type Storage = {
  upload(buf: Buffer, name: string): Promise<string>;
  getPublicUrl(key: string): string;
};
type Doc = FirebaseFirestore.QueryDocumentSnapshot;

interface Lod {
  lod: number;
  tris: number;
  tex: number;
  glb_bytes: number;
  web_bytes: number;
}
interface Entry {
  id: string;
  kind: 'character' | 'item';
  slot: string;
  size_m: number[];
  pivot: string;
  files: { fbx: string; glb: string[]; web: string[]; icon: string };
  lods: Lod[];
  [k: string]: unknown;
}

const sha = (...files: string[]) => {
  const h = createHash('sha256');
  for (const f of files) h.update(existsSync(f) ? readFileSync(f) : Buffer.alloc(0));
  return h.digest('hex').slice(0, 16);
};

/** Upload every file once; urls.json in the asset dir caches name -> URL for resumed runs. */
async function uploader(dir: string, storage: Storage, hash: string) {
  const cachePath = path.join(dir, 'urls.json');
  const cached = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
  const cache: Record<string, string> = cached.hash === hash ? cached.urls : {};
  let bytes = 0;
  const put = async (abs: string, name: string) => {
    const rel = path.relative(dir, abs);
    if (!cache[rel]) {
      const buf = readFileSync(abs);
      bytes += buf.length;
      cache[rel] = storage.getPublicUrl(await storage.upload(buf, name));
      writeFileSync(cachePath, JSON.stringify({ hash, urls: cache }, null, 1));
    }
    return cache[rel];
  };
  return { put, bytes: () => bytes };
}

async function publishGame(
  storage: Storage,
  byId: Map<string, Doc>,
  db: FirebaseFirestore.Firestore
) {
  const manifest = JSON.parse(readFileSync(path.join(GAME, 'manifest.json'), 'utf8'));
  const assets: Entry[] = manifest.assets.filter((a: Entry) => !ONLY.size || ONLY.has(a.id));
  const plan = assets.map((a) => {
    const dir = path.join(GAME, path.dirname(a.files.fbx));
    const hash = sha(
      path.join(dir, 'stats.json'),
      path.join(dir, 'spec.json'),
      path.join(dir, `${a.id}.fbx`)
    );
    const doc = byId.get(a.id);
    const done = doc?.data().metadata?.game?.sourceHash === hash && !REPLACE;
    return { a, dir, hash, doc, done };
  });
  const todo = plan.filter((p) => p.doc && !p.done);
  const orphans = plan.filter((p) => !p.doc);
  const mb = (n: number) => (n / 1e6).toFixed(0);
  const size = todo.reduce(
    (s, p) =>
      s +
      readdirSync(p.dir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && !/\.(log|json)$/.test(f.name))
        .reduce((t, f) => t + readFileSync(path.join(f.parentPath, f.name)).length, 0),
    0
  );
  console.log(
    `Game assets: ${plan.length} in manifest, ${plan.filter((p) => p.done).length} already stored, ` +
      `${todo.length} to publish (~${mb(size)} MB), ${orphans.length} with no wiki entity`
  );
  for (const p of orphans)
    console.log(`  ! ${p.a.id}: no entity with metadata.greenwood.id (skipped)`);
  if (!COMMIT) return console.log('\nDry run: re-run with --commit to upload and update entities.');

  let total = 0;
  for (const [i, { a, dir, hash, doc }] of todo.entries()) {
    const up = await uploader(dir, storage, hash);
    const lods = [];
    for (const [k, l] of a.lods.entries())
      lods.push({
        lod: l.lod,
        tris: l.tris,
        texturePx: l.tex,
        glbUrl: await up.put(path.join(GAME, a.files.glb[k]), path.basename(a.files.glb[k])),
        webGlbUrl: await up.put(path.join(GAME, a.files.web[k]), path.basename(a.files.web[k])),
        glbBytes: l.glb_bytes,
        webBytes: l.web_bytes,
      });
    const textures: Record<string, string> = {};
    for (const f of readdirSync(path.join(dir, 'textures')).sort())
      textures[f.replace(`${a.id}_`, '').replace(/\.\w+$/, '')] = await up.put(
        path.join(dir, 'textures', f),
        f
      );
    const game = {
      version: manifest.version,
      sourceHash: hash,
      units: manifest.units,
      axes: manifest.axes,
      pivot: a.pivot,
      sizeM: a.size_m,
      lods,
      fbxUrl: await up.put(path.join(GAME, a.files.fbx), path.basename(a.files.fbx)),
      textures,
      iconUrl: await up.put(path.join(GAME, a.files.icon), `${a.id}-icon.png`),
      ...(a.kind === 'character'
        ? { skeleton: a.skeleton, heightM: a.height_m, archetype: a.archetype, sex: a.sex }
        : {
            slot: a.slot,
            collision: a.collision,
            inventory: a.inventory ?? null,
            attachBone: a.attach_bone ?? null,
            grip: a.grip ?? null,
          }),
      generatedAt: new Date(),
    };
    await doc!.ref.update({ 'metadata.game': game, updatedAt: new Date() });
    total += up.bytes();
    console.log(
      `  ✔ [${i + 1}/${todo.length}] ${a.id} → ${doc!.id} (${mb(up.bytes())} MB uploaded)`
    );
  }

  // The manifest with storage URLs in place of local paths: one file a game can start from.
  const fresh = await db.collection('entities').where('universeAddress', '==', UNIVERSE_ID).get();
  const games = new Map(
    fresh.docs.map((d) => [d.data().metadata?.greenwood?.id, d.data().metadata?.game])
  );
  const out = {
    ...manifest,
    universeAddress: UNIVERSE_ID,
    assets: manifest.assets.map((a: Entry) => {
      const g = games.get(a.id);
      return g
        ? {
            ...a,
            files: {
              fbx: g.fbxUrl,
              glb: g.lods.map((l: { glbUrl: string }) => l.glbUrl),
              web: g.lods.map((l: { webGlbUrl: string }) => l.webGlbUrl),
              icon: g.iconUrl,
              textures: g.textures,
            },
          }
        : { ...a, files: null };
    }),
  };
  writeFileSync(path.join(GAME, 'manifest.urls.json'), JSON.stringify(out, null, 1));
  const manifestUrl = storage.getPublicUrl(
    await storage.upload(Buffer.from(JSON.stringify(out, null, 1)), 'greenwood-game-manifest.json')
  );
  const stored = out.assets.filter((a: { files: unknown }) => a.files).length;
  await db.collection('cinematicUniverses').doc(UNIVERSE_ID).update({
    'gameAssets.manifestUrl': manifestUrl,
    'gameAssets.count': stored,
    'gameAssets.version': manifest.version,
    'gameAssets.updatedAt': new Date(),
  });
  console.log(`\nUploaded ${mb(total)} MB. Manifest (${stored} assets): ${manifestUrl}`);
}

/** Clip names and lengths from a GLB's own JSON, so the entity lists what the file really holds. */
function clipsOf(file: string) {
  const b = readFileSync(file);
  const g = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'));
  return (g.animations ?? []).map((a: { name: string; samplers: { input: number }[] }) => ({
    name: a.name,
    seconds:
      Math.round(Math.max(...a.samplers.map((x) => g.accessors[x.input].max[0])) * 1000) / 1000,
  }));
}

async function publishDressed(
  storage: Storage,
  byId: Map<string, Doc>,
  db: FirebaseFirestore.Firestore
) {
  const base = path.join(GAME, 'dressed');
  const manifest = JSON.parse(readFileSync(path.join(base, 'manifest.json'), 'utf8'));
  type Dressed = {
    id: string;
    character: string;
    height_m: number;
    size_m: number[];
    extra_bones: string[];
    files: { fbx: string; glb: string[]; web: string[] };
    lods: Lod[];
  };
  const loadout = (id: string) =>
    JSON.parse(
      readFileSync(
        path.resolve(path.dirname(process.argv[1]), 'loadouts-full', `${id}.json`),
        'utf8'
      )
    );
  const plan = (manifest.assets as Dressed[])
    .filter((a) => !ONLY.size || ONLY.has(a.character))
    .map((a) => {
      const dir = path.join(base, a.character);
      const anims = path.join(dir, `${a.id}_anims.glb`); // animate.py: skeleton + clips, for every LOD
      const hash = sha(
        path.join(dir, 'stats.json'),
        ...a.files.glb.map((f) => path.join(base, f)),
        anims
      );
      const doc = byId.get(a.character);
      return {
        a,
        dir,
        anims,
        hash,
        doc,
        done: doc?.data().metadata?.dressed?.sourceHash === hash && !REPLACE,
      };
    });
  const todo = plan.filter((p) => p.doc && !p.done);
  console.log(
    `Dressed: ${plan.length} in manifest, ${plan.filter((p) => p.done).length} already stored, ${todo.length} to publish`
  );
  for (const p of plan.filter((p) => !p.doc))
    console.log(`  ! ${p.a.character}: no entity (skipped)`);
  if (!COMMIT) return console.log('\nDry run: re-run with --commit to upload and update entities.');

  for (const { a, dir, anims, hash, doc } of todo) {
    const id = a.character;
    const up = await uploader(dir, storage, hash);
    const src = path.join(DRESS, id);
    const lods = [];
    for (const [k, l] of a.lods.entries())
      lods.push({
        lod: l.lod,
        tris: l.tris,
        texturePx: l.tex,
        glbUrl: await up.put(path.join(base, a.files.glb[k]), path.basename(a.files.glb[k])),
        webGlbUrl: await up.put(path.join(base, a.files.web[k]), path.basename(a.files.web[k])),
        glbBytes: l.glb_bytes,
        webBytes: l.web_bytes,
      });
    const textures: Record<string, string> = {};
    for (const f of readdirSync(path.join(dir, 'textures')).sort())
      textures[f.replace(`${a.id}_`, '').replace(/\.\w+$/, '')] = await up.put(
        path.join(dir, 'textures', f),
        f
      );
    const sheet = path.join(src, 'sheet.jpg');
    const lo = loadout(id);
    await doc!.ref.update({
      'metadata.dressed': {
        sourceHash: hash,
        glbUrl: lods[0].glbUrl,
        webGlbUrl: lods[0].webGlbUrl,
        lods,
        fbxUrl: await up.put(path.join(base, a.files.fbx), path.basename(a.files.fbx)),
        textures,
        sourceGlbUrl: await up.put(path.join(src, 'dressed.glb'), `${id}-dressed.glb`),
        sheetUrl: existsSync(sheet) ? await up.put(sheet, `${id}-dressed-sheet.jpg`) : null,
        units: manifest.units,
        axes: manifest.axes,
        sizeM: a.size_m,
        heightM: a.height_m,
        skeleton: manifest.skeleton.id,
        extraBones: a.extra_bones,
        animations: existsSync(anims)
          ? { glbUrl: await up.put(anims, path.basename(anims)), clips: clipsOf(anims) }
          : null,
        items: lo.items,
        garments: Object.keys(lo.garments),
        generatedAt: new Date(),
      },
      updatedAt: new Date(),
    });
    console.log(`  ✔ ${id} → ${doc!.id} (${(up.bytes() / 1e6).toFixed(0)} MB uploaded)`);
  }

  const fresh = await db.collection('entities').where('universeAddress', '==', UNIVERSE_ID).get();
  const live = new Map(
    fresh.docs.map((d) => [d.data().metadata?.greenwood?.id, d.data().metadata?.dressed])
  );
  const out = {
    ...manifest,
    universeAddress: UNIVERSE_ID,
    assets: (manifest.assets as Dressed[]).map((a) => {
      const g = live.get(a.character);
      return {
        ...a,
        files: g?.lods
          ? {
              fbx: g.fbxUrl,
              glb: g.lods.map((l: { glbUrl: string }) => l.glbUrl),
              web: g.lods.map((l: { webGlbUrl: string }) => l.webGlbUrl),
              textures: g.textures,
              animations: g.animations?.glbUrl ?? null,
            }
          : null,
        clips: g?.animations?.clips ?? [],
      };
    }),
  };
  const url = storage.getPublicUrl(
    await storage.upload(
      Buffer.from(JSON.stringify(out, null, 1)),
      'greenwood-dressed-manifest.json'
    )
  );
  await db.collection('cinematicUniverses').doc(UNIVERSE_ID).update({
    'gameAssets.dressedManifestUrl': url,
    'gameAssets.updatedAt': new Date(),
  });
  console.log(`\nDressed manifest: ${url}`);
}

async function main() {
  const { db, projectId } = initFirebaseAdmin();
  const { firebaseStorageService: storage } =
    await import('../../apps/server/src/services/firebase-storage');
  const uni = await db.collection('cinematicUniverses').doc(UNIVERSE_ID).get();
  if (!uni.exists) throw new Error(`Greenwood universe ${UNIVERSE_ID} not found in this Firestore`);
  console.log(
    `Target:   ${LIVE ? `LIVE (${projectId})` : `EMULATOR ${process.env.FIRESTORE_EMULATOR_HOST}`}`
  );
  console.log(`Universe: ${UNIVERSE_ID} (${uni.data()?.name})`);
  const ents = await db.collection('entities').where('universeAddress', '==', UNIVERSE_ID).get();
  const byId = new Map(
    ents.docs
      .filter((d) => d.data().metadata?.greenwood?.id)
      .map((d) => [d.data().metadata.greenwood.id as string, d])
  );
  if (DRESSED) await publishDressed(storage, byId, db);
  else await publishGame(storage, byId, db);
}

main().catch((err) => {
  console.error('FAILED:', err?.message ?? err);
  process.exit(1);
});
