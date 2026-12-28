/**
 * The text a person approves when they connect an AI agent through the hosted
 * MCP gateway, and its hash.
 *
 * Must produce the same bytes as `apps/mcp-gateway/src/consent.ts`: the gateway
 * rebuilds the text from its own record, and the approval only counts when the
 * hashes match.
 */
export interface McpConsentRequest {
  authz: string;
  clientName: string;
  scope: string;
  redirectUri: string;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Replace control characters so a field cannot forge extra lines. */
function sanitizeField(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 32 || code === 127 ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

export async function mcpConsentHash(request: McpConsentRequest): Promise<string> {
  const statement = [
    'Authorize MCP session',
    `client: ${sanitizeField(request.clientName)}`,
    `authz_sha256: ${await sha256Hex(request.authz)}`,
    `scope: ${sanitizeField(request.scope)}`,
    `redirect_uri: ${sanitizeField(request.redirectUri)}`,
  ].join('\n');
  return sha256Hex(statement);
}

/** The gateway callback, or null when the link points anywhere but a LOAR gateway. */
export function trustedGatewayCallback(returnTo: string | undefined, dev: boolean): URL | null {
  if (!returnTo) return null;
  let url: URL;
  try {
    url = new URL(returnTo);
  } catch {
    return null;
  }
  const origins = ['https://mcp.loar.fun'];
  if (dev) origins.push('http://localhost:3334', 'http://127.0.0.1:3334');
  if (!origins.includes(url.origin) || url.pathname !== '/callback') return null;
  return new URL('/callback', url.origin);
}
