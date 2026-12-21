import { describe, expect, it } from 'vitest';
import { hostedApiKeyPermissions, MCP_HOSTED_DEFAULT_SCOPES } from './apiKeys';

describe('hosted MCP key scopes', () => {
  it('defaults to the creative set and refuses mcp_server', () => {
    const scopes = hostedApiKeyPermissions(undefined);
    expect(scopes).toEqual(MCP_HOSTED_DEFAULT_SCOPES);
    expect(scopes).not.toContain('mcp_server');
    expect(scopes).not.toContain('payments.arc');
    expect(scopes).not.toContain('payments.swap');
    expect(scopes).not.toContain('marketplace.list');
    expect(scopes).not.toContain('apiKeys.manage');
    expect(scopes).not.toContain('ens.claim');
    expect(scopes).not.toContain('universes.license');
    expect(scopes).toContain('generation.video');
    expect(scopes).toContain('credits.spend');
    expect(() => hostedApiKeyPermissions('mcp_server')).toThrow(/Refused/);
  });

  it('adds payments only for the explicit privileged scope', () => {
    const scopes = hostedApiKeyPermissions('mcp mcp_privileged');
    expect(scopes).toContain('payments.arc');
    expect(scopes).toContain('payments.swap');
    expect(scopes).toContain('marketplace.list');
    expect(scopes).toContain('apiKeys.manage');
    expect(scopes).toContain('ens.claim');
    expect(scopes).toContain('universes.license');
    expect(scopes).not.toContain('mcp_server');
    expect(scopes).not.toContain('admin.all');
  });
});
