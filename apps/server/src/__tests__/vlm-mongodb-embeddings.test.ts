import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const scene = (contentId: string, caption: string, embedding?: number[]) => ({
  id: `${contentId}_0`,
  contentId,
  universeAddress: null,
  sceneIndex: 0,
  caption,
  tags: [],
  objects: [],
  faces: [],
  mood: '',
  startSec: 0,
  endSec: 5,
  embedding,
});

const set = vi.fn();
function mockDb(docs: ReturnType<typeof scene>[] = []) {
  vi.doMock('../lib/firebase', () => ({
    firebaseAvailable: true,
    db: {
      batch: () => ({ set, commit: vi.fn().mockResolvedValue(undefined) }),
      collection: () => ({
        doc: vi.fn(),
        orderBy: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        get: vi.fn().mockResolvedValue({ docs: docs.map((d) => ({ id: d.id, data: () => d })) }),
      }),
    },
  }));
}

const fetchMock = vi.fn();
let switchOn = true;

beforeEach(() => {
  vi.resetModules();
  set.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.doMock('../services/cost-tracker', () => ({ recordProviderCost: async () => {} }));
  vi.doMock('../services/platformConfig', () => ({
    getPlatformConfig: async () => ({ mongodbAiEnabled: switchOn }),
  }));
  switchOn = true;
  vi.stubEnv('MONGODB_MODEL_API_KEY', 'test-key');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.doUnmock('../lib/firebase');
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('scene search with MongoDB embeddings', () => {
  it('finds a scene by meaning when no words match', async () => {
    mockDb([scene('dunes', 'Sand dunes', [1, 0]), scene('cake', 'Birthday cake', [0, 1])]);
    fetchMock.mockResolvedValue(Response.json({ data: [{ index: 0, embedding: [1, 0] }] }));
    const { searchScenes } = await import('../services/vlm/search');

    const hits = await searchScenes({ query: 'arid wasteland' });

    expect(hits.map((h) => [h.contentId, h.matchedBy])).toEqual([['dunes', 'embedding']]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://ai.mongodb.com/v1/embeddings');
    expect(JSON.parse(init.body)).toMatchObject({ input: ['arid wasteland'], input_type: 'query' });
  });

  it('never calls MongoDB while the admin switch is off', async () => {
    switchOn = false;
    mockDb([scene('dunes', 'Sand dunes', [1, 0])]);
    const { searchScenes, indexScenesForContent } = await import('../services/vlm/search');

    expect(await searchScenes({ query: 'arid wasteland' })).toEqual([]);
    await indexScenesForContent({ contentId: 'c', rows: [scene('c', 'first')] });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(set.mock.calls[0][1].embedding).toBeUndefined();
  });

  it('still returns word matches when the API fails', async () => {
    mockDb([scene('dunes', 'Sand dunes', [1, 0])]);
    fetchMock.mockResolvedValue(new Response('nope', { status: 500 }));
    const { searchScenes } = await import('../services/vlm/search');

    const hits = await searchScenes({ query: 'dunes' });

    expect(hits.map((h) => h.contentId)).toEqual(['dunes']);
  });

  it('indexes all scenes with one request, keeping vectors in order', async () => {
    mockDb();
    fetchMock.mockResolvedValue(
      Response.json({
        data: [
          { index: 1, embedding: [0, 1] },
          { index: 0, embedding: [1, 0] },
        ],
      })
    );
    const { indexScenesForContent } = await import('../services/vlm/search');

    const count = await indexScenesForContent({
      contentId: 'c',
      rows: [scene('c', 'first'), { ...scene('c', 'second'), sceneIndex: 1 }],
    });

    expect(count).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(set.mock.calls.map(([, d]) => [d.caption, d.embedding])).toEqual([
      ['first', [1, 0]],
      ['second', [0, 1]],
    ]);
  });
});
