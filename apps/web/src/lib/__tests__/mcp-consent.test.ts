import { describe, expect, it } from 'vitest';
// The gateway's own implementation, so the two can never drift apart unnoticed.
import { consentHash } from '../../../../mcp-gateway/src/consent';
import { mcpConsentHash, trustedGatewayCallback } from '../mcp-consent';

describe('mcpConsentHash', () => {
  it('matches the hash the gateway computes', async () => {
    const request = {
      authz: 'authz_abc',
      clientName: 'Agent X\nevil:  1',
      scope: 'mcp',
      redirectUri: 'https://agent.example/callback',
    };
    const hash = await mcpConsentHash(request);
    expect(hash).toBe(consentHash(request));
    expect(hash).toBe('a2c28c79cf077c8d2bae6fa06afeaa380ae87e096eec8f530bdd1b0fe4f9eda9');
  });
});

describe('trustedGatewayCallback', () => {
  it('accepts only a LOAR gateway callback', () => {
    expect(trustedGatewayCallback('https://mcp.loar.fun/callback?x=1', false)?.href).toBe(
      'https://mcp.loar.fun/callback'
    );
    expect(trustedGatewayCallback('https://mcp.loar.fun.evil.com/callback', false)).toBeNull();
    expect(trustedGatewayCallback('https://mcp.loar.fun/other', false)).toBeNull();
    expect(trustedGatewayCallback('javascript:alert(1)', false)).toBeNull();
    expect(trustedGatewayCallback(undefined, false)).toBeNull();
  });

  it('accepts a local gateway in development only', () => {
    expect(trustedGatewayCallback('http://localhost:3334/callback', true)).not.toBeNull();
    expect(trustedGatewayCallback('http://localhost:3334/callback', false)).toBeNull();
  });
});
