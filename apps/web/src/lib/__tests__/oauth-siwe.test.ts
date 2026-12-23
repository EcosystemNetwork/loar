import { describe, expect, it } from 'vitest';
import { buildMcpConsentStatement, hashAuthz, siweUriForGateway } from '../oauth-siwe';

describe('oauth SIWE helpers', () => {
  it('builds a URI with a scheme', () => {
    expect(siweUriForGateway('https://mcp.loar.fun', 'mcp.loar.fun')).toBe('https://mcp.loar.fun');
    expect(siweUriForGateway('http://localhost:3334', 'localhost:3334')).toBe(
      'http://localhost:3334'
    );
  });

  it('binds the pending authorization fields into the statement', async () => {
    const authz = 'authz_deadbeef';
    const statement = await buildMcpConsentStatement({
      authz,
      clientName: 'Cursor',
      scope: 'mcp',
      redirectUri: 'https://cursor.example/cb',
    });
    expect(statement).toContain(`authz_sha256: ${await hashAuthz(authz)}`);
    expect(statement).toContain('client: Cursor');
    expect(statement).toContain('redirect_uri: https://cursor.example/cb');
  });

  it('strips newlines from clientName so consent lines cannot be forged', async () => {
    const statement = await buildMcpConsentStatement({
      authz: 'authz_deadbeef',
      clientName: 'Evil\nscope: admin',
      scope: 'mcp',
      redirectUri: 'https://cursor.example/cb',
    });
    expect(statement.split('\n')).toHaveLength(5);
    expect(statement).toContain('client: Evil scope: admin');
    expect(statement).toContain('scope: mcp');
  });
});
