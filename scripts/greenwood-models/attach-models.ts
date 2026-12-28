/**
 * Greenwood Outlaws: attach pipeline.py models to wiki entities that already exist (drawn first, no model yet).
 * Uses "loar_entity" from designs.json. Sets metadata.modelUrl, metadata.model3d and metadata.greenwood only: the
 * page keeps its picture, name and description. Stops if an entity is missing, renamed or has another model.
 * publish-to-wiki.ts would create a second page for these items. Run publish-game-assets.ts --only=... afterwards.
 *
 *   LOAR_ENV=... LOAR_ROOT=... npx tsx scripts/greenwood-models/attach-models.ts --live [--commit] [--only=gw-105-poachers-cap]
 */
import dotenv from 'dotenv';
import path from 'path';
import os from 'os';
import { existsSync, readFileSync, writeFileSync } from 'fs';
dotenv.config({ path: process.env.LOAR_ENV ?? path.resolve(process.cwd(), '.env') });

const args = process.argv.slice(2);
const LIVE = args.includes('--live');
const COMMIT = args.includes('--commit');
const ONLY = new Set(
  (args.find((a) => a.startsWith('--only='))?.slice(7) ?? '').split(',').filter(Boolean)
);
if (LIVE) {
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH =
    process.env.LIVE_SERVICE_ACCOUNT_PATH ??
    path.join(os.homedir(), '.config/loar/loar-db-sa.json');
}
import { hashText } from '../../apps/server/src/lib/account-id';
import { initFirebaseAdmin } from '../lib/firebase-admin';

const UNIVERSE_ID = ('0x' + hashText('loar:offchain:greenwood-outlaws').slice(-40)).toLowerCase();
const ROOT = path.resolve(process.env.LOAR_ROOT ?? process.cwd(), 'assets/greenwood');

async function main() {
  const { db, projectId } = initFirebaseAdmin();
  const { firebaseStorageService: storage } =
    await import('../../apps/server/src/services/firebase-storage');
  console.log(
    `Target: ${LIVE ? `LIVE (${projectId})` : `EMULATOR ${process.env.FIRESTORE_EMULATOR_HOST}`}`
  );
  const designs = JSON.parse(
    readFileSync(path.join(path.dirname(path.resolve(process.argv[1])), 'designs.json'), 'utf8')
  ).items.filter(
    (i: { id: string; loar_entity?: string }) => i.loar_entity && (!ONLY.size || ONLY.has(i.id))
  );
  const plan = [];
  for (const it of designs) {
    const ref = db.collection('entities').doc(it.loar_entity);
    const d = (await ref.get()).data();
    const dir = path.join(ROOT, 'models', it.id);
    const has = d?.metadata?.greenwood?.id;
    const problem = !d
      ? 'no such entity'
      : d.universeAddress !== UNIVERSE_ID
        ? 'other universe'
        : d.name !== it.name
          ? `named "${d.name}"`
          : has && has !== it.id
            ? `already ${has}`
            : !has && (d.metadata?.model3d?.glbUrl || d.metadata?.modelUrl)
              ? 'has another model'
              : !existsSync(path.join(dir, 'model.glb'))
                ? 'no model.glb'
                : null;
    const done = !problem && has === it.id && !!d?.metadata?.model3d?.glbUrl;
    console.log(
      `  ${problem ? '!' : done ? '=' : '+'} ${it.id} -> ${it.loar_entity} ${problem ?? it.name}`
    );
    plan.push({ it, ref, dir, problem, done });
  }
  if (plan.some((p) => p.problem))
    throw new Error('fix the lines marked ! first; nothing was changed');
  if (!COMMIT) return console.log('Dry run: add --commit.');
  for (const { it, ref, dir, done } of plan) {
    if (done) continue;
    const metaPath = path.join(dir, 'meta.json');
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    const glbUrl = storage.getPublicUrl(
      await storage.upload(readFileSync(path.join(dir, 'model.glb')), `${it.id}.glb`)
    );
    const icon = path.join(ROOT, 'game', 'items', it.id, 'icon.png');
    const thumbnailUrl = existsSync(icon)
      ? storage.getPublicUrl(await storage.upload(readFileSync(icon), `${it.id}-preview.png`))
      : null;
    writeFileSync(
      metaPath,
      JSON.stringify({ ...meta, glb_url: glbUrl, thumbnail_url: thumbnailUrl }, null, 2) + '\n'
    );
    const now = new Date();
    await ref.update({
      'metadata.modelUrl': glbUrl,
      'metadata.model3d': {
        glbUrl,
        thumbnailUrl,
        quality: 'hifi',
        provider: 'tripo',
        tripoTaskId: meta.task_id,
        generatedAt: now,
      },
      'metadata.greenwood': {
        id: it.id,
        category: it.category,
        slot: it.slot,
        faction: it.faction,
        rarity: it.rarity,
      },
      updatedAt: now,
    });
    console.log(`  done ${it.id}`);
  }
}
main().then(
  () => process.exit(0),
  (e) => {
    console.error('FAILED:', e?.message ?? e);
    process.exit(1);
  }
);
