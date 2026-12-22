/**
 * Circle Auth Routes — Email / Social Login with Developer Controlled Wallets
 *
 * POST /auth/circle/register    — Register with email, get OTP sent
 * POST /auth/circle/verify-otp  — Verify OTP, create Circle wallet, issue JWT
 * POST /auth/circle/social      — Google social login (idToken → wallet + JWT)
 * GET  /auth/circle/me          — Current session info
 *
 * Each user gets a Circle-managed EVM wallet, and — when Solana is configured
 * (`isCircleSolanaConfigured()`) — a Circle-managed Solana wallet too, both
 * provisioned at sign-up. The server holds the signing keys via Circle's KMS;
 * users only need email/social credentials.
 */
import { Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import { issueSessionToken } from '../lib/siwe';
import {
  getOrCreateWallet,
  getUserWallet,
  isCircleConfigured,
  isFirestoreAlreadyExists,
  type CircleWallet,
} from '../lib/circle-wallets';
import { getOrCreateSolanaWallet, isCircleSolanaConfigured } from '../lib/circle-solana';
import { verifyGoogleIdToken, isGoogleOAuthConfigured } from '../lib/oauth-verify';
import { sendOtpEmail, isEmailConfigured } from '../lib/email';
import { recordAuthEvent } from '../lib/metrics';
import { db, firebaseAvailable } from '../lib/firebase';
import { recordLogin } from '../lib/record-login';
import crypto from 'node:crypto';

export const circleAuthRoutes = new Hono();

const IS_DEV_OR_TEST = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
const IS_PRODUCTION = !IS_DEV_OR_TEST;
// Cookie name predates the SIWE → Circle DCW migration. Keeping it as
// `siwe-session` so existing live sessions don't get force-logged-out on
// deploy; rename only via a dual-read transition (server reads both, client
// writes new) if that becomes worth doing.
const COOKIE_NAME = 'siwe-session';
const COOKIE_MAX_AGE = 24 * 60 * 60;

// ── OTP storage ─────────────────────────────────────────────────────────────

const OTP_TTL = 5 * 60 * 1000; // 5 minutes
const OTP_LENGTH = 6;
const OTP_ISSUE_WINDOW_MS = 15 * 60 * 1000; // 15-min rolling issuance cap
const OTP_ISSUE_MAX = 3; // max OTP emails per 15 min per email
const OTP_VERIFY_MAX = 5; // max failed guesses per email per issuance window

// HMAC key for OTP hashing — reuses SIWE_JWT_SECRET so we don't introduce a
// new secret to rotate. Falls back to a random per-process key in dev so
// tests still work without real config.
const OTP_HMAC_KEY = process.env.SIWE_JWT_SECRET ?? crypto.randomBytes(32).toString('hex');

function hashOTP(code: string, email: string): string {
  return crypto.createHmac('sha256', OTP_HMAC_KEY).update(`${email}:${code}`).digest('hex');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return crypto.timingSafeEqual(ab, bb);
}

// In-memory OTP store (local dev fallback). `code` here is already the hash.
interface OTPRecord {
  hash: string;
  expiresAt: number;
  attempts: number;
  issuedAt: number;
}
const memOtps = new Map<string, OTPRecord>();
// Separate rolling-window issuance log per email (timestamps of each issue).
const memIssueLog = new Map<string, number[]>();
// Per-email guess budget that survives OTP re-issue.
const memAttemptBudget = new Map<string, { attempts: number; windowStart: number }>();
// Serialize issuance / verify for one email so concurrent requests cannot
// all observe the pre-write cap (CWE-362) on the in-memory path.
const emailLocks = new Map<string, Promise<void>>();

async function withEmailLock<T>(email: string, fn: () => Promise<T>): Promise<T> {
  const prev = emailLocks.get(email) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => next);
  emailLocks.set(email, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (emailLocks.get(email) === tail) emailLocks.delete(email);
  }
}

