/**
 * Sign-in: email code, phone and password, or Google.
 *
 * The server sets an httpOnly session cookie. The client only keeps the
 * account ID, contact and expiry, for the UI. The file, the hook and the
 * storage keys keep their old names so open sessions survive.
 */
import { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
import { queryClient, SERVER_URL as BASE_SERVER_URL } from '../utils/query-client';

const ADDRESS_KEY = 'siwe-address';
const EXPIRY_KEY = 'siwe-expiry';
const EMAIL_KEY = 'circle-email';
const PHONE_KEY = 'auth-phone';
/** Written by the old wallet sign-in; removed whenever a session changes. */
const OLD_KEYS = ['circle-wallet-id', 'circle-solana-address', 'auth-provider'];

const SERVER_URL = BASE_SERVER_URL || 'http://localhost:3000';

// ── Auth state (reactive via useSyncExternalStore) ────────────

let listeners: Array<() => void> = [];

function emitChange() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((l) => l !== listener);
  };
}

function getSnapshot(): string | null {
  return localStorage.getItem(ADDRESS_KEY);
}

function getServerSnapshot(): string | null {
  return null;
}

/** The signed-in account ID (for UI display). */
export function getSiweAddress(): string | null {
  return localStorage.getItem(ADDRESS_KEY);
}

/**
 * Check if the client believes it has a valid session.
 * Note: the actual token is in an httpOnly cookie — this is just a UI hint.
 */
export function hasSession(): boolean {
  const address = localStorage.getItem(ADDRESS_KEY);
  const expiry = localStorage.getItem(EXPIRY_KEY);
  if (!address || !expiry) return false;
  return Date.now() < Number(expiry);
}

/**
 * @deprecated Use `hasSession()` instead. Kept for backward compatibility
 * with code that checks for a token string. Returns a truthy placeholder
 * when a session exists, null otherwise.
 */
export function getSiweToken(): string | null {
  return hasSession() ? '__httpOnly__' : null;
}

interface SignInResult {
  address: string;
  expiresAt: number;
  email?: string;
  phone?: string;
}

type SignInMethod = 'email' | 'phone' | 'google';

function setSession({ address, expiresAt, email, phone }: SignInResult, method: SignInMethod) {
  // Security: if a *different* user is signing in over an existing session in
  // the same tab (e.g. user B logs in via email/social without user A signing
  // out first), wipe the React Query cache before storing the new identity.
  // Otherwise B is instantly served A's cached, user-scoped payloads — API key
  // lists, BYOK keys, persona owner-only fields — because the query keys are
  // not namespaced by user and staleTime (30s) suppresses an immediate refetch.
  // clearSiweSession() already does this on the logout path; the login path
  // needs the same guard. Read the prior address BEFORE overwriting it.
  const prevAddress = localStorage.getItem(ADDRESS_KEY);
  if (prevAddress && prevAddress.toLowerCase() !== address.toLowerCase()) {
    queryClient.clear();
  }

  localStorage.setItem(ADDRESS_KEY, address);
  localStorage.setItem(EXPIRY_KEY, String(expiresAt));
  for (const [key, value] of [
    [EMAIL_KEY, email],
    [PHONE_KEY, phone],
  ] as const) {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  }
  for (const key of OLD_KEYS) localStorage.removeItem(key);
  emitChange();
  // Some flags depend on the account, and the cached ones are from before sign-in.
  void queryClient.invalidateQueries({ queryKey: ['feature-flags'] });
  // Stitch pre-login anonymous analytics to this account. Fire-and-forget.
  void import('./analytics').then(({ identifyUser, track }) => {
    void identifyUser(address);
    void track('auth:login_succeeded', {
      wallet: address.toLowerCase(),
      provider: method,
    });
  });
}

/** The signed-in email, when the user signed in with email or Google. */
export function getAuthEmail(): string | null {
  return localStorage.getItem(EMAIL_KEY);
}

/** The signed-in phone number, when the user signed in by phone. */
export function getAuthPhone(): string | null {
  return localStorage.getItem(PHONE_KEY);
}

