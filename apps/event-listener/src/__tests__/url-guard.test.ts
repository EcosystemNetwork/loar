import { describe, expect, it } from 'vitest';
import { isAllowedCanonMediaUrl } from '../url-guard';

describe('isAllowedCanonMediaUrl', () => {
  it('allows public https and ipfs links', () => {
    expect(isAllowedCanonMediaUrl('https://media.loar.fun/a.mp4')).toBe(true);
    expect(isAllowedCanonMediaUrl('ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3')).toBe(true);
  });

  it('blocks private, loopback, metadata, and non-http schemes', () => {
    expect(isAllowedCanonMediaUrl('https://192.168.1.9/x')).toBe(false);
    expect(isAllowedCanonMediaUrl('http://127.0.0.1/x')).toBe(false);
    expect(isAllowedCanonMediaUrl('https://metadata.google.internal/')).toBe(false);
    expect(isAllowedCanonMediaUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedCanonMediaUrl('')).toBe(false);
  });
});
