/**
 * Sign-in routes.
 *
 * GET  /auth/methods        Which sign-in methods this server offers
 * POST /auth/email/start    Email a 6-digit code
 * POST /auth/email/verify   Check the code, open a session
 * POST /auth/phone/signup   Open an account with a phone number and password
 * POST /auth/phone/login    Phone number and password, opens a session
 * POST /auth/phone/reset/*  Reset the password with a code to the recovery email
 * POST /auth/phone/recovery/start  Email a code that confirms a recovery email
 * GET  /auth/phone/recovery Signed in: the account's recovery email
 * POST /auth/phone/recovery Signed in: change it, after checking the password
 * POST /auth/google         Google ID token, opens a session
 *
 * The first email or Google sign-in creates the account. See lib/accounts.ts.
 */
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import crypto from 'node:crypto';
import { verifyAuth } from '../lib/auth';
import { issueSessionToken } from '../lib/session';
import {
  createPhoneAccount,
  findPhoneAccount,
  findPhoneAccountById,
  getOrCreateAccount,
  normalizePhone,
  parseEmail,
  setPhonePassword,
  setRecoveryEmail,
  type AccountContact,
  type LoginProvider,
  type UserAccount,
} from '../lib/accounts';
import { checksumAccountId } from '../lib/account-id';
import { verifyGoogleIdToken, isGoogleOAuthConfigured } from '../lib/oauth-verify';
import { sendOtpEmail, isEmailConfigured } from '../lib/email';
import { hashPassword, passwordProblem, PASSWORD_MAX, verifyPassword } from '../lib/password';
import { clearPasswordAttempts, takePasswordAttempt } from '../lib/password-attempts';
import { recordAuthEvent } from '../lib/metrics';
import { db, firebaseAvailable } from '../lib/firebase';
import { recordLogin } from '../lib/record-login';

export const loginRoutes = new Hono();

const IS_DEV_OR_TEST = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
const IS_PRODUCTION = !IS_DEV_OR_TEST;
// Named for the old wallet sign-in. Renaming it would sign everyone out.
const COOKIE_NAME = 'siwe-session';
const COOKIE_MAX_AGE = 24 * 60 * 60;

// ── OTP storage ─────────────────────────────────────────────────────────────

const OTP_TTL = 5 * 60 * 1000; // 5 minutes
const OTP_LENGTH = 6;
const OTP_ISSUE_WINDOW_MS = 15 * 60 * 1000; // 15-min rolling issuance cap
const OTP_ISSUE_MAX = 3; // max codes sent per 15 min per email or phone account
const OTP_VERIFY_MAX = 5; // max failed guesses per email per issuance window

