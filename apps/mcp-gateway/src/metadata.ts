/**
 * OAuth 2.1 / RFC 8414 and protected-resource metadata.
 *
 * Clients that paste https://mcp.loar.fun/mcp discover these documents,
 * then run the authorization-code + PKCE flow with no API key.
 */

const SCOPES = ['mcp', 'mcp_privileged'];

export function authorizationServerMetadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    revocation_endpoint: `${issuer}/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: SCOPES,
    client_id_metadata_document_supported: true,
    service_documentation: 'https://loar.fun/docs/agent-integration',
  };
}

/**
 * MCP protected-resource metadata. `resourcePath` is `/mcp` or `/sse`.
 */
export function protectedResourceMetadata(issuer: string, resourcePath = '/mcp') {
  const path = resourcePath.startsWith('/') ? resourcePath : `/${resourcePath}`;
  return {
    resource: `${issuer}${path}`,
    authorization_servers: [issuer],
    scopes_supported: SCOPES,
    bearer_methods_supported: ['header'],
    resource_documentation: 'https://loar.fun/docs/agent-integration',
  };
}
