/**
 * Unit tests for the small pure formatters exported alongside hooks:
 * useAddressIdentity (shortAddress),
 * useHlsVideo (isHlsUrl).
 */
import { describe, expect, it } from 'vitest';
import { shortAddress } from '../useAddressIdentity';
import { isHlsUrl } from '../useHlsVideo';

describe('shortAddress', () => {
  it('truncates a long address with an ellipsis', () => {
    const a = '0x' + 'a'.repeat(40);
    expect(shortAddress(a)).toBe(`0xaaaa…aaaa`);
  });

  it('respects custom head/tail lengths', () => {
    const a = '0x1234567890abcdef';
    expect(shortAddress(a, 4, 3)).toBe('0x12…def');
  });

  it('returns "" for undefined and leaves a short string alone', () => {
    expect(shortAddress(undefined)).toBe('');
    expect(shortAddress('0xabc')).toBe('0xabc');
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
