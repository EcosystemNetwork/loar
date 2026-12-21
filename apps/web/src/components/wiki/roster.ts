/**
 * Roster logic for universes whose people are bookable creators (see
 * isTalentProfile): turns free-text metadata into something that can be
 * filtered, priced, compared and quoted. Pure, so it is all unit tested.
 */
import { isTalentProfile, parseRateCard, parseStyles, type RateLine } from './talentKit';
import type { WikiEntity } from './types';

export const LOOKS = [
  { id: 'real', label: 'Photoreal' },
  { id: 'cartoon', label: '2D cartoon' },
  { id: 'anime', label: 'Anime' },
  { id: '3d', label: '3D' },
] as const;
export type LookId = (typeof LOOKS)[number]['id'];

/**
 * Niche → category, first match wins. Order matters: "Personal finance &
 * money apps" must reach Money before anything matches "apps".
 */
const CATEGORY_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['Money & careers', /insurance|crypto|fintech|financ|money|hustle|real estate|career|job hunt/i],
  ['Gaming & fandom', /gaming|cosplay|anime|board game|tabletop|booktok|books|music/i],
  [
    'Health & wellness',
    /health|wellness|fertility|\bmobility|yoga|pilates|sleep|menopause|adaptive|disability|caregiving|asmr|meditation/i,
  ],
  [
    'Beauty & grooming',
    /beauty|makeup|skincare|hair|nail|fragrance|grooming|dental|oral care|tattoo/i,
  ],
  [
    'Family & learning',
    /parent|kids|toys|maternity|teen|school|student|college|teacher|language|education|senior tech/i,
  ],
  ['Travel', /travel|cruise|theme park|hotel|backpacking/i],
  ['Style', /fashion|streetwear|sneaker|watches|jewelry|eyewear|suiting|wedding|bridal/i],
  ['Food & drink', /baking|food|meal|coffee|espresso|wine|spirits|bbq|grilling|cooking|kitchen/i],
  [
    'Sport & outdoors',
    /golf|cycling|bike|beach|swim|outdoor famil|running|equestrian|surf|hiking|camping|skate|fishing|fitness|boxing|martial|snow/i,
  ],
  [
    'Home & pets',
    /home improvement|diy|gardening|houseplant|cleaning|eco|sustainable|\bcat\b|\bpets?\b|aquarium/i,
  ],
  ['Tech', /\bai\b|drone|\bpc\b|smart home|tech|cyber|vpn|phone|photo|camera|gadget/i],
  [
    'Work & community',
    /construction|workwear|truck|military|veteran|farm|ranch|lgbtq|faith|nurse|car & auto/i,
  ],
];
export const OTHER_CATEGORY = 'More';

export function categoryForNiche(niche: string): string {
  return CATEGORY_RULES.find(([, re]) => re.test(niche))?.[0] ?? OTHER_CATEGORY;
}

const PLATFORMS = [
  'TikTok',
  'Instagram',
  'YouTube',
  'Facebook',
  'Pinterest',
  'LinkedIn',
  'Twitch',
  'Reddit',
  'X',
] as const;

/** "Instagram Reels, YouTube (long-form reviews)" → ["Instagram", "YouTube"]. */
export function normalizePlatforms(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const words = new Set(
    value
      .replace(/\([^)]*\)/g, '')
      .toLowerCase()
      .split(/[^a-z]+/)
  );
  return PLATFORMS.filter((p) => words.has(p.toLowerCase()));
}

