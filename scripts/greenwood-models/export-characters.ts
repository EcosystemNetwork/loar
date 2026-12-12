/**
 * Write scripts/greenwood-models/characters.json from the roster (canon SAMPLES + seeded random outlaws) so
 * generate.py can build the 10 Greenwood base-body characters with Tripo.
 *   pnpm tsx scripts/greenwood-models/export-characters.ts
 */
import { writeFileSync } from 'fs';
import path from 'path';
import { sampleSeed } from '../lib/greenwood-canon';
import { ROSTER } from '../lib/greenwood-roster';

// Tripo caps negative_prompt at 255 chars.
const NEG =
  'turnaround, two views, multiple characters, gold skin, tunic, dress, robe, skirt, rope belt, sash, crop top, bare midriff, armor, weapon, cloak, hood, shoes, boots, jewelry, bag, props, nudity, background';

const items = ROSTER.map((s) => {
  const seed = sampleSeed(s);
  const num = s.name.match(/#(\d+)/)?.[1] ?? '000';
  return {
    id: `gw-char-${num}-${s.bodyType.toLowerCase()}-${s.sex[0]}`,
    name: s.name,
    category: 'character',
    slot: 'base_body',
    faction: 'outlaw',
    rarity: 'genesis',
    // 3D phrasing: the canon prompt targets 2D concept art.
    prompt: seed.imagePrompt
      .replace('plain light grey studio background, even lighting', 'single character, game-ready')
      // Batch 1 drifted to tunics, rope belts and crop tops: spell out two separate garments.
      .replace(
        'wearing ONLY',
        'clothing is exactly two separate garments, short shorts-like braies and a sleeveless tank undershirt tucked into them, no tunic, no belt; wearing ONLY'
      )
      // "turnaround" made Tripo fuse a front and back view into one mesh (#050).
      .replace('character turnaround reference quality', 'one single figure, natural skin tones')
      .slice(0, 1024),
    negative_prompt: NEG,
  };
});
const out = path.join(__dirname, 'characters.json');
writeFileSync(out, JSON.stringify({ count: items.length, items }, null, 2));
console.log(`wrote ${items.length} characters -> ${out}`);
for (const i of items) console.log(`  ${i.id} (${i.prompt.length} chars)`);
if (NEG.length > 255) throw new Error(`negative prompt is ${NEG.length} chars (max 255)`);
