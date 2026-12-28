/** NPCs speak with ElevenLabs, Cartesia and Deepgram only. */
import { expect, it } from 'vitest';
import { isStockVoice, storedVoice } from '../services/showrunner/voice';
import { getVisibleTtsModels } from '../services/tts-models';

it('takes stock voices from the three providers and no others', () => {
  const taken = getVisibleTtsModels().filter((m) =>
    m.voices.some((v) => isStockVoice({ modelId: m.id, voiceId: v.id }))
  );
  expect([...new Set(taken.map((m) => m.provider))].sort()).toEqual([
    'cartesia',
    'deepgram',
    'elevenlabs',
  ]);
  expect(isStockVoice({ modelId: 'aura-2-deepgram', voiceId: 'my-clone' })).toBe(false);
});

it('ignores a saved voice from any other provider', () => {
  const luna = { modelId: 'aura-2-deepgram', voiceId: 'aura-2-luna-en' };
  expect(storedVoice({ characterVoice: luna })).toEqual(luna);
  expect(
    storedVoice({ characterVoice: { modelId: 'gpt-4o-mini-tts', voiceId: 'nova' } })
  ).toBeNull();
  expect(storedVoice({})).toBeNull();
  expect(storedVoice(undefined)).toBeNull();
});
