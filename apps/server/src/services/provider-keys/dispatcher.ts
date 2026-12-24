/**
 * Resolve which API key to use for a given (user, provider) request.
 *
 * 1. The user's own enabled key for this provider → `source: 'byok'`.
 * 2. Otherwise, LOAR's server key → `source: 'server'`, but ONLY inside a
 *    credit-paid scope for this same user (see services/credits/scope.ts):
 *    the user was charged credits for this job by `reserve()`. Credits must
 *    also be enabled (`CREDITS_ENABLED=true`) and the server key configured.
 * 3. Otherwise throw `NoKeyAvailableError` (the web shows "add a key").
 *
 * Callers should not cache the resolved key — every dispatch should
 * re-resolve so disabled/rotated keys are picked up immediately.
 */
import { isKnownProvider, PROVIDER_REGISTRY } from './registry';
import { exists, loadPlaintext } from './store';
import { NoKeyAvailableError, UnknownProviderError, type ProviderId } from './types';
// Imported from the scope module directly (not services/credits) to avoid an
// import cycle: credits/config imports this module.
import { getPaidScope } from '../credits/scope';

export { NoKeyAvailableError };

export interface ResolvedKey {
  apiKey: string;
  source: 'byok' | 'server';
  /** Set when source='byok' — for audit logging. */
  keyFingerprint?: string;
  provider: ProviderId;
}

export async function resolveProviderKey(userId: string, provider: string): Promise<ResolvedKey> {
  if (!isKnownProvider(provider)) throw new UnknownProviderError(provider);

  const own = await loadUsableByokKey(userId, provider);
  if (own) return { apiKey: own, source: 'byok', provider };

  const scope = getPaidScope();
  if (scope && scope.userId === userId && creditsOn()) {
    const apiKey = process.env[PROVIDER_REGISTRY[provider].serverPoolEnvVar];
    if (apiKey) return { apiKey, source: 'server', provider };
  }

  throw new NoKeyAvailableError(provider);
}

/** `CREDITS_ENABLED=true`. Mirrors services/credits/config (kept here to avoid a cycle). */
export function creditsOn(): boolean {
  return (process.env.CREDITS_ENABLED ?? '').toLowerCase() === 'true';
}

/** The user's own key if it exists, is enabled and decrypts; else null. */
async function loadUsableByokKey(userId: string, provider: ProviderId): Promise<string | null> {
  if (!(await exists(userId, provider))) return null;
  try {
    return await loadPlaintext(userId, provider);
  } catch {
    // Disabled/corrupt key: same as no key.
    return null;
  }
}

/** True when the user has their own working key for this provider. */
export async function hasUsableByokKey(userId: string, provider: ProviderId): Promise<boolean> {
  return (await loadUsableByokKey(userId, provider)) !== null;
}

/**
 * Synchronous check — useful for capability-aware UIs. Returns true if
 * the caller can dispatch to this provider without throwing
 * `NoKeyAvailableError`, considering only the server pool. To check for
 * BYOK availability, call `exists()` from the store directly.
 */
export function serverPoolAvailable(provider: ProviderId): boolean {
  const envVar = PROVIDER_REGISTRY[provider].serverPoolEnvVar;
  const v = process.env[envVar];
  if (v && v.length > 0) return true;
  // Deepgram historically used DEEPGRAM_SERVER_API_KEY; keep that alias.
  if (provider === 'deepgram') {
    const legacy = process.env.DEEPGRAM_SERVER_API_KEY;
    return !!(legacy && legacy.length > 0);
  }
  return false;
}
