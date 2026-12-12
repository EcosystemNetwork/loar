/**
 * Greenwood Outlaws roster: the 10 hand-picked canon SAMPLES (#001-#010) plus
 * seeded random outlaws up to ROSTER_SIZE. Traits come from BIBLE §5.4 with
 * rare and legendary values kept rare. Same seed, same roster, so a batch can
 * be resumed or rebuilt. Every trait combination is unique.
 */
import { SAMPLES, type Sample } from './greenwood-canon';

export const ROSTER_SIZE = 100;
const ROSTER_SEED = 1194; // the year the legend's king came home

type BodyType = Sample['bodyType'];
type Sex = Sample['sex'];

const BUILDS: Record<BodyType, Record<Sex, string[]>> = {
  Archer: {
    female: [
      'young woman, lean athletic archer build, average height',
      'woman, lean athletic archer build, average height, strong shoulders',
    ],
    male: [
      'young man, lean athletic archer build, average height',
      'man, lean athletic archer build, average height, wiry forearms',
    ],
  },
  Brawler: {
    female: [
      'strong woman, broad heavy muscular brawler build, tall, powerful shoulders',
      'big woman, broad heavy muscular brawler build, tall, thick arms',
    ],
    male: [
      'big man, broad heavy muscular brawler build, tall, thick arms and neck',
      'huge man, broad heavy muscular brawler build, tall, barrel chest',
    ],
  },
  Rogue: {
    female: [
      'young woman, slight wiry rogue build, short',
      'woman, slight wiry rogue build, short, quick and nimble',
    ],
    male: [
      'young man, slight wiry rogue build, short',
      'man, slight wiry rogue build, short, sharp-featured',
    ],
  },
  Friar: {
    female: [
      'middle-aged woman, stout round friar build with a big belly and strong arms, short-average height',
      'older woman, stout round friar build with a big belly and strong arms, short-average height',
    ],
    male: [
      'middle-aged man, stout round friar build with a big belly and strong arms, short-average height',
      'older man, stout round friar build with a big belly and strong arms, short-average height',
    ],
  },
  Ranger: {
    female: [
      'woman, tall long-limbed rangy ranger build',
      'young woman, tall long-limbed rangy ranger build, weathered',
    ],
    male: [
      'man, tall long-limbed rangy ranger build',
      'older man, tall long-limbed rangy ranger build, weathered',
    ],
  },
};

const SKIN = [
  'pale',
  'fair',
  'fair, ruddy',
  'light olive',
  'tan',
  'medium brown',
  'warm brown',
  'deep brown',
];
const HAIR_STYLE = ['cropped', 'shaved', 'short curls', 'tied-back tail', 'braided crown', 'bald'];
const HAIR_COLOUR = [
  'black',
  'jet black',
  'dark brown',
  'chestnut',
  'auburn',
  'red',
  'sandy',
  'dark blond',
  'grey',
  'white',
];
const FACIAL = ['none', 'stubble', 'short beard', 'moustache'];
// [value, weight]
const EYES: [string, number][] = [
  ['brown', 30],
  ['hazel', 20],
  ['green', 15],
  ['blue', 15],
  ['grey', 12],
  ['amber', 6],
  ['odd-eyed, one blue one brown (rare)', 2],
];
const MARKS: [string, number][] = [
  ['none', 45],
  ['freckles', 20],
  ['scar across the eyebrow', 8],
  ['scar on the cheek', 7],
  ['woad tattoo on the upper arm', 12],
  ['Tithe brand on the shoulder (rare)', 3],
];
const DYE: [string, number][] = [
  ['undyed', 50],
  ['faded green', 18],
  ['madder red', 14],
  ['woad blue', 12],
  ['black (rare)', 4],
  ['gold-trim (legendary)', 1],
];

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRoster(): Sample[] {
  const rnd = mulberry32(ROSTER_SEED);
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const weighted = (xs: [string, number][]) => {
    let r = rnd() * xs.reduce((a, [, w]) => a + w, 0);
    for (const [v, w] of xs) if ((r -= w) < 0) return v;
    return xs[0][0];
  };
  const bodies: BodyType[] = ['Archer', 'Brawler', 'Rogue', 'Friar', 'Ranger'];
  const key = (s: Sample) => JSON.stringify([s.bodyType, s.sex, s.traits]);
  const seen = new Set(SAMPLES.map(key));
  const out: Sample[] = [...SAMPLES];

  while (out.length < ROSTER_SIZE) {
    const n = out.length + 1;
    // Cycle body types so all five stay evenly represented; sex is random.
    const bodyType = bodies[(n - 1) % bodies.length];
    const sex: Sex = rnd() < 0.5 ? 'female' : 'male';
    const style = pick(HAIR_STYLE);
    const hair = style === 'bald' || style === 'shaved' ? style : `${style}, ${pick(HAIR_COLOUR)}`;
    const s: Sample = {
      name: `Outlaw #${String(n).padStart(3, '0')} (${bodyType}, ${sex[0]})`,
      bodyType,
      sex,
      build: pick(BUILDS[bodyType][sex]),
      traits: {
        skin: pick(SKIN),
        hair,
        facialHair: sex === 'male' ? pick(FACIAL) : 'none',
        eyes: weighted(EYES),
        marks: weighted(MARKS),
        dye: weighted(DYE),
      },
    };
    if (seen.has(key(s))) continue;
    seen.add(key(s));
    out.push(s);
  }
  return out;
}

/**
 * Hand edits after the seeded roll (keep the roll itself untouched so #001-#100
 * never shift):
 *  - #036 came out of Tripo with gold skin; kept as a one-of-a-kind trait.
 *  - #101 is #036's light-olive regeneration, kept as its own outlaw.
 */
function withExtras(roster: Sample[]): Sample[] {
  const out = roster.map((s) => ({ ...s, traits: { ...s.traits } }));
  const i036 = out.findIndex((s) => s.name.startsWith('Outlaw #036 '));
  const original036 = out[i036];
  out[i036] = { ...original036, traits: { ...original036.traits, skin: 'gold (one of a kind)' } };
  out.push({
    ...original036,
    name: original036.name.replace('#036', '#101'),
    traits: { ...original036.traits },
  });
  return out;
}

export const ROSTER: Sample[] = withExtras(buildRoster());
