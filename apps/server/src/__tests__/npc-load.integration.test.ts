/**
 * NPCs under many players at once: a REAL Firestore emulator, and a stand-in
 * for the model. Skips itself without the emulator:
 * `firebase emulators:start --only firestore --project loar-db`.
 *
 * To measure: `NPC_LOAD=200 npx vitest run npc-load` sends that many players at
 * once, with a model that takes 0.8 s, and prints the times and database reads.
 */
import './_real-firebase';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'net';
import { Query } from 'firebase-admin/firestore';

const PLAYERS = Number(process.env.NPC_LOAD ?? 40);
const MODEL_MS = process.env.NPC_LOAD ? 800 : 20;
const h = vi.hoisted(() => ({ busy: 0, asked: 0 }));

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

import { createAuthCaller } from './helpers';
import { db } from '../lib/firebase';

const emulatorUp = await new Promise<boolean>((resolve) => {
  const s = net.connect(8080, '127.0.0.1');
  s.once('connect', () => (s.destroy(), resolve(true)));
  s.once('error', () => resolve(false));
});

const OWNER = `0x${'d'.repeat(40)}`;
const WIKI = 110;
let n = 0;
let universeId = '';
const uid = () => `load-owner-${n}`;
const cook = () => `cook-${n}`;
const say = (playerId: string) =>
  createAuthCaller({ uid: uid(), address: OWNER }).universeApi.npcDialogue({
    universeId,
    characterId: cook(),
    message: 'What is in the pot?',
    playerId,
  });

describe.skipIf(!emulatorUp)('NPCs with many players', { timeout: 60_000 }, () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!String(url).includes('nebius')) return realFetch(url, init);
      h.asked++;
      if (h.busy > 0) {
        h.busy--;
        return new Response('overloaded', { status: 529 });
      }
      await new Promise((r) => setTimeout(r, MODEL_MS));
      const system = JSON.parse(init!.body as string).messages[0].content as string;
      const content = system.includes('Decide what the character')
        ? { lines: [[1, 'common', true]] }
        : { reply: 'Stew.', mood: 'happy', remember: ['They asked about the pot.'], trust: 1 };
      return Response.json({
        choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }],
        // $0.0009 in and $0.00009 out: 0.13365 credits with 35% on top.
        usage: { prompt_tokens: 3_000, completion_tokens: 100, total_tokens: 3_100 },
      });
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // Its own universe each time, so nothing is left over from the test before.
  beforeEach(async () => {
    n++;
    universeId = `load-universe-${n}-${Date.now()}`;
    h.busy = h.asked = 0;
    vi.stubEnv('NEBIUS_API_KEY', 'k');
    vi.stubEnv('NPC_LINES_PER_HOUR', '100000');
    vi.stubEnv('NPC_ALLOWED_EMAILS', `load${n}@example.com`);
    const set = (path: string, data: object) => db!.doc(path).set(data);
    await set(`userAccounts/load${n}@example.com`, { walletAddress: uid() });
    await set(`cinematicUniverses/${universeId}`, {
      name: 'Greenwood',
      description: 'A forest of outlaws.',
      creator: OWNER,
      address: universeId,
    });
    await set(`npcSettings/${cook()}`, { enabled: true });
    await Promise.all(
      Array.from({ length: WIKI }, (_, i) =>
        set(`entities/${i ? `outlaw-${n}-${i}` : cook()}`, {
          name: i ? `Outlaw ${i}` : 'Aldo',
          description: `Outlaw number ${i} lives in the camp.`,
          kind: 'person',
          universeAddress: universeId,
          creator: OWNER,
          metadata: {},
          createdAt: new Date(),
        })
      )
    );
    await say('warm-up');
  });

  it('answers everyone without reading the wiki again for each', async () => {
    let wikiReads = 0;
    const get = Query.prototype.get;
    const spy = vi.spyOn(Query.prototype, 'get').mockImplementation(async function (
      this: Query,
      ...args
    ) {
      const snap = await get.apply(this, args);
      wikiReads += snap.docs.filter((d) => d.ref.path.startsWith('entities/')).length;
      return snap;
    });
    const times: number[] = [];
    const began = Date.now();
    const replies = await Promise.all(
      Array.from({ length: PLAYERS }, async (_, i) => {
        const at = Date.now();
        const line = await say(`player-${i}`);
        times.push(Date.now() - at);
        return line;
      })
    );
    const total = Date.now() - began;
    spy.mockRestore();
    expect(replies.every((r) => r.reply === 'Stew.')).toBe(true);
    if (process.env.NPC_LOAD) {
      times.sort((a, b) => a - b);
      const at = (p: number) =>
        `${(times[Math.floor((times.length - 1) * p)] / 1000).toFixed(1)} s`;
      process.stdout.write(
        `${PLAYERS} players: ${(total / 1000).toFixed(1)} s in all, ${(PLAYERS / (total / 1000)).toFixed(1)} lines/s, half within ${at(0.5)}, 95% within ${at(0.95)}, ${wikiReads / PLAYERS} wiki reads a line\n`
      );
    }
    expect(wikiReads).toBeLessThanOrEqual(WIKI);

    const { npcUsageOf } = await import('../services/showrunner');
    const usage = await npcUsageOf(universeId);
    expect(usage.calls[cook()]).toBe(PLAYERS + 1);
    expect(usage.developers).toBe(1);
  });

  it('shows an edit within half a minute, and access changes at once', async () => {
    const { canonForGames } = await import('../services/showrunner');
    const text = async () =>
      (await canonForGames(universeId)).sources.find((s) => s.refId === cook())?.text;
    await db!.doc(`entities/${cook()}`).update({ description: 'Gave up cooking.' });
    expect(await text()).toContain('lives in the camp');
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    expect(await text()).toBe('Gave up cooking.');
    now.mockRestore();

    await db!.doc(`npcSettings/${cook()}`).set({ enabled: false });
    await expect(say('late')).rejects.toThrow(/not turned this character on/);
  });

  it('tries again when the model is overloaded, then says so', async () => {
    h.busy = 2;
    expect((await say('patient')).reply).toBe('Stew.');
    h.busy = 99;
    h.asked = 0;
    await expect(say('unlucky')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(h.asked).toBe(3);
  });

  it('stops one player, not the others', async () => {
    const { useQuota } = await import('../services/showrunner');
    for (let i = 0; i < 120; i++) await useQuota(`${uid()}:chatty`, 'npcPlayer');
    await expect(say('chatty')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect((await say('quiet')).reply).toBe('Stew.');
  });

  it('charges the developer what a line used, and stops when they run out', async () => {
    const { returnMeteredCredits } = await import('../services/credits');
    const { reasonOf } = await import('../services/universe-api/errors');
    vi.stubEnv('CREDITS_ENABLED', 'true');
    const account = db!.doc(`userCredits/${uid()}`);
    await account.set({ balance: 10 });
    await say('payer');
    await say('payer');
    await returnMeteredCredits();
    const tab = db!.doc(`creditTabs/${uid()}`);
    const worth = (await account.get()).data()!.balance + (await tab.get()).data()!.left;
    expect(worth).toBeCloseTo(10 - 2 * 0.13365, 6);

    await account.set({ balance: 0 });
    await tab.set({ left: 0 });
    h.asked = 0;
    const err = await say('payer').catch((e) => e);
    expect(reasonOf(err)).toBe('INSUFFICIENT_CREDITS');
    expect(h.asked).toBe(0);
  });
});
