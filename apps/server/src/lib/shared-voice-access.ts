/**
 * Access control for voices that live on LOAR's shared provider accounts.
 *
 * Instant clones and designed voices created with LOAR's key are private to
 * the account that made them. Stock / premade catalog voices stay usable by
 * everyone. A non-stock voice with no recorded owner is refused on the shared
 * key: we cannot prove who made it, so nobody else may list or speak with it.
 */
import { TRPCError } from '@trpc/server';
import { db } from './firebase';
import { elevenLabsService, type ElevenLabsVoice } from '../services/elevenlabs';
import { getTtsModelById } from '../services/tts-models';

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
  provider: 'elevenlabs' | 'cartesia'
): Promise<string> {
  await recordSharedVoice({ voiceId, ownerUid, provider, source: 'clone' });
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
      return persistRecoveredOwner(voiceId, data.userId, provider);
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

async function isStockCartesiaVoice(voiceId: string, apiKey?: string): Promise<boolean> {
  const { getVisibleTtsModels } = await import('../services/tts-models');
  if (
    getVisibleTtsModels().some(
      (m) => m.provider === 'cartesia' && m.voices.some((v) => v.id === voiceId)
    )
  ) {
    return true;
  }
  if (!apiKey) return false;
  try {
    const { cartesiaService } = await import('../services/cartesia');
    const voices = await cartesiaService.listVoices(apiKey);
    const listed = voices.find((v) => v.id === voiceId);
    // On LOAR's key, owned voices are the platform's private ones, not stock.
    return !!listed && !listed.isOwner;
  } catch {
    return false;
  }
}

async function loadElevenCatalog(): Promise<ElevenLabsVoice[]> {
  try {
    return await elevenLabsService.listVoices();
  } catch {
    return [];
  }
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
 * Refuse a shared-account voice the caller does not own. No-ops when the
 * request is using the caller's own provider key.
 */
export async function assertSharedVoiceUsable(opts: {
  voiceId: string;
  callerUid: string | null | undefined;
  apiKey?: string;
  provider: 'elevenlabs' | 'cartesia';
}): Promise<void> {
  if (!opts.voiceId) return;
  const envName = opts.provider === 'cartesia' ? 'CARTESIA_API_KEY' : 'ELEVENLABS_API_KEY';
  if (opts.apiKey && !isPlatformProviderKey(opts.apiKey, envName)) return;

  if (opts.provider === 'elevenlabs') {
    const catalog = await loadElevenCatalog();
    const listed = catalog.find((v) => v.voice_id === opts.voiceId);
    if (listed && isStockElevenLabsVoice(listed)) return;
    if (!listed) {
      const preset = getTtsModelById('eleven-flash-v25')?.voices.some((v) => v.id === opts.voiceId);
      if (preset) return;
    }
    if (await isCuratedLibraryVoice(opts.voiceId)) return;
  } else if (await isStockCartesiaVoice(opts.voiceId, opts.apiKey)) {
    return;
  }

  const owner = await findSharedVoiceOwner(opts.voiceId, opts.provider);
  if (owner && opts.callerUid && owner === opts.callerUid) return;

  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'This voice is private to the account that created it.',
  });
}
