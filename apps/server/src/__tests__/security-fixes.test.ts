import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { permissionsAreSubset } from '../lib/apiKeys';
import { isBlockedIp } from '../lib/url-validator';
import { authRoutes, gatewayServiceKeyMatches } from '../routes/auth';
import { verifyServiceKey } from '../routes/mcp-gateway';
import {
  reserveCapUsage,
  splAmountFromEvmWei,
  BridgeLimitError,
  bridgeDestinationAction,
  decideDestinationClaim,
  memoryBridgeLocks,
  type BridgeIntent,
} from '../lib/bridge-custodial';

describe('api key scope escalation', () => {
  it('refuses to let a read key mint mcp_server', () => {
    expect(permissionsAreSubset(['entities.read'], ['mcp_server'])).toBe(false);
    expect(permissionsAreSubset(['entities.read'], ['entities.read', 'generation.video'])).toBe(
      false
    );
  });

  it('allows a session and an mcp_server key to mint non-admin scopes', () => {
    expect(permissionsAreSubset(undefined, ['mcp_server'])).toBe(true);
    expect(permissionsAreSubset(['mcp_server'], ['generation.video'])).toBe(true);
    expect(permissionsAreSubset(['mcp_server'], ['mcp_server'])).toBe(true);
    expect(permissionsAreSubset(['entities.read'], ['entities.read'])).toBe(true);
  });
});

describe('private IP blocklist', () => {
  it('blocks IPv6 ULA fd00::/8 and keeps public addresses', () => {
    expect(isBlockedIp('fd12:3456::1')).toBe(true);
    expect(isBlockedIp('fc00::1')).toBe(true);
    expect(isBlockedIp('fe80::1')).toBe(true);
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIp('10.1.2.3')).toBe(true);
    expect(isBlockedIp('2002:7f00:1::')).toBe(true);
    expect(isBlockedIp('64:ff9b::7f00:1')).toBe(true);
    expect(isBlockedIp('8.8.8.8')).toBe(false);
    expect(isBlockedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('blocks CGNAT 100.64.0.0/10 and IPv6 site-local', () => {
    expect(isBlockedIp('100.64.0.1')).toBe(true);
    expect(isBlockedIp('100.127.255.254')).toBe(true);
    expect(isBlockedIp('::ffff:100.64.0.1')).toBe(true);
    expect(isBlockedIp('fec0::1')).toBe(true);
    expect(isBlockedIp('fd00::1')).toBe(true);
    expect(isBlockedIp('fe90::1')).toBe(true);
    // Just outside the CGNAT range, and other public addresses, stay allowed.
    expect(isBlockedIp('100.63.255.255')).toBe(false);
    expect(isBlockedIp('100.128.0.1')).toBe(false);
    expect(isBlockedIp('1.1.1.1')).toBe(false);
    expect(isBlockedIp('203.0.113.10')).toBe(false);
  });

  it('rejects private webhook IP literals at registration in production', async () => {
    const { validateWebhookUrl } = await import('../lib/webhooks');
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      for (const url of [
        'https://100.64.0.1/hook',
        'https://[::ffff:100.64.0.1]/hook',
        'https://[fec0::1]/hook',
        'https://[fd00::1]/hook',
        'https://10.0.0.1/hook',
      ]) {
        expect(validateWebhookUrl(url).ok, url).toBe(false);
      }
      expect(validateWebhookUrl('https://hooks.example.com/x').ok).toBe(true);
      expect(validateWebhookUrl('https://1.1.1.1/x').ok).toBe(true);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});

const GATEWAY_KEY = 'gateway-service-key-for-tests-only';

describe('/auth/verify origin gate', () => {
  const app = new Hono().route('/auth', authRoutes);

  it('rejects a browserless verify with no service key', async () => {
    process.env.MCP_GATEWAY_SERVICE_KEY = GATEWAY_KEY;
    const res = await app.request('/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'x', signature: '0x1' }),
    });
    expect(res.status).toBe(403);
    expect(gatewayServiceKeyMatches('nope')).toBe(false);
  });

  it('rejects a service key shorter than 32 characters', async () => {
    process.env.MCP_GATEWAY_SERVICE_KEY = 'gateway-secret';
    const res = await app.request('/auth/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Gateway-Service-Key': 'gateway-secret',
      },
      body: JSON.stringify({ message: 'x', signature: '0x1' }),
    });
    expect(res.status).toBe(403);
    expect(gatewayServiceKeyMatches('gateway-secret')).toBe(false);
    expect(verifyServiceKey('gateway-secret')).toBe(false);
  });

  it('accepts a missing Origin when the gateway service key matches', async () => {
    process.env.MCP_GATEWAY_SERVICE_KEY = GATEWAY_KEY;
    const res = await app.request('/auth/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Gateway-Service-Key': GATEWAY_KEY,
      },
      body: JSON.stringify({ message: 'not a siwe message', signature: '0x11' }),
    });
    // Past the Origin gate: signature checks fail, not 403 Missing Origin.
    expect(res.status).not.toBe(403);
    const body = (await res.json()) as { error?: string };
    expect(body.error).not.toBe('Missing Origin header');
    expect(verifyServiceKey(GATEWAY_KEY)).toBe(true);
  });
});

