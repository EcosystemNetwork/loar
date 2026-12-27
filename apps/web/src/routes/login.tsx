/**
 * Login Route — Email / Social Sign-In via Circle DCW
 *
 * Users can sign in with email (OTP verification) or social providers.
 * After verification, a Circle wallet is auto-created and a JWT session is set.
 */

import { createFileRoute, useNavigate, useSearch } from '@tanstack/react-router';
import { useWalletAuth, requestEmailOTP } from '@/lib/wallet-auth';
import { CHAIN_NAMES, SUPPORTED_CHAIN_IDS } from '@/configs/chains';
import { useState, useEffect, useRef } from 'react';
import { z } from 'zod';
import { LoarLogo } from '@/components/LoarLogo';
import { BRAND } from '@/lib/brand';
import { pageHead } from '@/lib/page-head';

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_OAUTH_CLIENT_ID as string | undefined;

// Loaded once per page — both scripts are idempotent (no-op on repeat).
function loadScript(src: string, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.getElementById(id)) return resolve();
    const s = document.createElement('script');
    s.id = id;
    s.src = src;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

const loginSearchSchema = z.object({
  redirect: z.string().optional(),
});

export const Route = createFileRoute('/login')({
  head: () => pageHead('Sign in', 'Sign in to LOAR to create and own cinematic universes.'),
  component: LoginPage,
  validateSearch: loginSearchSchema,
});