// HMAC key for OTP hashing — reuses the session secret (SIWE_JWT_SECRET) so we don't introduce a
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
async function issueOTPAtomically(identifier: string, code: string): Promise<boolean> {
  const key = identifier.toLowerCase().trim();
  return withEmailLock(key, async () => {
    const now = Date.now();
    const expiresAt = now + OTP_TTL;
    const hash = hashOTP(code, key);

    if (firebaseAvailable) {
      const issueRef = db.collection('authOTPIssuances').doc(key);
      const otpRef = db.collection('authOTPs').doc(key);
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

    const all = memIssueLog.get(key) ?? [];
    const fresh = all.filter((t) => now - t < OTP_ISSUE_WINDOW_MS);
    if (fresh.length >= OTP_ISSUE_MAX) return false;
    fresh.push(now);
    memIssueLog.set(key, fresh);
    const budget = memAttemptBudget.get(key);
    const attempts = freshAttempts(budget?.attempts ?? 0, budget?.windowStart ?? 0, now);
    if (!budget || now - budget.windowStart >= OTP_ISSUE_WINDOW_MS) {
      memAttemptBudget.set(key, { attempts, windowStart: now });
    }
    memOtps.set(key, {
      hash,
      expiresAt,
      attempts,
      issuedAt: now,
    });
    return true;
  });
}

/** Make a code that was already sent stop working. */
async function cancelOTP(identifier: string): Promise<void> {
  const key = identifier.toLowerCase().trim();
  if (firebaseAvailable) await db.collection('authOTPs').doc(key).delete();
  else memOtps.delete(key);
}

/** `identifier` is an email, or `reset:+…` for a phone account's password reset. */
async function verifyOTP(identifier: string, code: string): Promise<boolean> {
  const key = identifier.toLowerCase().trim();
  const candidate = hashOTP(code, key);

  if (firebaseAvailable) {
    const ref = db.collection('authOTPs').doc(key);
    // F7: read → check → increment must be atomic. The previous get()+update()
    // let concurrent verify requests each observe the same `attempts` value and
    // all slip past the `>= 5` gate, diluting the per-OTP brute-force cap.
    // Running it in a transaction serialises those attempts.
    const budgetRef = db.collection('authOTPIssuances').doc(key);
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

  const entry = memOtps.get(key);
  if (!entry) return false;
  const now = Date.now();
  const budget = memAttemptBudget.get(key);
  const attempts = freshAttempts(budget?.attempts ?? entry.attempts, budget?.windowStart ?? 0, now);
  if (attempts >= OTP_VERIFY_MAX || Date.now() > entry.expiresAt) {
    memOtps.delete(key);
    return false;
  }
  if (!constantTimeEqual(entry.hash, candidate)) {
    const next = attempts + 1;
    entry.attempts = next;
    memAttemptBudget.set(key, {
      attempts: next,
      windowStart:
        budget && now - budget.windowStart < OTP_ISSUE_WINDOW_MS ? budget.windowStart : now,
    });
    return false;
  }
  memOtps.delete(key);
  memAttemptBudget.delete(key);
  return true;
}

// ── Session ─────────────────────────────────────────────────────────────────

/** Open a session for an account and answer the client. */
async function openSession(
  c: Context,
  account: UserAccount,
  contact: AccountContact,
  provider: LoginProvider
) {
  const address = checksumAccountId(account.walletAddress);
  const email = 'email' in contact ? contact.email : undefined;
  const phone = 'phone' in contact ? contact.phone : undefined;

  // Puts the sign-up in `users` and grants the welcome credits. A database
  // hiccup here must not block sign-in; the reconcile job repairs the row.
  try {
    await recordLogin({
      address,
      email,
      phone,
      recoveryEmail: account.recoveryEmail,
      provider,
      connector: provider,
    });
  } catch (err) {
    console.error('[auth] recordLogin failed (non-fatal):', err);
  }

  const token = await issueSessionToken(address);
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    secure: IS_PRODUCTION,
    sameSite: IS_DEV_OR_TEST ? 'Lax' : 'Strict',
    path: '/',
    maxAge: COOKIE_MAX_AGE,
  });

  void import('../lib/analytics').then(({ captureServerEvent }) =>
    captureServerEvent('auth:login', { distinctId: address, provider })
  );

  const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64').toString());
  // Mobile clients have no cookie jar, so they get the token in the body.
  const isMobile = c.req.header('x-mobile-client') === '1';
  return c.json({
    address,
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    expiresAt: payload.exp * 1000,
    ...(isMobile ? { token } : {}),
  });
}

async function readJson(c: Context): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// ── Routes ──────────────────────────────────────────────────────────────────

loginRoutes.get('/methods', (c) =>
  c.json({
    email: IS_DEV_OR_TEST || isEmailConfigured(),
    phone: true,
    google: isGoogleOAuthConfigured(),
  })
);

async function startEmail(c: Context) {
  const email = parseEmail((await readJson(c)).email);
  if (!email) return c.json({ error: 'Invalid email address' }, 400);
  if (IS_PRODUCTION && !isEmailConfigured()) {
    recordAuthEvent('email_start', 'failure');
    console.error('[auth] RESEND_API_KEY not set; cannot send sign-in codes');
    return c.json({ error: 'Email sign-in is not available right now' }, 503);
  }

  try {
    // Answer 200 when throttled, in the same shape, so the response does not
    // reveal whether an account exists.
    const code = generateOTP();
    if (!(await issueOTPAtomically(email, code))) {
      recordAuthEvent('email_start', 'failure');
      return c.json({ ok: true, email, throttled: true });
    }
    // Dev and tests have no email provider, so the code goes in the response.
    if (IS_DEV_OR_TEST) return c.json({ ok: true, email, _devOtp: code });

    await sendOtpEmail(email, code);
    recordAuthEvent('email_start', 'success');
    return c.json({ ok: true, email });
  } catch (err) {
    recordAuthEvent('email_start', 'failure');
    console.error('[auth] sending the email code failed:', err);
    return c.json({ error: 'Failed to send verification code' }, 502);
  }
}

