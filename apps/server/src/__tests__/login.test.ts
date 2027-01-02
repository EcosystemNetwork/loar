/**
 * Sign-in routes: code hashing, the send and guess caps, and account creation
 * for email, and phone with a password. Firebase is mocked in setup.ts and below.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Hono } from 'hono';
import { decodeJwt } from 'jose';
import { db } from '../lib/firebase';
import { normalizePhone, parseEmail } from '../lib/accounts';
import { recordLogin } from '../lib/record-login';
import { hashPassword, verifyPassword } from '../lib/password';
import { loginRoutes, pendingEmailLockCount } from '../routes/login';

vi.mock('../lib/record-login', () => ({ recordLogin: vi.fn() }));
vi.mock('../lib/analytics', () => ({
  captureServerEvent: vi.fn(),
}));

const app = new Hono();
app.route('/auth', loginRoutes);

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(`/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}

/** Ask for a code and sign in with it. */
async function signIn(email: string) {
  const start = await post('/email/start', { email });
  return post('/email/verify', { email, code: start.body._devOtp });
}

// The default setup.ts firebase mock returns empty and fresh doc mocks on
// every `.doc(id)` call, which means attempts/state don't persist across
// `start` → `verify`. For these tests we track OTP docs in a real Map.
function installStore() {
  const otpStore = new Map<string, any>();
  const issuanceDocs = new Map<string, any>();
  const userAccountDocs = new Map<string, any>();
  const legacyWallets = new Map<string, any>();
  const passwordAttempts = new Map<string, any>();

  (db as any).collection = vi.fn().mockImplementation((name: string) => {
    if (name === 'authOTPs') {
      return {
        doc: (id: string) => ({
          get: vi.fn().mockImplementation(async () => {
            const val = otpStore.get(id);
            return {
              exists: !!val,
              data: () => val,
            };
          }),
          set: vi.fn().mockImplementation(async (val: any) => {
            // Convert the Date expiresAt to something that has `.toDate()`
            otpStore.set(id, {
              ...val,
              expiresAt: { toDate: () => val.expiresAt },
            });
          }),
          update: vi.fn().mockImplementation(async (patch: any) => {
            const cur = otpStore.get(id);
            if (cur) otpStore.set(id, { ...cur, ...patch });
          }),
          delete: vi.fn().mockImplementation(async () => {
            otpStore.delete(id);
          }),
        }),
      };
    }
    if (name === 'authOTPIssuances') {
      return {
        doc: (id: string) => ({
          get: vi.fn().mockImplementation(async () => {
            const val = issuanceDocs.get(id);
            return { exists: !!val, data: () => val };
          }),
          set: vi.fn().mockImplementation(async (val: any, opts?: { merge?: boolean }) => {
            const prev = opts?.merge ? (issuanceDocs.get(id) ?? {}) : {};
            issuanceDocs.set(id, { ...prev, ...val });
          }),
        }),
      };
    }
    if (name === 'userAccounts') {
      return {
        where: (field: string, _op: string, value: unknown) => ({
          limit: () => ({
            get: async () => ({
              docs: [...userAccountDocs.values()]
                .filter((d) => d[field] === value)
                .map((d) => ({ data: () => d })),
            }),
          }),
        }),
        doc: (id: string) => ({
          get: vi.fn().mockImplementation(async () => {
            const val = userAccountDocs.get(id);
            return { exists: !!val, data: () => val };
          }),
          set: vi.fn().mockImplementation(async (val: any) => {
            userAccountDocs.set(id, val);
          }),
          update: vi.fn().mockImplementation(async (patch: any) => {
            userAccountDocs.set(id, { ...userAccountDocs.get(id), ...patch });
          }),
          create: vi.fn().mockImplementation(async (val: any) => {
            if (userAccountDocs.has(id)) {
              const err: any = new Error('ALREADY_EXISTS');
              err.code = 6;
              throw err;
            }
            userAccountDocs.set(id, val);
          }),
        }),
      };
    }
    if (name === 'authPasswordAttempts') {
      return {
        doc: (id: string) => ({
          get: async () => ({
            exists: passwordAttempts.has(id),
            data: () => passwordAttempts.get(id),
          }),
          set: async (val: any) => void passwordAttempts.set(id, val),
          delete: async () => void passwordAttempts.delete(id),
        }),
      };
    }
    if (name === 'circleWallets') {
      return {
        doc: (id: string) => ({
          get: vi.fn().mockImplementation(async () => ({
            exists: legacyWallets.has(id),
            data: () => legacyWallets.get(id),
          })),
        }),
      };
    }
    // Default empty
    return {
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnValue({
        get: vi.fn().mockResolvedValue({ empty: true, docs: [], size: 0 }),
      }),
      add: vi.fn().mockResolvedValue({ id: 'mock-id' }),
      doc: (_id: string) => ({
        get: vi.fn().mockResolvedValue({ exists: false, data: () => null }),
        set: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        create: vi.fn(),
      }),
    };
  });

  // verifyOTP now runs its read→check→increment inside db.runTransaction (F7).
  // Delegate the tx ops to whatever doc mock the caller resolved so the
  // stateful otpStore above still drives the assertions.
  (db as any).runTransaction = vi.fn().mockImplementation(async (fn: any) =>
    fn({
      get: (ref: any) => ref.get(),
      set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
      update: (ref: any, data: any) => ref.update(data),
      delete: (ref: any) => ref.delete(),
    })
  );

  return { otpStore, issuanceDocs, userAccountDocs, legacyWallets };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('email sign-in', () => {
  it('sends a code, opens a session and creates the account', async () => {
    const { userAccountDocs } = installStore();
    const start = await post('/email/start', { email: ' Alice@Example.com ' });
    expect(start.status).toBe(200);
    expect(start.body._devOtp).toMatch(/^\d{6}$/);

    const verify = await post('/email/verify', {
      email: 'alice@example.com',
      code: start.body._devOtp,
    });
    expect(verify.status).toBe(200);
    expect(verify.body.email).toBe('alice@example.com');
    expect(verify.body.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(verify.body.token).toBeUndefined();
    expect(verify.headers.get('set-cookie')).toMatch(/^siwe-session=.*HttpOnly/);
    expect(userAccountDocs.get('alice@example.com')).toMatchObject({ provider: 'email' });
  });

  it('gives a returning person the same account', async () => {
    installStore();
    const first = await signIn('again@example.com');
    const second = await signIn('again@example.com');
    expect(second.body.address).toBe(first.body.address);
  });

  it('keeps the ID of an account made before this login', async () => {
    const { userAccountDocs } = installStore();
    const id = '0x' + 'ab'.repeat(20);
    userAccountDocs.set('old@example.com', { email: 'old@example.com', walletAddress: id });
    const res = await signIn('old@example.com');
    expect(res.body.address.toLowerCase()).toBe(id);
  });

  it('recovers the ID of an old sign-up that never got an account record', async () => {
    const { legacyWallets } = installStore();
    const id = '0x' + 'cd'.repeat(20);
    legacyWallets.set('email:half@example.com', { address: id });
    const res = await signIn('half@example.com');
    expect(res.body.address.toLowerCase()).toBe(id);
  });

  it('gives mobile clients the token in the body', async () => {
    installStore();
    const start = await post('/email/start', { email: 'm@example.com' });
    const res = await post(
      '/email/verify',
      { email: 'm@example.com', code: start.body._devOtp },
      { 'x-mobile-client': '1' }
    );
    expect(decodeJwt(res.body.token).sub).toBe(res.body.address);
  });

  it('still answers on the old paths', async () => {
    installStore();
    const start = await post('/circle/register', { email: 'tab@example.com' });
    const res = await post('/circle/verify-otp', {
      email: 'tab@example.com',
      code: start.body._devOtp,
    });
    expect(res.status).toBe(200);
  });

  it('rejects a wrong code with 401', async () => {
    installStore();
    await post('/email/start', { email: 'bob@example.com' });
    // Codes are digits only, so this can never be the right one.
    const wrong = await post('/email/verify', { email: 'bob@example.com', code: 'xxxxxx' });
    expect(wrong.status).toBe(401);
  });

  it('stores the code hashed', async () => {
    const { otpStore } = installStore();
    const { body } = await post('/email/start', { email: 'carol@example.com' });
    const stored = otpStore.get('carol@example.com');
    expect(stored.code).toBeUndefined();
    expect(stored.hash).not.toContain(body._devOtp);
    expect(stored.hash.length).toBeGreaterThan(16);
  });

  it('sends at most 3 codes per 15 minutes, also when asked all at once', async () => {
    installStore();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => post('/email/start', { email: 'race@example.com' }))
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body._devOtp)).toHaveLength(3);
    expect(results.filter((r) => r.body.throttled && !r.body._devOtp)).toHaveLength(7);
    expect(pendingEmailLockCount()).toBe(0);
  });

  it('does not reset the guess budget when a new code is sent', async () => {
    installStore();
    const email = 'budget@example.com';
    await post('/email/start', { email });
    for (let i = 0; i < 5; i++) {
      expect((await post('/email/verify', { email, code: 'xxxxxx' })).status).toBe(401);
    }
    expect((await signIn(email)).status).toBe(401);
  });

  it('returns the winning account when two first sign-ins race', async () => {
    const { userAccountDocs } = installStore();
    const [a, b] = await Promise.all([
      import('../lib/accounts').then((m) =>
        m.getOrCreateAccount({ email: 'r@example.com' }, 'email')
      ),
      import('../lib/accounts').then((m) =>
        m.getOrCreateAccount({ email: 'r@example.com' }, 'google')
      ),
    ]);
    expect(a.walletAddress).toBe(b.walletAddress);
    expect(userAccountDocs.size).toBe(1);
  });

  it('refuses addresses that are not emails', () => {
    expect(parseEmail('a/b@example.com')).toBeNull();
    expect(parseEmail('phone:+15550100000')).toBeNull();
    expect(parseEmail(undefined)).toBeNull();
  });
});

