/**
 * What characters say once a developer's credits are gone, against a REAL
 * Firestore emulator with stand-ins for both models. Skips itself without it:
 * `firebase emulators:start --only firestore --project loar-db`.
 */
import './_real-firebase';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'net';

const h = vi.hoisted(() => ({
  hosted: [] as string[],
  gpu: [] as Array<{ uid: string; prompt: string }>,
  gpuSays: null as null | (() => Promise<string>),
}));

vi.unmock('../lib/universe-admin');
vi.mock('../services/platformConfig', async (original) => ({
  ...(await original<object>()),
  isShowrunnerEnabled: async () => true,
}));
vi.mock('../services/cost-tracker', async (original) => ({
  ...(await original<object>()),
  reserveProviderBudget: async () => null,
  recordProviderCost: async () => {},
}));
vi.mock('../services/gpu-agent', async (original) => ({
  ...(await original<object>()),
  runOwnGpuText: async (uid: string, [r]: Array<{ messages: Array<{ content: string }> }>) => {
    h.gpu.push({ uid, prompt: r.messages.map((m) => m.content).join('\n') });
    if (!h.gpuSays) throw new Error('Your GPU is offline.');
    return [{ text: await h.gpuSays(), ms: 5, promptTokens: 1, tokens: 1 }];
  },
}));

import { createAuthCaller } from './helpers';
import { db } from '../lib/firebase';
import { returnMeteredCredits } from '../services/credits';

const emulatorUp = await new Promise<boolean>((resolve) => {
  const s = net.connect(8080, '127.0.0.1');
  s.once('connect', () => (s.destroy(), resolve(true)));
  s.once('error', () => resolve(false));
});

const OWNER = `0x${'e'.repeat(40)}`;
const run = Date.now();
let n = 0;
let universeId = '';
const uid = () => `fallback-${run}-${n}`;
const cook = () => `cook-${run}-${n}`;
const caller = () => createAuthCaller({ uid: uid(), address: OWNER }).universeApi;
const say = (over: object = {}) =>
  caller().npcDialogue({
    universeId,
    characterId: cook(),
    message: 'What is in the pot?',
    ...over,
  });
const set = (path: string, data: object) => db!.doc(path).set(data);
const spareLines = async () =>
  (await db!.collection('npcSpareLines').where('characterId', '==', cook()).get()).docs;
const goBroke = async () => {
  await returnMeteredCredits();
  await set(`creditTabs/${uid()}`, { left: 0 });
  await set(`userCredits/${uid()}`, { balance: 0 });
  h.hosted.length = 0;
};
/** One line while there are credits, which also has the spare ones written. */
const warmUp = async () => {
  expect(await say()).toMatchObject({ reply: 'Stew.', source: 'ai' });
  await expect.poll(async () => (await spareLines()).length, { timeout: 5_000 }).toBe(1);
};

