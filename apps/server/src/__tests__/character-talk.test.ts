import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRPCError } from '@trpc/server';

vi.mock('../services/director-context', () => ({ buildDirectorContext: vi.fn() }));
vi.mock('../services/voice-transcribe', () => ({ transcribeWithDeepgram: vi.fn() }));
vi.mock('../services/llm-models/dispatch', () => ({ dispatchLlm: vi.fn() }));
vi.mock('../services/voice-provider', () => ({
  STANDARD_TTS_MODEL_ID: 'aura-2-deepgram',
  quoteVoiceSttCredits: () => 1,
  quoteVoiceTtsCredits: (_t: string, chars: number) => Math.ceil(chars / 200),
  resolveDeepgramKey: vi.fn(),
  synthesizeWithRoute: vi.fn(),
}));
const charges = vi.hoisted(
  () => [] as Array<{ provider: string; payable: unknown; max: number; actual: number }>
);
vi.mock('../services/credits', () => ({
  withReservation: async (r: any, fn: () => Promise<any>) => {
    const w = await fn();
    charges.push({
      provider: r.provider,
      payable: r.creditsPayable,
      max: r.estimatedCredits,
      actual: w.actualCredits ?? r.estimatedCredits,
    });
    return w.result;
  },
}));
vi.mock('../services/cost-tracker', () => ({ assertProviderAllowed: vi.fn() }));
vi.mock('../lib/firebase', () => ({
  db: {
    collection: () => ({
      doc: () => ({ get: async () => ({ data: () => ({ kind, metadata: { gender: 'Male' } }) }) }),
    }),
  },
}));

import { runCharacterTurn, toSpokenReply, voiceForCharacter } from '../services/character-talk';
import { DEEPGRAM_AURA_VOICES } from '../services/deepgram';
import { buildDirectorContext } from '../services/director-context';
import { dispatchLlm } from '../services/llm-models/dispatch';
import { resolveDeepgramKey, synthesizeWithRoute } from '../services/voice-provider';
import { transcribeWithDeepgram } from '../services/voice-transcribe';

let kind = 'person';
const input = {
  userId: 'u1',
  universeId: 'uni',
  entityId: 'kira',
  audioBase64: 'AAAA',
  mimeType: 'audio/webm',
  history: [
    { role: 'user' as const, text: 'Hi' },
    { role: 'character' as const, text: 'Hello.' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  charges.length = 0;
  kind = 'person';
  vi.mocked(buildDirectorContext).mockResolvedValue({
    universeName: 'Voidborn',
    characters: [],
    nodes: [],
    context: 'Kira is a pilot.',
    entity: { id: 'kira', name: 'Kira' },
    voice: null,
  });
  vi.mocked(resolveDeepgramKey).mockResolvedValue({ apiKey: 'dg', byok: false });
  vi.mocked(transcribeWithDeepgram).mockResolvedValue({ text: ' Who are you? ' } as never);
  vi.mocked(dispatchLlm).mockResolvedValue({ text: '*smiles* I am Kira.' } as never);
  vi.mocked(synthesizeWithRoute).mockResolvedValue({
    audioBuffer: Buffer.from('mp3'),
    contentType: 'audio/mpeg',
    modelId: 'aura',
    provider: 'deepgram',
  });
});

describe('runCharacterTurn', () => {
  it('answers from spoiler-safe context, with history, and speaks the reply', async () => {
    const turn = await runCharacterTurn(input);
    expect(turn).toEqual({
      transcript: 'Who are you?',
      reply: 'I am Kira.',
      audioBase64: Buffer.from('mp3').toString('base64'),
      audioMimeType: 'audio/mpeg',
    });
    expect(buildDirectorContext).toHaveBeenCalledWith(
      expect.objectContaining({ perspective: 'character' })
    );
    const { messages } = vi.mocked(dispatchLlm).mock.calls[0][0];
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(messages[0].content).toContain('Kira is a pilot.');
  });

  it('charges credits for the reply and for the speech, never more than quoted', async () => {
    await runCharacterTurn(input);
    expect(charges).toEqual([
      { provider: 'google', payable: true, max: 1, actual: 1 },
      { provider: 'deepgram', payable: true, max: 4, actual: 2 },
    ]);
  });

  it('tells the user when they are out of credits', async () => {
    vi.mocked(dispatchLlm).mockRejectedValue(
      new TRPCError({ code: 'FORBIDDEN', message: 'Insufficient credits.' })
    );
    await expect(runCharacterTurn(input)).rejects.toThrow('Insufficient credits.');
    expect(charges).toEqual([]);
  });

  it('spends nothing further when the recording has no speech', async () => {
    vi.mocked(transcribeWithDeepgram).mockResolvedValue({ text: '' } as never);
    expect((await runCharacterTurn(input)).transcript).toBeNull();
    expect(dispatchLlm).not.toHaveBeenCalled();
    expect(synthesizeWithRoute).not.toHaveBeenCalled();
  });

  it('still returns the words when speech synthesis fails', async () => {
    vi.mocked(synthesizeWithRoute).mockRejectedValue(new Error('down'));
    expect(await runCharacterTurn(input)).toMatchObject({ reply: 'I am Kira.', audioBase64: null });
  });

  it('hides raw provider errors when the model fails', async () => {
    vi.mocked(dispatchLlm).mockRejectedValue(new Error('Gemini chat 401: {"error":{}}'));
    await expect(runCharacterTurn(input)).rejects.toThrow("Kira didn't answer");
  });

  it('refuses before spending when there is no key or no such character', async () => {
    vi.mocked(resolveDeepgramKey).mockResolvedValue(null);
    await expect(runCharacterTurn(input)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    kind = 'place';
    await expect(runCharacterTurn(input)).rejects.toBeInstanceOf(TRPCError);
    expect(transcribeWithDeepgram).not.toHaveBeenCalled();
  });
});

describe('voices and spoken text', () => {
  const genderOf = (id: string) => DEEPGRAM_AURA_VOICES.find((v) => v.id === id)?.gender;

  it('prefers the saved voice, else a stable gender match', () => {
    expect(voiceForCharacter('a', { deepgramVoiceId: 'aura-2-luna-en' })).toBe('aura-2-luna-en');
    expect(genderOf(voiceForCharacter('a', { gender: 'Male' }))).toBe('male');
    expect(genderOf(voiceForCharacter('a', { gender: 'Female' }))).toBe('female');
    expect(voiceForCharacter('a', { deepgramVoiceId: 'nope' })).toBe(voiceForCharacter('a', {}));
  });

  it('strips what a voice should not read out', () => {
    expect(toSpokenReply('(sighs) **No.** [looks away] Not today.')).toBe('No. Not today.');
    expect(toSpokenReply(`${'Word. '.repeat(200)}`).length).toBeLessThanOrEqual(600);
  });
});