async function verifyEmail(c: Context) {
  const body = await readJson(c);
  const email = parseEmail(body.email);
  const code = text(body.code);
  if (!email || !code) return c.json({ error: 'Email and code are required' }, 400);

  try {
    if (!(await verifyOTP(email, code))) {
      recordAuthEvent('email_verify', 'failure');
      return c.json({ error: 'Invalid or expired verification code' }, 401);
    }
    const res = await openSession(
      c,
      await getOrCreateAccount({ email }, 'email'),
      { email },
      'email'
    );
    recordAuthEvent('email_verify', 'success');
    return res;
  } catch (err) {
    recordAuthEvent('email_verify', 'failure');
    console.error('[auth] email sign-in failed:', err);
    return c.json({ error: 'Verification failed' }, 500);
  }
}

loginRoutes.post('/email/start', startEmail);
loginRoutes.post('/email/verify', verifyEmail);

// ── Phone and password ──────────────────────────────────────────────────────
// We send no texts, so a number is a login name, not proof of who owns it.

const BAD_PHONE = 'Enter your phone number with its country code, like +1 555 010 0000';
const BAD_RECOVERY_EMAIL = 'Enter a valid recovery email. It is the only way to reset a password';
const NO_CODE = 'Enter the code we sent to your recovery email. No code? Sign up at loar.fun/login';
const BAD_CODE = 'Invalid or expired verification code';
const BAD_LOGIN = 'Wrong phone number or password';
const TOO_MANY = 'Too many tries for this number. Wait 15 minutes and try again';

/**
 * Code key for confirming a recovery email. The space keeps it apart from
 * sign-in codes: parseEmail never lets one through.
 */
const recoveryKey = (email: string): string => `recovery ${email}`;

/** The password exactly as typed: spaces count. */
const rawText = (value: unknown): string => (typeof value === 'string' ? value : '');

loginRoutes.post('/phone/signup', async (c) => {
  const body = await readJson(c);
  const phone = normalizePhone(text(body.phone));
  if (!phone) return c.json({ error: BAD_PHONE }, 400);
  const password = rawText(body.password);
  const problem = passwordProblem(password, phone);
  if (problem) return c.json({ error: problem }, 400);
  // TEMPORARY: the website live before PR #161 sends no `code` and its recovery
  // email is optional. Remove this once loar.fun serves the newer form.
  const oldForm = body.code === undefined;
  const recoveryEmail = parseEmail(body.recoveryEmail);
  if (!recoveryEmail && !(oldForm && !text(body.recoveryEmail))) {
    return c.json({ error: BAD_RECOVERY_EMAIL }, 400);
  }
  const code = text(body.code);
  if (!code && !oldForm) return c.json({ error: NO_CODE }, 400);

  try {
    // Checked first so a taken number does not use up the code.
    const taken = !!(await findPhoneAccount(phone));
    if (!taken && !oldForm && !(await verifyOTP(recoveryKey(recoveryEmail!), code))) {
      recordAuthEvent('phone_signup', 'failure');
      return c.json({ error: BAD_CODE }, 401);
    }
    const account = taken
      ? null
      : await createPhoneAccount({
          phone,
          passwordHash: await hashPassword(password),
          ...(recoveryEmail && { recoveryEmail }),
        });
    if (!account) {
      recordAuthEvent('phone_signup', 'failure');
      return c.json({ error: 'That number already has an account. Sign in instead' }, 409);
    }
    const res = await openSession(c, account, { phone }, 'phone');
    recordAuthEvent('phone_signup', 'success');
    return res;
  } catch (err) {
    recordAuthEvent('phone_signup', 'failure');
    console.error('[auth] phone sign-up failed:', err);
    return c.json({ error: 'Could not create the account' }, 500);
  }
});