describe('phone and password', () => {
  const phone = '+15550100000';
  const password = 'correct horse';
  const recoveryEmail = 'me@example.com';
  const confirm = async (email: unknown) =>
    (await post('/phone/recovery/start', { recoveryEmail: email })).body._devOtp;
  const signUp = async (extra: Record<string, unknown> = {}) => {
    const body = { phone, password, recoveryEmail, ...extra };
    return post('/phone/signup', { code: await confirm(body.recoveryEmail), ...body });
  };

  it('still accepts the older website form, which sends no code', async () => {
    const { userAccountDocs } = installStore();
    const bare = await post('/phone/signup', { phone, password, recoveryEmail: '' });
    expect(bare.status).toBe(200);
    expect(userAccountDocs.get(`phone:${phone}`)).not.toHaveProperty('recoveryEmail');

    const other = '+15550100009';
    const typed = await post('/phone/signup', { phone: other, password, recoveryEmail });
    expect(typed.status).toBe(200);
    expect(userAccountDocs.get(`phone:${other}`)).toMatchObject({ recoveryEmail });

    const bad = { phone: '+15550100010', password };
    expect((await post('/phone/signup', { ...bad, recoveryEmail: 'nope' })).status).toBe(400);
    expect((await post('/phone/signup', { ...bad, recoveryEmail, code: '' })).status).toBe(400);
  });

  it('opens an account and signs back in, however the number is written', async () => {
    const { userAccountDocs } = installStore();
    const created = await signUp({ phone: '+1 (555) 010-0000' });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ phone });
    expect(created.headers.get('set-cookie')).toMatch(/^siwe-session=.*HttpOnly/);

    const stored = userAccountDocs.get(`phone:${phone}`);
    expect(stored).toMatchObject({ provider: 'phone' });
    expect(JSON.stringify(stored)).not.toContain(password);

    const back = await post('/phone/login', { phone, password });
    expect(back.status).toBe(200);
    expect(back.body.address).toBe(created.body.address);
    expect(JSON.stringify(back.body)).not.toContain('scrypt');
    expect(recordLogin).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'phone' }));
  });

  it('never replaces an account that already exists', async () => {
    const { userAccountDocs } = installStore();
    await signUp();
    const before = userAccountDocs.get(`phone:${phone}`);
    expect((await signUp({ password: 'someone else' })).status).toBe(409);
    expect(userAccountDocs.get(`phone:${phone}`)).toBe(before);
  });

  it('answers the same for a wrong password and an unknown number', async () => {
    installStore();
    await signUp();
    const wrong = await post('/phone/login', { phone, password: 'wrong horse' });
    const unknown = await post('/phone/login', { phone: '+15550100009', password });
    expect(wrong.status).toBe(401);
    expect(unknown).toMatchObject({ status: 401, body: wrong.body });
  });

  it('refuses an account that has no password', async () => {
    const { userAccountDocs } = installStore();
    userAccountDocs.set(`phone:${phone}`, { phone, walletAddress: '0x' + 'ab'.repeat(20) });
    expect((await post('/phone/login', { phone, password })).status).toBe(401);
  });

  it('stops guessing after 10 tries, also when sent all at once', async () => {
    installStore();
    await signUp();
    // Real transactions run one at a time; the mock needs help to do the same.
    let last: Promise<unknown> = Promise.resolve();
    const run = (db as any).runTransaction;
    (db as any).runTransaction = (fn: any) => (last = last.then(() => run(fn)));
    const tries = await Promise.all(
      Array.from({ length: 13 }, () => post('/phone/login', { phone, password: 'wrong horse' }))
    );
    expect(tries.filter((r) => r.status === 401)).toHaveLength(10);
    expect((await post('/phone/login', { phone, password })).status).toBe(429);
  });

  it('refuses weak passwords, bad numbers and bad recovery emails', async () => {
    installStore();
    for (const bad of ['short', 'password123', '5550100000', '+15550100000', 'x'.repeat(129)]) {
      expect((await signUp({ password: bad })).status).toBe(400);
    }
    expect((await signUp({ phone: '555 010 0000' })).status).toBe(400);
    for (const bad of ['nope', '', undefined]) {
      expect((await signUp({ recoveryEmail: bad, code: '123456' })).status).toBe(400);
    }
    expect(normalizePhone('5550100000')).toBeNull();
  });

  it('needs the code sent to that recovery email', async () => {
    const { userAccountDocs } = installStore();
    const other = await confirm('other@example.com');
    const signInCode = (await post('/email/start', { email: recoveryEmail })).body._devOtp;
    await confirm(recoveryEmail);
    expect((await signUp({ code: '' })).status).toBe(400);
    expect((await signUp({ code: other })).status).toBe(401);
    expect((await signUp({ code: signInCode })).status).toBe(401);
    expect(userAccountDocs.size).toBe(0);
  });

  it('resets the password with a code to the recovery email', async () => {
    installStore();
    const { body } = await signUp({ recoveryEmail: 'me@example.com' });
    const start = await post('/phone/reset/start', { phone });
    const next = 'battery staple';
    const code = start.body._devOtp;
    expect((await post('/phone/reset/finish', { phone, code: 'x', password: next })).status).toBe(
      401
    );
    const done = await post('/phone/reset/finish', { phone, code, password: next });
    expect(done).toMatchObject({ status: 200, body: { address: body.address } });
    expect((await post('/phone/login', { phone, password })).status).toBe(401);
    expect((await post('/phone/login', { phone, password: next })).status).toBe(200);
  });

  it('cannot reset an account without a recovery email', async () => {
    const { userAccountDocs } = installStore();
    await signUp();
    // Accounts from before the recovery email was required.
    delete userAccountDocs.get(`phone:${phone}`).recoveryEmail;
    const { body } = await post('/phone/reset/start', { phone });
    const res = await post('/phone/reset/finish', {
      phone,
      code: body._devOtp,
      password: 'battery staple',
    });
    expect(res.status).toBe(401);
  });

  it('does not accept an email sign-in code as a reset code', async () => {
    installStore();
    await signUp({ recoveryEmail: 'me@example.com' });
    const { body } = await post('/email/start', { email: 'me@example.com' });
    const res = await post('/phone/reset/finish', {
      phone,
      code: body._devOtp,
      password: 'battery staple',
    });
    expect(res.status).toBe(401);
  });

  describe('changing the recovery email', () => {
    const cookieOf = (res: { headers: Headers }) => ({
      cookie: res.headers.get('set-cookie')!.split(';')[0]!,
    });
    const change = async (headers: Record<string, string>, extra: Record<string, unknown> = {}) => {
      const body = { recoveryEmail: 'new@example.com', password, ...extra };
      const code = (await confirm(body.recoveryEmail)) ?? 'xxxxxx';
      return post('/phone/recovery', { code, ...body }, headers);
    };

    it('lets an older account add one, then reset with it', async () => {
      const { userAccountDocs } = installStore();
      const cookie = cookieOf(await signUp());
      delete userAccountDocs.get(`phone:${phone}`).recoveryEmail;
      const before = await app.request('/auth/phone/recovery', { headers: cookie });
      expect(await before.json()).toEqual({ phone, recoveryEmail: null });

      expect(await change(cookie)).toMatchObject({
        status: 200,
        body: { phone, recoveryEmail: 'new@example.com' },
      });
      const { body } = await post('/phone/reset/start', { phone });
      const done = await post('/phone/reset/finish', {
        phone,
        code: body._devOtp,
        password: 'battery staple',
      });
      expect(done.status).toBe(200);
    });

    it('needs a session, the right password and a real address', async () => {
      const { userAccountDocs } = installStore();
      const cookie = cookieOf(await signUp());
      expect((await change({})).status).toBe(401);
      expect((await change({ ...cookie, 'x-api-key': 'loar_x_y' })).status).toBe(401);
      expect((await change(cookie, { password: 'wrong horse' })).status).toBe(403);
      expect((await change(cookie, { recoveryEmail: 'nope' })).status).toBe(400);
      expect((await change(cookie, { recoveryEmail: 'b@example.com', code: 'x' })).status).toBe(
        400
      );
      expect(userAccountDocs.get(`phone:${phone}`).recoveryEmail).toBe(recoveryEmail);
    });

    it('shares the login guess cap', async () => {
      installStore();
      const cookie = cookieOf(await signUp());
      for (let i = 0; i < 10; i++) await change(cookie, { password: 'wrong horse' });
      expect((await change(cookie)).status).toBe(429);
    });

    it('cancels a reset code sent to the old address', async () => {
      installStore();
      const cookie = cookieOf(await signUp());
      const { body } = await post('/phone/reset/start', { phone });
      await change(cookie);
      const res = await post('/phone/reset/finish', {
        phone,
        code: body._devOtp,
        password: 'battery staple',
      });
      expect(res.status).toBe(401);
    });

    it('is not offered to email accounts', async () => {
      installStore();
      const cookie = cookieOf(await signIn('alice@example.com'));
      const res = await app.request('/auth/phone/recovery', { headers: cookie });
      expect(await res.json()).toEqual({ phone: null, recoveryEmail: null });
      expect((await change(cookie)).status).toBe(400);
    });
  });

  it('salts every hash', async () => {
    const [a, b] = await Promise.all([hashPassword(password), hashPassword(password)]);
    expect(a).not.toBe(b);
    expect(await verifyPassword(password, a)).toBe(true);
    expect(await verifyPassword('wrong horse', a)).toBe(false);
    expect(await verifyPassword(password, undefined)).toBe(false);
  });
});

describe('Google sign-in', () => {
  it('is refused while it is not configured', async () => {
    installStore();
    expect((await post('/google', { idToken: 'x' })).status).toBe(503);
  });
});
