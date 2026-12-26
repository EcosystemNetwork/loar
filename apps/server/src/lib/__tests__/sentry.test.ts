import { describe, expect, it } from 'vitest';
import { scrub } from '../sentry';

// Assembled at runtime so secret scanners do not flag a key-shaped literal.
const fakeKey = ['AI', 'za', 'x'.repeat(35)].join('');

describe('scrub', () => {
  it('redacts keys, tokens and emails at any depth', () => {
    const out = JSON.stringify(
      scrub({
        message: 'Bearer abcdefghijklmnop for jane@example.com',
        nested: [{ url: `key ${fakeKey}` }],
      })
    );
    expect(out).not.toMatch(/abcdefghijklmnop|jane@example\.com/);
    expect(out).not.toContain(fakeKey);
    expect(out).toContain('[email]');
  });

  it('drops query strings from logged paths and URLs', () => {
    expect(scrub('<-- GET /trpc/a.b?input=%7B%22prompt%22%7D')).toBe('<-- GET /trpc/a.b?[query]');
    expect(scrub('https://x.test/v1?key=abc failed')).toBe('https://x.test/v1?[query] failed');
    expect(scrub('is this ok? yes')).toBe('is this ok? yes');
  });

  it('leaves other values alone', () => {
    const date = new Date();
    expect(scrub({ n: 1, ok: true, none: null, date })).toEqual({
      n: 1,
      ok: true,
      none: null,
      date,
    });
  });
});