/** Completed per-email locks are removed so distinct addresses cannot grow the map. */
export function pendingEmailLockCount(): number {
  return emailLocks.size;
}

function freshAttempts(attempts: number, windowStart: number, now: number): number {
  if (!windowStart || now - windowStart >= OTP_ISSUE_WINDOW_MS) return 0;
  return attempts;
}

// Clean up expired OTPs + old issuance log entries.
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of memOtps) {
    if (now > val.expiresAt) memOtps.delete(key);
  }
  for (const [key, times] of memIssueLog) {
    const fresh = times.filter((t) => now - t < OTP_ISSUE_WINDOW_MS);
    if (fresh.length) memIssueLog.set(key, fresh);
    else memIssueLog.delete(key);
  }
  for (const [key, budget] of memAttemptBudget) {
    if (now - budget.windowStart >= OTP_ISSUE_WINDOW_MS) memAttemptBudget.delete(key);
  }
}, 60_000);

function generateOTP(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(OTP_LENGTH)))
    .map((b) => (b % 10).toString())
    .join('');
}

/**
 * Check the issuance cap, persist the new OTP, and record the issuance in one
 * critical section so concurrent register calls cannot all pass a cap of 3.
 * Returns false when the email is throttled.
 */
async function issueOTPAtomically(email: string, code: string): Promise<boolean> {
  const normalizedEmail = email.toLowerCase().trim();
  return withEmailLock(normalizedEmail, async () => {
    const now = Date.now();
    const expiresAt = now + OTP_TTL;
    const hash = hashOTP(code, normalizedEmail);

    if (firebaseAvailable) {
      const issueRef = db.collection('authOTPIssuances').doc(normalizedEmail);
      const otpRef = db.collection('authOTPs').doc(normalizedEmail);
      return db.runTransaction<boolean>(async (tx) => {
        const issueDoc = await tx.get(issueRef);
        const data = issueDoc.exists ? issueDoc.data()! : {};
        const raw = Array.isArray(data.timestamps) ? data.timestamps : [];
        const fresh = raw.filter(
          (t: unknown): t is number => typeof t === 'number' && now - t < OTP_ISSUE_WINDOW_MS
        );
        if (fresh.length >= OTP_ISSUE_MAX) return false;
        fresh.push(now);
        const attempts = freshAttempts(
          typeof data.attempts === 'number' ? data.attempts : 0,
          typeof data.attemptWindowStart === 'number' ? data.attemptWindowStart : 0,
          now
        );
        const attemptWindowStart =
          typeof data.attemptWindowStart === 'number' &&
          now - data.attemptWindowStart < OTP_ISSUE_WINDOW_MS
            ? data.attemptWindowStart
            : now;
        tx.set(issueRef, {
          timestamps: fresh,
          attempts,
          attemptWindowStart,
          updatedAt: new Date(),
          expiresAt: new Date(now + OTP_ISSUE_WINDOW_MS),
        });
        tx.set(otpRef, {
          hash,
          expiresAt: new Date(expiresAt),
          attempts,
          createdAt: new Date(),
        });
        return true;
      });
    }

    const all = memIssueLog.get(normalizedEmail) ?? [];
    const fresh = all.filter((t) => now - t < OTP_ISSUE_WINDOW_MS);
    if (fresh.length >= OTP_ISSUE_MAX) return false;
    fresh.push(now);
    memIssueLog.set(normalizedEmail, fresh);
    const budget = memAttemptBudget.get(normalizedEmail);
    const attempts = freshAttempts(budget?.attempts ?? 0, budget?.windowStart ?? 0, now);
    if (!budget || now - budget.windowStart >= OTP_ISSUE_WINDOW_MS) {
      memAttemptBudget.set(normalizedEmail, { attempts, windowStart: now });
    }
    memOtps.set(normalizedEmail, {
      hash,
      expiresAt,
      attempts,
      issuedAt: now,
    });
    return true;
  });
}