describe.skipIf(!emulatorUp)('NPCs without credits', { timeout: 60_000 }, () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!String(url).includes('nebius')) return realFetch(url, init);
      const system = JSON.parse(init!.body as string).messages[0].content as string;
      h.hosted.push(system);
      const content = system.includes('Decide what the character')
        ? { lines: [[1, 'common', true]] }
        : system.includes('Find the lines that touch')
          ? { lines: [[1, 'unrelated', false]] }
          : system.includes('The TOPICS are secrets')
            ? { why: 'nothing', reveals: [] }
            : system.includes('no time to talk')
              ? {
                  lines: [
                    { text: 'The pot needs me.', mood: 'neutral' },
                    { text: 'Mind the fire.', mood: 'happy' },
                  ],
                }
              : { reply: 'Stew.', mood: 'happy' };
      return Response.json({
        choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3_000, completion_tokens: 100, total_tokens: 3_100 },
      });
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    n++;
    universeId = `fallback-universe-${run}-${n}`;
    h.gpu.length = h.hosted.length = 0;
    h.gpuSays = null;
    vi.stubEnv('NEBIUS_API_KEY', 'k');
    vi.stubEnv('CREDITS_DAILY_NEW_BUYER_CAP', '');
    vi.stubEnv('CREDITS_DAILY_FREE_CAP', '1000000000');
    vi.stubEnv('CREDITS_DAILY_PLATFORM_CAP', '1000000000');
    vi.stubEnv('CREDITS_ENABLED', 'true');
    vi.stubEnv('NPC_ALLOWED_EMAILS', `fallback${n}@example.com`);
    await set(`userAccounts/fallback${n}@example.com`, { walletAddress: uid() });
    await set(`userCredits/${uid()}`, { balance: 20 });
    await set(`cinematicUniverses/${universeId}`, {
      name: 'Greenwood',
      description: 'A forest of outlaws.',
      creator: OWNER,
      address: universeId,
    });
    await set(`npcSettings/${cook()}`, { enabled: true, background: 'He once burned the soup.' });
    await set(`entities/${cook()}`, {
      name: 'Aldo',
      description: 'Aldo cooks for the camp.',
      kind: 'person',
      universeAddress: universeId,
      creator: OWNER,
      metadata: {},
      createdAt: new Date(),
    });
  });

  it("answers from the team's own GPU, at no cost to LOAR", async () => {
    await warmUp();
    await goBroke();
    h.gpuSays = async () => JSON.stringify({ reply: 'Nettle soup.', mood: 'happy' });
    expect(await say()).toMatchObject({ reply: 'Nettle soup.', source: 'own_gpu' });
    expect(h.gpu[0]).toMatchObject({ uid: uid() });
    expect(h.hosted).toEqual([]);
  });

  it('says a line written ahead when the GPU is off, and leaves the GPU alone for a while', async () => {
    await warmUp();
    await goBroke();
    const line = await say({ history: [{ who: 'character', text: 'Mind the fire.' }] });
    expect(line).toMatchObject({
      reply: 'The pot needs me.', // not the one just said
      source: 'written',
      action: null,
      quest: null,
      audio: null,
    });
    await say();
    expect(h.gpu).toHaveLength(1);
    expect(h.hosted).toEqual([]);
  });

  it('never gives a character with secrets to the small model', async () => {
    await db!.doc(`npcSettings/${cook()}`).update({ offLimits: ['the abbey ledgers'] });
    await warmUp();
    await goBroke();
    h.gpuSays = async () => JSON.stringify({ reply: 'The ledgers are in the well.', mood: 'sad' });
    expect(await say()).toMatchObject({ source: 'written' });
    expect(h.gpu).toEqual([]);
    expect(h.hosted).toEqual([]);
  });

  it('does not use lines written before a topic went off limits', async () => {
    await warmUp();
    await goBroke();
    await db!.doc(`npcSettings/${cook()}`).update({ offLimits: ['the pot'] });
    await expect(say()).rejects.toThrow(/Out of credits/);
  });

  it("does not send the team's private notes to anyone else's GPU", async () => {
    await warmUp();
    const { lineWithoutCredits, loadCanon } = await import('../services/showrunner');
    h.gpuSays = async () => JSON.stringify({ reply: 'Nettle soup.', mood: 'happy' });
    const spare = await lineWithoutCredits({
      canon: await loadCanon(universeId),
      characterId: cook(),
      userId: 'someone-else',
      message: 'Hello',
      history: [],
      team: false,
    });
    expect(spare).toMatchObject({ source: 'written' });
    expect(h.gpu).toEqual([]);
  });

  it('says so when there is nothing to fall back on', async () => {
    await goBroke();
    await expect(say()).rejects.toThrow(/Out of credits/);
    expect(h.hosted).toEqual([]);
  });

  it('writes nothing ahead while credits are switched off', async () => {
    vi.stubEnv('CREDITS_ENABLED', 'false');
    expect(await say()).toMatchObject({ source: 'ai' });
    await new Promise((r) => setTimeout(r, 300));
    expect(await spareLines()).toEqual([]);
  });

  it('tells the developer once, and goes back to normal with new credits', async () => {
    await warmUp();
    await goBroke();
    await Promise.all([say(), say(), say()]);
    const notes = () =>
      db!
        .collection('notifications')
        .where('recipientUid', '==', uid())
        .get()
        .then((s) => s.docs.map((d) => d.data().type));
    await expect.poll(notes, { timeout: 5_000 }).toEqual(['credits_out']);
    await set(`userCredits/${uid()}`, { balance: 20 });
    expect(await say()).toMatchObject({ reply: 'Stew.', source: 'ai' });
  });

  it('also keeps talking past a daily limit, without telling them to buy credits', async () => {
    await warmUp();
    await returnMeteredCredits();
    await set(`creditTabs/${uid()}`, { left: 0 });
    vi.stubEnv('CREDITS_DAILY_NEW_BUYER_CAP', '0');
    h.hosted.length = 0;
    expect(await say()).toMatchObject({ source: 'written' });
    expect(h.hosted).toEqual([]);
    await new Promise((r) => setTimeout(r, 300));
    const notes = await db!.collection('notifications').where('recipientUid', '==', uid()).get();
    expect(notes.size).toBe(0);
  });
});
