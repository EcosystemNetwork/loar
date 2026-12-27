/**
 * Sign-in page: a code by email or phone, or Google.
 *
 * The server says which methods it has set up (`GET /auth/methods`), so the
 * phone tab only shows where texts can be sent. The first sign-in creates the
 * account.
 */

import { createFileRoute, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import {
  fetchAuthMethods,
  requestEmailCode,
  requestPhoneCode,
  useWalletAuth,
} from '@/lib/wallet-auth';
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

type CodeMethod = 'email' | 'phone';

const METHOD_LABELS: Record<CodeMethod, string> = { email: 'Email', phone: 'Phone' };

const inputClass =
  'w-full px-4 py-3 bg-background/60 border border-border rounded-xl text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary/50 transition-all';
const submitClass =
  'flex w-full items-center justify-center gap-2 py-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground';

const loginSearchSchema = z.object({
  redirect: z.string().optional(),
});

export const Route = createFileRoute('/login')({
  head: () => pageHead('Sign in', 'Sign in to LOAR to create cinematic universes.'),
  component: LoginPage,
  validateSearch: loginSearchSchema,
});

function LoginPage() {
  const {
    isAuthenticated,
    signInWithEmail,
    signInWithPhone,
    signInWithGoogle,
    isAuthenticating,
    error: authError,
  } = useWalletAuth();
  const navigate = useNavigate();
  const { redirect } = useSearch({ from: '/login' });

  // If this fails, email still works, so the page falls back to email alone.
  const { data: methods } = useQuery({
    queryKey: ['auth-methods'],
    queryFn: fetchAuthMethods,
    staleTime: Infinity,
    meta: { silent: true },
  });
  const codeMethods: CodeMethod[] = methods?.phone
    ? methods.email
      ? ['email', 'phone']
      : ['phone']
    : ['email'];
  const googleEnabled = !!GOOGLE_CLIENT_ID && methods?.google !== false;

  const [step, setStep] = useState<'contact' | 'code'>('contact');
  const [chosenMethod, setChosenMethod] = useState<CodeMethod>('email');
  const method = codeMethods.includes(chosenMethod) ? chosenMethod : codeMethods[0]!;
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const contact = method === 'email' ? email : phone;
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

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSending(true);

    try {
      const result = await (method === 'email' ? requestEmailCode : requestPhoneCode)(contact);

      // The server answers 200 { ok, throttled: true } when too many codes were
      // sent, so the response can't reveal whether an account exists. No code
      // went out, so stay on this step.
      if (result.throttled) {
        setError(`Too many codes requested for this ${method}. Try again in a few minutes.`);
        return;
      }

      setStep('code');
      // Local development has no email or text provider, so fill the code in.
      if (result._devOtp) setOtpCode(result._devOtp);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send code');
    } finally {
      setIsSending(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      await (method === 'email' ? signInWithEmail : signInWithPhone)(contact, otpCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    }
  };

  // ── Google Identity Services button ──────────────────────────────────────
  // The host div is conditionally rendered (`step === 'contact'`), so when the
  // user goes contact → code → back, the original div is
  // unmounted and a fresh one mounts. We need to re-render the GIS button
  // into the new node — hence `step` in the dep array.
  useEffect(() => {
    if (!googleEnabled || step !== 'contact' || !googleBtnRef.current) return;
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
              await signInWithGoogle(response.credential);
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
  }, [googleEnabled, signInWithGoogle, step]);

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
              {step === 'code'
                ? `We sent a code to ${contact}`
                : `Enter your ${method === 'email' ? 'email' : 'phone number'} to get started`}
            </p>
          </div>

          {step === 'contact' && codeMethods.length > 1 && (
            <div
              role="group"
              aria-label="Sign-in method"
              className="grid grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1"
            >
              {codeMethods.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={m === method}
                  onClick={() => {
                    setChosenMethod(m);
                    setError(null);
                  }}
                  className={`rounded-lg py-2 text-sm font-medium transition-colors ${
                    m === method
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {METHOD_LABELS[m]}
                </button>
              ))}
            </div>
          )}

          {step === 'contact' ? (
            <form onSubmit={handleSendCode} className="space-y-4">
              {method === 'email' ? (
                <input
                  key="email"
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  aria-label="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                  autoFocus
                  className={inputClass}
                />
              ) : (
                <div className="space-y-2">
                  <input
                    key="phone"
                    id="login-phone"
                    type="tel"
                    autoComplete="tel"
                    aria-label="Phone number"
                    aria-describedby="login-phone-help"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+1 555 010 0000"
                    required
                    autoFocus
                    className={inputClass}
                  />
                  <p id="login-phone-help" className="text-xs text-muted-foreground">
                    Include your country code. We’ll text you a code.
                  </p>
                </div>
              )}
              <button type="submit" disabled={isSending || !contact} className={submitClass}>
                {isSending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {isSending ? 'Sending…' : `Continue with ${METHOD_LABELS[method]}`}
              </button>
            </form>
          ) : (
            <form onSubmit={handleVerifyCode} className="space-y-4">
              <input
                id="login-otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-label="6-digit code"
                pattern="[0-9]*"
                maxLength={6}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                placeholder="Enter 6-digit code"
                required
                autoFocus
                className={`${inputClass} text-center text-2xl tracking-[0.3em] font-mono placeholder:text-base placeholder:tracking-normal`}
              />
              <button
                type="submit"
                disabled={isAuthenticating || otpCode.length < 6}
                className={submitClass}
              >
                {isAuthenticating && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                {isAuthenticating ? 'Verifying…' : 'Verify & Sign In'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStep('contact');
                  setOtpCode('');
                  setError(null);
                }}
                className="w-full py-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
              >
                ← Go back
              </button>
            </form>
          )}

          {/* Error display */}
          {(error || authError) && (
            <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg">
              <p className="text-sm text-red-400">{error || authError}</p>
            </div>
          )}

          {/* Google, when it is set up */}
          {googleEnabled && step === 'contact' && (
            <div className="space-y-3">
              <div className="flex items-center gap-3 text-xs text-muted-foreground/60">
                <div className="flex-1 border-t border-border/50" />
                <span className="uppercase tracking-widest text-[10px]">or</span>
                <div className="flex-1 border-t border-border/50" />
              </div>
              <div ref={googleBtnRef} className="flex justify-center" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