async function verifyOTP(email: string, code: string): Promise<boolean> {
  const normalizedEmail = email.toLowerCase().trim();
  const candidate = hashOTP(code, normalizedEmail);

  if (firebaseAvailable) {
    const ref = db.collection('authOTPs').doc(normalizedEmail);
    // F7: read → check → increment must be atomic. The previous get()+update()
    // let concurrent verify requests each observe the same `attempts` value and
    // all slip past the `>= 5` gate, diluting the per-OTP brute-force cap.
    // Running it in a transaction serialises those attempts.
    const budgetRef = db.collection('authOTPIssuances').doc(normalizedEmail);
    return db.runTransaction<boolean>(async (tx) => {
      const doc = await tx.get(ref);
      const budgetDoc = await tx.get(budgetRef);
      if (!doc.exists) return false;

      const data = doc.data()!;
      const budget = budgetDoc.exists ? budgetDoc.data()! : {};
      const now = Date.now();
      const attempts = freshAttempts(
        typeof budget.attempts === 'number' ? budget.attempts : (data.attempts ?? 0),
        typeof budget.attemptWindowStart === 'number' ? budget.attemptWindowStart : 0,
        now
      );
      if (attempts >= OTP_VERIFY_MAX) {
        tx.delete(ref);
        return false;
      }
      if (new Date() > data.expiresAt.toDate()) {
        tx.delete(ref);
        return false;
      }
      // Legacy plaintext migration: if an old doc still has `code`, compare
      // against it once so active OTPs survive the deploy. Safe to remove after
      // 5 min (OTP TTL) post-deploy.
      const stored: string | undefined = data.hash ?? data.code;
      if (!stored || !constantTimeEqual(stored, data.hash ? candidate : code)) {
        const nextAttempts = attempts + 1;
        const windowStart =
          typeof budget.attemptWindowStart === 'number' &&
          now - budget.attemptWindowStart < OTP_ISSUE_WINDOW_MS
            ? budget.attemptWindowStart
            : now;
        tx.update(ref, { attempts: nextAttempts });
        tx.set(
          budgetRef,
          {
            timestamps: Array.isArray(budget.timestamps) ? budget.timestamps : [],
            attempts: nextAttempts,
            attemptWindowStart: windowStart,
            updatedAt: new Date(),
          },
          { merge: true }
        );
        return false;
      }

      tx.delete(ref);
      tx.set(
        budgetRef,
        {
          attempts: 0,
          attemptWindowStart: now,
          updatedAt: new Date(),
        },
        { merge: true }
      );
      return true;
    });
  }

  const entry = memOtps.get(normalizedEmail);
  if (!entry) return false;
  const now = Date.now();
  const budget = memAttemptBudget.get(normalizedEmail);
  const attempts = freshAttempts(budget?.attempts ?? entry.attempts, budget?.windowStart ?? 0, now);
  if (attempts >= OTP_VERIFY_MAX || Date.now() > entry.expiresAt) {
    memOtps.delete(normalizedEmail);
    return false;
  }
  if (!constantTimeEqual(entry.hash, candidate)) {
    const next = attempts + 1;
    entry.attempts = next;
    memAttemptBudget.set(normalizedEmail, {
      attempts: next,
      windowStart:
        budget && now - budget.windowStart < OTP_ISSUE_WINDOW_MS ? budget.windowStart : now,
    });
    return false;
  }
  memOtps.delete(normalizedEmail);
  memAttemptBudget.delete(normalizedEmail);
  return true;
}

// ── User accounts ───────────────────────────────────────────────────────────

interface UserAccount {
  email: string;
  walletAddress: string;
  walletId: string;
  provider: 'email' | 'google';
  createdAt: Date;
}

/**
 * Two concurrent logins for the same email must end up on the same wallet.
 * `getOrCreateWallet` handles Circle-wallet-side dedup; here we dedup the
 * UserAccount write by using `create()` as a compare-and-set — it rejects
 * with ALREADY_EXISTS (gRPC code 6) on race, in which case we read the
 * winner's doc and return that.
 */