/** Dollar amount of a price string; null for percentages and prose. */
export function parseDollars(price: string): number | null {
  const m = price.match(/^\$\s?(\d[\d,]*(?:\.\d+)?)/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

export const formatDollars = (n: number) => `$${n.toLocaleString('en-US')}`;

/** "$1200" → "$1,200"; anything that isn't a plain dollar amount is untouched. */
export const formatPrice = (price: string) =>
  price.replace(/\$\s?(\d{4,})(?![\d,])/g, (_, n: string) => formatDollars(Number(n)));

/** Lines that aren't one deliverable: they would make "from $X" misleading. */
const NOT_A_SINGLE_VIDEO =
  /usage|whitelist|licen[cs]e|retainer|alternate|photo|pack|per (month|year)/i;

export interface RosterEntry {
  entity: WikiEntity;
  niche: string;
  category: string;
  platforms: string[];
  home: string;
  handle: string;
  /** Cheapest single-video price, or null when the card has none. */
  from: number | null;
  /** Rate lines with a dollar amount, i.e. the ones a quote can add up. */
  priced: Array<RateLine & { amount: number }>;
  looks: Partial<Record<string, string>>;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function toRosterEntry(entity: WikiEntity): RosterEntry {
  const md = entity.metadata ?? {};
  const niche = str(md.niche);
  const priced = parseRateCard(md.rateCardEstimate).lines.flatMap((l) => {
    const amount = parseDollars(l.price);
    return amount === null ? [] : [{ ...l, amount }];
  });
  const videos = priced.filter((l) => !NOT_A_SINGLE_VIDEO.test(l.label));
  return {
    entity,
    // One niche is a whole sentence ("ASMR: whispering, tapping, …"); keep its head.
    niche: niche.length > 48 ? niche.split(':')[0].trim() : niche,
    category: categoryForNiche(niche),
    platforms: normalizePlatforms(md.platforms),
    home: str(md.homePlace),
    handle: str(md.aliases).match(/@[\w.]+/)?.[0] ?? '',
    from: videos.length ? Math.min(...videos.map((l) => l.amount)) : null,
    priced,
    looks: Object.fromEntries(
      parseStyles(md).flatMap((s) => (s.portrait ? [[s.id, s.portrait]] : []))
    ),
  };
}

/** A universe reads as a roster when most of its people are talent profiles. */
export function isRoster(people: WikiEntity[]): boolean {
  const talent = people.filter((p) => isTalentProfile(p.metadata)).length;
  return talent >= 3 && talent * 2 > people.length;
}

export type RosterSort = 'name' | 'price-asc' | 'price-desc';

export interface RosterFilters {
  q?: string;
  category?: string;
  platform?: string;
  /** Highest single-video price. */
  max?: number;
}

export function filterRoster(entries: RosterEntry[], f: RosterFilters): RosterEntry[] {
  const terms = (f.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    if (f.category && e.category !== f.category) return false;
    if (f.platform && !e.platforms.includes(f.platform)) return false;
    if (f.max !== undefined && (e.from === null || e.from > f.max)) return false;
    if (terms.length === 0) return true;
    const hay =
      `${e.entity.name} ${e.niche} ${e.category} ${e.home} ${e.handle} ${e.entity.description}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

export function sortRoster(entries: RosterEntry[], sort: RosterSort): RosterEntry[] {
  const byName = (a: RosterEntry, b: RosterEntry) => a.entity.name.localeCompare(b.entity.name);
  if (sort === 'name') return [...entries].sort(byName);
  const dir = sort === 'price-asc' ? 1 : -1;
  // Unpriced creators go last in both directions.
  return [...entries].sort((a, b) => {
    if (a.from === null || b.from === null)
      return Number(a.from === null) - Number(b.from === null) || byName(a, b);
    return (a.from - b.from) * dir || byName(a, b);
  });
}

export function countBy(
  entries: RosterEntry[],
  key: (e: RosterEntry) => string | string[]
): Array<{ name: string; count: number }> {
  const m = new Map<string, number>();
  for (const e of entries) for (const k of [key(e)].flat()) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Same category first, then shared platforms, then closest price. */
export function similarCreators(entries: RosterEntry[], id: string, n: number): RosterEntry[] {
  const me = entries.find((e) => e.entity.id === id);
  if (!me) return [];
  const score = (e: RosterEntry) =>
    (e.category === me.category ? 100 : 0) +
    e.platforms.filter((p) => me.platforms.includes(p)).length * 5 -
    (e.from !== null && me.from !== null ? Math.min(Math.abs(e.from - me.from) / 25, 10) : 10);
  return entries
    .filter((e) => e !== me)
    .sort((a, b) => score(b) - score(a) || a.entity.name.localeCompare(b.entity.name))
    .slice(0, n);
}

export interface QuotePick {
  /** Index into `priced`. */
  line: number;
  qty: number;
}

export const DEFAULT_PICK: QuotePick = { line: 0, qty: 1 };

export function quoteAmount(e: RosterEntry, pick: QuotePick): number {
  return (e.priced[pick.line]?.amount ?? 0) * pick.qty;
}

export function quoteBrief(
  entries: RosterEntry[],
  picks: Record<string, QuotePick>,
  urlFor: (id: string) => string
): string {
  const rows = entries.map((e) => {
    const pick = picks[e.entity.id] ?? DEFAULT_PICK;
    const line = e.priced[pick.line];
    const cost = line
      ? `${pick.qty} × ${line.label}: ${formatDollars(quoteAmount(e, pick))}`
      : 'no listed price';
    return `- ${e.entity.name} (${e.niche}) · ${cost}\n  ${urlFor(e.entity.id)}`;
  });
  const total = entries.reduce(
    (sum, e) => sum + quoteAmount(e, picks[e.entity.id] ?? DEFAULT_PICK),
    0
  );
  return [
    'Creator shortlist',
    ...rows,
    `Estimated total: ${formatDollars(total)} USD (rate-card estimates, before usage and licence fees)`,
    'All creators are fictional AI characters. Sponsored content must be labeled #ad and AI-generated.',
  ].join('\n');
}
