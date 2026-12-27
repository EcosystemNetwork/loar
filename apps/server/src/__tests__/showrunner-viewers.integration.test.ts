/**
 * Talking to characters, branching stories and NPCs for games: a REAL
 * Firestore emulator. Nebius's HTTP endpoint is faked, so these tests see
 * exactly what each model call was told. So is the admin switch: test files
 * share one emulator, and showrunner.integration.test.ts flips the real one.
 *
 * Needs `firebase emulators:start --only firestore --project loar-db`; skips
 * itself when it isn't running.
 */
import './_real-firebase';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'net';

const h = vi.hoisted(() => ({
  calls: [] as Array<{ step: string; text: string; system: string }>,
  replies: {} as Record<string, unknown[]>,
  on: true,
  spoken: [] as Array<Record<string, unknown>>,
}));
vi.mock('../services/tts-models', async (original) => ({
  ...(await original<object>()),
  dispatchTts: async (options: Record<string, unknown>) => {
    h.spoken.push(options);
    if (options.voiceId === 'onyx') throw new Error('No key for this voice');
    return {
      modelId: options.modelId,
      provider: 'openai',
      contentType: 'audio/mpeg',
      audioBuffer: Buffer.from('mp3'),
    };
  },
}));
vi.mock('../services/credits', async (original) => ({
  ...(await original<object>()),
  withReservation: async (_: unknown, run: () => Promise<{ result: unknown }>) =>
    (await run()).result,
}));
vi.unmock('../lib/universe-admin');
vi.mock('../services/platformConfig', async (original) => ({
  ...(await original<object>()),
  isShowrunnerEnabled: async () => h.on,
}));
vi.mock('../services/cost-tracker', async (original) => ({
  ...(await original<object>()),
  assertCostCeiling: () => {},
  withSpendHold: (_hold: unknown, run: () => unknown) => run(),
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

const OWNER = `0x${'a'.repeat(40)}`;
const universeId = 'story-test-universe';
const privateId = 'story-private-universe';
const owner = () => createAuthCaller({ uid: 'story-owner', address: OWNER });
const viewer = () => createAuthCaller({ uid: 'story-viewer', address: '0xbbbb' });
const stranger = () => createAuthCaller({ uid: 'story-stranger', address: '0xcccc' });

const STEPS: Record<string, string> = {
  'Decide what the character': 'know',
  'talking to a visitor': 'talk',
  'interactive story': 'scene',
  'Find anything in the new scene': 'check',
  'game quests': 'quests',
  'List quests that contradict': 'conflicts',
};
const callsFor = (step: string) => h.calls.filter((c) => c.step === step);
/** Keep the numbered lines that contain any of these. */
const keep =
  (...wanted: string[]) =>
  (text: string) => ({
    known: [...text.split('LATER EVENTS')[0].matchAll(/^(\d+)\. (.*)$/gm)]
      .filter(([, , line]) => wanted.some((w) => line.includes(w)))
      .map(([, n]) => [Number(n), Number(n)]),
  });

const scene = (n: string, facts: string[] = []) => ({
  title: `Scene ${n}`,
  scene: `This is scene ${n}.`,
  facts,
  choices: [`Go left ${n}`, `Go right ${n}`],
});
const clean = { conflicts: [], fixed: null };

describe.skipIf(!emulatorUp)('AI showrunner for viewers and games', { timeout: 30_000 }, () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!String(url).includes('nebius')) return realFetch(url, init);
      const { messages } = JSON.parse(init!.body as string);
      const system = messages[0].content as string;
      const step = Object.entries(STEPS).find(([k]) => system.includes(k))![1];
      const text = messages[1].content.map((p: { text?: string }) => p.text ?? '').join('\n');
      h.calls.push({ step, text, system });
      const next = h.replies[step]?.shift();
      if (next === undefined) return new Response('overloaded', { status: 503 });
      const content = JSON.stringify(typeof next === 'function' ? next(text) : next);
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    vi.stubEnv('NEBIUS_API_KEY', 'nebius-key');
    h.calls.length = 0;
    h.replies = {};
    h.on = true;
    h.spoken.length = 0;
    // Saved in transactions, which the harness doesn't clean up.
    const old = await db!.collection('storyBranches').where('universeId', '==', universeId).get();
    await Promise.all(old.docs.map((d) => d.ref.delete()));
    const set = (path: string, data: object) => db!.doc(path).set(data);
    await set(`cinematicUniverses/${universeId}`, {
      name: 'Orion',
      description: 'A drowned kingdom beneath two moons.',
      creator: OWNER,
      creatorUid: 'story-owner',
      gameApi: { publicAssets: true },
    });
    const { license } = await viewer().universeApi.access({ universeId });
    await viewer().universeApi.acceptTerms({ universeId, termsId: license.termsId! });
    await set(`cinematicUniverses/${privateId}`, {
      name: 'Secret',
      description: 'Nobody may read this.',
      creator: OWNER,
      isPrivate: true,
    });
    const entity = (id: string, name: string, description: string, extra = {}) =>
      set(`entities/${id}`, {
        universeAddress: universeId,
        kind: 'person',
        name,
        description,
        ...extra,
      });
    await entity('st-mira', 'Mira', 'Mira plays the lute. Mira dies saving Tomas.');
    await entity('st-tomas', 'Tomas', 'Tomas is secretly the king.');
    await entity('st-hidden', 'Vex', 'Vex is the unannounced villain.', { isHidden: true });
    await entity('st-vault', 'The Vault', 'A sealed door under the sea.', { kind: 'place' });
    const episode = (id: string, title: string, description: string, day: number) =>
      set(`episodes/${id}`, {
        universeId,
        isCanon: true,
        title,
        description,
        clips: [],
        createdAt: new Date(2026, 0, day),
      });
    // Saved out of order: the story runs by date.
    await episode('st-ep2', 'High Tide', 'The Vault opens and floods the city.', 2);
    await episode('st-ep1', 'Low Tide', 'Mira finds the Vault.', 1);
  });

  it('refuses everything while the switch is off, except the sandbox', async () => {
    h.on = false;
    const api = viewer().showrunner;
    for (const call of [
      () => api.cast({ universeId }),
      () => api.talk({ universeId, characterId: 'st-mira', message: 'Hi' }),
      () => api.branches({ universeId }),
      () => api.startBranch({ universeId }),
      () => api.choose({ universeId, nodeId: 'x', choice: 'Go' }),
      () => owner().showrunner.setVoice({ universeId, characterId: 'st-mira', voice: null }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    const npc = viewer().universeApi;
    for (const call of [
      () => npc.npcDialogue({ universeId, characterId: 'st-mira', message: 'Hi' }),
      () => npc.npcQuests({ universeId, characterId: 'st-mira' }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    }
    const sandbox = { universeId: 'sandbox', characterId: 'ent_sbx_ember' };
    expect((await npc.npcDialogue({ ...sandbox, message: 'Hi' })).character.name).toBe('Ember');
    expect((await npc.npcQuests(sandbox)).quests).toHaveLength(1);
    expect(h.calls).toHaveLength(0);
  });

  it("keeps a private universe's characters and story from strangers", async () => {
    const id = { universeId: privateId };
    for (const call of [
      () => stranger().showrunner.cast(id),
      () => stranger().showrunner.talk({ ...id, characterId: 'x', message: 'Hi' }),
      () => stranger().showrunner.startBranch(id),
      () => stranger().universeApi.storyPoints(id),
      () => stranger().universeApi.npcDialogue({ ...id, characterId: 'x', message: 'Hi' }),
      () => stranger().universeApi.npcQuests({ ...id, characterId: 'x' }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(h.calls).toHaveLength(0);
  });

  it('lists visible people and story points in story order', async () => {
    const cast = await viewer().showrunner.cast({ universeId });
    expect(cast.characters.map((c) => c.name).sort()).toEqual(['Mira', 'Tomas']);
    expect(cast.storyPoints.map((p) => p.id)).toEqual(['start', 'st-ep1', 'st-ep2']);
    expect(cast.canSetVoices).toBe(false);
  });

  it('gives a character only what they know at that point, sorted once', async () => {
    h.replies.know = [keep('plays the lute', 'finds the Vault')];
    h.replies.talk = [
      { reply: 'I found a door.', mood: 'afraid' },
      { reply: 'Again?', mood: 'bored' },
    ];
    const ask = (message: string) =>
      viewer().showrunner.talk({
        universeId,
        characterId: 'st-mira',
        at: 'st-ep1',
        message,
        history: [{ who: 'visitor', text: 'Hello.' }],
      });
    expect(await ask('What did you find?')).toMatchObject({
      reply: 'I found a door.',
      mood: 'afraid',
      character: { id: 'st-mira', name: 'Mira' },
      storyPoint: { id: 'st-ep1', title: 'Low Tide' },
    });
    const sorter = callsFor('know')[0].text;
    // Episode 2 is only shown as something that hasn't happened.
    expect(sorter.split('LATER EVENTS')[0]).not.toContain('floods the city');
    expect(sorter.split('LATER EVENTS')[1]).toContain('floods the city');
    expect(sorter).not.toContain('Vex');

    const said = callsFor('talk')[0].text;
    expect(said).toContain('finds the Vault');
    expect(said).toContain('Visitor: Hello.');
    for (const secret of ['dies saving', 'secretly the king', 'floods the city', 'Vex']) {
      expect(said).not.toContain(secret);
    }
    // An unknown mood is not an error, and the sorting is reused.
    expect((await ask('Again')).mood).toBe('neutral');
    expect(callsFor('know')).toHaveLength(1);
  });

  it('says nothing when it cannot work out what a character knows', async () => {
    h.replies.talk = [{ reply: 'Spoiler!', mood: 'happy' }];
    await expect(
      viewer().showrunner.talk({ universeId, characterId: 'st-mira', message: 'Hi' })
    ).rejects.toThrow();
    expect(callsFor('talk')).toHaveLength(0);
  });

  it('only talks as visible people at real story points', async () => {
    const talk = (characterId: string, at?: string) =>
      viewer().showrunner.talk({ universeId, characterId, at, message: 'Hi' });
    for (const call of [
      () => talk('st-hidden'),
      () => talk('st-vault'),
      () => talk('st-mira', 'nope'),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(h.calls).toHaveLength(0);
  });

  it("lets only the universe's team set a stock voice", async () => {
    const voice = { modelId: 'gpt-4o-mini-tts', voiceId: 'nova' };
    const input = { universeId, characterId: 'st-mira', voice };
    await expect(viewer().showrunner.setVoice(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      owner().showrunner.setVoice({ ...input, voice: { ...voice, voiceId: 'my-clone' } })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await owner().showrunner.setVoice(input);
    const { characters } = await viewer().showrunner.cast({ universeId });
    expect(characters.find((c) => c.id === 'st-mira')?.voice).toEqual(voice);
  });

  it('writes a branch from its own past only, and never twice', async () => {
    const api = viewer().showrunner;
    h.replies.scene = [scene('A', ['Mira lost the key']), scene('L'), scene('R')];
    h.replies.check = [clean, clean, clean];
    const opening = await api.startBranch({ universeId, startPoint: 'st-ep1' });
    expect(opening).toMatchObject({ parentId: null, check: 'passed', depth: 0 });
    expect(callsFor('scene')[0].text).not.toContain('floods the city');

    const left = await api.choose({ universeId, nodeId: opening.id, choice: 'Go left A' });
    const right = await api.choose({ universeId, nodeId: opening.id, choice: 'Go right A' });
    const last = callsFor('scene')[2].text;
    expect(last).toContain('Mira lost the key');
    expect(last).toContain('CHOICE: Go right A');
    expect(last).not.toContain('scene L');
    expect(last).not.toContain('floods the city');

    // Going back and choosing the same thing again is free.
    const again = await api.choose({ universeId, nodeId: opening.id, choice: ' go left  a' });
    expect(again.id).toBe(left.id);
    expect(callsFor('scene')).toHaveLength(3);
    expect((await api.branches({ universeId })).map((n) => n.id)).toEqual([
      opening.id,
      left.id,
      right.id,
    ]);

    // Someone else can neither see nor continue it.
    expect(await stranger().showrunner.branches({ universeId })).toEqual([]);
    await expect(
      stranger().showrunner.choose({ universeId, nodeId: opening.id, choice: 'Go left A' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('fixes a scene that breaks its own branch, but only on a real quote', async () => {
    const api = viewer().showrunner;
    h.replies.scene = [scene('A', ['Tomas is dead']), scene('B'), scene('C')];
    const fixed = scene('B2');
    h.replies.check = [
      clean,
      { conflicts: [{ source: 'B1', quote: 'Tomas is dead', problem: 'He talks' }], fixed },
      { conflicts: [{ source: 'B1', quote: 'Tomas is a ghost', problem: 'Made up' }], fixed },
    ];
    const opening = await api.startBranch({ universeId });
    const choose = (choice: string) => api.choose({ universeId, nodeId: opening.id, choice });
    expect(await choose('one')).toMatchObject({ title: 'Scene B2', check: 'fixed' });
    expect(await choose('two')).toMatchObject({ title: 'Scene C', check: 'passed' });
    // No reply from the checker: the scene is kept and says so.
    h.replies.scene.push(scene('D'));
    expect(await choose('three')).toMatchObject({ title: 'Scene D', check: 'unchecked' });
  });

  it('gives games quests with real targets and real canon, dropping the rest', async () => {
    const quest = (title: string, target: string | null, basis = 'Mira finds the Vault.') => ({
      title,
      summary: 's',
      offerLine: 'o',
      completeLine: 'c',
      reward: 'r',
      objectives: [{ type: 'go', description: 'd', target, count: 1 }],
      basis: [basis],
    });
    h.replies.know = [keep('plays the lute', 'finds the Vault')];
    let vault = '';
    h.replies.quests = [
      (text: string) => {
        vault = text.match(/\[(W\d+)\] The Vault/)![1];
        return {
          quests: [
            quest('Good', vault),
            quest('Invented place', 'W99'),
            quest('Invented canon', null, 'Mira is a dragon.'),
            quest('Conflicting', null),
          ],
        };
      },
    ];
    h.replies.conflicts = [
      (text: string) => ({
        conflicts: [
          // Survivors are renumbered: "Conflicting" is quest 2 here.
          { quest: 2, source: text.match(/\[(W\d+)\] The Vault/)![1], quote: 'A sealed door' },
          { quest: 1, source: 'U1', quote: 'not in the canon' },
        ],
      }),
    ];
    const result = await viewer().universeApi.npcQuests({
      universeId,
      characterId: 'st-mira',
      storyPoint: 'st-ep1',
      count: 4,
    });
    expect(result.quests.map((q) => q.title)).toEqual(['Good']);
    expect(result.rejected).toBe(3);
    expect(result.quests[0].objectives[0].target).toEqual({ id: 'st-vault', name: 'The Vault' });
    // Tomas isn't in anything Mira knows, so he isn't offered as a target.
    const cast = callsFor('quests')[0].text.split('CAST')[1];
    expect(cast).not.toContain('Tomas');
  });

  it('serves dialogue to games with their own situation', async () => {
    h.replies.know = [keep('plays the lute')];
    h.replies.talk = [{ reply: 'My lute!', mood: 'happy' }];
    const reply = await viewer().universeApi.npcDialogue({
      universeId,
      characterId: 'st-mira',
      storyPoint: 'start',
      message: 'Here.',
      situation: 'The player returned her lute.',
    });
    expect(reply).toMatchObject({ reply: 'My lute!', storyPoint: { id: 'start' } });
    expect(callsFor('talk')[0].text).toContain('The player returned her lute.');
    expect(callsFor('know')[0].text.split('LATER EVENTS')[0]).not.toContain('finds the Vault');
  });

  it("speaks NPC lines on the caller's account, and never loses the text", async () => {
    h.replies.know = [keep('plays the lute')];
    h.replies.talk = Array.from({ length: 5 }, () => ({ reply: 'My lute!', mood: 'happy' }));
    const line = { universeId, characterId: 'st-mira', message: 'Here.' };
    const say = (extra: object, caller = viewer()) =>
      caller.universeApi.npcDialogue({ ...line, ...extra });
    const nova = { modelId: 'gpt-4o-mini-tts', voiceId: 'nova' };

    expect(await say({})).toMatchObject({ audio: null, audioError: null });
    expect(h.spoken).toHaveLength(0);

    expect((await say({ speak: true })).audioError).toContain('no voice');
    await owner().showrunner.setVoice({ universeId, characterId: 'st-mira', voice: nova });
    expect(await say({ speak: true })).toMatchObject({
      audio: { contentType: 'audio/mpeg', base64: Buffer.from('mp3').toString('base64') },
      audioError: null,
    });
    expect(h.spoken[0]).toMatchObject({ ...nova, text: 'My lute!', userId: 'story-viewer' });

    expect(await say({ speak: true, voice: { ...nova, voiceId: 'onyx' } })).toMatchObject({
      reply: 'My lute!',
      audio: null,
      audioError: 'No key for this voice',
    });
    // A key that may only read can't spend on audio.
    const readOnly = createAuthCaller({
      uid: 'story-viewer',
      address: '0xbbbb',
      apiKeyId: 'k',
      apiKeyPermissions: ['universes.read'],
    } as object);
    const refused = await say({ speak: true }, readOnly);
    expect(refused).toMatchObject({ reply: 'My lute!', audio: null });
    expect(refused.audioError).toContain('generation.audio');
    expect(h.spoken).toHaveLength(2);

    await expect(
      say({ speak: true, voice: { ...nova, voiceId: 'my-clone' } })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it("applies the owner's terms before a character may be used in a game", async () => {
    const dev = stranger();
    const id = { universeId, characterId: 'st-mira' };
    const status = () => dev.universeApi.npcStatus(id);
    const talk = () => dev.universeApi.npcDialogue({ ...id, message: 'Hi' });
    expect(await status()).toMatchObject({
      character: { id: 'st-mira', name: 'Mira' },
      ready: false,
      blockers: [{ reason: 'TERMS_NOT_ACCEPTED' }],
      storyPoints: [{ id: 'start' }, { id: 'st-ep1' }, { id: 'st-ep2' }],
    });
    await expect(talk()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(dev.universeApi.npcQuests(id)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const { license } = await dev.universeApi.access({ universeId });
    await dev.universeApi.acceptTerms({ universeId, termsId: license.termsId! });
    expect(await status()).toMatchObject({ ready: true, blockers: [] });

    // The owner stops sharing assets: reading still works, using doesn't.
    await db!.doc(`cinematicUniverses/${universeId}`).update({ gameApi: { publicAssets: false } });
    expect((await status()).blockers).toMatchObject([{ reason: 'NO_ASSET_ACCESS' }]);
    await expect(talk()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(h.calls).toHaveLength(0);

    await expect(
      dev.universeApi.npcStatus({ ...id, characterId: 'st-hidden' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
