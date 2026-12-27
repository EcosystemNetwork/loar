/**
 * Auth context for the mobile app: email code, phone code, or Google.
 *
 * The session token is stored in expo-secure-store. On launch the session is
 * restored if the token is still within its stored expiry.
 */
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  googleLogin,
  requestCode,
  revokeSession,
  verifyCode,
  type AuthResult,
  type CodeChannel,
  type CodeSent,
} from '../lib/auth-client';
import { clearSession, getStoredSession, setSession } from '../lib/storage';

interface AuthState {
  address: string | null;
  token: string | null;
  email: string | null;
  expiresAt: number | null;
  isAuthenticated: boolean;
  isAuthenticating: boolean;
  isLoading: boolean;
  error: string | null;
}

interface AuthContextValue extends AuthState {
  requestCode: (channel: CodeChannel, to: string) => Promise<CodeSent>;
  signInWithCode: (channel: CodeChannel, to: string, code: string) => Promise<void>;
  signInWithGoogle: (idToken: string) => Promise<void>;
  signOut: () => Promise<void>;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    address: null,
    token: null,
    email: null,
    expiresAt: null,
    isAuthenticated: false,
    isAuthenticating: false,
    isLoading: true,
    error: null,
  });

  useEffect(() => {
    (async () => {
      const session = await getStoredSession();
      if (session) {
        setState((s) => ({
          ...s,
          token: session.token,
          address: session.address,
          email: session.email,
          expiresAt: session.expiresAt,
          isAuthenticated: true,
          isLoading: false,
        }));
      } else {
        // Drop any stale fragments from an older install (e.g. legacy auth tokens).
        await clearSession().catch(() => undefined);
        setState((s) => ({ ...s, isLoading: false }));
      }
    })();
  }, []);

  const persist = useCallback(async (result: AuthResult) => {
    await setSession({
      token: result.token,
      address: result.address,
      email: result.email ?? undefined,
      expiresAt: result.expiresAt,
    });
    setState((s) => ({
      ...s,
      token: result.token,
      address: result.address,
      email: result.email,
      expiresAt: result.expiresAt,
      isAuthenticated: true,
      isAuthenticating: false,
      error: null,
    }));
  }, []);

  const runAuth = useCallback(
    async (fn: () => Promise<AuthResult>) => {
      setState((s) => ({ ...s, isAuthenticating: true, error: null }));
      try {
        const result = await fn();
        await persist(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Sign-in failed';
        setState((s) => ({ ...s, isAuthenticating: false, error: msg }));
        throw err;
      }
    },
    [persist]
  );

  const signInWithCode = useCallback(
    (channel: CodeChannel, to: string, code: string) =>
      runAuth(() => verifyCode(channel, to, code)),
    [runAuth]
  );

  const signInWithGoogle = useCallback(
    (idToken: string) => runAuth(() => googleLogin(idToken)),
    [runAuth]
  );

  const signOut = useCallback(async () => {
    // Revoke server-side first so the JWT is dead even if a copy was lifted
    // from the device; clearing local storage alone left it valid until expiry.
    const token = state.token ?? (await getStoredSession().catch(() => null))?.token;
    if (token) await revokeSession(token);
    await clearSession();
    setState({
      address: null,
      token: null,
      email: null,
      expiresAt: null,
      isAuthenticated: false,
      isAuthenticating: false,
      isLoading: false,
      error: null,
    });
  }, [state.token]);

  const clearError = useCallback(() => {
    setState((s) => ({ ...s, error: null }));
  }, []);

  return (
    <AuthContext.Provider
      value={{
        ...state,
        requestCode,
        signInWithCode,
        signInWithGoogle,
        signOut,
        clearError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
