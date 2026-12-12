/**
 * Greenwood Outlaws canon — world entities + genesis NFT samples.
 * Shared by scripts/create-greenwood-offchain.ts (Firestore seed) and
 * scripts/seed-greenwood-wiki.ts (art + Tripo via the API).
 * Art direction: docs/universes/greenwood/BIBLE.md.
 */

export type Kind = 'person' | 'place' | 'faction' | 'organization' | 'lore';

export interface Seed {
  name: string;
  kind: Kind;
  description: string;
  imagePrompt: string;
  metadata?: Record<string, unknown>;
}

export const STYLE =
  'Stylized hand-painted medieval fantasy game art, warm greens and golds, soft natural light, clean readable shapes, no text, no watermark.';

// ── World: places, factions, named characters ─────────────────────────
export const WORLD: Seed[] = [
  {
    name: 'The Greenwood',
    kind: 'place',
    description:
      "An ancient forest at the heart of Aldmere, older than the kingdom. The Sheriff's men fear its paths; the stripped and the outlawed call it home. The game's hub region.",
    imagePrompt: `Vast ancient oak forest, golden light shafts through the canopy, mossy paths, hidden rope bridges between giant trees, drifting pollen. ${STYLE}`,
  },
  {
    name: 'The Hollow Oak',
    kind: 'place',
    description:
      'A colossal hollow oak deep in the Greenwood, the outlaw camp. Lantern-lit platforms, a cookfire, and the stash where every piece of gear taken back from the Sheriff is kept.',
    imagePrompt: `A colossal hollow oak tree turned into an outlaw camp, lanterns, wooden platforms and ladders, cookfire smoke, racks of bows and stolen armour, dusk. ${STYLE}`,
  },
  {
    name: 'Thornbury Keep',
    kind: 'place',
    description:
      "The Sheriff's stone castle and counting-house, where the Stripping Tithe is stored: chests of coin, heaps of seized boots, cloaks and tools. The final raid.",
    imagePrompt: `Imposing grey stone castle on a hill, crimson banners, iron portcullis, a counting-house tower, tax carts lined up at the gate, overcast sky. ${STYLE}`,
  },
  {
    name: 'Kingsroad',
    kind: 'place',
    description:
      'The dirt road that cuts through the Greenwood, carrying tax convoys from the villages to Thornbury Keep. Ambush country.',
    imagePrompt: `Dirt road winding through dense forest, a red-bannered tax wagon with armoured guards, archers hidden in the leaves above. ${STYLE}`,
  },
  {
    name: 'Millbrook',
    kind: 'place',
    description:
      'A poor village of thatched cottages and a watermill, bled dry by the Tithe. The outlaws protect it; quest hub and market.',
    imagePrompt: `Small medieval village, thatched cottages, a creaking watermill, muddy lanes, villagers in patched clothes, gentle morning light. ${STYLE}`,
  },
  {
    name: 'The Weir',
    kind: 'place',
    description:
      'A narrow log bridge over a river weir. Only one can cross at a time, which makes it the place where outlaws settle disputes with quarterstaffs.',
    imagePrompt: `Narrow log bridge across a foaming river weir in a forest clearing, mossy stones, morning mist. ${STYLE}`,
  },
  {
    name: 'The Greenwood Outlaws',
    kind: 'faction',
    description:
      'Everyone the Sheriff stripped and drove out. They rob the tax convoys and give the coin back to the villages. Every member arrived with nothing but their linen; everything they wear was taken back. The NFT holders.',
    imagePrompt: `A crest: a green oak leaf crossed by an arrow on a brown linen banner. ${STYLE}`,
  },
  {
    name: "The Sheriff's Tithe-Men",
    kind: 'faction',
    description:
      'Tax collectors and soldiers in crimson tabards and iron caps who enforce the Stripping Tithe. They carry ledgers, chains and halberds. The main enemy faction.',
    imagePrompt: `A squad of medieval soldiers in crimson tabards and iron kettle helmets with halberds, a clerk holding a ledger. ${STYLE}`,
  },
  {
    name: 'Abbey of St. Wendel',
    kind: 'organization',
    description:
      'A wealthy monastery that blesses the Tithe and quietly takes a share. Its cellars hold more gold than the villages have seen in a generation. A raid target.',
    imagePrompt: `Rich stone abbey with stained glass, plump monks counting gold coins by candlelight in a cellar. ${STYLE}`,
  },
  {
    name: 'Wren Ashby',
    kind: 'person',
    description:
      'Captain of the Greenwood Outlaws and the finest archer in Aldmere. The first person ever stripped under the Tithe, for speaking back to the Sheriff in Millbrook square. Quick-witted, reckless, fiercely loyal.',
    imagePrompt: `Young woman outlaw captain, lean archer build, cropped auburn hair, freckles, green hooded cloak and leather jerkin, longbow, confident half-smile, forest background. ${STYLE}`,
  },
  {
    name: 'Big Tobin',
    kind: 'person',
    description:
      "A giant of a man with a quarterstaff and a soft heart. Lost his smithy to the Tithe. Wren's right hand; nobody crosses the Weir while he holds it.",
    imagePrompt: `Huge broad-shouldered bearded man, gentle eyes, holding a long quarterstaff, patched brown tunic, standing on a log bridge. ${STYLE}`,
  },
  {
    name: 'Brother Aldo',
    kind: 'person',
    description:
      "A stout runaway friar who walked out of the Abbey of St. Wendel with its secret ledgers. The camp's cook, medic and worst-kept secret.",
    imagePrompt: `Stout jolly friar with tonsure, brown habit, rope belt, ladle in one hand and a ledger book under his arm, cookfire. ${STYLE}`,
  },
  {
    name: 'Mira Fenn',
    kind: 'person',
    description:
      "A small, wiry tracker and lockpick who grew up poaching the king's deer. Can open any strongbox on a tax wagon before the guards turn around.",
    imagePrompt: `Small wiry young woman, dark braided hair, sharp eyes, dark green hood, lockpicks between her fingers, crouching on a branch. ${STYLE}`,
  },
  {
    name: 'Sheriff Morcant Vell',
    kind: 'person',
    description:
      "Ruler of Aldmere in the king's absence and inventor of the Stripping Tithe. Thin, precise and smiling. Keeps a ledger of every debt, and every outlaw's name.",
    imagePrompt: `Thin sharp-featured man in a black and crimson doublet with a gold chain of office, holding a quill over a ledger, cold smile, castle hall. ${STYLE}`,
  },
  {
    name: 'Sir Garrick Thorne',
    kind: 'person',
    description:
      "The Sheriff's champion: a towering knight in blackened plate who hunts outlaws for sport and keeps their stolen bows as trophies.",
    imagePrompt: `Towering knight in blackened plate armour with a thorned helm crest, longsword, crimson cape, menacing stance. ${STYLE}`,
  },
];

