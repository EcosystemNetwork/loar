/**
 * Keep a universe in scope across create-flow redirects.
 *
 * Signed-in visits to `/create/faction?universe=0x…` were bouncing through
 * `/login` before the cookie session resolved, and the login return path was
 * only `/create/faction`. Login already follows pathname + search, so the
 * query has to be on that path or the form submits with universeAddress null.
 */

const NON_UNIVERSE_TARGETS = new Set(['__off__', '__gallery__']);

/** True only after auth has resolved and the visitor is actually signed out. */
export function shouldBounceToLogin(state: {
  sessionReady: boolean;
  isAuthenticated: boolean;
  isAuthenticating: boolean;
}): boolean {
  if (!state.sessionReady || state.isAuthenticating) return false;
  return !state.isAuthenticated;
}

/**
 * Login `redirect` value. Includes `?universe=` when the create page had one,
 * so the hop back from `/login` does not open an unscoped form.
 */
export function createPageRedirect(path: string, universe: string | null | undefined): string {
  if (!universe) return path;
  return `${path}?${new URLSearchParams({ universe }).toString()}`;
}

/** Search for `/create/$kind` and other links that should stay inside a wiki. */
export function createKindSearch(
  target: string | null | undefined
): { universe: string } | Record<string, never> {
  if (!target || NON_UNIVERSE_TARGETS.has(target)) return {};
  return { universe: target };
}

/**
 * Search carried from `/sandbox` (and any other hop) onto `/create`.
 * Drops values the create hub schema would reject.
 */
export function createHubSearch(search: unknown): {
  universe?: string;
  mode?: 'image' | 'video';
  image?: string;
  prompt?: string;
} {
  const raw = search && typeof search === 'object' ? (search as Record<string, unknown>) : {};
  const out: {
    universe?: string;
    mode?: 'image' | 'video';
    image?: string;
    prompt?: string;
  } = {};
  if (typeof raw.universe === 'string' && raw.universe.length > 0) out.universe = raw.universe;
  if (raw.mode === 'image' || raw.mode === 'video') out.mode = raw.mode;
  if (typeof raw.image === 'string' && isHttpUrl(raw.image)) out.image = raw.image;
  if (typeof raw.prompt === 'string' && raw.prompt.length > 0) {
    out.prompt = raw.prompt.slice(0, 2000);
  }
  return out;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
