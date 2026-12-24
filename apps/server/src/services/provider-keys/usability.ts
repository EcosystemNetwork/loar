/**
 * Model usability — answers "can *this* user actually dispatch to this
 * model right now?" for a model catalog entry.
 *
 * Usable when the caller has their own (enabled) key for the model's
 * provider, or (hybrid credits) when the catalog's route charges credits for
 * a server-key run (`payableWithCredits`), credits are on and LOAR holds a key
 * for the provider. That matches what dispatch will allow: the server key is
 * only handed out inside a credit-paid scope.
 *
 * Centralized here so every model catalog endpoint (image, video, tts,
 * audio, editing, transcription, …) reports the same `usableByMe` /
 * `unusableReason` shape the frontend renders as a locked state with a
 * "connect your key" prompt.
 */
import { isKnownProvider } from './registry';
import { creditsOn, serverPoolAvailable } from './dispatcher';
import { listForUser } from './store';
import { PROVIDER_REGISTRY } from './registry';

/**
 * ComfyUI models run on the user's own connected GPU (or a ComfyUI this server can
 * reach), so there is no key to bring and `comfyui` is deliberately absent from
 * the BYOK `PROVIDER_REGISTRY`. `getByokProviderSet` reports it as available
 * when there is somewhere to run it.
 */
const OWN_GPU_PROVIDER = 'comfyui';
/** Someone else's GPU, paid from a prepaid balance. Off unless the trial is on. */
const SHARED_GPU_PROVIDER = 'gpu-community';
const GPU_REASONS: Record<string, string> = {
  [OWN_GPU_PROVIDER]: 'Connect your GPU in Settings → My GPU to use this model.',
  [SHARED_GPU_PROVIDER]: 'Needs a shared GPU online and prepaid balance. See Settings → My GPU.',
};

async function sharedGpuAvailable(userId: string | null | undefined): Promise<boolean> {
  const { communityEnabled, communityTerms, gpuStore } = await import('../gpu-agent');
  if (!userId || !communityEnabled()) return false;
  try {
    const { availableMicros } = await gpuStore().money.wallet(userId);
    if (availableMicros < communityTerms().priceMicros) return false;
    return await gpuStore().hasOnlineHost(userId);
  } catch {
    return false;
  }
}

async function ownGpuAvailable(userId: string | null | undefined): Promise<boolean> {
  const { localComfyConfigured, gpuStore } = await import('../gpu-agent');
  if (localComfyConfigured()) return true;
  if (!userId) return false;
  try {
    return await gpuStore().hasOnlineAgent(userId);
  } catch {
    return false; // a presence lookup must never break the model catalog
  }
}

export interface ModelUsability {
  /** True when the current caller can dispatch to this model right now. */
  usableByMe: boolean;
  /** Why it's unusable — surface to the UI for the disabled/"Coming Soon" tooltip. */
  unusableReason: string | null;
  sourceOnDispatch: 'byok' | 'server' | null;
}

/** Providers the user can dispatch to: enabled BYOK keys, plus their own GPU when connected. */
export async function getByokProviderSet(userId: string | null | undefined): Promise<Set<string>> {
  const [keys, gpu, sharedGpu] = await Promise.all([
    userId ? listForUser(userId) : [],
    ownGpuAvailable(userId),
    sharedGpuAvailable(userId),
  ]);
  const usable = new Set<string>(keys.filter((k) => k.enabled).map((k) => k.provider));
  if (gpu) usable.add(OWN_GPU_PROVIDER);
  if (sharedGpu) usable.add(SHARED_GPU_PROVIDER);
  return usable;
}

/**
 * Synchronous per-model usability check — call `getByokProviderSet` once per
 * request and reuse it across every model in the catalog being listed.
 */
export function computeModelUsability(
  provider: string,
  byokProviders: Set<string>,
  /**
   * Kept for call-site compatibility (catalogs pass the model's
   * `serverPoolAvailable` flag); the live env check below is used instead.
   */
  _modelServerPoolAvailable = true,
  /** True only for catalogs whose generate route reserves credits (services/credits). */
  payableWithCredits = false
): ModelUsability {
  if (GPU_REASONS[provider]) {
    return byokProviders.has(provider)
      ? { usableByMe: true, unusableReason: null, sourceOnDispatch: 'server' }
      : {
          usableByMe: false,
          unusableReason: GPU_REASONS[provider],
          sourceOnDispatch: null,
        };
  }
  if (!isKnownProvider(provider)) {
    return { usableByMe: false, unusableReason: 'Unknown provider', sourceOnDispatch: null };
  }
  const hasByok = byokProviders.has(provider);
  if (!hasByok && payableWithCredits && creditsOn() && serverPoolAvailable(provider)) {
    return { usableByMe: true, unusableReason: null, sourceOnDispatch: 'server' };
  }
  return {
    usableByMe: hasByok,
    unusableReason: hasByok
      ? null
      : `Add a ${PROVIDER_REGISTRY[provider].displayName} API key in Settings to enable this model.`,
    sourceOnDispatch: hasByok ? 'byok' : null,
  };
}
