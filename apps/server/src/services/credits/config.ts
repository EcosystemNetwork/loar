/**
 * Hybrid credits: when a job is charged.
 *
 * A user who has their own key for a provider (BYOK) is never charged. A user
 * without one may run the job on LOAR's server key for that provider, paid for
 * in credits, but only when:
 *
 *   - `CREDITS_ENABLED=true` (off by default, so deploying this changes nothing),
 *   - the provider is one LOAR holds a key for (its `serverPoolEnvVar` is set).
 *
 * Anything else (own GPU, shared GPU, unknown providers, credits switched off)
 * stays BYOK-only: nothing is charged and no server key is handed out.
 */
import { isKnownProvider, serverPoolAvailable, type ProviderId } from '../provider-keys';

export function creditsEnabled(): boolean {
  return (process.env.CREDITS_ENABLED ?? '').toLowerCase() === 'true';
}

/** Provider names used by model registries that differ from the key registry's. */
const PROVIDER_ALIASES: Record<string, ProviderId> = {
  gemini: 'google',
  veo: 'google',
  'google-veo': 'google',
  kling: 'fal',
};

/** Maps a registry/route provider name to a key-registry provider id, or null. */
export function toProviderId(provider: string): ProviderId | null {
  const p = provider.toLowerCase();
  if (isKnownProvider(p)) return p;
  return PROVIDER_ALIASES[p] ?? null;
}

/**
 * The provider whose server key a credit-paid job may use, or null when the
 * job cannot be paid for with credits at all.
 */
export function poolProviderFor(provider: string): ProviderId | null {
  if (!creditsEnabled()) return null;
  const id = toProviderId(provider);
  if (!id || !serverPoolAvailable(id)) return null;
  return id;
}
