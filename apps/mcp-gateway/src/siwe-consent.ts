/**
 * Canonical SIWE consent statement for hosted MCP OAuth.
 *
 * The wallet signs this exact statement. The gateway rebuilds it from the
 * stored PendingAuthorization and rejects any callback whose SIWE message
 * does not contain the same bytes. Query-string client_name / redirect_uri /
 * scope are untrusted and must never feed this statement.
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

/** EIP-4361 statement is the block between the address line and the URI line. */
export function extractSiweStatement(message: string): string | null {
  const lines = message.split('\n');
  if (lines.length < 4) return null;
  // Line 0 domain, line 1 address, line 2 empty, then statement until a blank
  // line that precedes `URI:`.
  let i = 3;
  const statement: string[] = [];
  while (i < lines.length) {
    if (lines[i] === '' && lines[i + 1]?.startsWith('URI: ')) break;
    statement.push(lines[i] ?? '');
    i += 1;
  }
  if (statement.length === 0) return null;
  return statement.join('\n');
}

export function siweStatementMatches(message: string, expected: string): boolean {
  return extractSiweStatement(message) === expected;
}
