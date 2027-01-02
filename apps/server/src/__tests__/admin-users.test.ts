/** The admin user list holds personal data: admins only, and never password hashes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ADMIN = '0x' + '11'.repeat(20);
const PHONE_USER = '0x' + 'aa'.repeat(20);
const WALLET_USER = '0x' + 'bb'.repeat(20);

const rows: Record<string, { id: string; data: Record<string, unknown> }[]> = {
  users: [
    {
      id: PHONE_USER,
      data: { authProvider: 'phone', firstLoginAt: new Date('2026-12-02'), loginCount: 3 },
    },
    { id: WALLET_USER, data: { firstLoginAt: new Date('2026-12-01'), loginCount: 1 } },
  ],
  profiles: [{ id: PHONE_USER, data: { username: 'quiet-comet' } }],
  userAccounts: [
    {
      id: 'phone:+15550100000',
      data: {
        // Mixed case on purpose: account IDs are matched case-insensitively.
        walletAddress: '0x' + 'AA'.repeat(20),
        phone: '+15550100000',
        recoveryEmail: 'me@example.com',
        provider: 'phone',
        passwordHash: 'secret-hash',
      },
    },
  ],
};

function collection(name: string) {
  let fields: string[] | null = null;
  const query: any = {
    orderBy: () => query,
    limit: () => query,
    select: (...keys: string[]) => ((fields = keys), query),
    count: () => ({ get: async () => ({ data: () => ({ count: rows[name].length }) }) }),
    doc: (id: string) => ({ id }),
    get: async () => ({
      docs: rows[name].map((row) => ({
        id: row.id,
        data: () =>
          fields
            ? Object.fromEntries(Object.entries(row.data).filter(([k]) => fields!.includes(k)))
            : row.data,
      })),
    }),
  };
  return query;
}

async function caller(user: Record<string, unknown> | null) {
  const { adminAnalyticsRouter } = await import('../routers/admin/analytics.routes');
  const { db } = await import('../lib/firebase');
  (db as any).collection = collection;
  (db as any).getAll = async (...refs: { id: string }[]) =>
    refs.map(({ id }) => ({ id, data: () => rows.profiles.find((row) => row.id === id)?.data }));
  return adminAnalyticsRouter.createCaller({ user } as any);
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('ADMIN_ADDRESSES', ADMIN);
});
afterEach(() => vi.unstubAllEnvs());

describe('admin.analytics.users', () => {
  it('fills in contact details from the account and leaves the password hash out', async () => {
    const result = await (await caller({ uid: ADMIN, address: ADMIN })).users();
    expect(result.total).toBe(2);
    expect(result.users[0]).toEqual({
      address: PHONE_USER,
      username: 'quiet-comet',
      email: null,
      phone: '+15550100000',
      recoveryEmail: 'me@example.com',
      method: 'phone',
      firstLoginAt: '2026-12-02T00:00:00.000Z',
      lastLoginAt: null,
      loginCount: 3,
    });
    expect(result.users[1]).toMatchObject({ method: 'wallet', email: null, phone: null });
    expect(JSON.stringify(result)).not.toContain('secret-hash');
  });

  it('refuses everyone else', async () => {
    await expect((await caller(null)).users()).rejects.toThrow();
    await expect(
      (await caller({ uid: PHONE_USER, address: PHONE_USER })).users()
    ).rejects.toThrow();
    await expect(
      (await caller({ uid: ADMIN, address: ADMIN, apiKeyId: 'k' })).users()
    ).rejects.toThrow(/session token/);
  });
});
