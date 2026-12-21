/** generation.getStatus reads the saved record and only answers its owner. */
import { describe, expect, it, vi } from 'vitest';

const RECORDS: Record<string, Record<string, unknown>> = {
  done: {
    userId: 'test-uid',
    status: 'completed',
    videoUrl: 'https://tmp.example/v.mp4',
    permanentVideoUrl: 'https://keep.example/v.mp4',
  },
  broken: { userId: 'test-uid', status: 'failed', failureReason: 'provider error' },
  theirs: { userId: 'someone-else', status: 'completed', videoUrl: 'https://x.example/v.mp4' },
};

vi.mock('../lib/firebase', () => ({
  db: {
    collection: () => ({
      doc: (id: string) => ({
        get: async () => ({ id, exists: id in RECORDS, data: () => RECORDS[id] }),
      }),
    }),
  },
  firebaseAvailable: true,
}));

import { createAuthCaller } from './helpers';

describe('generation.getStatus', () => {
  it('returns the permanent video url for a finished generation', async () => {
    expect(await createAuthCaller().generation.getStatus({ id: 'done' })).toEqual({
      id: 'done',
      status: 'completed',
      videoUrl: 'https://keep.example/v.mp4',
      error: undefined,
    });
  });

  it('returns the failure reason', async () => {
    expect(await createAuthCaller().generation.getStatus({ id: 'broken' })).toMatchObject({
      status: 'failed',
      error: 'provider error',
    });
  });

  it("gives the same NOT_FOUND for a missing id and someone else's", async () => {
    for (const id of ['nope', 'theirs']) {
      await expect(createAuthCaller().generation.getStatus({ id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    }
  });
});
