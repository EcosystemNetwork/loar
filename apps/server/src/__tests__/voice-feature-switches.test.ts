import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isFeatureEnabled,
  assertFeatureEnabled,
  FeatureDisabledError,
} from '../services/platformConfig';

vi.mock('../services/voice-transcribe', () => ({
  transcribeWithDeepgram: vi.fn(),
  measureTranscriptionMinutes: vi.fn(async () => 1),
}));
vi.mock('../services/character-talk', () => ({ runCharacterTurn: vi.fn() }));
vi.mock('../lib/byok', async (orig) => ({
  ...(await orig<typeof import('../lib/byok')>()),
  resolveProviderKey: vi.fn().mockResolvedValue(undefined),
}));

import { appRouter } from '../routers/index';
import { runCharacterTurn } from '../services/character-talk';
import { resolveDeepgramKey } from '../services/voice-provider';
import { transcribeWithDeepgram } from '../services/voice-transcribe';

const uid = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const caller = () =>
  appRouter.createCaller({ user: { uid, address: uid, email: 'c@example.com' }, clientIp: '::1' });

const audioBase64 = Buffer.from('x').toString('base64');

function switchOff(...off: string[]) {
  vi.mocked(isFeatureEnabled).mockImplementation(async (f) => !off.includes(f));
  vi.mocked(assertFeatureEnabled).mockImplementation(async (f) => {
    if (off.includes(f)) throw new FeatureDisabledError(f);
  });
}

beforeEach(() => vi.clearAllMocks());

describe('Deepgram feature switches', () => {
  it('dictation off blocks dictation', async () => {
    switchOff('voiceDictation');
    await expect(
      caller().voice.transcribe({ audioBase64, purpose: 'prompt' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(transcribeWithDeepgram).not.toHaveBeenCalled();
  });

  it('dictation off leaves captions alone', async () => {
    switchOff('voiceDictation');
    vi.mocked(transcribeWithDeepgram).mockResolvedValue({ text: 'hi', credits: 1 } as never);
    const r = await caller().voice.transcribe({ audioBase64, purpose: 'captions' });
    expect(r.text).toBe('hi');
  });

  it('talk off blocks turns before any work', async () => {
    switchOff('characterTalk');
    await expect(
      caller().director.characterTurn({
        universeId: 'u',
        entityId: 'e',
        audioBase64,
        mimeType: 'audio/webm',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(runCharacterTurn).not.toHaveBeenCalled();
  });

  it('draft voices off blocks drafts', async () => {
    switchOff('draftVoices');
    await expect(caller().dubbing.generateAll({ jobId: 'j', draft: true })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('shared key off means users without their own key get none', async () => {
    vi.stubEnv('CREDITS_ENABLED', 'true');
    vi.stubEnv('DEEPGRAM_API_KEY', 'platform');
    switchOff();
    expect(await resolveDeepgramKey(uid)).toEqual({ apiKey: 'platform', byok: false });
    switchOff('sharedDeepgramKey');
    expect(await resolveDeepgramKey(uid)).toBeNull();
    vi.unstubAllEnvs();
  });
});

describe('defaults', () => {
  it('new features start off; the shared key keeps working', async () => {
    const real = await vi.importActual<typeof import('../services/platformConfig')>(
      '../services/platformConfig'
    );
    expect(real.DEFAULT_PLATFORM_CONFIG).toMatchObject({
      voiceDictationEnabled: false,
      characterTalkEnabled: false,
      draftVoicesEnabled: false,
      sharedDeepgramKeyEnabled: true,
    });
  });
});
