/**
 * Canonical SIWE consent statement for hosted MCP OAuth.
 * Must stay byte-identical to apps/mcp-gateway/src/siwe-consent.ts.
 */

export async function hashAuthz(authz: string): Promise<string> {
  const bytes = new TextEncoder().encode(authz);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Strip CR/LF and other C0 controls so a field cannot forge statement lines. */
export function sanitizeConsentField(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 32 || code === 127 ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

export async function buildMcpConsentStatement(args: {
  authz: string;
  clientName: string;
  scope: string;
  redirectUri: string;
}): Promise<string> {
  return [
    'Authorize MCP session',
    `client: ${sanitizeConsentField(args.clientName)}`,
    `authz_sha256: ${await hashAuthz(args.authz)}`,
    `scope: ${sanitizeConsentField(args.scope)}`,
    `redirect_uri: ${sanitizeConsentField(args.redirectUri)}`,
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
