/**
 * entities.update must persist universeAddress (normalized) and refuse the
 * change unless the caller may manage the entity AND is an admin of the
 * target universe — the same isUniverseAdmin gate as create.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { isUniverseAdmin } from '../../lib/universe-admin';

const CREATOR = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const MIXED_CASE_EVM = '0x89669812f850f34F907ee9e9009f501d1B008420';
const LOWER_EVM = MIXED_CASE_EVM.toLowerCase();
const UNIVERSE_A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const UNIVERSE_B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SOLANA_PDA = 'H9E6T6KyaL4xZMhttKAprcayQGonswqUnvXmtcb8a9kL';

interface WriteCall {
  docId: string;
  data: Record<string, unknown>;
}

const { docStore, updateCalls } = vi.hoisted(() => {
  const docStore = new Map<string, Record<string, unknown>>();
  const updateCalls: WriteCall[] = [];
  return { docStore, updateCalls };
});

vi.mock('../../lib/firebase', () => {
  function makeDoc(collectionName: string, docId: string) {
    const key = `${collectionName}/${docId}`;
    return {
      id: docId,
      get: vi.fn(async () => {
        const data = docStore.get(key);
        return { exists: data !== undefined, data: () => data, id: docId };
      }),
      set: vi.fn(async (data: Record<string, unknown>) => {
        docStore.set(key, data);
      }),
      update: vi.fn(async (data: Record<string, unknown>) => {
        const prev = docStore.get(key) ?? {};
        docStore.set(key, { ...prev, ...data });
        updateCalls.push({ docId, data });
      }),
      delete: vi.fn(async () => {
        docStore.delete(key);
      }),
    };
  }

  function makeQuery() {
    const query: Record<string, unknown> = {};
    query.where = vi.fn(() => query);
    query.orderBy = vi.fn(() => query);
    query.limit = vi.fn(() => query);
    query.startAfter = vi.fn(() => query);
    query.get = vi.fn(async () => ({ docs: [], empty: true, size: 0 }));
    return query;
  }

  const db = {
    collection: vi.fn((name: string) => {
      const query = makeQuery();
      return {
        ...query,
        doc: vi.fn((id?: string) => makeDoc(name, id ?? 'auto')),
      };
    }),
  };

  return { db, firebaseAvailable: true };
});

function seedEntity(id: string, extra: Record<string, unknown> = {}) {
  docStore.set(`entities/${id}`, {
    id,
    name: 'Orphan',
    description: '',
    kind: 'faction',
    universeAddress: null,
    parentId: null,
    nodeIds: [],
    imageUrl: null,
    metadata: {},
    creator: CREATOR,
    monetized: false,
    rightsDeclaration: null,
    unstoppableDomain: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  });
}

async function caller(address: string) {
  const { router } = await import('../../lib/trpc');
  const { entitiesRouter } = await import('./entities.routes');
  return router({ entities: entitiesRouter }).createCaller({
    user: { uid: address, address, email: 'test@example.com' },
  } as never).entities;
}

beforeEach(() => {
  docStore.clear();
  updateCalls.length = 0;
  vi.mocked(isUniverseAdmin).mockReset();
  vi.mocked(isUniverseAdmin).mockResolvedValue(false);
});

describe('entities.update universeAddress', () => {
  it('stores a normalized EVM address when the creator admins that universe', async () => {
    seedEntity('ent1');
    vi.mocked(isUniverseAdmin).mockImplementation(
      async (id: string) => id.toLowerCase() === LOWER_EVM
    );
    const entities = await caller(CREATOR);

    const result = await entities.update({
      entityId: 'ent1',
      universeAddress: MIXED_CASE_EVM,
    });

    expect(result.success).toBe(true);
    expect(result.data.universeAddress).toBe(LOWER_EVM);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].data.universeAddress).toBe(LOWER_EVM);
    expect(isUniverseAdmin).toHaveBeenCalledWith(MIXED_CASE_EVM, CREATOR);
  });

  it('stores a Solana universe address verbatim', async () => {
    seedEntity('ent1');
    vi.mocked(isUniverseAdmin).mockImplementation(async (id: string) => id === SOLANA_PDA);
    const entities = await caller(CREATOR);

    const result = await entities.update({
      entityId: 'ent1',
      universeAddress: SOLANA_PDA,
    });

    expect(result.data.universeAddress).toBe(SOLANA_PDA);
    expect(updateCalls[0].data.universeAddress).toBe(SOLANA_PDA);
  });

  it('rejects a creator who is not an admin of the target universe and does not write', async () => {
    seedEntity('ent1');
    vi.mocked(isUniverseAdmin).mockResolvedValue(false);
    const entities = await caller(CREATOR);

    await expect(entities.update({ entityId: 'ent1', universeAddress: LOWER_EVM })).rejects.toThrow(
      /do not have permission to create entities in this universe/
    );
    expect(updateCalls).toHaveLength(0);
    expect(docStore.get('entities/ent1')?.universeAddress).toBeNull();
  });

  it('rejects someone who admins the target universe but not the entity', async () => {
    seedEntity('ent1', { universeAddress: UNIVERSE_A });
    vi.mocked(isUniverseAdmin).mockImplementation(async (id: string) => id === UNIVERSE_B);
    const entities = await caller(OTHER);

    await expect(
      entities.update({ entityId: 'ent1', universeAddress: UNIVERSE_B })
    ).rejects.toThrow(/Forbidden: only the entity creator or a universe manager/);
    expect(updateCalls).toHaveLength(0);
    expect(docStore.get('entities/ent1')?.universeAddress).toBe(UNIVERSE_A);
  });

  it('lets a current-universe admin move the entity into another universe they admin', async () => {
    seedEntity('ent1', { universeAddress: UNIVERSE_A, creator: OTHER });
    vi.mocked(isUniverseAdmin).mockImplementation(
      async (id: string) => id === UNIVERSE_A || id === UNIVERSE_B
    );
    const entities = await caller(CREATOR);

    const result = await entities.update({
      entityId: 'ent1',
      universeAddress: UNIVERSE_B,
    });

    expect(result.data.universeAddress).toBe(UNIVERSE_B);
    expect(isUniverseAdmin).toHaveBeenCalledWith(UNIVERSE_A, CREATOR);
    expect(isUniverseAdmin).toHaveBeenCalledWith(UNIVERSE_B, CREATOR);
  });

  it('does not clear universeAddress when the field is omitted', async () => {
    seedEntity('ent1', { universeAddress: LOWER_EVM });
    const entities = await caller(CREATOR);

    const result = await entities.update({ entityId: 'ent1', name: 'Renamed' });

    expect(result.data.name).toBe('Renamed');
    expect(result.data.universeAddress).toBe(LOWER_EVM);
    expect(updateCalls[0].data).not.toHaveProperty('universeAddress');
    expect(isUniverseAdmin).not.toHaveBeenCalled();
  });
});