loginRoutes.post('/phone/login', async (c) => {
  const body = await readJson(c);
  const phone = normalizePhone(text(body.phone));
  if (!phone) return c.json({ error: BAD_PHONE }, 400);
  const password = rawText(body.password);
  if (!password || password.length > PASSWORD_MAX) return c.json({ error: BAD_LOGIN }, 401);

  try {
    if (!(await takePasswordAttempt(phone))) {
      recordAuthEvent('phone_login', 'failure');
      return c.json({ error: TOO_MANY }, 429);
    }
    const account = await findPhoneAccount(phone);
    const valid = await verifyPassword(password, account?.passwordHash);
    if (!account || !valid) {
      recordAuthEvent('phone_login', 'failure');
      return c.json({ error: BAD_LOGIN }, 401);
    }
    await clearPasswordAttempts(phone);
    const res = await openSession(c, account, { phone }, 'phone');
    recordAuthEvent('phone_login', 'success');
    return res;
  } catch (err) {
    recordAuthEvent('phone_login', 'failure');
    console.error('[auth] phone sign-in failed:', err);
    return c.json({ error: 'Sign-in failed' }, 500);
  }
});

/**
 * Email a reset code to the account's recovery address. The answer is the same
 * whether or not the number has an account or a recovery email.
 */
loginRoutes.post('/phone/reset/start', async (c) => {
  const phone = normalizePhone(text((await readJson(c)).phone));
  if (!phone) return c.json({ error: BAD_PHONE }, 400);

  try {
    const code = generateOTP();
    if (!(await issueOTPAtomically(`reset:${phone}`, code))) {
      return c.json({ ok: true, phone, throttled: true });
    }
    if (IS_DEV_OR_TEST) return c.json({ ok: true, phone, _devOtp: code });

    const email = (await findPhoneAccount(phone))?.recoveryEmail;
    // Not awaited: waiting on the email provider would show that one exists.
    if (email && isEmailConfigured()) {
      sendOtpEmail(email, code, 'password reset').then(
        () => recordAuthEvent('phone_reset', 'success'),
        (err) => {
          recordAuthEvent('phone_reset', 'failure');
          console.error('[auth] sending the reset code failed:', err);
        }
      );
    }
    return c.json({ ok: true, phone });
  } catch (err) {
    console.error('[auth] password reset failed:', err);
    return c.json({ error: 'Could not start the password reset' }, 500);
  }
});

loginRoutes.post('/phone/reset/finish', async (c) => {
  const body = await readJson(c);
  const phone = normalizePhone(text(body.phone));
  const code = text(body.code);
  if (!phone || !code) return c.json({ error: 'Phone number and code are required' }, 400);
  const password = rawText(body.password);
  const problem = passwordProblem(password, phone);
  if (problem) return c.json({ error: problem }, 400);

  try {
    const valid = await verifyOTP(`reset:${phone}`, code);
    const account = valid ? await findPhoneAccount(phone) : null;
    // Without a recovery email no code was ever sent, so none can be right.
    if (!account?.recoveryEmail) {
      recordAuthEvent('phone_reset', 'failure');
      return c.json({ error: 'Invalid or expired verification code' }, 401);
    }
    await setPhonePassword(phone, await hashPassword(password));
    await clearPasswordAttempts(phone);
    return await openSession(c, account, { phone }, 'phone');
  } catch (err) {
    recordAuthEvent('phone_reset', 'failure');
    console.error('[auth] password reset failed:', err);
    return c.json({ error: 'Could not reset the password' }, 500);
  }
});

/** The account ID of a signed-in person. API keys don't count: they must not touch account recovery. */
async function sessionAccountId(c: Context): Promise<string | null> {
  const user = await verifyAuth(c.req.raw.headers, getCookie(c, COOKIE_NAME));
  return user && !user.apiKeyId ? user.uid : null;
}

loginRoutes.get('/phone/recovery', async (c) => {
  try {
    const id = await sessionAccountId(c);
    if (!id) return c.json({ error: 'Sign in first' }, 401);
    const account = await findPhoneAccountById(id);
    return c.json({
      phone: account?.phone ?? null,
      recoveryEmail: account?.recoveryEmail ?? null,
    });
  } catch (err) {
    console.error('[auth] loading the recovery email failed:', err);
    return c.json({ error: 'Could not load your account' }, 500);
  }
});

