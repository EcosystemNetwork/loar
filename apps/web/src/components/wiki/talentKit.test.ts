import { describe, expect, it } from 'vitest';
import {
  TALENT_EXTRA_LABELS,
  isTalentProfile,
  parseCatchphrases,
  parseHooks,
  parsePalette,
  parseRateCard,
  parseStyles,
  splitList,
  splitPhrases,
} from './talentKit';

describe('talent kit parsing', () => {
  it('reads a palette of named hex swatches', () => {
    expect(parsePalette('Cobalt #0047AB, Honey #E2A64B, Gold #d4af37')).toEqual([
      { name: 'Cobalt', hex: '#0047AB' },
      { name: 'Honey', hex: '#E2A64B' },
      { name: 'Gold', hex: '#D4AF37' },
    ]);
    expect(parsePalette('warm earth tones')).toEqual([]);
  });

  it('splits a rate card and keeps the currency note', () => {
    const card = parseRateCard(
      '30s UGC video (script + 1 hook): $165; Monthly retainer (8 videos): $1200; Paid usage / whitelisting, per month: +30% of fee (estimates, USD)'
    );
    expect(card.note).toBe('estimates, USD');
    expect(card.lines).toEqual([
      { label: '30s UGC video (script + 1 hook)', price: '$165' },
      { label: 'Monthly retainer (8 videos)', price: '$1200' },
      { label: 'Paid usage / whitelisting, per month', price: '+30% of fee' },
    ]);
  });

  it('splits hooks and catchphrases and strips quotes', () => {
    expect(parseHooks('"$12 thrift blazer." | "Stop buying basics."')).toEqual([
      '$12 thrift blazer.',
      'Stop buying basics.',
    ]);
    expect(parseCatchphrases('Low and slow. · Fire it up!')).toEqual([
      'Low and slow.',
      'Fire it up!',
    ]);
  });

  it('falls back to one item when nothing splits', () => {
    expect(splitList('TikTok')).toEqual(['TikTok']);
    expect(splitList('')).toEqual([]);
    expect(splitList('a; b, c')).toEqual(['a', 'b, c']);
  });

  it('keeps commas inside capitalised phrases', () => {
    expect(splitPhrases('One item, three looks, Thrift haul try-on, GRWM for event')).toEqual([
      'One item, three looks',
      'Thrift haul try-on',
      'GRWM for event',
    ]);
    expect(splitPhrases('grill reviews, rub tests')).toEqual(['grill reviews', 'rub tests']);
  });

  it('orders style variants and drops non-URLs', () => {
    const styles = parseStyles({
      styleImages: { '3d': 'https://x/3d.png', real: 'https://x/r.png', anime: 'nope' },
      styleSheets: { real: 'https://x/rs.png' },
    });
    expect(styles.map((s) => s.id)).toEqual(['real', '3d']);
    expect(styles[0]).toMatchObject({ label: 'Photoreal', sheet: 'https://x/rs.png' });
  });

  it('recognises a talent profile and the labels it replaces', () => {
    expect(isTalentProfile({ rateCardEstimate: '$1' })).toBe(true);
    expect(isTalentProfile({ role: 'Archer' })).toBe(false);
    expect(TALENT_EXTRA_LABELS.has('Rate card estimate')).toBe(true);
    expect(TALENT_EXTRA_LABELS.has('Brand safety dont')).toBe(true);
  });
});
