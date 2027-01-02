/**
 * Unit tests for the small pure formatters exported alongside hooks:
 * useAccountName (accountLabel),
 * useHlsVideo (isHlsUrl).
 */
import { describe, expect, it } from 'vitest';
import { accountLabel } from '../useAccountName';
import { isHlsUrl } from '../useHlsVideo';

describe('accountLabel', () => {
  it('shows the username, or that there is none', () => {
    const data = { username: 'quiet-comet', name: 'Quiet Comet' };
    expect(accountLabel({ data, isPending: false })).toBe('@quiet-comet');
    expect(
      accountLabel({ data: { username: null, name: 'Unnamed creator' }, isPending: false })
    ).toBe('Unnamed creator');
  });

  it('is empty while loading and never falls back to the account ID', () => {
    expect(accountLabel({ isPending: true })).toBe('');
    expect(accountLabel({ isPending: false })).toBe('Unnamed creator');
  });
});

describe('isHlsUrl', () => {
  it('is true for an .m3u8 URL (with or without query/hash)', () => {
    expect(isHlsUrl('https://cdn/x.m3u8')).toBe(true);
    expect(isHlsUrl('https://cdn/x.m3u8?token=1')).toBe(true);
    expect(isHlsUrl('https://cdn/x.M3U8#t=3')).toBe(true);
  });

  it('is false for non-HLS / empty / nullish', () => {
    expect(isHlsUrl('https://cdn/x.mp4')).toBe(false);
    expect(isHlsUrl('https://cdn/m3u8-not-really')).toBe(false);
    expect(isHlsUrl('')).toBe(false);
    expect(isHlsUrl(null)).toBe(false);
    expect(isHlsUrl(undefined)).toBe(false);
  });
});
