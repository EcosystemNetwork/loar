/**
 * Sign-in client for the server's `/auth/*` endpoints: email code, phone and
 * password, or Google. The `X-Mobile-Client: 1` header makes the server return the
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

async function post(path: string, body: unknown, fallback: string): Promise<unknown> {
  const res = await fetch(`${SERVER_URL}/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mobile-Client': '1' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await parseError(res, fallback));
  return res.json();
}

/** Email a 6-digit code. */
export async function requestCode(email: string): Promise<CodeSent> {
  return (await post('email/start', { email }, 'Failed to send verification code')) as CodeSent;
}

export async function verifyCode(email: string, code: string): Promise<AuthResult> {
  return parseAuthBody(
    await post('email/verify', { email, code }, 'Invalid or expired verification code')
  );
}

/** Email a code that confirms a recovery email, before phone sign-up. */
export async function requestRecoveryCode(recoveryEmail: string): Promise<CodeSent> {
  return (await post(
    'phone/recovery/start',
    { recoveryEmail },
    'Could not send the code'
  )) as CodeSent;
}

/** Phone number and password. Password reset is on the website. */
export async function phoneLogin(phone: string, password: string): Promise<AuthResult> {
  return parseAuthBody(await post('phone/login', { phone, password }, 'Sign-in failed'));
}

export async function phoneSignup(
  phone: string,
  password: string,
  recoveryEmail: string,
  code: string
): Promise<AuthResult> {
  return parseAuthBody(
    await post(
      'phone/signup',
      { phone, password, recoveryEmail, code },
      'Could not create the account'
    )
  );
}

export async function googleLogin(idToken: string): Promise<AuthResult> {
  return parseAuthBody(await post('google', { idToken }, 'Google sign-in failed'));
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