/** Email a code to an address before it becomes a recovery email, so a typo is caught. */
loginRoutes.post('/phone/recovery/start', async (c) => {
  const email = parseEmail((await readJson(c)).recoveryEmail);
  if (!email) return c.json({ error: BAD_RECOVERY_EMAIL }, 400);
  if (IS_PRODUCTION && !isEmailConfigured()) {
    console.error('[auth] RESEND_API_KEY not set; cannot confirm recovery emails');
    return c.json({ error: 'We can’t send emails right now. Try again later' }, 503);
  }
  try {
    const code = generateOTP();
    if (!(await issueOTPAtomically(recoveryKey(email), code))) {
      return c.json({ ok: true, throttled: true });
    }
    if (IS_DEV_OR_TEST) return c.json({ ok: true, _devOtp: code });
    await sendOtpEmail(email, code, 'recovery email');
    return c.json({ ok: true });
  } catch (err) {
    console.error('[auth] sending the recovery email code failed:', err);
    return c.json({ error: 'Could not send the code' }, 502);
  }
});

/**
 * Add or change the recovery email. Asks for the password, so someone who
 * finds a signed-in browser cannot take the account over. A wrong password is
 * 403, not 401: the session is fine.
 */
loginRoutes.post('/phone/recovery', async (c) => {
  const body = await readJson(c);
  try {
    const id = await sessionAccountId(c);
    if (!id) return c.json({ error: 'Sign in first' }, 401);
    const recoveryEmail = parseEmail(body.recoveryEmail);
    if (!recoveryEmail) return c.json({ error: BAD_RECOVERY_EMAIL }, 400);
    const code = text(body.code);
    if (!code) return c.json({ error: NO_CODE }, 400);
    const account = await findPhoneAccountById(id);
    if (!account?.phone) {
      return c.json({ error: 'Only phone accounts have a recovery email' }, 400);
    }
    const password = rawText(body.password);
    if (!password || password.length > PASSWORD_MAX) {
      return c.json({ error: 'Wrong password' }, 403);
    }
    if (!(await takePasswordAttempt(account.phone))) return c.json({ error: TOO_MANY }, 429);
    if (!(await verifyPassword(password, account.passwordHash))) {
      return c.json({ error: 'Wrong password' }, 403);
    }
    await clearPasswordAttempts(account.phone);
    // 400, not 401: the session is fine.
    if (!(await verifyOTP(recoveryKey(recoveryEmail), code))) {
      return c.json({ error: BAD_CODE }, 400);
    }
    await setRecoveryEmail(account.phone, recoveryEmail);
    // A reset code already sent went to the old address.
    await cancelOTP(`reset:${account.phone}`);
    return c.json({ phone: account.phone, recoveryEmail });
  } catch (err) {
    console.error('[auth] changing the recovery email failed:', err);
    return c.json({ error: 'Could not save the recovery email' }, 500);
  }
});

/**
 * Google sign-in. The browser posts Google's ID token and the email comes from
 * the verified token, never from the client, so nobody can claim an address.
 */
async function signInWithGoogle(c: Context) {
  const idToken = text((await readJson(c)).idToken);
  if (!idToken) return c.json({ error: 'idToken is required' }, 400);
  if (!isGoogleOAuthConfigured()) {
    return c.json({ error: 'Google sign-in is not available right now' }, 503);
  }

  let verified;
  try {
    verified = await verifyGoogleIdToken(idToken);
  } catch (err) {
    recordAuthEvent('google', 'failure');
    console.warn('[auth] Google idToken rejected:', err instanceof Error ? err.message : err);
    return c.json({ error: 'Invalid idToken' }, 401);
  }
  const email = parseEmail(verified.email);
  if (!verified.emailVerified || !email) {
    recordAuthEvent('google', 'failure');
    return c.json({ error: 'Email is not verified by provider' }, 401);
  }

  try {
    const res = await openSession(
      c,
      await getOrCreateAccount({ email }, 'google'),
      { email },
      'google'
    );
    recordAuthEvent('google', 'success');
    return res;
  } catch (err) {
    recordAuthEvent('google', 'failure');
    console.error('[auth] Google sign-in failed:', err);
    return c.json({ error: 'Google sign-in failed' }, 500);
  }
}

loginRoutes.post('/google', signInWithGoogle);

// Old paths, still called by tabs opened before this release and by the
// mobile app. Safe to remove once neither shows up in the logs.
loginRoutes.post('/circle/register', startEmail);
loginRoutes.post('/circle/verify-otp', verifyEmail);
loginRoutes.post('/circle/social', signInWithGoogle);