// ── Samples: the NFT base look ────────────────────────────────────────
export const SMALLCLOTHES =
  'wearing ONLY plain undyed off-white linen smallclothes: fitted mid-thigh linen braies with a drawstring waist and a fitted sleeveless linen undershirt tucked in. Barefoot. No belt, no jewellery, no hood, no cloak, no weapon, no bag, no accessories';
export const POSE =
  'Full body from head to bare feet, standing in a neutral A-pose with arms held about 45 degrees away from the body, feet shoulder-width apart, facing the camera, neutral expression, plain light grey studio background, even lighting';
export const SAMPLE_STYLE =
  'Stylized 3D game character, hand-painted textures, clean readable silhouette, character turnaround reference quality, no text, no watermark';

export interface Sample {
  name: string;
  bodyType: 'Archer' | 'Brawler' | 'Rogue' | 'Friar' | 'Ranger';
  sex: 'male' | 'female';
  build: string;
  traits: {
    skin: string;
    hair: string;
    facialHair: string;
    eyes: string;
    marks: string;
    dye: string;
  };
}

export const SAMPLES: Sample[] = [
  {
    name: 'Outlaw #001 (Archer, f)',
    bodyType: 'Archer',
    sex: 'female',
    build: 'young woman, lean athletic archer build, average height',
    traits: {
      skin: 'light olive',
      hair: 'tied-back tail, chestnut',
      facialHair: 'none',
      eyes: 'green',
      marks: 'freckles',
      dye: 'undyed',
    },
  },
  {
    name: 'Outlaw #002 (Archer, m)',
    bodyType: 'Archer',
    sex: 'male',
    build: 'young man, lean athletic archer build, average height',
    traits: {
      skin: 'deep brown',
      hair: 'short curls, black',
      facialHair: 'stubble',
      eyes: 'brown',
      marks: 'none',
      dye: 'undyed',
    },
  },
  {
    name: 'Outlaw #003 (Brawler, m)',
    bodyType: 'Brawler',
    sex: 'male',
    build: 'big man, broad heavy muscular brawler build, tall, thick arms and neck',
    traits: {
      skin: 'fair, ruddy',
      hair: 'shaved',
      facialHair: 'short beard, red',
      eyes: 'blue',
      marks: 'scar across the eyebrow',
      dye: 'madder red',
    },
  },
  {
    name: 'Outlaw #004 (Brawler, f)',
    bodyType: 'Brawler',
    sex: 'female',
    build: 'strong woman, broad heavy muscular brawler build, tall, powerful shoulders',
    traits: {
      skin: 'medium brown',
      hair: 'braided crown, dark brown',
      facialHair: 'none',
      eyes: 'hazel',
      marks: 'woad tattoo on the upper arm',
      dye: 'undyed',
    },
  },
  {
    name: 'Outlaw #005 (Rogue, f)',
    bodyType: 'Rogue',
    sex: 'female',
    build: 'young woman, slight wiry rogue build, short',
    traits: {
      skin: 'pale',
      hair: 'cropped, jet black',
      facialHair: 'none',
      eyes: 'grey',
      marks: 'Tithe brand on the shoulder (rare)',
      dye: 'black (rare)',
    },
  },
  {
    name: 'Outlaw #006 (Rogue, m)',
    bodyType: 'Rogue',
    sex: 'male',
    build: 'young man, slight wiry rogue build, short',
    traits: {
      skin: 'tan',
      hair: 'tied-back tail, dark blond',
      facialHair: 'moustache',
      eyes: 'odd-eyed, one blue one brown (rare)',
      marks: 'none',
      dye: 'faded green',
    },
  },
  {
    name: 'Outlaw #007 (Friar, m)',
    bodyType: 'Friar',
    sex: 'male',
    build:
      'middle-aged man, stout round friar build with a big belly and strong arms, short-average height',
    traits: {
      skin: 'warm brown',
      hair: 'bald',
      facialHair: 'short beard, grey',
      eyes: 'brown',
      marks: 'none',
      dye: 'woad blue',
    },
  },
  {
    name: 'Outlaw #008 (Ranger, f)',
    bodyType: 'Ranger',
    sex: 'female',
    build: 'woman, tall long-limbed rangy ranger build',
    traits: {
      skin: 'deep brown',
      hair: 'braided crown, black',
      facialHair: 'none',
      eyes: 'amber',
      marks: 'freckles',
      dye: 'gold-trim (legendary)',
    },
  },
  {
    name: 'Outlaw #009 (Friar, f)',
    bodyType: 'Friar',
    sex: 'female',
    build:
      'middle-aged woman, stout round friar build with a big belly and strong arms, short-average height',
    traits: {
      skin: 'warm brown',
      hair: 'tied-back tail, chestnut',
      facialHair: 'none',
      eyes: 'hazel',
      marks: 'none',
      dye: 'faded green',
    },
  },
  {
    name: 'Outlaw #010 (Ranger, m)',
    bodyType: 'Ranger',
    sex: 'male',
    build: 'man, tall long-limbed rangy ranger build',
    traits: {
      skin: 'fair, ruddy',
      hair: 'braided crown, sandy',
      facialHair: 'none',
      eyes: 'green',
      marks: 'none',
      dye: 'madder red',
    },
  },
];

