/** Stock voices for characters. Cloned voices aren't allowed: they belong to people. */
import { z } from 'zod';
import { db } from '../../lib/firebase';
import { getTtsModelById } from '../tts-models';

const id = z.string().min(1).max(200);
export const voiceSchema = z.object({ modelId: id, voiceId: id });
export type CharacterVoice = z.infer<typeof voiceSchema>;

export function isStockVoice({ modelId, voiceId }: CharacterVoice): boolean {
  return !!getTtsModelById(modelId)?.voices.some((v) => v.id === voiceId);
}

/** The voice stored on a wiki entry, if its creators picked one. */
export const storedVoice = (entity: FirebaseFirestore.DocumentData | undefined) =>
  voiceSchema
    .nullable()
    .catch(null)
    .parse(entity?.characterVoice ?? null);

export async function voiceOf(characterId: string): Promise<CharacterVoice | null> {
  return storedVoice((await db.collection('entities').doc(characterId).get()).data());
}
