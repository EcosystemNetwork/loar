/**
 * Which local Greenwood files are already in LOAR's storage? Read-only.
 *
 * Storage keys are the file's sha256, so a file counts as stored only when an object with its exact
 * hash exists and Google's own MD5 of that object equals the local one.
 *
 *   npx tsx scripts/greenwood-models/verify-storage.ts <dir> [--json=out.json]
 */
import dotenv from 'dotenv';
import path from 'path';
import os from 'os';
import { createHash } from 'crypto';
import { readdirSync, readFileSync, writeFileSync } from 'fs';
dotenv.config({ path: process.env.LOAR_ENV ?? path.resolve(process.cwd(), '.env') });
delete process.env.FIRESTORE_EMULATOR_HOST;
delete process.env.FIREBASE_STORAGE_EMULATOR_HOST;
delete process.env.FIREBASE_SERVICE_ACCOUNT;
process.env.FIREBASE_SERVICE_ACCOUNT_PATH =
  process.env.LIVE_SERVICE_ACCOUNT_PATH ?? path.join(os.homedir(), '.config/loar/loar-db-sa.json');
import { getStorage } from 'firebase-admin/storage';
import { initFirebaseAdmin } from '../lib/firebase-admin';

async function main() {
  const root = path.resolve(process.argv[2]);
  const { projectId } = initFirebaseAdmin();
  const bucket = getStorage().bucket(process.env.LIVE_BUCKET ?? `${projectId}.firebasestorage.app`);
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => path.join(f.parentPath, f.name))
    .sort();
  const out: { file: string; bytes: number; key: string; stored: boolean }[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (next < files.length) {
        const f = files[next++];
        const buf = readFileSync(f);
        const h = createHash('sha256').update(buf).digest('hex');
        const key = `objects/${h.slice(0, 2)}/${h}${path.extname(f)}`;
        let stored = false;
        try {
          const [m] = await bucket.file(key).getMetadata();
          stored = m.md5Hash === createHash('md5').update(buf).digest('base64');
        } catch (e) {
          if ((e as { code?: number }).code !== 404) throw e;
        }
        out.push({ file: path.relative(root, f), bytes: buf.length, key, stored });
      }
    })
  );
  const json = process.argv.find((a) => a.startsWith('--json='))?.slice(7);
  if (json) writeFileSync(json, JSON.stringify(out, null, 1));
  const groups = new Map<string, [number, number, number, number]>();
  for (const o of out) {
    const k = `${o.file.split('/')[0]} ${path.basename(o.file).replace(/gw-(char-)?\d+-[a-z-]+/, '<id>')}`;
    const g = groups.get(k) ?? [0, 0, 0, 0];
    g[o.stored ? 0 : 1]++;
    g[o.stored ? 2 : 3] += o.bytes;
    groups.set(k, g);
  }
  console.log(
    `bucket ${bucket.name}: ${out.filter((o) => o.stored).length}/${out.length} files stored`
  );
  for (const [k, g] of [...groups].sort((a, b) => b[1][3] - a[1][3]))
    console.log(
      `${k}: stored ${g[0]} (${(g[2] / 1e6).toFixed(1)} MB), missing ${g[1]} (${(g[3] / 1e6).toFixed(1)} MB)`
    );
}
main().catch((e) => {
  console.error('FAILED', e?.message ?? e);
  process.exit(1);
});