function walletFromAccount(account: UserAccount, fallback?: CircleWallet | null): CircleWallet {
  return {
    walletId: account.walletId,
    address: account.walletAddress,
    blockchain: fallback?.blockchain ?? 'ETH-SEPOLIA',
  };
}

export async function getOrCreateUserAccount(
  email: string,
  provider: 'email' | 'google' = 'email'
): Promise<{
  account: UserAccount;
  wallet: CircleWallet;
}> {
  const normalizedEmail = email.toLowerCase().trim();
  const userId = `email:${normalizedEmail}`;

  if (firebaseAvailable) {
    const ref = db.collection('userAccounts').doc(normalizedEmail);
    const existing = await ref.get();
    if (existing.exists) {
      const account = existing.data() as UserAccount;
      const mapped = await getOrCreateWallet(userId);
      // Session identity is the account's recorded wallet. A replica race
      // must not issue a JWT for a different address than userAccounts.
      if (
        mapped.walletId === account.walletId &&
        mapped.address.toLowerCase() === account.walletAddress.toLowerCase()
      ) {
        return { account, wallet: mapped };
      }
      return { account, wallet: walletFromAccount(account, mapped) };
    }

    const wallet = await getOrCreateWallet(userId);
    const account: UserAccount = {
      email: normalizedEmail,
      walletAddress: wallet.address,
      walletId: wallet.walletId,
      provider,
      createdAt: new Date(),
    };

    try {
      await ref.create(account);
      return { account, wallet };
    } catch (err: unknown) {
      if (isFirestoreAlreadyExists(err)) {
        const winner = await ref.get();
        if (winner.exists) {
          const winningAccount = winner.data() as UserAccount;
          const winningMapped = await getUserWallet(userId);
          return {
            account: winningAccount,
            wallet: walletFromAccount(winningAccount, winningMapped),
          };
        }
      }
      throw err;
    }
  }

  // Dev/test fallback — no Firestore, no cross-request race.
  const wallet = await getOrCreateWallet(userId);
  const account: UserAccount = {
    email: normalizedEmail,
    walletAddress: wallet.address,
    walletId: wallet.walletId,
    provider,
    createdAt: new Date(),
  };
  return { account, wallet };
}

/**
 * Provision the user's Circle DCW Solana wallet at sign-up, alongside the EVM
 * one. Keyed by the lowercased EVM address so it's the same wallet the lazy
 * `GET /api/solana/wallet` path resolves (`auth.user.uid` = `sub.toLowerCase()`).
 * Idempotent, so calling it on every login also backfills pre-existing users.
 *
 * Non-fatal: a Circle outage / rate-limit here must not block login. On failure
 * the session just ships without a `sol` claim and the lazy path retries later.
 * Returns the Solana address, or undefined when Solana isn't configured / failed.
 */
async function provisionSolanaWalletAtSignup(evmAddress: string): Promise<string | undefined> {
  if (!isCircleSolanaConfigured()) return undefined;
  try {
    const solWallet = await getOrCreateSolanaWallet(evmAddress.toLowerCase());
    return solWallet.address;
  } catch (err) {
    console.error('[AUTH] Solana wallet provisioning failed (non-fatal):', err);
    return undefined;
  }
}

/**
 * Record the session in the `users` / `walletLogins` analytics collections so
 * `/admin/dashboard` counts this signup. Non-fatal: a Firestore hiccup here
 * must not block login — the client `trackWalletLogin` call is a backstop.
 */
async function recordLoginAtAuth(
  evmAddress: string,
  email: string,
  provider: 'email' | 'google'
): Promise<void> {
  try {
    await recordLogin({ address: evmAddress, email, provider, connector: provider });
  } catch (err) {
    console.error('[AUTH] recordLogin failed (non-fatal):', err);
  }
}