export function sampleSeed(s: Sample): Seed {
  const t = s.traits;
  const looks = [
    `${t.skin} skin`,
    `hair: ${t.hair} (kept close to the head)`,
    t.facialHair !== 'none' ? `facial hair: ${t.facialHair}` : null,
    `${t.eyes} eyes`,
    t.marks !== 'none' ? t.marks : null,
  ]
    .filter(Boolean)
    .join(', ');
  const dye = t.dye.replace(/ \(.*\)$/, '');
  const clothes =
    dye === 'undyed' ? SMALLCLOTHES : SMALLCLOTHES.replace('undyed off-white', `${dye}-dyed`);
  return {
    name: s.name,
    kind: 'person',
    description: `Greenwood Outlaws genesis sample, ${s.bodyType} body type (${s.sex}). Stripped by the Tithe and arrived in the Greenwood with nothing but their linen; no equipment yet. Traits: ${looks}; smallclothes dye: ${t.dye}.`,
    imagePrompt: `Medieval outlaw, ${s.build}, ${looks}, ${clothes}. ${POSE}. ${SAMPLE_STYLE}.`,
    metadata: {
      collection: 'Greenwood Outlaws Genesis',
      sample: true,
      bodyType: s.bodyType,
      sex: s.sex,
      role: `${s.bodyType} (base body)`,
      traits: t,
      equipment: [],
    },
  };
}

/** Every entity in seeding order: world first, then the samples. */
export const ALL_SEEDS: Seed[] = [...WORLD, ...SAMPLES.map(sampleSeed)];