/** Clear the session from local state and optionally revoke server-side. */
export function clearSiweSession(revoke = false) {
  // M-2: clear the React Query cache SYNCHRONOUSLY before notifying any
  // subscriber that the session has gone away. Previously this was a
  // fire-and-forget dynamic import — the resulting microtask could resolve
  // AFTER a fast re-login (e.g. logout → login same tab), wiping the freshly
  // fetched data of the new user. We pulled `queryClient` into its own
  // module (utils/query-client) specifically so this can be imported at the
  // top of the file without re-introducing the trpc.ts ⇄ wallet-auth cycle
  // that motivated the original dynamic import.
  //
  // Also closes M10's intent — the next user signing in to the same tab
  // cannot read the previous user's cached payloads (e.g. persona
  // owner-only fields like `systemPrompt`).
  queryClient.clear();

  localStorage.removeItem(ADDRESS_KEY);
  localStorage.removeItem(EXPIRY_KEY);
  localStorage.removeItem(EMAIL_KEY);
  localStorage.removeItem(PHONE_KEY);
  for (const key of OLD_KEYS) localStorage.removeItem(key);
  emitChange();

  // Un-link the user in analytics so subsequent events are anonymous again.
  void import('./analytics').then(({ resetUser, track }) => {
    void track('auth:logout', { manual: revoke });
    void resetUser();
  });

  // Fire-and-forget server-side revocation (clears httpOnly cookie)
  if (revoke) {
    fetch(`${SERVER_URL}/auth/revoke`, {
      method: 'POST',
      credentials: 'include',
    }).catch(() => {}); // Best-effort
  }
}

export type RefreshResult = 'refreshed' | 'expired' | 'network_error';

/**
 * Refresh the session cookie.
 * - 'refreshed': success, new expiry stored.
 * - 'expired': server rejected the cookie — caller should clear local state.
 * - 'network_error': server unreachable / 5xx — caller should keep the session
 *   (a transient failure must not log the user out).
 */
