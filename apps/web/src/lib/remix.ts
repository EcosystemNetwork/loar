/** Remix recipe helpers: turn lineage events into /create search params. */

export type RemixEvent = {
  /** Lineage id; when present the remix is linked under this asset. */
  assetId?: string;
  prompt: string | null;
  promptRefs?: Array<{ kind: string; url: string }> | null;
  modelId: string | null;
  universeAddress?: string | null;
  outputKind: 'image' | 'video' | 'audio' | '3d' | 'other';
  status?: 'completed' | 'failed';
};

export type RemixSearch = {
  mode: 'image' | 'video';
  prompt?: string;
  model?: string;
  image?: string;
  universe?: string;
  remixOf?: string;
};

export const PROMPT_MAX = 2000;

export function canRemix(event: RemixEvent): boolean {
  if (event.status && event.status !== 'completed') return false;
  if (event.outputKind !== 'image' && event.outputKind !== 'video') return false;
  return !!(event.prompt || event.modelId);
}

/** Build /create search params from one lineage event. */
export function buildRemixSearch(event: RemixEvent): RemixSearch {
  const imageRef = event.promptRefs?.find((r) => r.kind === 'image' && /^https?:\/\//.test(r.url));
  return {
    mode: event.outputKind === 'video' ? 'video' : 'image',
    ...(event.prompt ? { prompt: event.prompt.slice(0, PROMPT_MAX) } : {}),
    ...(event.modelId ? { model: event.modelId } : {}),
    ...(imageRef ? { image: imageRef.url } : {}),
    ...(event.universeAddress ? { universe: event.universeAddress } : {}),
    ...(event.assetId ? { remixOf: event.assetId } : {}),
  };
}

/**
 * Pick the recipe from an ancestor chain (root → self): the model comes from
 * the nearest event that recorded one; the prompt from the nearest that has one.
 */
export function remixSearchFromChain(chain: RemixEvent[]): RemixSearch | null {
  if (chain.length === 0) return null;
  const self = chain[chain.length - 1];
  const reversed = [...chain].reverse();
  const source = reversed.find((e) => e.modelId && canRemix(e)) ?? self;
  const prompt = source.prompt ?? reversed.find((e) => e.prompt)?.prompt ?? null;
  const merged: RemixEvent = {
    ...source,
    prompt,
    outputKind:
      self.outputKind === 'image' || self.outputKind === 'video'
        ? self.outputKind
        : source.outputKind,
    universeAddress: self.universeAddress ?? source.universeAddress ?? null,
    // Link under the asset that was clicked, not the ancestor that supplied
    // the model — the royalty walk then credits the whole chain.
    assetId: self.assetId ?? source.assetId,
  };
  return canRemix({ ...merged, status: 'completed' }) ? buildRemixSearch(merged) : null;
}
