/**
 * Real reservations against the Firestore emulator: LOAR's Deepgram key is
 * only ever spent on jobs that took credits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './_real-firebase';

vi.unmock('../lib/universe-admin');

import { deepgramClient } from '../services/deepgram';

const ALICE = '0x1234567890abcdef1234567890abcdef12345678';
let uid: string;
const speak = vi.spyOn(deepgramClient, 'speak');
const listen = vi.spyOn(deepgramClient, 'listen');

beforeEach(() => {
  uid = `uid-${Math.random().toString(16).slice(2)}`;
  vi.stubEnv('DEEPGRAM_API_KEY', 'platform');
  vi.stubEnv('CREDITS_ENABLED', 'true');
  speak.mockReset().mockResolvedValue({
    audioBuffer: Buffer.from('mp3'),
    contentType: 'audio/mpeg',
    model: 'aura-2-thalia-en',
  });
  listen
    .mockReset()
    .mockResolvedValue({ text: 'hi', durationSec: 5, words: [], segments: [] } as never);
});
afterEach(() => vi.unstubAllEnvs());

async function caller() {
  const { appRouter } = await import('../routers/index');
  return appRouter.createCaller({
    user: { uid, address: ALICE, email: 't@example.com' },
    clientIp: '127.0.0.1',
  } as never);
}
async function credits(balance?: number) {
  const { db } = await import('../lib/firebase');
  const ref = db!.collection('userCredits').doc(uid);
  if (balance !== undefined) await ref.set({ balance });
  return (await ref.get()).data()?.balance ?? 0;
}
const clip = {
  audioBase64: '',
  mimeType: 'audio/wav',
};

beforeEach(async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'stt-clip-'));
  const path = join(dir, 'clip.wav');
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=f=440:d=1', path]);
  clip.audioBase64 = readFileSync(path).toString('base64');
  rmSync(dir, { recursive: true, force: true });
});

describe('Deepgram on LOAR’s key', () => {
  it('charges for dictation', async () => {
    await credits(10);
    await (await caller()).voice.transcribe({ ...clip, purpose: 'prompt' });
    expect(await credits()).toBeLessThan(10);
  }, 60_000);

  it('refuses dictation with no credits, without calling Deepgram', async () => {
    await expect((await caller()).voice.transcribe({ ...clip })).rejects.toThrow(/credits/i);
    expect(listen).not.toHaveBeenCalled();
  });

  it('charges for batch scene dialogue, and not at all when it fails', async () => {
    const { db } = await import('../lib/firebase');
    const universeId = `0x${uid.slice(4).padEnd(40, '0').slice(0, 40)}`;
    await db!
      .collection('universeTeamMembers')
      .doc(`${universeId}-${ALICE}`)
      .set({ status: 'active' });
    await db!
      .collection('voiceProfiles')
      .doc(uid)
      .set({ voiceId: 'v', universeId, createdBy: uid });
    const node = { kind: 'dialogue' as const, prompt: 'We leave at dawn.', voiceProfileId: uid };
    const run = async () =>
      (await caller()).sceneAudio.batchCreateSoundNodes({ universeId, nodes: [node] } as never);

    await credits(10);
    speak.mockRejectedValueOnce(new Error('down'));
    await run();
    expect(await credits()).toBe(10);

    await run();
    expect(speak).toHaveBeenCalledTimes(2);
    expect(await credits()).toBeLessThan(10);
  });

  it('is off limits while credits are switched off', async () => {
    vi.stubEnv('CREDITS_ENABLED', '');
    await credits(10);
    await expect((await caller()).voice.transcribe({ ...clip })).rejects.toThrow(/credits/i);
    expect(listen).not.toHaveBeenCalled();
  });
});
