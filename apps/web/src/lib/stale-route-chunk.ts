/**
 * TanStack `lazyRouteComponent` loads a code-split route and reads
 * `mod.component`. After a deploy, a missing hashed chunk can fulfill as
 * `undefined` instead of rejecting, which throws this TypeError.
 */
export function isStaleRouteChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /Cannot read propert(?:y|ies) of undefined \(reading ['"]component['"]\)/.test(message);
}

const RELOAD_KEY = 'loar_stale_route_chunk_reload';

/** Reload once so a stale tab picks up the current route chunks. */
export function reloadOnceForStaleRouteChunk(error: unknown): boolean {
  if (!isStaleRouteChunkError(error)) return false;
  if (typeof sessionStorage === 'undefined' || typeof window === 'undefined') return false;
  if (sessionStorage.getItem(RELOAD_KEY)) return false;
  sessionStorage.setItem(RELOAD_KEY, '1');
  window.location.reload();
  return true;
}
