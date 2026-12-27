/**
 * Sign-in client for the server's `/auth/*` endpoints: email code, phone code,
 * or Google. The `X-Mobile-Client: 1` header makes the server return the
 * session token in the JSON body, because a native app has no cookie jar.
 */
const SERVER_URL = process.env.EXPO_PUBLIC_SERVER_URL || 'http://localhost:3000';

export interface AuthResult {
  token: string;
  address: string;
  /** Null for a phone sign-in. */
  email: string | null;
  phone: string | null;
  expiresAt: number;
}

interface ServerErrorBody {
  error?: string;
}

async function parseError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as ServerErrorBody;
    return body.error || fallback;
  } catch {
    return fallback;
  }
}

export type CodeChannel = 'email' | 'phone';

export interface CodeSent {
  ok: boolean;
  throttled?: boolean;
  /** Only outside production. */
  _devOtp?: string;
}

/** Which sign-in methods the server has switched on. */
export async function getSignInMethods(): Promise<{ email: boolean; phone: boolean }> {
  const res = await fetch(`${SERVER_URL}/auth/methods`);
  if (!res.ok) throw new Error('Could not load sign-in methods');
  return res.json();
}

/** Email or text a 6-digit code. */
export async function requestCode(channel: CodeChannel, to: string): Promise<CodeSent> {
  const res = await fetch(`${SERVER_URL}/auth/${channel}/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ [channel]: to }),
  });
  if (!res.ok) {
    throw new Error(await parseError(res, 'Failed to send verification code'));
  }
  return res.json();
}

export async function verifyCode(
  channel: CodeChannel,
  to: string,
  code: string
): Promise<AuthResult> {
  const res = await fetch(`${SERVER_URL}/auth/${channel}/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mobile-Client': '1' },
    body: JSON.stringify({ [channel]: to, code }),
  });
  if (!res.ok) {
    throw new Error(await parseError(res, 'Invalid or expired verification code'));
  }
  return parseAuthBody(await res.json());
}

export async function googleLogin(idToken: string): Promise<AuthResult> {
  const res = await fetch(`${SERVER_URL}/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mobile-Client': '1' },
    body: JSON.stringify({ idToken }),
  });
  if (!res.ok) {
    throw new Error(await parseError(res, 'Google sign-in failed'));
  }
  return parseAuthBody(await res.json());
}

function parseAuthBody(body: unknown): AuthResult {
  const b = body as Partial<AuthResult>;
  if (!b.token) {
    throw new Error('Server did not return a session token');
  }
  if (!b.address || typeof b.expiresAt !== 'number') {
    throw new Error('Incomplete auth payload from server');
  }
  return {
    token: b.token,
    address: b.address,
    email: b.email ?? null,
    phone: b.phone ?? null,
    expiresAt: b.expiresAt,
  };
}

/**
 * Revoke the session JWT server-side (blacklists its jti). Best-effort with a
 * short timeout: sign-out must still clear the device when offline, but a
 * token lifted from the device stops working once this lands.
 */
export async function revokeSession(token: string): Promise<void> {
  // AbortSignal.timeout isn't available on every RN/Hermes version.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    await fetch(`${SERVER_URL}/auth/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
  } catch {
    /* offline / server down — local session is still cleared */
  } finally {
    clearTimeout(timer);
  }
}
