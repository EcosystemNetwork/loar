/**
 * Unit tests for the small pure formatters exported alongside hooks:
 * useHlsVideo (isHlsUrl).
 */
import { describe, expect, it } from 'vitest';
import { isHlsUrl } from '../useHlsVideo';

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
