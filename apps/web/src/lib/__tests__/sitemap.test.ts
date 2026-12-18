import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('sitemap.xml', () => {
  const xml = readFileSync(
    fileURLToPath(new URL('../../../public/sitemap.xml', import.meta.url)),
    'utf8'
  );

  it('puts only the URL in loc, with changefreq and priority in their own tags', () => {
    const locs = [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    expect(locs.length).toBeGreaterThan(0);
    for (const loc of locs) {
      expect(loc).toMatch(/^https:\/\/loar\.fun\/?/);
      expect(loc).not.toMatch(/daily|weekly|monthly|yearly/);
    }
    expect(xml).not.toMatch(/<changefreq>\s*<\/changefreq>/);
    expect(xml).not.toMatch(/<priority>\s*<\/priority>/);
    expect(xml).toContain('<changefreq>daily</changefreq>');
    expect(xml).toContain('<priority>1.0</priority>');
  });
});
