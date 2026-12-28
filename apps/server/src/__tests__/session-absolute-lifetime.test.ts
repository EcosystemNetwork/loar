/**
 * Refresh-session absolute lifetime (Wave 2, Low): refresh used to mint a
 * fresh 24h token from any valid one, so a session could be extended forever.
 * The original sign-in time (`sat`) now survives refresh, and refresh stops
 * at SIWE_SESSION_MAX_LIFETIME_SEC.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeJwt, SignJWT } from 'jose';
import {
  issueSessionToken,
  refreshSessionToken,
  sessionMaxLifetimeSec,
  verifySessionToken,
} from '../lib/session';

const ADDR = '0x1234567890abcdef1234567890abcdef12345678';
const DAY = 24 * 60 * 60;

afterEach(() => {
  vi.useRealTimers();
});

describe('session absolute lifetime', () => {
  it('defaults to 30 days', () => {
    expect(sessionMaxLifetimeSec()).toBe(30 * DAY);
  });

  it('preserves the sign-in time across refreshes', async () => {
    const first = await issueSessionToken(ADDR);
    const sat = decodeJwt(first).sat as number;
    const second = await refreshSessionToken(first);
    expect(second).toBeTruthy();
    expect(decodeJwt(second!).sat).toBe(sat);
  });

  it('refuses to refresh once the cap has passed, however often it was refreshed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    let token: string | null = await issueSessionToken(ADDR);
    // Refresh every 20h for 29 days: always allowed.
    for (let h = 20; h < 29 * 24; h += 20) {
      vi.setSystemTime(new Date(Date.UTC(2026, 0, 1) + h * 3600_000));
      token = await refreshSessionToken(token!);
      expect(token).toBeTruthy();
    }
    // The last token can't run past sat + 30 days.
    const exp = decodeJwt(token!).exp!;
    expect(exp).toBeLessThanOrEqual(Date.UTC(2026, 0, 1) / 1000 + 30 * DAY);
    // Past the cap: refresh is refused.
    vi.setSystemTime(new Date(Date.UTC(2026, 0, 1) + 30 * DAY * 1000 - 3600_000));
    const nearEnd = await refreshSessionToken(token!);
    vi.setSystemTime(new Date(Date.UTC(2026, 0, 1) + 30 * DAY * 1000 + 60_000));
    expect(await refreshSessionToken(nearEnd ?? token!)).toBeNull();
  });

  it('caps legacy tokens (no sat claim) from their iat', async () => {
    const secret = new TextEncoder().encode(process.env.SIWE_JWT_SECRET!);
    const now = Math.floor(Date.now() / 1000);
    const legacy = await new SignJWT({ sub: ADDR })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('loar-server')
      .setAudience('loar-app')
      .setIssuedAt(now - 31 * DAY)
      .setJti('legacy-jti-1')
      .setExpirationTime(now + 3600)
      .sign(secret);
    expect(await verifySessionToken(legacy)).toBeTruthy();
    expect(await refreshSessionToken(legacy)).toBeNull();
  });
});