export async function refreshSession(): Promise<RefreshResult> {
  if (!hasSession()) return 'expired';

  try {
    const res = await fetch(`${SERVER_URL}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    });
    if (res.status === 401 || res.status === 403) return 'expired';
    if (!res.ok) return 'network_error';
    const data = await res.json();
    if (data.ok && data.expiresAt) {
      localStorage.setItem(EXPIRY_KEY, String(data.expiresAt));
      emitChange();
      return 'refreshed';
    }
    return 'expired';
  } catch {
    return 'network_error';
  }
}

// ── Session validation (startup) ────────────────────────────────

let _sessionValidated = false;
const _validationPromise = validateSessionOnStartup();

async function validateSessionOnStartup() {
  if (!hasSession()) {
    _sessionValidated = true;
    emitChange();
    return;
  }

  try {
    const res = await fetch(`${SERVER_URL}/auth/me`, {
      credentials: 'include',
    });
    if (res.ok) {
      const data = await res.json();
      if (!data.authenticated) {
        clearSiweSession();
      }
    }
  } catch {
    // Network failure — keep the session (don't log out on transient errors)
  }
  _sessionValidated = true;
  emitChange();
}

/**
 * WEB-6: expose the validation state + a promise so callers (route loaders,
 * protected layouts) can block sensitive queries until the server has
 * confirmed the stored session is still good. Previously the UI rendered as
 * authenticated based on localStorage before `/auth/me` had answered, letting
 * queued mutations fire in the window between "we think you're logged in"
 * and the 401 that clears the session.
 */
export function isSessionValidated(): boolean {
  return _sessionValidated;
}

function getSessionValidationDone(): Promise<void> {
  return _validationPromise;
}

export { getSessionValidationDone as awaitSessionValidation };

// ── Session refresh timer ───────────────────────────────────────

// JWT TTL is 24h server-side. Refreshing hourly keeps a session live during
// long-running tabs without flooding /auth/refresh. Logout is the only thing
// that needs sub-hour propagation, and that's an explicit action that revokes
// the cookie immediately — no timer involved.
const REFRESH_INTERVAL = 60 * 60 * 1000; // 1 hour
let _refreshTimer: ReturnType<typeof setInterval> | null = null;

function startRefreshTimer() {
  if (_refreshTimer) return;
  _refreshTimer = setInterval(async () => {
    if (!hasSession()) return;
    const result = await refreshSession();
    if (result === 'expired') {
      clearSiweSession();
    }
  }, REFRESH_INTERVAL);
}

startRefreshTimer();

// ── Sign-in API ─────────────────────────────────────────────────

export interface AuthMethods {
  email: boolean;
  phone: boolean;
  google: boolean;
}

export interface CodeSent {
  ok: boolean;
  /** Too many codes were requested; none was sent. */
  throttled?: boolean;
  /** Local development only. */
  _devOtp?: string;
}

async function post<T>(path: string, body: unknown, fallback: string): Promise<T> {
  const res = await fetch(`${SERVER_URL}/auth/${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || fallback);
  return data as T;
}

/** Which sign-in methods this server has set up. */
export async function fetchAuthMethods(): Promise<AuthMethods> {
  const res = await fetch(`${SERVER_URL}/auth/methods`);
  if (!res.ok) throw new Error('Could not load the sign-in options');
  return res.json();
}

export const requestEmailCode = (email: string) =>
  post<CodeSent>('email/start', { email }, 'Failed to send verification code');

/** Email a password reset code to the phone account's recovery address, if it has one. */
export const requestPhoneReset = (phone: string) =>
  post<CodeSent>('phone/reset/start', { phone }, 'Could not start the password reset');

export interface PhoneRecovery {
  /** Null when the account signs in with email or Google and has no password. */
  phone: string | null;
  recoveryEmail: string | null;
}

export async function fetchPhoneRecovery(): Promise<PhoneRecovery> {
  const res = await fetch(`${SERVER_URL}/auth/phone/recovery`, { credentials: 'include' });
  if (!res.ok) throw new Error('Could not load your account');
  return res.json();
}

/** Email a code that confirms a recovery email before it is saved. */
export const requestRecoveryCode = (recoveryEmail: string) =>
  post<CodeSent>('phone/recovery/start', { recoveryEmail }, 'Could not send the code');

/** Add or change where password reset codes go. */
export const savePhoneRecovery = (recoveryEmail: string, password: string, code: string) =>
  post<PhoneRecovery>(
    'phone/recovery',
    { recoveryEmail, password, code },
    'Could not save the recovery email'
  );

const verifyEmailCode = (email: string, code: string) =>
  post<SignInResult>('email/verify', { email, code }, 'Invalid verification code');
// The server reads the email from Google's token, never from the client.
const verifyGoogleToken = (idToken: string) =>
  post<SignInResult>('google', { idToken }, 'Google sign-in failed');

// ── React Hook ──────────────────────────────────────────────────

/** Session state plus the sign-in and sign-out actions. */
export function useWalletAuth() {
  const [validated, setValidated] = useState(_sessionValidated);
  const storedAddress = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Wait for session validation before trusting localStorage
  useEffect(() => {
    if (!validated) {
      getSessionValidationDone().then(() => setValidated(true));
    }
  }, [validated]);

  // `address` is the account ID, saved at sign-in. Undefined when signed out,
  // never null: queries pass it on as an optional field and the API rejects null.
  const address = (storedAddress ?? undefined) as `0x${string}` | undefined;
  const isConnected = validated && !!storedAddress;
  const isAuthenticated = validated && !!storedAddress;

  const signIn = useCallback(async (method: SignInMethod, request: Promise<SignInResult>) => {
    setIsAuthenticating(true);
    setError(null);
    try {
      setSession(await request, method);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
      throw err;
    } finally {
      setIsAuthenticating(false);
    }
  }, []);

  const signInWithEmail = useCallback(
    (email: string, code: string) => signIn('email', verifyEmailCode(email, code)),
    [signIn]
  );
  const signInWithPhone = useCallback(
    (phone: string, password: string) =>
      signIn('phone', post('phone/login', { phone, password }, 'Sign-in failed')),
    [signIn]
  );
  const signUpWithPhone = useCallback(
    (phone: string, password: string, recoveryEmail: string, code: string) =>
      signIn(
        'phone',
        post(
          'phone/signup',
          { phone, password, recoveryEmail, code },
          'Could not create the account'
        )
      ),
    [signIn]
  );
  const resetPhonePassword = useCallback(
    (phone: string, code: string, password: string) =>
      signIn(
        'phone',
        post('phone/reset/finish', { phone, code, password }, 'Could not reset the password')
      ),
    [signIn]
  );
  const signInWithGoogle = useCallback(
    (idToken: string) => signIn('google', verifyGoogleToken(idToken)),
    [signIn]
  );

  /** Sign out — clear session and revoke server-side. */
  const signOut = useCallback(() => {
    clearSiweSession(true);
  }, []);

  return {
    address,
    isConnected,
    isAuthenticated,
    /**
     * WEB-6: true once the server-side /auth/me check has resolved. Consumers
     * that gate mutations on auth (payments) should check this
     * instead of `isAuthenticated` alone — the authed flag is true from
     * localStorage hydration onward, but `sessionReady` only flips after the
     * cookie has been confirmed live.
     */
    sessionReady: validated,
    isAuthenticating,
    error,
    signInWithEmail,
    signInWithPhone,
    signUpWithPhone,
    resetPhonePassword,
    signInWithGoogle,
    signOut,
  };
}
