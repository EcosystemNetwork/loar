/**
 * OAuth client allowlist.
 *
 * Entries are `client_id:redirect_uri_prefix`. The prefix is a URL, so it
 * contains colons (`https://...`). Splitting on every colon keeps only the
 * scheme (`https`) and would accept any https redirect.
 */

export interface OAuthClientRegistration {
  clientId: string;
  redirectUriPrefix: string;
}

/** Split one allowlist entry on the first colon only. */
export function parseAllowlistEntry(entry: string): OAuthClientRegistration | null {
  const trimmed = entry.trim();
  const idx = trimmed.indexOf(':');
  if (idx <= 0) return null;
  const clientId = trimmed.slice(0, idx).trim();
  const redirectUriPrefix = trimmed.slice(idx + 1).trim();
  if (!clientId || !isConcreteRedirectPrefix(redirectUriPrefix)) return null;
  return { clientId, redirectUriPrefix };
}

export function parseOAuthAllowlist(raw: string): OAuthClientRegistration[] {
  const out: OAuthClientRegistration[] = [];
  for (const part of raw.split(/[\n,]/)) {
    const parsed = parseAllowlistEntry(part);
    if (parsed) out.push(parsed);
  }
  return out;
}

/**
 * A prefix must be an absolute http(s) URL with a host. A bare scheme
 * (`https`) or an origin-less string is rejected so it cannot match every URL.
 */
function isConcreteRedirectPrefix(prefix: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(prefix);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (!parsed.hostname) return false;
  return true;
}

function redirectMatchesPrefix(redirectUri: string, prefix: string): boolean {
  let redirect: URL;
  let allowed: URL;
  try {
    redirect = new URL(redirectUri);
    allowed = new URL(prefix);
  } catch {
    return false;
  }
  if (redirect.origin !== allowed.origin) return false;
  if (redirect.protocol !== 'https:' && redirect.protocol !== 'http:') return false;
  const allowedPath = allowed.pathname;
  if (redirect.pathname === allowedPath) return true;
  const boundary = allowedPath.endsWith('/') ? allowedPath : `${allowedPath}/`;
  return redirect.pathname.startsWith(boundary);
}

const DEV_LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/;

export function isRegisteredClient(
  clients: readonly OAuthClientRegistration[],
  clientId: string,
  redirectUri: string
): boolean {
  if (!clientId || !redirectUri) return false;
  if (clients.length === 0) {
    return DEV_LOOPBACK.test(redirectUri);
  }
  return clients.some(
    (entry) =>
      entry.clientId === clientId && redirectMatchesPrefix(redirectUri, entry.redirectUriPrefix)
  );
}
