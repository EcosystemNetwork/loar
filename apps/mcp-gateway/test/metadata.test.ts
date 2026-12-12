import { describe, expect, it } from 'vitest';
import { authorizationServerMetadata, protectedResourceMetadata } from '../src/metadata';

const ISSUER = 'https://mcp.loar.fun';

describe('OAuth / MCP metadata', () => {
  it('authorizationServerMetadata advertises the hosted connector', () => {
    const meta = authorizationServerMetadata(ISSUER);
    expect(meta.issuer).toBe(ISSUER);
    expect(meta.authorization_endpoint).toBe(`${ISSUER}/authorize`);
    expect(meta.token_endpoint).toBe(`${ISSUER}/token`);
    expect(meta.registration_endpoint).toBe(`${ISSUER}/register`);
    expect(meta.revocation_endpoint).toBe(`${ISSUER}/revoke`);
    expect(meta.response_types_supported).toContain('code');
    expect(meta.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
    expect(meta.code_challenge_methods_supported).toContain('S256');
    expect(meta.scopes_supported).toEqual(['mcp', 'mcp_privileged']);
    expect(meta.client_id_metadata_document_supported).toBe(true);
  });

  it('protectedResourceMetadata points at /mcp by default and /sse when asked', () => {
    expect(protectedResourceMetadata(ISSUER).resource).toBe(`${ISSUER}/mcp`);
    expect(protectedResourceMetadata(ISSUER, '/sse').resource).toBe(`${ISSUER}/sse`);
    expect(protectedResourceMetadata(ISSUER).authorization_servers).toEqual([ISSUER]);
    expect(protectedResourceMetadata(ISSUER).bearer_methods_supported).toContain('header');
  });
});
