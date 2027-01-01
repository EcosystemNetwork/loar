/**
 * Access control for voices that live on LOAR's shared provider accounts.
 *
 * Instant clones and designed voices created with LOAR's key are private to
 * the account that made them. Stock / premade catalog voices stay usable by
 * everyone. A non-stock voice with no recorded owner is refused on the shared
 * key: we cannot prove who made it, so nobody else may list or speak with it.
 *
 * Besides the owner, a voice may be spoken with by someone who licensed it from
 * the owner, or by a teammate using a character voice in the owner's universe.
 */
import { TRPCError } from '@trpc/server';
import { db } from './firebase';
import { elevenLabsService, type ElevenLabsVoice } from '../services/elevenlabs';
import { getTtsModelById } from '../services/tts-models';
import { NoKeyAvailableError } from '../services/provider-keys';
import { creditsOn } from '../services/provider-keys/dispatcher';

const STOCK_ELEVEN_CATEGORIES = new Set(['premade', 'professional', 'famous', 'high_quality']);

export function isPlatformProviderKey(apiKey: string | undefined, envName: string): boolean {
  const platform = process.env[envName]?.trim();
  return !!platform && !!apiKey && apiKey === platform;
}

export function isStockElevenLabsVoice(
  voice: Pick<ElevenLabsVoice, 'category' | 'voice_id'>
): boolean {
  if (STOCK_ELEVEN_CATEGORIES.has((voice.category ?? '').toLowerCase())) return true;
  const model = getTtsModelById('eleven-flash-v25');
  return !!model?.voices.some((v) => v.id === voice.voice_id);
}

export async function recordSharedVoice(opts: {
  voiceId: string;
  ownerUid: string;
  provider: 'elevenlabs' | 'cartesia';
  source: 'clone' | 'design';
}): Promise<void> {
  if (!db || !opts.voiceId || !opts.ownerUid) return;
  await db.collection('voiceClones').doc(`${opts.provider}:${opts.voiceId}`).set({
    voiceId: opts.voiceId,
    userId: opts.ownerUid,
    provider: opts.provider,
    source: opts.source,
    createdAt: new Date(),
  });
}

async function persistRecoveredOwner(
  voiceId: string,
  ownerUid: string,
  provider: 'elevenlabs' | 'cartesia',
  source: 'clone' | 'design'
): Promise<string> {
  await recordSharedVoice({ voiceId, ownerUid, provider, source });
  return ownerUid;
}

/** Owner uid for a shared-account voice, recovering from older records when needed. */
export async function findSharedVoiceOwner(
  voiceId: string,
  provider: 'elevenlabs' | 'cartesia' = 'elevenlabs'
): Promise<string | null> {
  if (!db || !voiceId) return null;

  const recorded = await db
    .collection('voiceClones')
    .where('voiceId', '==', voiceId)
    .limit(5)
    .get();
  for (const doc of recorded.docs) {
    const data = doc.data() ?? {};
    if (data.provider && data.provider !== provider) continue;
    if (typeof data.userId === 'string' && data.userId) return data.userId;
  }

  const generations = await db
    .collection('voiceGenerations')
    .where('voiceId', '==', voiceId)
    .limit(10)
    .get();
  for (const doc of generations.docs) {
    const data = doc.data() ?? {};
    const type = String(data.type ?? '');
    if (type !== 'instant_clone' && type !== 'voice_design') continue;
    if (typeof data.userId === 'string' && data.userId) {
      return persistRecoveredOwner(
        voiceId,
        data.userId,
        provider,
        type === 'voice_design' ? 'design' : 'clone'
      );
    }
  }

  // Character voices designed in the scene editor were once recorded only on
  // their voice profile. The server writes both fields; `voiceId` there is
  // always an ElevenLabs design (Cartesia picks go in `cartesiaVoiceId`).
  if (provider === 'elevenlabs') {
    const profiles = await db
      .collection('voiceProfiles')
      .where('voiceId', '==', voiceId)
      .limit(1)
      .get();
    const createdBy = profiles.docs[0]?.data()?.createdBy;
    if (typeof createdBy === 'string' && createdBy) {
      return persistRecoveredOwner(voiceId, createdBy, provider, 'design');
    }
  }

  // Do not recover ownership from entity metadata. `entities.create` /
  // `entities.update` let a caller write `metadata.elevenLabsVoiceId`, so
  // that field is not a server-authored ownership record.
  return null;
}

async function isCuratedLibraryVoice(voiceId: string): Promise<boolean> {
  if (!db || !voiceId) return false;
  const snap = await db.collection('voiceLibrary').where('voiceId', '==', voiceId).limit(1).get();
  return !snap.empty;
}

const CATALOG_TTL_MS = 5 * 60_000;

/**
 * Keep a provider's voice list for a few minutes, so a scene with many lines
 * doesn't ask for it once per line. If a refresh fails, the last good list is
 * used; with none, the error goes to the caller.
 */
function cachedCatalog<T>(load: () => Promise<T>): () => Promise<T> {
  let last: { value: T; at: number } | null = null;
  let pending: Promise<T> | null = null;
  return async () => {
    if (last && Date.now() - last.at < CATALOG_TTL_MS) return last.value;
    pending ??= load().finally(() => {
      pending = null;
    });
    try {
      const value = await pending;
      last = { value, at: Date.now() };
      return value;
    } catch (err) {
      if (last) return last.value;
      throw err;
    }
  };
}

