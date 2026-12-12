/**
 * Access token issuance + verification.
 *
 * HS256 JWTs signed with OAUTH_JWT_SECRET. TTL is 1 hour. `sub` is the
 * wallet address. `grantId` ties the token to a connected-app grant so
 * revoking that grant rejects the token before it expires.
 */
import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

const ACCESS_TOKEN_TTL = '1h';
export const ACCESS_TOKEN_TTL_SEC = 60 * 60;

function secret(): Uint8Array {
  const raw = process.env.OAUTH_JWT_SECRET ?? '';
  if (raw.length < 32) {
    throw new Error('OAUTH_JWT_SECRET is required and must be at least 32 characters');
  }
  return new TextEncoder().encode(raw);
}

export interface AccessTokenPayload {
  sub: string;
  scope: string;
  aud: string;
  grantId?: string;
}

export async function issueAccessToken(
  payload: AccessTokenPayload
): Promise<{ token: string; jti: string }> {
  const jti = randomBytes(16).toString('hex');
  const token = await new SignJWT({
    scope: payload.scope,
    ...(payload.grantId ? { grantId: payload.grantId } : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setAudience(payload.aud)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(ACCESS_TOKEN_TTL)
    .sign(secret());
  return { token, jti };
}

export async function verifyAccessToken(token: string): Promise<{
  sub: string;
  scope: string;
  jti: string;
  grantId: string;
} | null> {
  try {
    const { payload } = await jwtVerify(token, secret());
    if (typeof payload.sub !== 'string' || typeof payload.jti !== 'string') return null;
    return {
      sub: payload.sub,
      scope: typeof payload.scope === 'string' ? payload.scope : '',
      jti: payload.jti,
      grantId: typeof payload.grantId === 'string' ? payload.grantId : '',
    };
  } catch {
    return null;
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newRefreshToken(): string {
  return `rt_${randomBytes(32).toString('hex')}`;
}
