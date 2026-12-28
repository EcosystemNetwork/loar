/**
 * Packs the Unreal plugin of the NPC kit into the one file developers download.
 * Run after changing anything in apps/web/public/npc-kit/unreal:
 *
 *   node scripts/zip-unreal-npc-kit.mjs
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../apps/web/', import.meta.url));
const { zipSync } = createRequire(join(web, 'package.json'))('fflate');
const root = join(web, 'public/npc-kit/unreal');
const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => join(f.parentPath, f.name))
  .sort();
const tree = Object.fromEntries(
  files.map((f) => [relative(root, f).replaceAll('\\', '/'), new Uint8Array(readFileSync(f))])
);
const target = join(web, 'public/npc-kit/LoarNpc-unreal.zip');
// A fixed date, so the same files always make the same zip.
writeFileSync(target, zipSync(tree, { level: 9, mtime: new Date(2026, 0, 1) }));
console.log(`wrote ${target} (${files.length} files)`);