// Only LOAR's own keys get this far, so there is one list per provider.
const elevenCatalog = cachedCatalog(() => elevenLabsService.listVoices());
const cartesiaCatalog = cachedCatalog(async () => {
  const { cartesiaService } = await import('../services/cartesia');
  return cartesiaService.listVoices(process.env.CARTESIA_API_KEY?.trim() ?? '');
});

async function isPresetVoice(
  voiceId: string,
  provider: 'elevenlabs' | 'cartesia'
): Promise<boolean> {
  if (provider === 'elevenlabs') {
    return !!getTtsModelById('eleven-flash-v25')?.voices.some((v) => v.id === voiceId);
  }
  const { getVisibleTtsModels } = await import('../services/tts-models');
  return getVisibleTtsModels().some(
    (m) => m.provider === 'cartesia' && m.voices.some((v) => v.id === voiceId)
  );
}

/** Whether the provider lists the voice as stock. Throws if the list can't be loaded. */
async function isStockInCatalog(
  voiceId: string,
  provider: 'elevenlabs' | 'cartesia'
): Promise<boolean> {
  if (provider === 'elevenlabs') {
    const listed = (await elevenCatalog()).find((v) => v.voice_id === voiceId);
    return !!listed && isStockElevenLabsVoice(listed);
  }
  // On LOAR's key, owned voices are the platform's private ones, not stock.
  const listed = (await cartesiaCatalog()).find((v) => v.id === voiceId);
  return !!listed && !listed.isOwner;
}

export async function filterSharedElevenLabsCatalog(
  voices: ElevenLabsVoice[],
  callerUid: string | null | undefined
): Promise<ElevenLabsVoice[]> {
  const owned = new Set<string>();
  if (callerUid && db) {
    const snap = await db
      .collection('voiceClones')
      .where('userId', '==', callerUid)
      .limit(200)
      .get();
    for (const doc of snap.docs) {
      const id = doc.data()?.voiceId;
      if (typeof id === 'string') owned.add(id);
    }
  }
  const kept: ElevenLabsVoice[] = [];
  for (const voice of voices) {
    if (
      isStockElevenLabsVoice(voice) ||
      owned.has(voice.voice_id) ||
      (await isCuratedLibraryVoice(voice.voice_id))
    ) {
      kept.push(voice);
      continue;
    }
    if (callerUid) {
      const owner = await findSharedVoiceOwner(voice.voice_id);
      if (owner && owner === callerUid) kept.push(voice);
    }
  }
  return kept;
}

/**
 * Refuse a shared-account voice the caller may not use. No-ops when the
 * request is using the caller's own provider key.
 */
export async function assertSharedVoiceUsable(opts: {
  voiceId: string;
  callerUid: string | null | undefined;
  apiKey?: string;
  provider: 'elevenlabs' | 'cartesia';
  /**
   * Set when the voice comes from a universe's voice profile: who made that
   * profile. The route must already have checked that the caller is on that
   * universe's team.
   */
  profileCreatorUid?: string | null;
}): Promise<void> {
  if (!opts.voiceId) return;
  const { voiceId, provider, callerUid } = opts;
  const envName = provider === 'cartesia' ? 'CARTESIA_API_KEY' : 'ELEVENLABS_API_KEY';
  if (opts.apiKey && !isPlatformProviderKey(opts.apiKey, envName)) return;

  // With credits off nothing runs on LOAR's key, so no key means the user has
  // to add one. With credits on, some routes check before the paid job that
  // supplies LOAR's key, so carry on.
  if (!opts.apiKey && !creditsOn()) {
    const cause = new NoKeyAvailableError(provider);
    throw new TRPCError({ code: 'FORBIDDEN', message: cause.message, cause });
  }

  if (await isPresetVoice(voiceId, provider)) return;
  if (provider === 'elevenlabs' && (await isCuratedLibraryVoice(voiceId))) return;

  let catalogError: unknown;
  try {
    if (await isStockInCatalog(voiceId, provider)) return;
  } catch (err) {
    catalogError = err;
  }

  const owner = await findSharedVoiceOwner(voiceId, provider);
  if (owner) {
    if (owner === callerUid) return;
    // Not for Cartesia: a profile's Cartesia voice id is typed in by users.
    if (provider === 'elevenlabs' && owner === opts.profileCreatorUid) return;
    if (callerUid && provider === 'elevenlabs') {
      const { hasLicenseFromVoiceOwner } = await import('./likeness-access');
      if (await hasLicenseFromVoiceOwner({ voiceId, ownerUid: owner, buyerUid: callerUid })) return;
    }
  } else if (catalogError) {
    // It may well be a stock voice: don't call it private when we can't tell.
    console.warn(
      `[voice] ${provider} voice list unavailable:`,
      catalogError instanceof Error ? catalogError.message : catalogError
    );
    throw new TRPCError({
      code: 'SERVICE_UNAVAILABLE',
      message: "This voice couldn't be checked right now. Try again in a moment.",
    });
  }

  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'This voice is private to the account that created it.',
  });
}
