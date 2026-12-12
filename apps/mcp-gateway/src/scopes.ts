/** OAuth scopes the hosted connector will issue. Keep in sync with the API server. */

export const DEFAULT_SCOPE = 'mcp';
export const PRIVILEGED_SCOPE = 'mcp_privileged';

export function normalizeRequestedScope(
  raw: string | null
): { ok: true; scope: string } | { ok: false; error: string } {
  const parts = (raw ?? '')
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return { ok: true, scope: DEFAULT_SCOPE };
  for (const part of parts) {
    if (part === 'mcp_server' || part === 'admin.all') {
      return { ok: false, error: `scope ${part} cannot be requested` };
    }
    if (part !== DEFAULT_SCOPE && part !== PRIVILEGED_SCOPE) {
      return { ok: false, error: `unknown scope ${part}` };
    }
  }
  const ordered = [DEFAULT_SCOPE, PRIVILEGED_SCOPE].filter((scope) => parts.includes(scope));
  if (!ordered.includes(DEFAULT_SCOPE)) ordered.unshift(DEFAULT_SCOPE);
  return { ok: true, scope: ordered.join(' ') };
}
