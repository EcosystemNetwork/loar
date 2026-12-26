import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cartesiaConfig } from '../../__tests__/cartesia-on';

const state = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  docs: new Map<string, Record<string, any>>(),
  keys: {} as Record<string, string>,
  collaborator: true,
  entity: null as Record<string, any> | null,
}));

vi.mock('../../lib/firebase', () => {
  const snap = (path: string) => ({
    id: path.split('/')[1],
    exists: state.docs.has(path),
    data: () => state.docs.get(path),
    ref: ref(path),
  });
  const ref = (path: string): any => ({
    get: async () => snap(path),
    set: async (d: any) => void state.docs.set(path, d),
    update: async (d: any) => void state.docs.set(path, { ...state.docs.get(path), ...d }),
  });
  const query = (name: string, filters: Array<[string, unknown]> = []): any => ({
    doc: (id: string) => ref(`${name}/${id}`),
    where: (f: string, _op: string, v: unknown) => query(name, [...filters, [f, v]]),
    orderBy: () => query(name, filters),
    limit: () => query(name, filters),
    get: async () => {
      const docs = [...state.docs.keys()]
        .filter((k) => k.startsWith(`${name}/`))
        .map(snap)
        .filter((d) => filters.every(([f, v]) => d.data()?.[f] === v));
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });
  return {
    firebaseAvailable: true,
    db: {
      collection: (name: string) => query(name),
      batch: () => {
        const writes: Array<() => Promise<void>> = [];
        return {
          set: (r: any, d: any) => void writes.push(() => r.set(d)),
          commit: async () => void (await Promise.all(writes.map((w) => w()))),
        };
      },
      runTransaction: async (fn: any) =>
        fn({ get: (r: any) => r.get(), set: (r: any, d: any) => r.set(d) }),
    },
  };
});
vi.mock('../../services/platformConfig', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/platformConfig')>()),
  getPlatformConfig: vi.fn(async () => ({ fiatMargin: 1.35, loarMargin: 1.35, ...state.config })),
}));
vi.mock('../../lib/byok', () => ({
  resolveProviderKey: vi.fn(async (_uid: string, p: string) => state.keys[p]),
}));
vi.mock('../../services/provider-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/provider-keys')>()),
  getByokProviderSet: vi.fn(async () => new Set(Object.keys(state.keys))),
}));
vi.mock('../../lib/safe-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/safe-admin')>()),
  isUniverseCollaborator: vi.fn(async () => state.collaborator),
}));
vi.mock('../../services/credits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/credits')>()),
  withReservation: vi.fn(async (_input: any, fn: any) => (await fn('r1')).result),
}));
vi.mock('../../services/deepgram', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../services/deepgram')>();
  original.deepgramClient.speak = vi.fn(async () => ({
    audioBuffer: Buffer.from('dg'),
    contentType: 'audio/mpeg',
    model: 'aura-2',
  })) as never;
  return original;
});
vi.mock('../../services/storage', () => ({
  getStorageManager: () => ({
    upload: async (_b: Buffer, name: string) => ({
      uploads: [{ url: `https://cdn.test/${name}` }],
    }),
  }),
}));
vi.mock('../entities/entity-visibility', () => ({
  assertEntityVisible: vi.fn(async () => {
    if (!state.entity) throw new Error('Entity not found');
    return state.entity;
  }),
}));
vi.mock('../../services/llm-models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/llm-models')>()),
  dispatchLlm: vi.fn(async () => ({ text: 'Ask Kael yourself.' })),
}));
vi.mock('../../services/caption-translate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/caption-translate')>()),
  translateCaptions: vi.fn(async ({ segments }: any) => ({ segments, fallback: 0 })),
}));

import { router } from '../../lib/trpc';
import { withReservation } from '../../services/credits';
import { cartesiaRouter } from './cartesia.routes';
import { multilingualDubRouter } from './multilingualDub.routes';
import { sceneAudioRouter } from './sceneAudio.routes';

