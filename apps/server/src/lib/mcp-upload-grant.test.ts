import { describe, expect, it } from 'vitest';
import {
  assertUploadRequest,
  claimUploadGrant,
  magicMatchesContentType,
  signUploadGrant,
  verifyUploadGrant,
} from './mcp-upload-grant';

describe('mcp upload grants', () => {
  it('rejects disallowed types and oversized files', () => {
    expect(() => assertUploadRequest({ contentType: 'text/html', sizeBytes: 10 })).toThrow(
      /not allowed/
    );
    expect(() =>
      assertUploadRequest({ contentType: 'image/png', sizeBytes: 30 * 1024 * 1024 })
    ).toThrow(/size/);
    expect(
      assertUploadRequest({ contentType: 'image/png', sizeBytes: 100, filename: '../a.png' })
        .filename
    ).toBe('a.png');
  });

  it('round-trips a grant and rejects tampering and expiry', () => {
    process.env.MCP_UPLOAD_GRANT_SECRET = 'd'.repeat(40);
    const token = signUploadGrant({
      v: 1,
      jti: 'ab'.repeat(16),
      uid: '0xabc',
      filename: 'a.png',
      contentType: 'image/png',
      maxBytes: 100,
      exp: Date.now() + 60_000,
    });
    expect(verifyUploadGrant(token)?.uid).toBe('0xabc');
    expect(verifyUploadGrant(`${token}x`)).toBeNull();
    expect(claimUploadGrant(token)?.jti).toBe('ab'.repeat(16));
    expect(claimUploadGrant(token)).toBeNull();
    const expired = signUploadGrant({
      v: 1,
      jti: 'cd'.repeat(16),
      uid: '0xabc',
      filename: 'a.png',
      contentType: 'image/png',
      maxBytes: 100,
      exp: Date.now() + 1000,
    });
    expect(verifyUploadGrant(expired, Date.now() + 5000)).toBeNull();
  });

  it('checks magic bytes for the declared type', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(magicMatchesContentType(png, 'image/png')).toBe(true);
    expect(magicMatchesContentType(Buffer.from('<html>......'), 'image/png')).toBe(false);
  });
});
