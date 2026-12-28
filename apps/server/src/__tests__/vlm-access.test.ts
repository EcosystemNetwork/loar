/**
 * VLM read paths must only serve the extraction creator, the owner of the
 * linked content, or an admin of the linked universe.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = vi.hoisted(() => new Map<string, Record<string, any>>());

vi.mock('../lib/firebase', () => {
  const snap = (docs: [string, Record<string, any>][]) => ({
    docs: docs.map(([id, d]) => ({ id, data: () => d })),
    empty: docs.length === 0,
    size: docs.length,
  });
  const query = (col: string, filters: [string, unknown][] = []): any => ({
    where: (f: string, _op: string, v: unknown) => query(col, [...filters, [f, v]]),
    orderBy: () => query(col, filters),
    limit: () => query(col, filters),
    get: async () =>
      snap(
        [...store.entries()]
          .filter(([k]) => k.startsWith(`${col}/`))
          .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
          .map(([k, d]) => [k.slice(col.length + 1), d])
      ),
  });
  return {
    firebaseAvailable: true,
    db: {
      collection: (col: string) => ({
        ...query(col),
        add: vi.fn(async () => ({ id: 'x' })),
        doc: (id: string) => ({
          get: async () => {
            const d = store.get(`${col}/${id}`);
            return { exists: !!d, id, data: () => d };
          },
          set: vi.fn(async (d: any) => void store.set(`${col}/${id}`, d)),
          update: vi.fn(),
        }),
      }),
    },
  };
});

vi.mock('../lib/universe-admin', () => ({
  isUniverseAdmin: vi.fn(async (universe: string, caller: string) => {
    const u = store.get(`cinematicUniverses/${universe.toLowerCase()}`);
    return !!u && u.creator?.toLowerCase() === caller.toLowerCase();
  }),
}));

vi.mock('../services/vlm', () => ({
  runCanonCheck: vi.fn(async () => ({ conflicts: [] })),
  runRecap: vi.fn(async () => ({ recap: { text: 'r' }, tokensUsed: 0, costUsd: 0 })),
}));

vi.mock('../lib/queue', () => ({ getVlmQueue: () => ({ add: vi.fn() }) }));
vi.mock('../middleware/rate-limit', () => ({
  consumeRateLimit: vi.fn(async () => ({ blocked: false })),
}));
vi.mock('../lib/credits-ledger', () => ({
  deductCredits: vi.fn(async () => {}),
  refundCredits: vi.fn(async () => {}),
  getCreditBalance: vi.fn(async () => 100),
}));

const OWNER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const UNIVERSE = '0x3333333333333333333333333333333333333333';

async function caller(address?: string) {
  const { router } = await import('../lib/trpc');
  const { vlmRouter } = await import('../routers/vlm/vlm.index');
  const app = router({ vlm: vlmRouter });
  return app.createCaller({
    user: address ? { uid: address.toLowerCase(), address, email: 'x@example.com' } : null,
    clientIp: '127.0.0.1',
  } as never);
}

beforeEach(() => {
  store.clear();
  store.set('content/c1', { creatorUid: OWNER });
  store.set(`cinematicUniverses/${UNIVERSE}`, { creator: OWNER });
  store.set('vlmExtractions/ex1', {
    creatorUid: OWNER,
    contentId: 'c1',
    universeAddress: UNIVERSE,
    summary: 'secret',
  });
  store.set('vlmJobs/job1', {
    creatorUid: OWNER,
    status: 'done',
    kind: 'extract',
    outputRef: 'ex1',
    input: { contentId: 'c1' },
  });
  store.set('entityProposals/p1', {
    extractionId: 'ex1',
    universeAddress: UNIVERSE,
    status: 'pending',
    creatorUid: OWNER,
  });
});

describe('vlm access control', () => {
  it('rejects unauthenticated get and listForContent', async () => {
    const anon = await caller();
    await expect(anon.vlm.extract.get({ extractionId: 'ex1' })).rejects.toThrow();
    await expect(anon.vlm.extract.listForContent({ contentId: 'c1' })).rejects.toThrow();
  });

  it("blocks a second user from another creator's data", async () => {
    const other = await caller(OTHER);
    await expect(other.vlm.extract.get({ extractionId: 'ex1' })).rejects.toThrow(/Forbidden/);
    await expect(other.vlm.extract.listForContent({ contentId: 'c1' })).rejects.toThrow(
      /do not own/
    );
    await expect(other.vlm.extract.status({ jobId: 'job1' })).rejects.toThrow(/Forbidden/);
    await expect(
      other.vlm.canon.check({ extractionId: 'ex1', universeAddress: UNIVERSE, targetId: 't' })
    ).rejects.toThrow(/Forbidden/);
    await expect(
      other.vlm.recap.generate({ mediaUrl: 'https://x.example/v.mp4', extractionId: 'ex1' })
    ).rejects.toThrow(/Forbidden/);
    await expect(other.vlm.proposals.listByExtraction({ extractionId: 'ex1' })).rejects.toThrow(
      /Forbidden/
    );
    await expect(other.vlm.proposals.listByUniverse({ universeAddress: UNIVERSE })).rejects.toThrow(
      /not a member/
    );
  });

  it('rejects start with content or a universe the caller does not own', async () => {
    const other = await caller(OTHER);
    await expect(
      other.vlm.extract.start({ mediaUrl: 'https://x.example/v.mp4', contentId: 'c1' })
    ).rejects.toThrow(/do not own/);
    await expect(
      other.vlm.extract.start({ mediaUrl: 'https://x.example/v.mp4', universeAddress: UNIVERSE })
    ).rejects.toThrow(/not a member/);
  });

  it('still serves the owner', async () => {
    const owner = await caller(OWNER);
    await expect(owner.vlm.extract.get({ extractionId: 'ex1' })).resolves.toMatchObject({
      summary: 'secret',
    });
    await expect(owner.vlm.extract.listForContent({ contentId: 'c1' })).resolves.toHaveLength(1);
    await expect(owner.vlm.extract.status({ jobId: 'job1' })).resolves.toMatchObject({
      outputRef: 'ex1',
    });
    await expect(
      owner.vlm.proposals.listByExtraction({ extractionId: 'ex1' })
    ).resolves.toHaveLength(1);
    await expect(
      owner.vlm.proposals.listByUniverse({ universeAddress: UNIVERSE })
    ).resolves.toHaveLength(1);
    await expect(
      owner.vlm.extract.start({ mediaUrl: 'https://x.example/v.mp4', contentId: 'c1' })
    ).resolves.toHaveProperty('jobId');
  });
});
