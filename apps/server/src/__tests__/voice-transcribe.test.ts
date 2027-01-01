import { afterEach, describe, expect, it, vi } from 'vitest';
import { appRouter } from '../routers/index';

vi.mock('../services/voice-transcribe', () => ({
  transcribeWithDeepgram: vi.fn(),
  measureTranscriptionMinutes: vi.fn(async () => 1),
}));

import { transcribeWithDeepgram } from '../services/voice-transcribe';

const transcribeMock = vi.mocked(transcribeWithDeepgram);

const CALLER = {
  uid: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  email: 'caller@example.com',
};

function caller() {
  return appRouter.createCaller({
    user: CALLER,
    clientIp: '127.0.0.1',
  });
}

afterEach(() => {
  transcribeMock.mockReset();
});

describe('voice.transcribe', () => {
  it('returns timed captions from the Deepgram helper', async () => {
    transcribeMock.mockResolvedValue({
      text: 'A dragon over the ridge.',
      words: [{ start: 0, end: 0.4, text: 'A' }],
      utterances: [],
      segments: [{ start: 0, end: 1.2, text: 'A dragon over the ridge.' }],
      language: 'en',
      durationSec: 1.2,
      vtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.200\nA dragon over the ridge.\n',
      srt: '1\n00:00:00,000 --> 00:00:01,200\nA dragon over the ridge.\n',
      model: 'nova-3',
      credits: 1,
      byok: false,
    });

    const result = await caller().voice.transcribe({
      audioBase64: Buffer.from('fake').toString('base64'),
      mimeType: 'audio/webm',
      purpose: 'prompt',
    });

    expect(result.text).toBe('A dragon over the ridge.');
    expect(result.vtt).toContain('WEBVTT');
    expect(result.srt).toContain('dragon');
    expect(transcribeMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a missing audio payload', async () => {
    await expect(caller().voice.transcribe({ purpose: 'prompt' } as any)).rejects.toThrow();
  });
});
