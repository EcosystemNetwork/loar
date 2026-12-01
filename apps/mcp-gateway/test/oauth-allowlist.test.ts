import { describe, expect, it } from 'vitest';
import { isRegisteredClient, parseOAuthAllowlist } from '../src/oauth-allowlist';

const RAW = 'claude-code:https://claude.ai/api/mcp/auth/callback/,hermes:https://hermes.app/oauth/';

describe('OAuth redirect allowlist', () => {
  it('keeps the full https prefix instead of stopping at the scheme colon', () => {
    const clients = parseOAuthAllowlist(RAW);
    expect(clients).toEqual([
      {
        clientId: 'claude-code',
        redirectUriPrefix: 'https://claude.ai/api/mcp/auth/callback/',
      },
      { clientId: 'hermes', redirectUriPrefix: 'https://hermes.app/oauth/' },
    ]);
  });

  it('rejects an attacker https redirect for a registered client id', () => {
    const clients = parseOAuthAllowlist(RAW);
    expect(isRegisteredClient(clients, 'claude-code', 'https://attacker.example/cb')).toBe(false);
    expect(
      isRegisteredClient(clients, 'claude-code', 'https://claude.ai.attacker.example/cb')
    ).toBe(false);
    expect(
      isRegisteredClient(
        clients,
        'claude-code',
        'https://evil.com/https://claude.ai/api/mcp/auth/callback/'
      )
    ).toBe(false);
  });

  it('accepts the registered callback and a path beneath it', () => {
    const clients = parseOAuthAllowlist(RAW);
    expect(
      isRegisteredClient(clients, 'claude-code', 'https://claude.ai/api/mcp/auth/callback/')
    ).toBe(true);
    expect(
      isRegisteredClient(clients, 'claude-code', 'https://claude.ai/api/mcp/auth/callback/extra')
    ).toBe(true);
  });

  it('does not treat a sibling path as inside the prefix', () => {
    const clients = parseOAuthAllowlist('app:https://example.com/cb');
    expect(isRegisteredClient(clients, 'app', 'https://example.com/cb')).toBe(true);
    expect(isRegisteredClient(clients, 'app', 'https://example.com/cb/ok')).toBe(true);
    expect(isRegisteredClient(clients, 'app', 'https://example.com/cb-evil')).toBe(false);
  });

  it('drops entries whose prefix is only a scheme', () => {
    expect(parseOAuthAllowlist('claude-code:https')).toEqual([]);
    expect(isRegisteredClient([], 'claude-code', 'https://attacker.example/cb')).toBe(false);
  });

  it('fail-closes an empty allowlist to loopback http only', () => {
    expect(isRegisteredClient([], 'dev', 'http://localhost:3001/cb')).toBe(true);
    expect(isRegisteredClient([], 'dev', 'http://127.0.0.1/cb')).toBe(true);
    expect(isRegisteredClient([], 'dev', 'https://localhost/cb')).toBe(false);
    expect(isRegisteredClient([], 'dev', 'http://localhost.evil.com/cb')).toBe(false);
  });
});
