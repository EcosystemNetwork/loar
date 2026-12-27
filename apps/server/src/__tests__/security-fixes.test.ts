import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { permissionsAreSubset } from '../lib/apiKeys';
import { isBlockedIp } from '../lib/url-validator';
import { authRoutes, gatewayServiceKeyMatches } from '../routes/auth';
import { verifyServiceKey } from '../routes/mcp-gateway';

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
