import { createHmac } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// lib/webhooks reads the platform key at import time.
vi.stubEnv('WEBHOOK_SIGNING_SECRET', 'test-platform-secret');

const { deriveWebhookSecret, signWebhookBody } = await import('../../lib/webhooks');
const { OWN_EVENTS, WEBHOOK_EVENTS, allowedEvents, routeEvent, validateWebhookInput } =
  await import('./webhooks');
const { router } = await import('../../lib/trpc');
const { universeApiRouter } = await import('../../routers/universeApi/universeApi.routes');

afterAll(() => vi.unstubAllEnvs());

const OWNER = '0x' + 'a'.repeat(40);
const DEV = '0x' + 'b'.repeat(40);

function sub(id: string, data: Record<string, unknown>) {
  return {
    id,
    data: { active: true, events: [...WEBHOOK_EVENTS], audience: 'self', subscriber: DEV, ...data },
  };
}

describe('webhook subscriptions', () => {
  it('lets only owners take owner events', () => {
    expect(allowedEvents(true)).toEqual([...WEBHOOK_EVENTS]);
    expect(allowedEvents(false)).toEqual([...OWN_EVENTS]);
    expect(() =>
      validateWebhookInput(
        { url: 'https://dev.example/hook', events: ['submission.created'] },
        false
      )
    ).toThrow(/Only the universe owner/);
  });

  it('defaults to every event the caller may have', () => {
    expect(validateWebhookInput({ url: 'https://dev.example/hook' }, false).events).toEqual([
      ...OWN_EVENTS,
    ]);
  });

  it('rejects non-URLs and private hosts in production', () => {
    expect(() => validateWebhookInput({ url: 'ftp://x.example/a' }, true)).toThrow();
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => validateWebhookInput({ url: 'https://127.0.0.1/hook' }, true)).toThrow();
      expect(() => validateWebhookInput({ url: 'http://dev.example/hook' }, true)).toThrow(/https/);
    } finally {
      vi.stubEnv('NODE_ENV', 'test');
    }
  });
});

describe('event routing', () => {
  const subs = [
    sub('owner-hook', { audience: 'owner', subscriber: OWNER }),
    sub('dev-hook', { audience: 'self', subscriber: DEV }),
    sub('other-dev', { audience: 'self', subscriber: '0x' + 'c'.repeat(40) }),
    sub('off', { audience: 'owner', subscriber: OWNER, active: false }),
    sub('narrow', { audience: 'owner', subscriber: OWNER, events: ['royalty.reported'] }),
  ];

  it('sends owner events only to owner endpoints that asked for them', () => {
    expect(routeEvent('submission.created', DEV, subs).map((s) => s.id)).toEqual(['owner-hook']);
    expect(routeEvent('royalty.reported', DEV, subs).map((s) => s.id)).toEqual([
      'owner-hook',
      'narrow',
    ]);
  });

  it('sends own events only to the subject', () => {
    expect(routeEvent('submission.reviewed', DEV, subs).map((s) => s.id)).toEqual(['dev-hook']);
    // Checksummed or not, it is the same wallet.
    expect(
      routeEvent('grant.updated', DEV.toUpperCase().replace('0X', '0x'), subs).map((s) => s.id)
    ).toEqual(['dev-hook']);
    expect(routeEvent('grant.updated', null, subs)).toEqual([]);
  });
});

describe('per-endpoint signing', () => {
  it('signs with a secret the receiver can verify', () => {
    const context = 'universe-api:whk_1:nonce';
    const secret = deriveWebhookSecret(context);
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/);

    const body = '{"type":"ping"}';
    const ts = 1_700_000_000;
    const expected = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    expect(signWebhookBody(body, ts, context)).toBe(expected);
  });

  it('gives each endpoint and each rotation its own secret', () => {
    const a = deriveWebhookSecret('universe-api:whk_1:n1');
    expect(deriveWebhookSecret('universe-api:whk_2:n1')).not.toBe(a);
    expect(deriveWebhookSecret('universe-api:whk_1:n2')).not.toBe(a);
    // The platform signature is unchanged for existing job webhooks.
    expect(signWebhookBody('x', 1)).not.toBe(signWebhookBody('x', 1, 'universe-api:whk_1:n1'));
  });
});

describe('webhook procedures', () => {
  const api = router({ universeApi: universeApiRouter });
  let caller: ReturnType<typeof api.createCaller>;
  beforeAll(() => {
    caller = api.createCaller({
      user: { uid: DEV, address: DEV, apiKeyPermissions: ['universes.submit'] },
    } as never);
  });

  it('need universes.read to list and universes.submit to create', async () => {
    await expect(caller.universeApi.listWebhooks({ universeId: 'u1' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const reader = api.createCaller({
      user: { uid: DEV, address: DEV, apiKeyPermissions: ['universes.read'] },
    } as never);
    await expect(
      reader.universeApi.createWebhook({ universeId: 'u1', url: 'https://dev.example/hook' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('reject unknown events before touching the database', async () => {
    await expect(
      caller.universeApi.createWebhook({
        universeId: 'u1',
        url: 'https://dev.example/hook',
        events: ['canon.exploded' as never],
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