// ── Cookie helpers ──────────────────────────────────────────────────────────

function setSessionCookie(c: any, token: string) {
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    secure: IS_PRODUCTION,
    sameSite: IS_DEV_OR_TEST ? 'Lax' : 'Strict',
    path: '/',
    maxAge: COOKIE_MAX_AGE,
  });
}

// ── Routes ──────────────────────────────────────────────────────────────────

/**
 * POST /auth/circle/register
 *
 * Send an OTP to the user's email. Creates the account + wallet on verify.
 */
circleAuthRoutes.post('/register', async (c) => {
  if (!isCircleConfigured()) {
    return c.json({ error: 'Circle wallets not configured' }, 503);
  }

  const body = await c.req.json<{ email: string }>();
  const email = body.email?.toLowerCase().trim();

  if (!email || !email.includes('@') || email.length > 255) {
    return c.json({ error: 'Invalid email address' }, 400);
  }

  try {
    // Per-email issuance cap — prevents email bombing + verifier brute-force
    // via repeated re-issues. Return 200 with the same success shape so the
    // response doesn't double as an account-existence oracle.
    const otp = generateOTP();
    if (!(await issueOTPAtomically(email, otp))) {
      recordAuthEvent('circle_register', 'failure');
      return c.json({ ok: true, email, throttled: true });
    }

    // Dev/test: log the OTP and echo it in the response so we can drive the
    // flow without an email provider during local work + vitest.
    if (IS_DEV_OR_TEST) {
      console.log(`[AUTH] OTP for ${email}: ${otp}`);
      return c.json({ ok: true, email, _devOtp: otp });
    }

    // Production: deliver via Resend. Fail hard rather than silently accept —
    // if email is broken, the user will never see a code and assumes the
    // product is broken. Surfacing the error lets us react immediately.
    if (!isEmailConfigured()) {
      recordAuthEvent('circle_register', 'failure');
      console.error('[AUTH] RESEND_API_KEY not set; cannot deliver OTP');
      return c.json({ error: 'Email delivery not configured' }, 503);
    }

    try {
      await sendOtpEmail(email, otp);
    } catch (err) {
      recordAuthEvent('circle_register', 'failure');
      console.error('[AUTH] email send failed:', err);
      return c.json({ error: 'Failed to send verification code' }, 502);
    }

    recordAuthEvent('circle_register', 'success');
    return c.json({ ok: true, email });
  } catch (err) {
    recordAuthEvent('circle_register', 'failure');
    console.error('[AUTH] OTP generation failed:', err);
    return c.json({ error: 'Failed to send verification code' }, 500);
  }
});

/**
 * POST /auth/circle/verify-otp
 *
 * Verify the OTP, create wallet if needed, issue JWT session.
 */
circleAuthRoutes.post('/verify-otp', async (c) => {
  if (!isCircleConfigured()) {
    return c.json({ error: 'Circle wallets not configured' }, 503);
  }

  const body = await c.req.json<{ email: string; code: string }>();
  const email = body.email?.toLowerCase().trim();
  const code = body.code?.trim();

  if (!email || !code) {
    return c.json({ error: 'Email and code are required' }, 400);
  }

  try {
    const valid = await verifyOTP(email, code);
    if (!valid) {
      recordAuthEvent('circle_verify', 'failure');
      return c.json({ error: 'Invalid or expired verification code' }, 401);
    }

    // Create or retrieve the user's Circle EVM wallet.
    const { account, wallet } = await getOrCreateUserAccount(email, 'email');

    // Provision the Solana wallet at sign-up too (non-fatal, gated on config).
    const solanaAddress = await provisionSolanaWalletAtSignup(wallet.address);

    // Land this signup in the `users` collection server-side (non-fatal).
    await recordLoginAtAuth(wallet.address, email, 'email');

    // Issue JWT — EVM address as the session subject, Solana address as a claim.
    const token = await issueSessionToken(wallet.address, solanaAddress ? { solanaAddress } : {});
    setSessionCookie(c, token);

    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString());

    recordAuthEvent('circle_verify', 'success');

    // PostHog tracking
    void import('../lib/analytics').then(({ captureServerEvent }) =>
      captureServerEvent('auth:circle_login', {
        distinctId: wallet.address,
        provider: 'email',
        email,
      })
    );

    // Native mobile clients have no cookie jar — echo the bearer token in
    // the body when the client identifies itself. Web clients omit the
    // header and continue to rely on the httpOnly cookie.
    const isMobile = c.req.header('x-mobile-client') === '1';
    return c.json({
      address: wallet.address,
      email,
      walletId: wallet.walletId,
      expiresAt: payload.exp * 1000,
      ...(solanaAddress ? { solanaAddress } : {}),
      ...(isMobile ? { token } : {}),
    });
  } catch (err) {
    recordAuthEvent('circle_verify', 'failure');
    console.error('[AUTH] Circle verify-otp failed:', err);
    return c.json({ error: 'Verification failed' }, 500);
  }
});

