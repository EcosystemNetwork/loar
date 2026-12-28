/** Stock voices for characters. Cloned voices aren't allowed: they belong to people. */
import { z } from 'zod';
import { db } from '../../lib/firebase';
import { isNpcVoiceProvider } from '../npc-voice-providers';
import { getTtsModelById } from '../tts-models';

const id = z.string().min(1).max(200);
export const voiceSchema = z.object({ modelId: id, voiceId: id });
export type CharacterVoice = z.infer<typeof voiceSchema>;

export function isStockVoice({ modelId, voiceId }: CharacterVoice): boolean {
  const model = getTtsModelById(modelId);
  return isNpcVoiceProvider(model?.provider) && !!model?.voices.some((v) => v.id === voiceId);
}

export const UNKNOWN_VOICE =
  'Unknown voice. Characters can use stock voices from ElevenLabs, Cartesia or Deepgram.';

/**
 * The voice stored on a wiki entry, if its creators picked one. One from a
 * provider NPCs no longer use counts as none, but stays stored.
 */
export function storedVoice(
  entity: FirebaseFirestore.DocumentData | undefined
): CharacterVoice | null {
  const voice = voiceSchema.safeParse(entity?.characterVoice).data;
  return voice && isStockVoice(voice) ? voice : null;
}

export async function voiceOf(characterId: string): Promise<CharacterVoice | null> {
  return storedVoice((await db.collection('entities').doc(characterId).get()).data());
}
