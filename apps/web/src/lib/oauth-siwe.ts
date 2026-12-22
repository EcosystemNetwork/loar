/**
 * Canonical SIWE consent statement for hosted MCP OAuth.
 * Must stay byte-identical to apps/mcp-gateway/src/siwe-consent.ts.
 */

export async function hashAuthz(authz: string): Promise<string> {
  const bytes = new TextEncoder().encode(authz);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function buildMcpConsentStatement(args: {
  authz: string;
  clientName: string;
  scope: string;
  redirectUri: string;
}): Promise<string> {
  return [
    'Authorize MCP session',
    `client: ${args.clientName}`,
    `authz_sha256: ${await hashAuthz(args.authz)}`,
    `scope: ${args.scope}`,
    `redirect_uri: ${args.redirectUri}`,
  ].join('\n');
}

export function siweUriForGateway(gatewayOrigin: string, host: string): string {
  try {
    const url = new URL(gatewayOrigin);
    return `${url.protocol}//${host}`;
  } catch {
    return `https://${host}`;
  }
}