/**
 * POST /auth/circle/social
 *
 * Social login — the client performs Google OAuth and posts the
 * resulting ID token here. We verify it server-side against the provider's
 * JWKS before issuing a wallet/session, so a caller cannot simply POST
 * { email: "victim@example.com" } to take over an account.
 */
circleAuthRoutes.post('/social', async (c) => {
  if (!isCircleConfigured()) {
    return c.json({ error: 'Circle wallets not configured' }, 503);
  }

  const body = await c.req.json<{
    provider: 'google';
    idToken?: string;
  }>();

  const provider = body.provider;
  const idToken = body.idToken?.trim();

  if (provider !== 'google') {
    return c.json({ error: 'provider must be "google"' }, 400);
  }
  if (!idToken) {
    return c.json({ error: 'idToken is required' }, 400);
  }
  if (!isGoogleOAuthConfigured()) {
    return c.json({ error: 'Google OAuth not configured on this server' }, 503);
  }

  let verified;
  try {
    verified = await verifyGoogleIdToken(idToken);
  } catch (err) {
    recordAuthEvent('circle_social', 'failure');
    const message = err instanceof Error ? err.message : 'idToken verification failed';
    console.warn('[AUTH] social idToken rejected:', message);
    return c.json({ error: 'Invalid idToken' }, 401);
  }

  if (!verified.emailVerified) {
    recordAuthEvent('circle_social', 'failure');
    return c.json({ error: 'Email is not verified by provider' }, 401);
  }

  const email = verified.email;

  try {
    const { account, wallet } = await getOrCreateUserAccount(email, provider);

    // Provision the Solana wallet at sign-up too (non-fatal, gated on config).
    const solanaAddress = await provisionSolanaWalletAtSignup(wallet.address);

    // Land this signup in the `users` collection server-side (non-fatal).
    await recordLoginAtAuth(wallet.address, email, provider);

    const token = await issueSessionToken(wallet.address, solanaAddress ? { solanaAddress } : {});
    setSessionCookie(c, token);

    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString());

    recordAuthEvent('circle_social', 'success');

    void import('../lib/analytics').then(({ captureServerEvent }) =>
      captureServerEvent('auth:circle_login', {
        distinctId: wallet.address,
        provider,
        email,
      })
    );

    const isMobile = c.req.header('x-mobile-client') === '1';
    return c.json({
      address: wallet.address,
      email,
      walletId: wallet.walletId,
      expiresAt: payload.exp * 1000,
      ...(solanaAddress ? { solanaAddress } : {}),
      ...(isMobile ? { token } : {}),
    });
  } catch (err) {
    recordAuthEvent('circle_social', 'failure');
    console.error('[AUTH] Circle social login failed:', err);
    return c.json({ error: 'Social login failed' }, 500);
  }
});
