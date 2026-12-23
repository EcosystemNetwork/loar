import { describe, expect, it, vi } from 'vitest';
import { runClaimedAggregateMutation, writeCreationDoc } from '../idempotency';

function createFirestore() {
  const claims = new Map<string, any>();
  const writes: any[] = [];

  return {
    collection: (name: string) => ({
      doc: (id: string) => ({
        id,
        get: () => Promise.resolve({ exists: claims.has(id), data: () => claims.get(id) }),
      }),
    }),
    runTransaction: async (fn: any) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: any) => {
          writes.push({ ref, data, kind: 'set' });
        },
        create: (ref: any, data: any) => {
          writes.push({ ref, data, kind: 'create' });
        },
        update: vi.fn(),
        delete: vi.fn(),
      };
      const result = await fn(tx);
      if (result) {
        for (const w of writes) {
          claims.set(w.ref.id, w.data);
        }
      }
      return result;
    },
  } as any;
}

describe('runClaimedAggregateMutation', () => {
  it('applies the mutation and records the claim for an unprocessed event', async () => {
    const firestore = createFirestore();
    const envelope = { txHash: '0xabc', logIndex: 1 } as any;
    const mutate = vi.fn(async (tx: any) => {
      tx.update('ref', { count: 1 });
      return true;
    });

    const ok = await runClaimedAggregateMutation(firestore, 'tally', envelope, mutate);
    expect(ok).toBe(true);
    expect(mutate).toHaveBeenCalledOnce();

    const nope = await runClaimedAggregateMutation(firestore, 'tally', envelope, mutate);
    expect(nope).toBe(false);
    expect(mutate).toHaveBeenCalledOnce();
  });

  it('does not record the claim when the inner mutation returns false', async () => {
    const firestore = createFirestore();
    const envelope = { txHash: '0xdef', logIndex: 2 } as any;
    const mutate = vi.fn().mockResolvedValue(false);

    const first = await runClaimedAggregateMutation(firestore, 'tally', envelope, mutate);
    expect(first).toBe(false);

    const second = await runClaimedAggregateMutation(firestore, 'tally', envelope, mutate);
    expect(second).toBe(false);
    expect(mutate).toHaveBeenCalledTimes(2);
  });
});

describe('writeCreationDoc', () => {
  function createStore() {
    const docs = new Map<string, any>();
    const ref = {
      id: 'universe-1',
      get: async () => ({ exists: docs.has('universe-1'), data: () => docs.get('universe-1') }),
    };
    return {
      docs,
      ref,
      firestore: {
        runTransaction: async (fn: any) => {
          const tx = {
            get: async (r: any) => r.get(),
            set: (r: any, data: any) => {
              docs.set(r.id, data);
            },
            update: (r: any, patch: any) => {
              docs.set(r.id, { ...docs.get(r.id), ...patch });
            },
          };
          return fn(tx);
        },
      } as any,
    };
  }

  it('creates the document when it is absent', async () => {
    const store = createStore();
    const created = await writeCreationDoc(store.firestore, store.ref as any, {
      nodeCount: 0,
      tokenAddress: null,
    });
    expect(created).toBe(true);
    expect(store.docs.get('universe-1')).toEqual({ nodeCount: 0, tokenAddress: null });
  });

  it('does not overwrite aggregates on replay and only refreshes immutable metadata', async () => {
    const store = createStore();
    store.docs.set('universe-1', {
      nodeCount: 4,
      tokenAddress: '0xtoken',
      name: 'Old',
    });

    const created = await writeCreationDoc(
      store.firestore,
      store.ref as any,
      { nodeCount: 0, tokenAddress: null, name: 'Fresh' },
      { name: 'Fresh' }
    );

    expect(created).toBe(false);
    expect(store.docs.get('universe-1')).toEqual({
      nodeCount: 4,
      tokenAddress: '0xtoken',
      name: 'Fresh',
    });
  });

  it('clears unconfirmed on a later confirmed replay without resetting aggregates', async () => {
    const store = createStore();
    store.docs.set('universe-1', {
      nodeCount: 4,
      tokenAddress: '0xtoken',
      _event: { unconfirmed: true, blockNumber: 123 },
    });

    await writeCreationDoc(
      store.firestore,
      store.ref as any,
      {
        nodeCount: 0,
        tokenAddress: null,
        _event: { unconfirmed: false, blockNumber: 123 },
      },
      { name: 'Fresh' }
    );

    expect(store.docs.get('universe-1')).toMatchObject({
      nodeCount: 4,
      tokenAddress: '0xtoken',
      name: 'Fresh',
      _event: { unconfirmed: false, blockNumber: 123 },
    });
  });

  it('does not flip a confirmed creation doc back to unconfirmed', async () => {
    const store = createStore();
    store.docs.set('universe-1', {
      nodeCount: 4,
      _event: { unconfirmed: false, blockNumber: 123 },
    });

    await writeCreationDoc(store.firestore, store.ref as any, {
      nodeCount: 0,
      _event: { unconfirmed: true, blockNumber: 123 },
    });

    expect(store.docs.get('universe-1')._event.unconfirmed).toBe(false);
    expect(store.docs.get('universe-1').nodeCount).toBe(4);
  });
});
