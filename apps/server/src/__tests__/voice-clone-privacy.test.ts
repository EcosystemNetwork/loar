/**
 * Shared-account voice clones stay private: unlistable and unusable by anyone
 * except the owner, including clones that were never registered as an entity.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const PREMADE = 'premadeVoiceAda123456';
const CLONE = 'clonedVoiceVera123456';
const DESIGNED = 'designedVoiceVera12345';
const UNOWNED = 'orphanCloneNoOwner123';

const mem = vi.hoisted(() => {
  const store: Record<string, Record<string, any>> = {};
  const snap = (id: string, data: any) => ({ id, exists: !!data, data: () => data });
  const query = (name: string, filters: Array<[string, any]> = []): any => ({
    where: (f: string, _op: string, v: any) => query(name, [...filters, [f, v]]),
    orderBy: () => query(name, filters),
    limit: () => query(name, filters),
    select: () => query(name, filters),
    get: async () => {
      const docs = Object.entries(store[name] ?? {})
        .filter(([, d]) =>
          filters.every(([f, v]) => f.split('.').reduce((o: any, k) => o?.[k], d) === v)
        )
        .map(([id, d]) => snap(id, d));
      return { docs, empty: docs.length === 0 };
    },
    doc: (id: string) => ({
      id,
      get: async () => snap(id, store[name]?.[id]),
      set: async (data: any) => {
        store[name] ??= {};
        store[name][id] = data;
      },
      update: async (data: any) => {
        store[name] ??= {};
        store[name][id] = { ...(store[name][id] ?? {}), ...data };
      },
      collection: (sub: string) => query(`${name}/${id}/${sub}`),
    }),
  });
  return {
    store,
    db: {
      collection: (name: string) => query(name),
      getAll: async (...refs: Array<{ get: () => Promise<any> }>) =>
        Promise.all(refs.map((r) => r.get())),
    },
  };
});

vi.mock('../lib/firebase', () => ({ db: mem.db, firebaseAvailable: true }));

const listVoices = vi.hoisted(() => vi.fn());
const textToSpeech = vi.hoisted(() => vi.fn());
vi.mock('../services/elevenlabs', () => ({
  elevenLabsService: {
    isConfigured: () => true,
    listVoices,
    textToSpeech,
    textToSpeechTimed: textToSpeech,
  },
}));

vi.mock('../services/credits', async (original) => ({
  ...(await original<object>()),
  withReservation: async (_: unknown, run: () => Promise<{ result: unknown }>) =>
    (await run()).result,
}));

vi.mock('../lib/byok', async (original) => ({
  ...(await original<object>()),
  resolveProviderKey: async () => process.env.ELEVENLABS_API_KEY,
}));

vi.mock('../services/voice-provider', async (original) => ({
  ...(await original<object>()),
  voiceProviderAvailability: async () => ({
    deepgram: false,
    elevenlabs: true,
    cartesia: false,
    defaultTier: 'pro',
  }),
  resolveVoiceRoute: async () => ({
    tier: 'pro',
    provider: 'elevenlabs',
    modelId: 'eleven-flash-v25',
    apiKey: process.env.ELEVENLABS_API_KEY,
    byok: false,
    fallback: false,
  }),
  synthesizeWithRoute: async (opts: { text: string; voiceId?: string }) => {
    const { assertSharedVoiceUsable } = await import('../lib/shared-voice-access');
    await assertSharedVoiceUsable({
      voiceId: opts.voiceId ?? '',
      callerUid: 'unused',
      apiKey: process.env.ELEVENLABS_API_KEY,
      provider: 'elevenlabs',
    });
    await textToSpeech(opts);
    return {
      audioBuffer: Buffer.from('ID3fake'),
      contentType: 'audio/mpeg',
      modelId: 'eleven_flash_v2_5',
      provider: 'elevenlabs',
    };
  },
}));

const catalog = [
  { voice_id: PREMADE, name: 'Ada', category: 'premade' },
  { voice_id: CLONE, name: 'Vera clone', category: 'cloned' },
  { voice_id: DESIGNED, name: 'Vera design', category: 'generated' },
  { voice_id: UNOWNED, name: 'Unknown clone', category: 'cloned' },
];

beforeEach(() => {
  process.env.ELEVENLABS_API_KEY = 'platform-eleven-key';
  process.env.CREDITS_ENABLED = 'true';
  for (const key of Object.keys(mem.store)) delete mem.store[key];
  mem.store.voiceClones = {
    c1: { voiceId: CLONE, userId: OWNER, provider: 'elevenlabs' },
    c2: { voiceId: DESIGNED, userId: OWNER, provider: 'elevenlabs' },
  };
  mem.store.entities = {
    claimed: {
      kind: 'voice',
      creator: OTHER,
      metadata: { elevenLabsVoiceId: UNOWNED },
    },
  };
  mem.store.voiceLibrary = {
    lib1: { voiceId: 'librarySignatureVoice1', name: 'Signature' },
  };
  listVoices.mockReset().mockResolvedValue(catalog);
  textToSpeech.mockReset().mockResolvedValue({
    audioBuffer: Buffer.from('ID3fake'),
    contentType: 'audio/mpeg',
  });
});

async function voiceCaller(user: { uid: string; address: string } | null) {
  const { router } = await import('../lib/trpc');
  const { voiceRouter } = await import('../routers/generation/voice.routes');
  return router({ voice: voiceRouter }).createCaller({
    user: user && { ...user, email: 'x@example.com' },
    clientIp: '127.0.0.1',
  } as never);
}

async function ttsCaller(user: { uid: string; address: string }) {
  const { router } = await import('../lib/trpc');
  const { ttsRouter } = await import('../routers/generation/tts.routes');
  return router({ tts: ttsRouter }).createCaller({
    user: { ...user, email: 'x@example.com' },
    clientIp: '127.0.0.1',
  } as never);
}

describe('shared ElevenLabs catalog privacy', () => {
  it('hides other users clones from the public catalog and keeps premade voices', async () => {
    const listed = await (await voiceCaller(null)).voice.listVoices({ tier: 'pro' });
    const ids = listed.map((v: { voice_id: string }) => v.voice_id);
    expect(ids).toContain(PREMADE);
    expect(ids).not.toContain(CLONE);
    expect(ids).not.toContain(DESIGNED);
    expect(ids).not.toContain(UNOWNED);
  });

  it('lets the owner see their own clone in the catalog', async () => {
    const listed = await (
      await voiceCaller({ uid: OWNER, address: OWNER })
    ).voice.listVoices({ tier: 'pro' });
    const ids = listed.map((v: { voice_id: string }) => v.voice_id);
    expect(ids).toContain(PREMADE);
    expect(ids).toContain(CLONE);
    expect(ids).not.toContain(UNOWNED);
  });
});

describe('shared-key speech refuses someone else clone', () => {
  it('blocks tts.synthesize for a clone the caller does not own', async () => {
    await expect(
      (await ttsCaller({ uid: OTHER, address: OTHER })).tts.synthesize({
        modelId: 'eleven-flash-v25',
        voiceId: CLONE,
        text: 'hello there',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(textToSpeech).not.toHaveBeenCalled();
  });

  it('allows the owner to synthesize with their clone and anyone to use a premade voice', async () => {
    await expect(
      (await ttsCaller({ uid: OWNER, address: OWNER })).tts.synthesize({
        modelId: 'eleven-flash-v25',
        voiceId: CLONE,
        text: 'hello there',
      })
    ).resolves.toBeTruthy();
    await expect(
      (await ttsCaller({ uid: OTHER, address: OTHER })).tts.synthesize({
        modelId: 'eleven-flash-v25',
        voiceId: PREMADE,
        text: 'hello there',
      })
    ).resolves.toBeTruthy();
  });

  it('refuses an unowned non-premade voice on the shared key', async () => {
    const { assertVoiceUsageAllowed } = await import('../lib/likeness-access');
    await expect(
      assertVoiceUsageAllowed({
        elevenLabsVoiceId: UNOWNED,
        callerUid: OTHER,
        callerAddress: OTHER,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('does not treat a user-written voice entity as ownership of an unowned clone', async () => {
    const { findSharedVoiceOwner, assertSharedVoiceUsable } =
      await import('../lib/shared-voice-access');
    expect(await findSharedVoiceOwner(UNOWNED)).toBeNull();
    await expect(
      assertSharedVoiceUsable({
        voiceId: UNOWNED,
        callerUid: OTHER,
        apiKey: process.env.ELEVENLABS_API_KEY,
        provider: 'elevenlabs',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('does not let an ordinary user write the curated voiceLibrary catalog', async () => {
    const { voiceLibraryRouter } = await import('../routers/generation/voiceLibrary.routes');
    const procedures = Object.keys(voiceLibraryRouter._def.procedures);
    expect(procedures.sort()).toEqual(
      [
        'deleteMyVoice',
        'get',
        'list',
        'myVoices',
        'preview',
        'registerClone',
        'registerDesign',
        'saveToMyVoices',
      ].sort()
    );
    const { router } = await import('../lib/trpc');
    const caller = router({ voiceLibrary: voiceLibraryRouter }).createCaller({
      user: { uid: OTHER, address: OTHER, email: 'x@example.com' },
      clientIp: '127.0.0.1',
    } as never);
    await caller.voiceLibrary.registerClone({
      voiceId: UNOWNED,
      name: 'claimed',
    });
    expect(mem.store.voiceLibrary?.lib1?.voiceId).toBe('librarySignatureVoice1');
    expect(Object.values(mem.store.voiceLibrary ?? {})).toHaveLength(1);
  });

  it('still allows a curated library voice on the shared key', async () => {
    const { assertSharedVoiceUsable } = await import('../lib/shared-voice-access');
    await expect(
      assertSharedVoiceUsable({
        voiceId: 'librarySignatureVoice1',
        callerUid: OTHER,
        apiKey: process.env.ELEVENLABS_API_KEY,
        provider: 'elevenlabs',
      })
    ).resolves.toBeUndefined();
  });

  it('allows a shared-catalog Cartesia stock voice that is not in the short preset list', async () => {
    process.env.CARTESIA_API_KEY = 'platform-cartesia-key';
    const { cartesiaService } = await import('../services/cartesia');
    const spy = vi.spyOn(cartesiaService, 'listVoices').mockResolvedValue([
      {
        id: 'catalog-stock-voice',
        name: 'Catalog',
        description: null,
        gender: null,
        isOwner: false,
      },
    ]);
    const { assertSharedVoiceUsable } = await import('../lib/shared-voice-access');
    await expect(
      assertSharedVoiceUsable({
        voiceId: 'catalog-stock-voice',
        callerUid: OTHER,
        apiKey: 'platform-cartesia-key',
        provider: 'cartesia',
      })
    ).resolves.toBeUndefined();
    spy.mockRestore();
  });
});

describe('people who may use a voice they did not make', () => {
  const VERA_ENTITY = 'vera-entity';
  const check = async (over: Record<string, unknown> = {}) => {
    const { assertSharedVoiceUsable } = await import('../lib/shared-voice-access');
    return assertSharedVoiceUsable({
      voiceId: CLONE,
      callerUid: OTHER,
      apiKey: process.env.ELEVENLABS_API_KEY,
      provider: 'elevenlabs',
      ...over,
    });
  };
  const sell = (creator: string, active = true) => {
    mem.store.entities = {
      [VERA_ENTITY]: { kind: 'voice', creator, metadata: { elevenLabsVoiceId: CLONE } },
    };
    mem.store.likenessListings = { l1: { entityId: VERA_ENTITY, active, sellerUid: creator } };
    mem.store.likenessDeals = {
      d1: { entityId: VERA_ENTITY, buyerUid: OTHER, status: 'ACTIVE', dealType: 'BUY' },
    };
  };

  it('lets a buyer with an active deal from the owner use the voice', async () => {
    sell(OWNER);
    await expect(check()).resolves.toBeUndefined();
    const { assertVoiceUsageAllowed } = await import('../lib/likeness-access');
    await expect(
      assertVoiceUsageAllowed({
        elevenLabsVoiceId: CLONE,
        callerUid: OTHER,
        callerAddress: OTHER,
        apiKey: process.env.ELEVENLABS_API_KEY,
      })
    ).resolves.toBeUndefined();
  });

  it('refuses a deal sold by someone who does not own the voice', async () => {
    sell('0xcccccccccccccccccccccccccccccccccccccccc');
    await expect(check()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses a buyer once the owner takes the listing down', async () => {
    sell(OWNER, false);
    await expect(check()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses someone with no deal', async () => {
    sell(OWNER);
    mem.store.likenessDeals = {};
    await expect(check()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('accepts a voice from a profile its owner made, and no other profile', async () => {
    await expect(check({ profileCreatorUid: OWNER })).resolves.toBeUndefined();
    await expect(check({ profileCreatorUid: OTHER })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('recovers the owner of a voice designed before owners were recorded', async () => {
    mem.store.voiceProfiles = { p1: { voiceId: UNOWNED, universeId: 'uni', createdBy: OWNER } };
    await expect(check({ voiceId: UNOWNED, callerUid: OWNER })).resolves.toBeUndefined();
    await expect(check({ voiceId: UNOWNED })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mem.store.voiceClones?.[`elevenlabs:${UNOWNED}`]).toMatchObject({ userId: OWNER });
  });
});

describe('when the provider or the key is missing', () => {
  const load = async () => {
    // Start with no cached voice list. Metrics can't be registered twice.
    (await import('prom-client')).register.clear();
    vi.resetModules();
    return (await import('../lib/shared-voice-access')).assertSharedVoiceUsable;
  };
  const opts = (voiceId: string, callerUid = OTHER) => ({
    voiceId,
    callerUid,
    apiKey: 'platform-eleven-key',
    provider: 'elevenlabs' as const,
  });

  it('asks for the voice list once for many lines', async () => {
    const assertUsable = await load();
    await Promise.all([1, 2, 3].map(() => assertUsable(opts(PREMADE))));
    await assertUsable(opts(PREMADE));
    expect(listVoices).toHaveBeenCalledTimes(1);
  });

  it('does not call a voice private when the list cannot be loaded', async () => {
    const assertUsable = await load();
    listVoices.mockRejectedValue(new Error('429'));
    await expect(assertUsable(opts(PREMADE))).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
    // Ownership doesn't depend on the list.
    await expect(assertUsable(opts(CLONE, OWNER))).resolves.toBeUndefined();
    await expect(assertUsable(opts(CLONE))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // The failure isn't remembered.
    listVoices.mockResolvedValue(catalog);
    await expect(assertUsable(opts(PREMADE))).resolves.toBeUndefined();
  });

  it('asks for a key instead of calling the voice private', async () => {
    process.env.CREDITS_ENABLED = 'false';
    const assertUsable = await load();
    await expect(assertUsable({ ...opts(CLONE), apiKey: undefined })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      cause: { name: 'NoKeyAvailableError', provider: 'elevenlabs' },
    });
  });
});
