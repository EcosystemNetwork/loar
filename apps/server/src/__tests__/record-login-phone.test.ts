/** Phone numbers are not verified, so a phone sign-up must not earn the welcome credits. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../lib/firebase';
import { recordLogin } from '../lib/record-login';
import { grantCreditsInTxn } from '../routers/credits/credits.routes';

vi.mock('../lib/analytics', () => ({ captureServerEvent: vi.fn() }));
vi.mock('../services/account-names', () => ({ ensureUsername: vi.fn() }));
vi.mock('../services/quest-tracker', () => ({ trackQuests: vi.fn() }));
vi.mock('../routers/credits/credits.routes', () => ({ grantCreditsInTxn: vi.fn() }));

let user: Record<string, unknown> | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  user = undefined;
  (db as any).collection = () => ({ add: async () => undefined, doc: () => ({}) });
  (db as any).runTransaction = (fn: any) =>
    fn({
      get: async () => ({ exists: !!user, data: () => user }),
      set: (_: unknown, value: Record<string, unknown>) => (user = value),
      update: (_: unknown, value: Record<string, unknown>) => (user = { ...user, ...value }),
    });
});

describe('welcome credits', () => {
  const address = '0x' + 'ab'.repeat(20);

  it('go to a new email account', async () => {
    const result = await recordLogin({ address, provider: 'email' });
    expect(result.creditsGranted).toBeGreaterThan(0);
    expect(grantCreditsInTxn).toHaveBeenCalledOnce();
  });

  it('do not go to a new phone account', async () => {
    const result = await recordLogin({ address, provider: 'phone' });
    expect(result).toEqual({ ok: true, newUser: true, creditsGranted: 0 });
    expect(grantCreditsInTxn).not.toHaveBeenCalled();
  });
});

describe('contact details on the user record', () => {
  const address = '0x' + 'cd'.repeat(20);
  const contact = { phone: '+15550100000', recoveryEmail: 'me@example.com' };

  it('are saved when a phone account signs up', async () => {
    await recordLogin({ address, provider: 'phone', ...contact });
    expect(user).toMatchObject(contact);
  });

  it('are filled in when an existing phone account signs in again', async () => {
    await recordLogin({ address, provider: 'phone' });
    expect(user).not.toHaveProperty('phone');
    await recordLogin({ address, provider: 'phone', ...contact });
    expect(user).toMatchObject({ ...contact, loginCount: 2 });
  });
});
