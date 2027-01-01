/**
 * Phone number and password: sign in, create an account (after confirming the
 * recovery email with a code), or reset the password
 * with a code sent to the account's recovery email.
 */
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { requestPhoneReset, requestRecoveryCode, useWalletAuth } from '@/lib/wallet-auth';

type Mode = 'login' | 'signup' | 'confirm' | 'forgot' | 'reset';

const PASSWORD_MIN = 8;

const TITLES: Record<Mode, string> = {
  login: 'Sign in with your phone number and password',
  signup: 'Create an account with your phone number',
  confirm: 'Enter the code we sent to your recovery email',
  forgot: 'We’ll email a code to your recovery address',
  reset: 'If this account has a recovery email, a code is on its way to it',
};
const SUBMIT: Record<Mode, string> = {
  login: 'Sign in',
  signup: 'Continue',
  confirm: 'Create account',
  forgot: 'Email me a code',
  reset: 'Save password and sign in',
};

const linkClass = 'text-sm text-muted-foreground transition-colors hover:text-foreground';

export function PhoneSignIn({
  inputClass,
  submitClass,
}: {
  inputClass: string;
  submitClass: string;
}) {
  const { signInWithPhone, signUpWithPhone, resetPhonePassword } = useWalletAuth();
  const [mode, setMode] = useState<Mode>('login');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = (next: Mode) => {
    setMode(next);
    setPassword('');
    setCode('');
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'login') await signInWithPhone(phone, password);
      else if (mode === 'signup') {
        const result = await requestRecoveryCode(recoveryEmail);
        if (result.throttled) {
          setError('Too many codes requested for this email. Try again in a few minutes.');
          return;
        }
        // Not go(): the password is still needed.
        setMode('confirm');
        setCode(result._devOtp ?? '');
      } else if (mode === 'confirm') await signUpWithPhone(phone, password, recoveryEmail, code);
      else if (mode === 'reset') await resetPhonePassword(phone, code, password);
      else {
        const result = await requestPhoneReset(phone);
        if (result.throttled) {
          setError('Too many codes requested for this number. Try again in a few minutes.');
          return;
        }
        go('reset');
        // Local development sends no email, so fill the code in.
        if (result._devOtp) setCode(result._devOtp);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  const isNewPassword = mode === 'signup' || mode === 'reset';
  const needsCode = mode === 'reset' || mode === 'confirm';
  const ready =
    !!phone &&
    (mode === 'forgot' ||
      mode === 'confirm' ||
      password.length >= (isNewPassword ? PASSWORD_MIN : 1)) &&
    (mode !== 'signup' || !!recoveryEmail) &&
    (!needsCode || code.length === 6);

  return (
    <div className="space-y-4">
      <p className="text-center text-sm text-muted-foreground">
        {TITLES[mode]}
        {mode === 'confirm' && (
          <span className="block font-medium break-all text-foreground">{recoveryEmail}</span>
        )}
      </p>
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-2">
          <input
            id="login-phone"
            type="tel"
            autoComplete={mode === 'login' ? 'username' : 'tel'}
            aria-label="Phone number"
            aria-describedby="login-phone-help"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+1 555 010 0000"
            required
            autoFocus
            readOnly={needsCode}
            className={inputClass}
          />
          <p id="login-phone-help" className="text-xs text-muted-foreground">
            Include your country code.
          </p>
        </div>

        {needsCode && (
          <input
            id="login-reset-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="6-digit code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            placeholder="Enter 6-digit code"
            required
            className={inputClass}
          />
        )}

        {mode !== 'forgot' && mode !== 'confirm' && (
          <div className="space-y-2">
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={isNewPassword ? 'new-password' : 'current-password'}
                aria-label={mode === 'reset' ? 'New password' : 'Password'}
                aria-describedby={isNewPassword ? 'login-password-help' : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'reset' ? 'New password' : 'Password'}
                maxLength={128}
                required
                className={`${inputClass} pr-16`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className={`absolute inset-y-0 right-0 px-4 ${linkClass}`}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            {isNewPassword && (
              <p id="login-password-help" className="text-xs text-muted-foreground">
                At least {PASSWORD_MIN} characters.
              </p>
            )}
          </div>
        )}

        {mode === 'signup' && (
          <div className="space-y-2">
            <input
              id="login-recovery-email"
              type="email"
              autoComplete="email"
              aria-label="Recovery email"
              aria-describedby="login-recovery-help"
              value={recoveryEmail}
              onChange={(e) => setRecoveryEmail(e.target.value)}
              placeholder="Recovery email"
              required
              className={inputClass}
            />
            <p id="login-recovery-help" className="text-xs text-muted-foreground">
              We send a code here now to check it works, and again if you ever forget your password.
            </p>
          </div>
        )}

        <button type="submit" disabled={busy || !ready} className={submitClass}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {SUBMIT[mode]}
        </button>
      </form>

      {error && (
        <div role="alert" className="rounded-lg border border-red-500/20 bg-red-500/10 p-3">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {mode === 'reset' && (
        <div className="space-y-2 rounded-lg border border-border p-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">No code after a few minutes?</p>
          <p>Check your spam folder, and that the phone number is right.</p>
          <p>
            If you never added a recovery email, no code can be sent. Still signed in on another
            device? Add one there under Settings → Account Recovery. Otherwise, write to{' '}
            <a href="mailto:support@loar.fun" className="text-primary underline">
              support@loar.fun
            </a>
            .
          </p>
        </div>
      )}

      <div className="flex justify-between gap-4">
        {mode === 'login' ? (
          <>
            <button type="button" onClick={() => go('signup')} className={linkClass}>
              Create an account
            </button>
            <button type="button" onClick={() => go('forgot')} className={linkClass}>
              Forgot password?
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (mode !== 'confirm') return go('login');
              setMode('signup');
              setCode('');
              setError(null);
            }}
            className={linkClass}
          >
            {mode === 'confirm' ? '← Change email' : '← Back to sign in'}
          </button>
        )}
      </div>
    </div>
  );
}
