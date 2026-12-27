/**
 * A universe's generation rules (`universeGenConfigs`): who may generate, with
 * which models, and what gets added to every prompt. Shared by every path that
 * dispatches a generation, so none of them can skip a creator's settings.
 */
import { TRPCError } from '@trpc/server';
import { db } from '../lib/firebase';

/** The stored config. Loosely typed: old docs may miss any field. */
export type UniverseGenRules = Record<string, any>;

export async function loadGenRules(universeId: string): Promise<UniverseGenRules | null> {
  if (!db) return null;
  const doc = await db.collection('universeGenConfigs').doc(universeId.toLowerCase()).get();
  return doc.exists ? (doc.data() as UniverseGenRules) : null;
}

/** HOLDERS was a token-balance check. Nothing grants it now, so it stays closed. */
export async function assertMayGenerate(
  rules: UniverseGenRules | null,
  universeId: string,
  user: { uid: string; address?: string | null }
): Promise<void> {
  if (rules?.accessType !== 'WHITELISTED') return;
  const address = user.address?.toLowerCase();
  const whitelisted = (rules.whitelistedAddresses || []).map((a: string) => a.toLowerCase());
  if (address && whitelisted.includes(address)) return;
  const universe = await db.collection('cinematicUniverses').doc(universeId.toLowerCase()).get();
  if (universe.data()?.creator?.toLowerCase() === user.uid.toLowerCase()) return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'Not whitelisted for generation in this universe',
  });
}

/** Why a model can't be used in this universe, or null if it can. */
export function modelRefusal(rules: UniverseGenRules | null, modelId: string): string | null {
  const approved: string[] = rules?.approvedModelIds || [];
  const blocked: string[] = rules?.blockedModelIds || [];
  if (approved.length > 0 && !approved.includes(modelId)) {
    return 'Selected model is not approved for this universe';
  }
  if (blocked.includes(modelId)) return 'Selected model is blocked in this universe';
  return null;
}

/** Add the universe's prompt prefix, suffix and negative prompts. */
export function applyPromptRules(
  rules: UniverseGenRules | null,
  prompt: string,
  negativePrompt?: string
): { prompt: string; negativePrompt?: string } {
  // One line, bounded: config values must not be able to restructure a prompt.
  const clean = (s: string) => s.replace(/[\n\r]/g, ' ').slice(0, 2000);
  if (rules?.defaultPromptPrefix) prompt = `${clean(rules.defaultPromptPrefix)} ${prompt}`;
  if (rules?.defaultPromptSuffix) prompt = `${prompt} ${clean(rules.defaultPromptSuffix)}`;
  if (rules?.negativePrompts?.length > 0) {
    const added = rules!.negativePrompts.map(clean).join(', ');
    negativePrompt = negativePrompt ? `${negativePrompt}, ${added}` : added;
  }
  return { prompt, negativePrompt };
}
