import { describe, expect, it } from 'vitest';
import {
  buildMcpConsentStatement,
  extractSiweStatement,
  hashAuthz,
  siweStatementMatches,
} from '../src/siwe-consent';

describe('MCP SIWE consent statement', () => {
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

  it('extracts the statement from a SIWE message and rejects a spoof', () => {
    const statement = buildMcpConsentStatement(args);
    const message = [
      'mcp.loar.fun wants you to sign in with your Ethereum account:',
      '0x1111111111111111111111111111111111111111',
      '',
      statement,
      '',
      'URI: https://mcp.loar.fun',
    ].join('\n');
    expect(extractSiweStatement(message)).toBe(statement);
    expect(siweStatementMatches(message, statement)).toBe(true);
    const spoofed = message.replace('Test Agent', 'Totally Legit Wallet');
    expect(siweStatementMatches(spoofed, statement)).toBe(false);
  });
});
