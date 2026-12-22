/**
 * /auth/circle/* integration tests — exercises OTP hashing, issuance cap,
 * and the /verify-otp path end-to-end. Real Firebase is mocked via setup.ts;
 * Circle SDK is stubbed below.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Hono } from 'hono';
import { db } from '../lib/firebase';

// Stub Circle so we don't hit a real API.
vi.mock('../lib/circle-wallets', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    isCircleConfigured: () => true,
    getOrCreateWallet: vi.fn(async () => ({
      walletId: 'w-abc',
      address: '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
      blockchain: 'BASE-SEPOLIA',
    })),
    getUserWallet: vi.fn(async () => ({
      walletId: 'w-abc',
      address: '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0',
      blockchain: 'BASE-SEPOLIA',
    })),
  };
});

// Stub Circle Solana. Default: not configured, so the existing tests see the
// EVM-only path unchanged. Individual tests flip `isCircleSolanaConfigured`.
const mockGetOrCreateSolanaWallet = vi.fn(async () => ({
  walletId: 'sw-xyz',
  address: 'SoLaNaAddr1111111111111111111111111111111111',
  cluster: 'devnet' as const,
  blockchain: 'SOL-DEVNET' as const,
}));
const mockIsCircleSolanaConfigured = vi.fn(() => false);
vi.mock('../lib/circle-solana', () => ({
  isCircleSolanaConfigured: () => mockIsCircleSolanaConfigured(),
  getOrCreateSolanaWallet: (...args: unknown[]) => mockGetOrCreateSolanaWallet(...(args as [])),
}));

// Disable analytics (side-effect module that does `import('../lib/analytics')`
// lazily inside route handlers).
vi.mock('../lib/analytics', () => ({
  captureServerEvent: vi.fn(),
}));

async function loadApp() {
  const { circleAuthRoutes } = await import('../routes/circle-auth');
  const app = new Hono();
  app.route('/auth/circle', circleAuthRoutes);
  return app;
}

// The default setup.ts firebase mock returns empty and fresh doc mocks on
// every `.doc(id)` call, which means attempts/state don't persist across
// `register` → `verify-otp`. For these tests we track OTP docs in a real Map.
function installOtpStore() {
  const otpStore = new Map<string, any>();
  const issuanceDocs = new Map<string, any>();
  const userAccountDocs = new Map<string, any>();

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
        doc: (id: string) => ({
          get: vi.fn().mockImplementation(async () => {
            const val = userAccountDocs.get(id);
            return { exists: !!val, data: () => val };
          }),
          set: vi.fn().mockImplementation(async (val: any) => {
            userAccountDocs.set(id, val);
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

  return { otpStore, issuanceDocs, userAccountDocs };
}

describe('/auth/circle/register + verify-otp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks doesn't reset implementations — restore the Solana-config
    // gate to its default (off) so per-test overrides don't leak.
    mockIsCircleSolanaConfigured.mockReturnValue(false);
    // NODE_ENV=test means handlers return _devOtp we can grab in the response.
    process.env.NODE_ENV = 'test';
  });

  it('issues a dev OTP and verifies it on second request', async () => {
    installOtpStore();
    const app = await loadApp();
    const email = 'alice@example.com';

    const register = await app.fetch(
      new Request('http://x/auth/circle/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    );
    expect(register.status).toBe(200);
    const regBody = await register.json();
    expect(regBody._devOtp).toMatch(/^\d{6}$/);

    const verify = await app.fetch(
      new Request('http://x/auth/circle/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, code: regBody._devOtp }),
      })
    );
    expect(verify.status).toBe(200);
    const verBody = await verify.json();
    expect(verBody.address).toMatch(/^0x/);
    expect(verBody.email).toBe(email);
    // Solana not configured in this test → no eager provisioning, no sol claim.
    expect(verBody.solanaAddress).toBeUndefined();
    expect(mockGetOrCreateSolanaWallet).not.toHaveBeenCalled();
  });

  it('provisions a Solana wallet at sign-up when Solana is configured', async () => {
    mockIsCircleSolanaConfigured.mockReturnValue(true);
    installOtpStore();
    const app = await loadApp();
    const email = 'sol@example.com';

    const register = await app.fetch(
      new Request('http://x/auth/circle/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    );
    const regBody = await register.json();

    const verify = await app.fetch(
      new Request('http://x/auth/circle/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mobile-client': '1' },
        body: JSON.stringify({ email, code: regBody._devOtp }),
      })
    );
    expect(verify.status).toBe(200);
    const verBody = await verify.json();

    // Solana wallet was provisioned, keyed by the lowercased EVM address.
    expect(mockGetOrCreateSolanaWallet).toHaveBeenCalledWith(
      '0xabcabcabcabcabcabcabcabcabcabcabcabcabc0'
    );
    // Address is echoed in the response...
    expect(verBody.solanaAddress).toBe('SoLaNaAddr1111111111111111111111111111111111');
    // ...and carried as the `sol` claim in the JWT.
    const claims = JSON.parse(Buffer.from(verBody.token.split('.')[1], 'base64').toString());
    expect(claims.sol).toBe('SoLaNaAddr1111111111111111111111111111111111');
    expect(claims.sub).toMatch(/^0x/); // EVM stays the primary identity
  });

  it('login still succeeds if Solana provisioning throws (non-fatal)', async () => {
    mockIsCircleSolanaConfigured.mockReturnValue(true);
    mockGetOrCreateSolanaWallet.mockRejectedValueOnce(new Error('circle 429'));
    installOtpStore();
    const app = await loadApp();
    const email = 'solfail@example.com';

    const register = await app.fetch(
      new Request('http://x/auth/circle/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    );
    const regBody = await register.json();

    const verify = await app.fetch(
      new Request('http://x/auth/circle/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, code: regBody._devOtp }),
      })
    );
    expect(verify.status).toBe(200);
    const verBody = await verify.json();
    expect(verBody.address).toMatch(/^0x/);
    expect(verBody.solanaAddress).toBeUndefined();
  });

  it('rejects a wrong OTP with 401 and bumps attempts', async () => {
    installOtpStore();
    const app = await loadApp();
    const email = 'bob@example.com';

    await app.fetch(
      new Request('http://x/auth/circle/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    );

    const wrong = await app.fetch(
      new Request('http://x/auth/circle/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, code: '000000' }),
      })
    );
    expect(wrong.status).toBe(401);
  });

  it('does not store the OTP code in plaintext (hashed at rest)', async () => {
    const store = installOtpStore();
    const app = await loadApp();
    const email = 'carol@example.com';

    const register = await app.fetch(
      new Request('http://x/auth/circle/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    );
    const { _devOtp } = await register.json();

    const stored = store.otpStore.get(email.toLowerCase());
    expect(stored).toBeDefined();
    expect(stored.code).toBeUndefined();
    expect(stored.hash).toBeDefined();
    expect(stored.hash).not.toBe(_devOtp);
    expect(stored.hash.length).toBeGreaterThan(16);
  });

  it('caps OTP issuance at 3 per 15 min (4th is throttled)', async () => {
    installOtpStore();
    const app = await loadApp();
    const email = 'dave@example.com';

    for (let i = 0; i < 3; i++) {
      const r = await app.fetch(
        new Request('http://x/auth/circle/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email }),
        })
      );
      expect(r.status).toBe(200);
      const b = await r.json();
      expect(b.throttled).not.toBe(true);
    }

    const fourth = await app.fetch(
      new Request('http://x/auth/circle/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    );
    expect(fourth.status).toBe(200);
    const body = await fourth.json();
    expect(body.throttled).toBe(true);
    // Must NOT leak a new OTP when throttled
    expect(body._devOtp).toBeUndefined();
  });

  it('serializes concurrent issuance so the 3-per-window cap holds', async () => {
    installOtpStore();
    const app = await loadApp();
    const email = 'race@example.com';

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.fetch(
          new Request('http://x/auth/circle/register', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email }),
          })
        )
      )
    );
    const bodies = await Promise.all(results.map((r) => r.json()));
    const issued = bodies.filter((b) => b._devOtp);
    const throttled = bodies.filter((b) => b.throttled);
    expect(issued).toHaveLength(3);
    expect(throttled).toHaveLength(7);
  });

  it('drops completed per-email locks so distinct addresses cannot grow the map', async () => {
    installOtpStore();
    const { circleAuthRoutes, pendingEmailLockCount } = await import('../routes/circle-auth');
    const app = new Hono();
    app.route('/auth/circle', circleAuthRoutes);

    for (let i = 0; i < 5; i++) {
      const res = await app.fetch(
        new Request('http://x/auth/circle/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: `lock-${i}@example.com` }),
        })
      );
      expect(res.status).toBe(200);
    }

    expect(pendingEmailLockCount()).toBe(0);
  });

  it('does not reset the guess budget when a new OTP is issued', async () => {
    installOtpStore();
    const app = await loadApp();
    const email = 'budget@example.com';

    const first = await app.fetch(
      new Request('http://x/auth/circle/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    );
    expect(first.status).toBe(200);

    for (let i = 0; i < 5; i++) {
      const wrong = await app.fetch(
        new Request('http://x/auth/circle/verify-otp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, code: '000000' }),
        })
      );
      expect(wrong.status).toBe(401);
    }

    const second = await app.fetch(
      new Request('http://x/auth/circle/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
    );
    const { _devOtp } = await second.json();
    expect(_devOtp).toMatch(/^\d{6}$/);

    const verify = await app.fetch(
      new Request('http://x/auth/circle/verify-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, code: _devOtp }),
      })
    );
    expect(verify.status).toBe(401);
  });

  it('returns the winning account wallet when userAccounts.create loses the race', async () => {
    const winner = {
      email: 'race-account@example.com',
      walletAddress: '0x1111111111111111111111111111111111111111',
      walletId: 'w-winner',
      provider: 'email' as const,
      createdAt: new Date(),
    };
    const loserWallet = {
      walletId: 'w-loser',
      address: '0x2222222222222222222222222222222222222222',
      blockchain: 'ETH-SEPOLIA',
    };
    const { getOrCreateWallet, getUserWallet } = await import('../lib/circle-wallets');
    vi.mocked(getOrCreateWallet).mockResolvedValue(loserWallet);
    vi.mocked(getUserWallet).mockResolvedValue({
      walletId: winner.walletId,
      address: winner.walletAddress,
      blockchain: 'ETH-SEPOLIA',
    });

    let accountReads = 0;
    (db as any).collection = vi.fn().mockImplementation((name: string) => {
      if (name === 'userAccounts') {
        return {
          doc: () => ({
            get: vi.fn().mockImplementation(async () => {
              accountReads += 1;
              if (accountReads === 1) return { exists: false, data: () => null };
              return { exists: true, data: () => winner };
            }),
            create: vi.fn().mockImplementation(async () => {
              const err: any = new Error('ALREADY_EXISTS');
              err.code = 6;
              throw err;
            }),
          }),
        };
      }
      return {
        doc: () => ({
          get: vi.fn().mockResolvedValue({ exists: false, data: () => null }),
          set: vi.fn(),
          create: vi.fn(),
        }),
      };
    });

    const { getOrCreateUserAccount } = await import('../routes/circle-auth');
    const result = await getOrCreateUserAccount('race-account@example.com', 'email');
    expect(result.account.walletId).toBe('w-winner');
    expect(result.wallet.walletId).toBe('w-winner');
    expect(result.wallet.address).toBe(winner.walletAddress);
    expect(result.wallet.address).not.toBe(loserWallet.address);
  });
});