describe('bridge caps and dust', () => {
  it('rejects a second reservation once the daily counter includes the first', () => {
    const perTx = 100n;
    const dailyMax = 100n;
    const globalMax = 1_000n;
    const first = reserveCapUsage({
      used: 0n,
      globalUsed: 0n,
      amount: 100n,
      perTx,
      dailyMax,
      globalMax,
    });
    expect(first.used).toBe(100n);
    expect(() =>
      reserveCapUsage({
        used: first.used,
        globalUsed: first.globalUsed,
        amount: 100n,
        perTx,
        dailyMax,
        globalMax,
      })
    ).toThrow(BridgeLimitError);
  });

  it('does not mint again when a destination transaction was already recorded', () => {
    expect(
      bridgeDestinationAction({ state: 'pending_destination', destinationTxRef: '0xabc' })
    ).toBe('record-only');
    expect(bridgeDestinationAction({ state: 'pending_destination' })).toBe('mint');
    expect(bridgeDestinationAction({ state: 'completed', destinationTxRef: '0xabc' })).toBe('noop');
  });

  it('lets one overlapping destination claim mint and keeps a saved tx submitted', async () => {
    expect(
      decideDestinationClaim({ state: 'pending_destination', destinationTxRef: '0xabc' }, 0)
    ).toBe('already-submitted');
    expect(
      decideDestinationClaim(
        { state: 'settling', destinationTxRef: '0xabc', settlingAt: 0 },
        10_000
      )
    ).toBe('already-submitted');
    expect(decideDestinationClaim({ state: 'settling', settlingAt: 0 }, 10_000)).toBe('busy');
    expect(decideDestinationClaim({ state: 'settling', settlingAt: 0 }, 120_000)).toBe('mint');

    const locks = memoryBridgeLocks();
    const pending: BridgeIntent = {
      id: 'bridge_a',
      userId: 'u',
      direction: 'sol_to_evm',
      amountBaseUnits: '1',
      recipient: '0x1111111111111111111111111111111111111111',
      state: 'pending_destination',
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 2,
    };
    locks.intents.set(pending.id, pending);
    const [first, second] = await Promise.all([
      locks.claim(pending.id, 1_000),
      locks.claim(pending.id, 1_000),
    ]);
    expect([first, second].filter((claim) => claim.kind === 'mint')).toHaveLength(1);
    expect(locks.intents.get(pending.id)?.state).toBe('settling');

    locks.intents.set(pending.id, {
      ...pending,
      state: 'pending_destination',
      destinationTxRef: '0xabc',
    });
    const submitted = await locks.claim(pending.id, 2_000);
    expect(submitted.kind).toBe('done');
    // A recorded destination tx is not completed until settlement reconciles it.
    expect(submitted.intent.state).toBe('pending_destination');
  });

  it('clears a failed idempotency key and starts only one replacement', async () => {
    const locks = memoryBridgeLocks();
    const base: BridgeIntent = {
      id: 'bridge_old',
      userId: 'u',
      direction: 'sol_to_evm',
      amountBaseUnits: '1',
      recipient: '0x1111111111111111111111111111111111111111',
      state: 'failed',
      idempotencyKey: 'retry-key-1',
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 2,
    };
    await locks.commit(base);
    const [left, right] = await Promise.all([
      locks.commit({ ...base, id: 'bridge_new_a', state: 'pending_source' }),
      locks.commit({ ...base, id: 'bridge_new_b', state: 'pending_source' }),
    ]);
    expect([left, right].filter((row) => row.created)).toHaveLength(1);
    expect(locks.intents.get('bridge_old')?.idempotencyKey).toBeUndefined();
  });

  it('treats sub-1 LOAR wei as dust on the way to Solana', () => {
    expect(splAmountFromEvmWei(10n ** 9n - 1n)).toBe(0n);
    expect(splAmountFromEvmWei(10n ** 9n)).toBe(1n);
  });
});