const VOICE = '47c38ca4-5f35-497b-b1a3-415245fb35e1';
const OTHER = 'aaaaaaaa-5f35-497b-b1a3-415245fb35e1';
const caller = router({
  cartesia: cartesiaRouter,
  dub: multilingualDubRouter,
  scene: sceneAudioRouter,
}).createCaller({ user: { uid: 'u1', address: '0xabc' } } as any);

const fetchMock = vi.fn();
const ttsBodies = () =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith('/tts/bytes'))
    .map(([, init]) => JSON.parse(init.body));

beforeEach(() => {
  state.config = {};
  state.docs.clear();
  state.keys = { cartesia: 'sk_car_user', google: 'g', openai: 'o' };
  state.collaborator = true;
  state.entity = null;
  vi.mocked(withReservation).mockClear();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) =>
    /clone|localize/.test(url)
      ? new Response(JSON.stringify({ id: 'new-voice', name: 'New' }))
      : new Response(Buffer.from('audio!'))
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const clone = { name: 'Me', audioBase64: 'YXVkaW8=', voiceConsent: true as const };
const dub = { captionProjectId: 'p1', targetLangs: ['es' as const], voiceId: VOICE };
const assign = { universeId: 'uni', characterName: 'Kael', voiceId: VOICE, voiceName: 'Dan' };

describe('switches', () => {
  const calls: Record<string, () => Promise<unknown>> = {
    accents: () => caller.cartesia.accents(),
    addAccent: () => caller.cartesia.addAccent({ voiceId: VOICE, accent: 'british', name: 'B' }),
    cloneVoice: () => caller.cartesia.cloneVoice(clone),
    repair: () => caller.cartesia.repair({ voiceId: VOICE, text: 'x', leftBase64: 'YQ==' }),
    pronunciations: () => caller.cartesia.pronunciations({ universeId: 'uni' }),
    setPronunciation: () =>
      caller.cartesia.setPronunciation({ universeId: 'uni', text: 'K', sayAs: 'kay' }),
    talk: () => caller.cartesia.talk({ entityId: 'e1', message: 'hi' }),
    dub: () => caller.dub.createWithCartesia(dub),
    assign: () => caller.scene.assignCartesiaVoice(assign),
  };
  it.each(Object.keys(calls))('%s is refused with only the master switch on', async (name) => {
    state.config = cartesiaConfig();
    await expect(calls[name]()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('cloning', () => {
  beforeEach(() => void (state.config = cartesiaConfig('cloning')));

  it('needs consent and the user’s own key', async () => {
    await expect(
      caller.cartesia.cloneVoice({ ...clone, voiceConsent: false as never })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    state.keys = {};
    await expect(caller.cartesia.cloneVoice(clone)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clones and records the consent', async () => {
    expect(await caller.cartesia.cloneVoice(clone)).toEqual({ id: 'new-voice', name: 'New' });
    const [record] = [...state.docs.values()];
    expect(record).toMatchObject({ provider: 'cartesia', voiceConsent: true, userId: 'u1' });
  });
});

describe('scene voices', () => {
  const line = (voiceProfileId: string) => ({ speaker: 'Kael', text: 'Kael runs', voiceProfileId });
  const scene = (ids: string[]) =>
    caller.scene.generateDialogue({ universeId: 'uni', sceneId: 's1', dialogue: ids.map(line) });
  beforeEach(() => void (state.config = cartesiaConfig('sceneVoices', 'pronunciation')));

  it('updates the character’s profile instead of adding a second one', async () => {
    state.docs.set('voiceProfiles/p1', {
      universeId: 'uni',
      characterName: 'KAEL',
      voiceId: 'eleven',
    });
    expect(await caller.scene.assignCartesiaVoice(assign)).toMatchObject({ id: 'p1' });
    expect(state.docs.get('voiceProfiles/p1')).toMatchObject({
      voiceId: 'eleven',
      cartesiaVoiceId: VOICE,
    });
    expect(state.docs.size).toBe(1);
  });

  it('does not take over a namesake’s profile', async () => {
    state.docs.set('voiceProfiles/p1', {
      universeId: 'uni',
      characterName: 'Kael',
      castMemberId: 'someone-else',
    });
    const made = await caller.scene.assignCartesiaVoice({ ...assign, castMemberId: 'e1' });
    expect(made.id).not.toBe('p1');
  });

  it('is only for people who work on the universe', async () => {
    state.collaborator = false;
    await expect(caller.scene.assignCartesiaVoice(assign)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('speaks with the assigned voice and the universe’s pronunciations', async () => {
    state.docs.set('voiceProfiles/p1', { universeId: 'uni', cartesiaVoiceId: VOICE });
    state.docs.set('universePronunciations/uni', { entries: [{ text: 'Kael', sayAs: 'kale' }] });
    await scene(['p1']);
    expect(ttsBodies()).toMatchObject([{ transcript: 'kale runs', voice: { id: VOICE } }]);
  });

  it.each([
    [
      'a speaker has no Cartesia voice',
      () => state.docs.set('voiceProfiles/p2', { gender: 'male' }),
    ],
    ['the switch is off', () => (state.config = cartesiaConfig())],
    ['the user has no Cartesia key', () => delete state.keys.cartesia],
  ])('falls back to the usual voices when %s', async (_why, change) => {
    vi.stubEnv('DEEPGRAM_API_KEY', 'dg');
    state.docs.set('voiceProfiles/p1', { universeId: 'uni', cartesiaVoiceId: VOICE });
    state.docs.set('voiceProfiles/p2', { universeId: 'uni', cartesiaVoiceId: OTHER });
    change();
    await scene(['p1', 'p2']);
    expect(ttsBodies()).toEqual([]);
    expect(vi.mocked(withReservation).mock.calls[0][0].provider).toBe('deepgram');
    vi.unstubAllEnvs();
  });
});

describe('talking to a character', () => {
  beforeEach(() => {
    state.config = cartesiaConfig('characterChat');
    state.entity = { id: 'e1', name: 'Kael', kind: 'person', metadata: {}, universeAddress: 'uni' };
  });

  it('answers in the character’s voice', async () => {
    state.docs.set('voiceProfiles/p1', { castMemberId: 'e1', cartesiaVoiceId: OTHER });
    const out = await caller.cartesia.talk({ entityId: 'e1', message: 'Who are you?' });
    expect(out).toMatchObject({ heard: 'Who are you?', reply: 'Ask Kael yourself.' });
    expect(ttsBodies()[0].voice.id).toBe(OTHER);
  });

  it('refuses hidden entities and things that aren’t characters', async () => {
    state.entity = { ...state.entity, kind: 'place' };
    await expect(caller.cartesia.talk({ entityId: 'e1', message: 'hi' })).rejects.toThrow(
      /only talk to characters/
    );
    state.entity = null;
    await expect(caller.cartesia.talk({ entityId: 'e1', message: 'hi' })).rejects.toThrow(
      /not found/
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('dubbing', () => {
  const project = (over = {}) =>
    state.docs.set('captionProjects/p1', {
      userId: 'u1',
      language: 'en',
      segments: [{ start: 0, end: 1, text: 'Hello' }],
      ...over,
    });
  beforeEach(() => void (state.config = cartesiaConfig('dubbing')));

  it('makes a track per language in the background', async () => {
    project();
    const { jobs } = await caller.dub.createWithCartesia(dub);
    await vi.waitFor(async () =>
      expect(await caller.dub.status({ id: jobs[0].id })).toMatchObject({ status: 'complete' })
    );
    expect(ttsBodies()[0]).toMatchObject({ language: 'es', output_format: { container: 'raw' } });
  });

  it('refuses someone else’s captions and videos that are too long', async () => {
    project({ userId: 'other' });
    await expect(caller.dub.createWithCartesia(dub)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    project({ segments: [{ start: 0, end: 601, text: 'Hello' }] });
    await expect(caller.dub.createWithCartesia(dub)).rejects.toThrow(/10 minutes/);
  });

  it('closes a job that stopped moving, without calling ElevenLabs', async () => {
    state.docs.set('multilingualDubs/j1', {
      userId: 'u1',
      provider: 'cartesia',
      status: 'dubbing',
      updatedAt: new Date(Date.now() - 60 * 60 * 1000),
    });
    expect(await caller.dub.status({ id: 'j1' })).toMatchObject({ status: 'failed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
