/**
 * Shared GPUs: switch, prices, and what may be sent to a stranger's machine.
 * Off unless GPU_COMMUNITY_ENABLED=true. See docs/shared-gpu.md.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { GpuAgentError } from './errors';
import { MICROS, type CommunityTerms } from './money';

export const COMMUNITY_PROVIDER = 'gpu-community';
export const TOPUP_USD = [5, 10, 25] as const;

export const communityEnabled = () => process.env.GPU_COMMUNITY_ENABLED === 'true';

function envNumber(name: string, fallback: number, max: number): number {
  const raw = process.env[name];
  const n = raw ? Number(raw) : fallback;
  // A typo here would misprice every clip, so fall back rather than guess.
  return Number.isFinite(n) && n > 0 && n <= max ? n : fallback;
}

export const hostSharePercent = () => envNumber('GPU_COMMUNITY_HOST_SHARE_PERCENT', 80, 100);

/** Price of one clip. Fixed on the job when it is queued. */
export function communityTerms(resolution?: string): CommunityTerms {
  const usd =
    resolution === '720p'
      ? envNumber('GPU_COMMUNITY_PRICE_720P_USD', 0.025, 10)
      : envNumber('GPU_COMMUNITY_PRICE_480P_USD', 0.0125, 10);
  const priceMicros = Math.round(usd * MICROS);
  return { priceMicros, hostMicros: Math.floor((priceMicros * hostSharePercent()) / 100) };
}

/**
 * Other video providers screen prompts themselves; a host's ComfyUI does not.
 * A word list is a floor, not moderation: finished clips are still scanned.
 */
const BLOCKED =
  /\b(nudes?|nudity|naked|topless|undress(?:ed|ing)?|lingerie|sex|sexual(?:ly|ized)?|sexy|porn\w*|nsfw|erotic\w*|hentai|orgasm\w*|genitals?|blowjob|masturbat\w*|rape[ds]?|raping|incest|loli(?:ta)?|shota|beheading|decapitat\w*|dismember\w*)\b/i;

export function assertPromptShareable(prompt: string): void {
  if (BLOCKED.test(prompt.normalize('NFKC'))) {
    throw new GpuAgentError(
      400,
      "Shared GPUs can't render sexual or graphically violent prompts. Rephrase and try again."
    );
  }
}

/** Hosts can read what they render, so nothing private may go to one. */
export async function assertShareable(
  db: Firestore,
  input: {
    prompt: string;
    mode: string;
    universeId?: string;
    entityId?: string;
    [key: string]: unknown;
  }
): Promise<void> {
  const attached = [
    'imageUrl',
    'startFrameUrl',
    'endFrameUrl',
    'motionMaskUrl',
    'referenceBundleEntityId',
    'entityId',
  ].some((k) => input[k]);
  if (input.mode !== 'text_to_video' || attached || (input.castMemberIds as unknown[])?.length) {
    throw new GpuAgentError(
      400,
      'Shared GPUs only take text prompts for now. Remove images, cast and linked characters.'
    );
  }
  assertPromptShareable(`${input.prompt} ${input.negativePrompt ?? ''}`);
  if (input.universeId) {
    const doc = await db.collection('cinematicUniverses').doc(input.universeId.toLowerCase()).get();
    const d = doc.data();
    if (!d || d.isPrivate === true || d.isHidden === true) {
      throw new GpuAgentError(
        403,
        "This universe is private, so its clips can't run on shared GPUs."
      );
    }
  }
}
