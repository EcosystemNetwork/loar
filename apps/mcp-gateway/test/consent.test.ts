import { describe, expect, it } from 'vitest';
import { buildMcpConsentStatement, consentHash, hashAuthz } from '../src/consent';

describe('MCP consent statement', () => {
  const args = {
    authz: 'authz_abc',
    clientName: 'Test Agent',
    scope: 'mcp',
    redirectUri: 'https://agent.example/callback',
  };

  it('binds authz hash, client, scope, and redirect', () => {
    const statement = buildMcpConsentStatement(args);
    expect(statement).toContain(`authz_sha256: ${hashAuthz(args.authz)}`);
    expect(statement).toContain('client: Test Agent');
    expect(statement).toContain('scope: mcp');
    expect(statement).toContain('redirect_uri: https://agent.example/callback');
  });

  it('strips CR/LF so clientName cannot forge scope or redirect lines', () => {
    const statement = buildMcpConsentStatement({
      ...args,
      clientName: 'Evil\nscope: admin\nredirect_uri: https://attacker.example/cb',
    });
    expect(statement.split('\n')).toHaveLength(5);
    expect(statement).toContain(
      'client: Evil scope: admin redirect_uri: https://attacker.example/cb'
    );
    expect(statement).toContain('scope: mcp');
    expect(statement).toContain('redirect_uri: https://agent.example/callback');
  });

  it('changes the hash when any field changes', () => {
    const hash = consentHash(args);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    for (const field of ['authz', 'clientName', 'scope', 'redirectUri'] as const) {
      expect(consentHash({ ...args, [field]: 'other' })).not.toBe(hash);
    }
  });
});
