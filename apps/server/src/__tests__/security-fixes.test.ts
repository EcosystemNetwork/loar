import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { permissionsAreSubset } from '../lib/apiKeys';
import { isBlockedIp } from '../lib/url-validator';
import { authRoutes, gatewayServiceKeyMatches } from '../routes/auth';
import {
  reserveCapUsage,
  splAmountFromEvmWei,
  BridgeLimitError,
  bridgeDestinationAction,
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
    expect(isBlockedIp('8.8.8.8')).toBe(false);
    expect(isBlockedIp('2606:4700:4700::1111')).toBe(false);
  });
});

describe('/auth/verify origin gate', () => {
  const app = new Hono().route('/auth', authRoutes);

  it('rejects a browserless verify with no service key', async () => {
    process.env.MCP_GATEWAY_SERVICE_KEY = 'gateway-secret';
    const res = await app.request('/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'x', signature: '0x1' }),
    });
    expect(res.status).toBe(403);
    expect(gatewayServiceKeyMatches('nope')).toBe(false);
  });

  it('accepts a missing Origin when the gateway service key matches', async () => {
    process.env.MCP_GATEWAY_SERVICE_KEY = 'gateway-secret';
    const res = await app.request('/auth/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Gateway-Service-Key': 'gateway-secret',
      },
      body: JSON.stringify({ message: 'not a siwe message', signature: '0x11' }),
    });
    // Past the Origin gate: signature checks fail, not 403 Missing Origin.
    expect(res.status).not.toBe(403);
    const body = (await res.json()) as { error?: string };
    expect(body.error).not.toBe('Missing Origin header');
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

  it('treats sub-1 LOAR wei as dust on the way to Solana', () => {
    expect(splAmountFromEvmWei(10n ** 9n - 1n)).toBe(0n);
    expect(splAmountFromEvmWei(10n ** 9n)).toBe(1n);
  });
});
