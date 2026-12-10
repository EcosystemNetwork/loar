import { describe, expect, it, vi } from 'vitest';

const docs: Record<string, any> = {
  done: { assetId: 'done', status: 'completed' },
  broken: { assetId: 'broken', status: 'failed' },
};

vi.mock('../lib/firebase', () => ({
  db: {
    collection: () => ({
      doc: (id: string) => ({
        get: async () => ({ exists: id in docs, data: () => docs[id] }),
      }),
    }),
  },
}));

const { verifyRemixParent } = await import('../services/lineage/record');

describe('verifyRemixParent', () => {
  it('accepts an existing completed asset', async () => {
    expect(await verifyRemixParent('done')).toBe('done');
  });
  it('rejects failed, missing, and empty parents', async () => {
    expect(await verifyRemixParent('broken')).toBeNull();
    expect(await verifyRemixParent('ghost')).toBeNull();
    expect(await verifyRemixParent(undefined)).toBeNull();
  });
});
