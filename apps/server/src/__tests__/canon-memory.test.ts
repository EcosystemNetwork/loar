/** Canon memory against the Firestore emulator, with the embedding API faked. */
import './_real-firebase';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';

let switchOn = true;
vi.mock('../services/platformConfig', () => ({
  getPlatformConfig: async () => ({ mongodbAiEnabled: switchOn }),
}));

const recordProviderCost = vi.hoisted(() =>
  vi.fn(async (_cost: { provider: string; costUsd: number }) => {})
);
vi.mock('../services/cost-tracker', () => ({ recordProviderCost }));

/** Fake meaning: anything about betrayal points one way, everything else the other. */
const embedOne = (text: string) => {
  const v = new Array(512).fill(0);
  v[/betray|treason|traitor/i.test(text) ? 0 : 1] = 1;
  return v;
};
const embedded: string[][] = [];
const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
  const { input } = JSON.parse(init.body) as { input: string[] };
  embedded.push(input);
  return Response.json({
    data: input.map((t, index) => ({ index, embedding: embedOne(t) })),
    usage: { total_tokens: 10 },
  });
});

let universeId: string;
const filler = 'A quiet farming village known for wheat and slow afternoons. '.repeat(3);

async function seed(count = 90) {
  const { db } = await import('../lib/firebase');
  const batch = db.batch();
  for (let i = 0; i < count; i++) {
    batch.set(db.collection('entities').doc(`${universeId}-a${String(i).padStart(3, '0')}`), {
      universeAddress: universeId,
      kind: 'place',
      name: `Village ${i}`,
      description: filler,
      metadata: {},
    });
  }
  // Sorts past the 80 entities the standard context reads.
  batch.set(db.collection('entities').doc(`${universeId}-z`), {
    universeAddress: universeId,
    kind: 'person',
    name: 'Corvane',
    description: 'The captain who betrayed the queen.',
    metadata: {},
  });
  for (const canon of [true, false]) {
    batch.set(db.collection('offChainNodes').doc(`${universeId}-${canon}`), {
      universeId,
      nodeId: canon ? 1 : 2,
      canon,
      title: canon ? 'The Fall' : 'What If',
      plot: 'A traitor opens the gates.',
    });
  }
  await batch.commit();
}

const build = async (opts: { query?: string; entityId?: string }) => {
  const { buildGenerationContext } = await import('../services/wiki-context');
  return buildGenerationContext({ universeId, ...opts });
};

beforeEach(() => {
  universeId = `fun_${randomUUID().slice(0, 8)}`;
  switchOn = true;
  embedded.length = 0;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MONGODB_MODEL_API_KEY', 'test-key');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('canon memory', () => {
  it('puts the relevant canon in the prompt, without alternate branches', async () => {
    await seed();
    const context = await build({ query: 'a scene about treason' });
    expect(context).toContain('Corvane');
    expect(context).toContain('The Fall');
    expect(context).not.toContain('What If');
    expect(context!.length).toBeLessThanOrEqual(3000);
  });

  it('always includes canon the prompt names', async () => {
    await seed();
    expect(await build({ query: 'Sunrise over Village 57' })).toContain('- Village 57:');
  });

  it('embeds canon once, then only what changed', async () => {
    await seed();
    await build({ query: 'treason' });
    expect(embedded.flat()).toHaveLength(93); // 91 entities + 1 event + the query

    await vi.waitFor(() => expect(recordProviderCost).toHaveBeenCalled());
    expect(recordProviderCost.mock.calls[0][0]).toMatchObject({ provider: 'mongodb' });

    embedded.length = 0;
    await build({ query: 'treason' });
    expect(embedded).toEqual([['treason']]);

    const { db } = await import('../lib/firebase');
    await db.collection('entities').doc(`${universeId}-a000`).update({ name: 'Traitor Hollow' });
    embedded.length = 0;
    expect(await build({ query: 'treason' })).toContain('Traitor Hollow');
    expect(embedded.flat()).toHaveLength(2);
  });

  it('skips the API when all the canon fits', async () => {
    await seed(2);
    expect(await build({ query: 'treason' })).toContain('Village 1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives the standard context when off, failing, or not given a prompt', async () => {
    await seed();
    switchOn = false;
    const standard = await build({ query: 'treason' });
    expect(standard).toContain('Village 0');
    expect(standard).not.toContain('Corvane');
    expect(await build({})).toBe(standard);

    switchOn = true;
    expect(await build({})).toBe(standard);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockImplementationOnce(async () => new Response('down', { status: 503 }));
    fetchMock.mockImplementationOnce(async () => new Response('down', { status: 503 }));
    expect(await build({ query: 'treason' })).toBe(standard);
  });
});
