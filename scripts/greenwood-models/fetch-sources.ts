/**
 * Pull Greenwood source models out of LOAR into a working dir, so nothing has to be kept locally.
 * Read-only on LOAR. Recreates the layout gameprep_all.py, dress.py and publish-game-assets.ts read:
 *   <out>/assets/greenwood/characters/<id>/{rigged.glb,meta.json}
 *   <out>/assets/greenwood/models/<id>/{model.glb,meta.json}
 *
 *   npx tsx scripts/greenwood-models/fetch-sources.ts <out> [--only=id,id]
 *   LOAR_ROOT=<out> python3 scripts/greenwood-models/gameprep_all.py
 */
import path from 'path';
import os from 'os';
import { createHash } from 'crypto';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'fs';
delete process.env.FIRESTORE_EMULATOR_HOST;
delete process.env.FIREBASE_SERVICE_ACCOUNT;
process.env.FIREBASE_SERVICE_ACCOUNT_PATH =
  process.env.LIVE_SERVICE_ACCOUNT_PATH ?? path.join(os.homedir(), '.config/loar/loar-db-sa.json');
import { initFirebaseAdmin } from '../lib/firebase-admin';

const UNIVERSE_ID = '0xe9195753dbf2933d6fd2f71227f900af914428dd';
const REPO = path.resolve(__dirname, '../..');

async function main() {
  const root = path.resolve(process.argv[2]);
  const only = new Set(
    (process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? '').split(',').filter(Boolean)
  );
  const { db } = initFirebaseAdmin();
  const snap = await db.collection('entities').where('universeAddress', '==', UNIVERSE_ID).get();
  let n = 0,
    missing = 0;
  for (const d of snap.docs) {
    const m = d.data().metadata ?? {};
    const id: string | undefined = m.greenwood?.id;
    if (!id || (only.size && !only.has(id))) continue;
    const char = id.startsWith('gw-char-');
    const url: string | undefined = char ? m.puppet?.riggedModelUrl : m.model3d?.glbUrl;
    if (!url) {
      console.log(`  ! ${id}: no source model in LOAR`);
      missing++;
      continue;
    }
    const kind = char ? 'characters' : 'models';
    const dir = path.join(root, 'assets/greenwood', kind, id);
    mkdirSync(dir, { recursive: true });
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${id}: HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    const want = decodeURIComponent(url).match(/objects\/\w\w\/([0-9a-f]{64})/)?.[1];
    if (want && createHash('sha256').update(buf).digest('hex') !== want)
      throw new Error(`${id}: hash mismatch`);
    writeFileSync(path.join(dir, char ? 'rigged.glb' : 'model.glb'), buf);
    const meta = path.join(REPO, 'assets/greenwood', kind, id, 'meta.json'); // kept in git
    if (existsSync(meta)) copyFileSync(meta, path.join(dir, 'meta.json'));
    n++;
  }
  console.log(`${n} source models fetched into ${root}, ${missing} missing`);
}
main().catch((e) => {
  console.error('FAILED', e?.message ?? e);
  process.exit(1);
});
