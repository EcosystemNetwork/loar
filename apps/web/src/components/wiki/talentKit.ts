/**
 * Parsing for the "talent kit" a UGC-creator `person` entity carries in its
 * metadata (rate card, sample hooks, palette, style variants, brand safety…).
 *
 * The fields are plain strings written by seed scripts and by hand, so every
 * parser is lenient: anything it cannot split comes back as a single item and
 * the UI still shows the text.
 */

/** Metadata keys rendered by the talent kit instead of the profile's "More details". */
export const TALENT_KEYS = [
  'niche',
  'brandCategories',
  'catchphrases',
  'palette',
  'contentFormats',
  'platforms',
  'sampleHooks',
  'rateCardEstimate',
  'brandSafetyDo',
  'brandSafetyDont',
  'consistencyPrompt',
  'aiDisclosure',
  'referenceSheetUrl',
  'headshotUrl',
  'stylesCompositeUrl',
  'availableStyles',
  'slotMapping',
  'handleOptions',
  'socialBio',
] as const;

/** Same transform as the server's humanizeKey (entities.character-profile.ts). */
export function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Labels of the "More details" rows the talent kit replaces. */
export const TALENT_EXTRA_LABELS: ReadonlySet<string> = new Set(TALENT_KEYS.map(humanizeKey));

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function isTalentProfile(md: Record<string, unknown> | null | undefined): boolean {
  if (!md) return false;
  return (
    !!str(md.rateCardEstimate) ||
    !!str(md.sampleHooks) ||
    (typeof md.styleImages === 'object' && md.styleImages !== null)
  );
}

/** Split a list on the first separator that occurs, dropping empties. */
export function splitList(value: unknown, seps: string[] = ['·', '|', ';', ',']): string[] {
  const s = str(value);
  if (!s) return [];
  const sep = seps.find((x) => s.includes(x));
  if (!sep) return [s];
  return s
    .split(sep)
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * Comma lists whose items may contain commas themselves ("One item, three
 * looks, Thrift haul try-on"): split only before a capitalised item when that
 * yields several items, otherwise on every comma.
 */
export function splitPhrases(value: unknown): string[] {
  const s = str(value);
  if (!s) return [];
  if (!s.includes(',')) return splitList(s, ['·', '|', ';']);
  const byCapital = s
    .split(/,\s+(?=[A-Z0-9])/)
    .map((x) => x.trim())
    .filter(Boolean);
  return byCapital.length > 1 ? byCapital : splitList(s, [',']);
}

const stripQuotes = (s: string) => s.replace(/^["“”']+|["“”']+$/g, '').trim();

export function parseHooks(value: unknown): string[] {
  return splitList(value, ['|']).map(stripQuotes).filter(Boolean);
}

export function parseCatchphrases(value: unknown): string[] {
  return splitList(value, ['·', '|']).map(stripQuotes).filter(Boolean);
}

export interface Swatch {
  name: string;
  hex: string;
}

export function parsePalette(value: unknown): Swatch[] {
  const s = str(value);
  const out: Swatch[] = [];
  const re = /([^,#;/]*?)\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    out.push({ name: m[1].trim() || m[2].toUpperCase(), hex: m[2].toUpperCase() });
  }
  return out;
}

export interface RateLine {
  label: string;
  price: string;
}

export interface RateCard {
  lines: RateLine[];
  /** Trailing note such as "estimates, USD". */
  note: string;
}

export function parseRateCard(value: unknown): RateCard {
  let s = str(value);
  let note = '';
  const noteMatch = s.match(/\(([^()]*)\)\s*$/);
  if (noteMatch && /estimate|usd|eur|gbp/i.test(noteMatch[1])) {
    note = noteMatch[1].trim();
    s = s.slice(0, noteMatch.index).trim();
  }
  const lines = s
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((part) => {
      const i = part.lastIndexOf(':');
      return i > 0
        ? { label: part.slice(0, i).trim(), price: part.slice(i + 1).trim() }
        : { label: part, price: '' };
    });
  return { lines, note };
}

export interface StyleVariant {
  id: string;
  label: string;
  portrait?: string;
  sheet?: string;
}

const STYLE_LABELS: Record<string, string> = {
  real: 'Photoreal',
  cartoon: '2D cartoon',
  anime: 'Anime',
  '3d': '3D animated',
};
const STYLE_ORDER = ['real', 'cartoon', 'anime', '3d'];

const urlMap = (v: unknown): Record<string, string> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, u] of Object.entries(v as Record<string, unknown>)) {
    if (typeof u === 'string' && /^https?:\/\//.test(u)) out[k] = u;
  }
  return out;
};

export function parseStyles(md: Record<string, unknown>): StyleVariant[] {
  const portraits = urlMap(md.styleImages);
  const sheets = urlMap(md.styleSheets);
  const ids = [...new Set([...Object.keys(portraits), ...Object.keys(sheets)])].sort(
    (a, b) =>
      (STYLE_ORDER.indexOf(a) + 1 || 99) - (STYLE_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b)
  );
  return ids.map((id) => ({
    id,
    label: STYLE_LABELS[id] ?? humanizeKey(id),
    portrait: portraits[id],
    sheet: sheets[id],
  }));
}

export function safeImageUrl(v: unknown): string | undefined {
  const s = str(v);
  return /^https?:\/\//.test(s) ? s : undefined;
}
