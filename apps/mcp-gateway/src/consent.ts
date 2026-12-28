/**
 * Consent statement for hosted MCP OAuth.
 *
 * The signed-in user approves this exact text on loar.fun, and the API issues a
 * short grant tied to its hash. The gateway rebuilds the text from the stored
 * PendingAuthorization, so a grant for any other request is refused.
 * Query-string client_name / redirect_uri / scope are untrusted and must never
 * feed this statement.
 */
import { createHash } from 'node:crypto';

export function hashAuthz(authz: string): string {
  return createHash('sha256').update(authz, 'utf8').digest('hex');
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

export function buildMcpConsentStatement(args: {
  authz: string;
  clientName: string;
  scope: string;
  redirectUri: string;
}): string {
  return [
    'Authorize MCP session',
    `client: ${sanitizeConsentField(args.clientName)}`,
    `authz_sha256: ${hashAuthz(args.authz)}`,
    `scope: ${sanitizeConsentField(args.scope)}`,
    `redirect_uri: ${sanitizeConsentField(args.redirectUri)}`,
  ].join('\n');
}

/** What the signed-in user approves: SHA-256 of the statement. The API ties its grant to this. */
export function consentHash(args: Parameters<typeof buildMcpConsentStatement>[0]): string {
  return createHash('sha256').update(buildMcpConsentStatement(args), 'utf8').digest('hex');
}