function LoginPage() {
  const {
    isAuthenticated,
    signInWithEmail,
    signInWithSocial,
    isAuthenticating,
    error: authError,
  } = useWalletAuth();
  const navigate = useNavigate();
  const { redirect } = useSearch({ from: '/login' });

  const [step, setStep] = useState<'email' | 'otp'>('email');
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);

  const googleBtnRef = useRef<HTMLDivElement | null>(null);

  // Redirect once authenticated. WEB-2: parse the candidate against the page
  // origin and only follow it when the resolved origin matches. The previous
  // `startsWith('/') && !startsWith('//')` check missed `\evil.com`,
  // protocol-relative variants, and tab/CR/LF-prefixed payloads, all of which
  // some browsers normalize before navigation.
  useEffect(() => {
    if (!isAuthenticated) return;
    let target = '/dashboard';
    if (redirect) {
      try {
        const candidate = new URL(redirect, window.location.origin);
        const sameOrigin = candidate.origin === window.location.origin;
        // Reject pseudo-protocols even if origin somehow matches.
        const safeProto = candidate.protocol === 'http:' || candidate.protocol === 'https:';
        // Reject /login itself — bouncing back here just re-runs this effect
        // and loops.
        const notLogin = candidate.pathname !== '/login';
        if (sameOrigin && safeProto && notLogin) {
          target = candidate.pathname + candidate.search + candidate.hash;
        }
      } catch {
        // Malformed URL → ignore, fall through to default.
      }
    }
    navigate({ to: target });
  }, [isAuthenticated, navigate, redirect]);

  const handleSendOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSending(true);

    try {
      const result = await requestEmailOTP(email);

      // Server returns 200 { ok, throttled: true } when the per-email
      // issuance cap is hit, so the response can't double as an account
      // existence oracle. Surface it as a normal error to the user instead
      // of silently advancing to the OTP form.
      if (result.throttled) {
        setError('Too many codes requested for this email. Try again in a few minutes.');
        return;
      }

      setStep('otp');

      // In dev mode, auto-fill the OTP for testing
      if (result._devOtp) {
        setOtpCode(result._devOtp);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send code');
    } finally {
      setIsSending(false);
    }
  };

  const handleVerifyOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      await signInWithEmail(email, otpCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    }
  };

  // ── Google Identity Services button ──────────────────────────────────────
  // The host div is conditionally rendered (`step === 'email'`), so when the
  // user goes email → otp → "use a different email", the original div is
  // unmounted and a fresh one mounts. We need to re-render the GIS button
  // into the new node — hence `step` in the dep array.
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || step !== 'email' || !googleBtnRef.current) return;
    let cancelled = false;

    loadScript('https://accounts.google.com/gsi/client', 'google-identity-services')
      .then(() => {
        if (cancelled) return;
        const g = (window as any).google;
        if (!g?.accounts?.id || !googleBtnRef.current) return;
        g.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: async (response: { credential?: string }) => {
            if (!response.credential) return;
            try {
              setError(null);
              await signInWithSocial('google', response.credential);
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Google sign-in failed');
            }
          },
        });
        g.accounts.id.renderButton(googleBtnRef.current, {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          text: 'continue_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          width: 320,
        });
      })
      .catch((err) => {
        console.warn('[auth] Google Identity Services failed to load:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [signInWithSocial, step]);

  return (
    <div className="relative isolate min-h-[calc(100svh-3.5rem)] bg-background flex items-center justify-center p-4">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_0%,color-mix(in_oklch,var(--primary)_14%,transparent),transparent_60%)]"
      />
      <div className="w-full max-w-sm space-y-8">
        {/* Brand */}
        <div className="flex flex-col items-center gap-3 text-center">
          <LoarLogo size="lg" />
          <p className="text-sm text-muted-foreground">{BRAND.tagline}</p>
        </div>

        {/* Sign In Form */}
        <div className="space-y-6 rounded-2xl border border-border bg-card/70 p-6 shadow-2xl shadow-black/30 backdrop-blur-sm sm:p-8">
          <div className="text-center space-y-1.5">
            <h1 className="font-display text-3xl font-semibold tracking-tight">Sign in</h1>
            <p className="text-sm text-muted-foreground">
              {step === 'email' ? 'Enter your email to get started' : `We sent a code to ${email}`}
            </p>
          </div>

          {step === 'email' ? (
            <form onSubmit={handleSendOTP} className="space-y-4">
              <div>
                <input
                  id="login-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                  autoFocus
                  className="w-full px-4 py-3 bg-background/60 border border-border rounded-xl text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary/50 transition-all"
                />
              </div>
              <button
                type="submit"
                disabled={isSending || !email}
                className="w-full py-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
              >
                {isSending ? (
                  <span className="flex items-center justify-center gap-2">
                    <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                      <circle
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                        fill="none"
                        strokeDasharray="32"
                        strokeDashoffset="8"
                      />
                    </svg>
                    Sending…
                  </span>
                ) : (
                  'Continue with Email'
                )}
              </button>
            </form>
          ) : (
            <form onSubmit={handleVerifyOTP} className="space-y-4">
              <div>
                <input
                  id="login-otp"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="Enter 6-digit code"
                  required
                  autoFocus
                  className="w-full px-4 py-3 bg-background/60 border border-border rounded-xl text-foreground text-center text-2xl tracking-[0.3em] font-mono placeholder:text-muted-foreground/60 placeholder:text-base placeholder:tracking-normal focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary/50 transition-all"
                />
              </div>
              <button
                type="submit"
                disabled={isAuthenticating || otpCode.length < 6}
                className="w-full py-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
              >
                {isAuthenticating ? (
                  <span className="flex items-center justify-center gap-2">
                    <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                      <circle
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                        fill="none"
                        strokeDasharray="32"
                        strokeDashoffset="8"
                      />
                    </svg>
                    Verifying…
                  </span>
                ) : (
                  'Verify & Sign In'
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStep('email');
                  setOtpCode('');
                  setError(null);
                }}
                className="w-full py-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
              >
                ← Use a different email
              </button>
            </form>
          )}

          {/* Error display */}
          {(error || authError) && (
            <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg">
              <p className="text-sm text-red-400">{error || authError}</p>
            </div>
          )}

          {/* Social sign-in — only when Google is configured */}
          {GOOGLE_CLIENT_ID && step === 'email' && (
            <div className="space-y-3">
              <div className="flex items-center gap-3 text-xs text-muted-foreground/60">
                <div className="flex-1 border-t border-border/50" />
                <span className="uppercase tracking-widest text-[10px]">or</span>
                <div className="flex-1 border-t border-border/50" />
              </div>
              <div ref={googleBtnRef} className="flex justify-center" />
            </div>
          )}

          {/* Testnet disclosure — a human sentence, not a bare chain name. */}
          {/testnet|sepolia|devnet/i.test(CHAIN_NAMES[SUPPORTED_CHAIN_IDS[0]] ?? '') && (
            <p className="text-center text-xs text-muted-foreground">
              You’re on testnet — nothing here is real money.
            </p>
          )}
        </div>

        {/* Footer */}
        <p className="text-center text-[11px] text-muted-foreground/60">Secured by Circle</p>
      </div>
    </div>
  );
}
