/**
 * Router integration tests — verifies all top-level routers are mounted,
 * auth enforcement works correctly, and basic procedure contracts hold.
 */
import { describe, it, expect } from 'vitest';
import { TRPCError } from '@trpc/server';
import { createPublicCaller, createAuthCaller } from './helpers';

// ---------------------------------------------------------------------------
// Top-level procedures
// ---------------------------------------------------------------------------
describe('Top-level procedures', () => {
  it('healthCheck returns OK', async () => {
    const caller = createPublicCaller();
    const result = await caller.healthCheck();
    expect(result).toBe('OK');
  });

  it('privateData rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.privateData()).rejects.toThrow(TRPCError);
  });

  it('privateData returns user info for authenticated callers', async () => {
    const caller = createAuthCaller();
    const result = await caller.privateData();
    expect(result.user).toHaveProperty('uid', 'test-uid');
    expect(result.user).toHaveProperty('address');
  });
});

// ---------------------------------------------------------------------------
// universes
// ---------------------------------------------------------------------------
describe('universes router', () => {
  it('getAll is public and returns a result', async () => {
    const caller = createPublicCaller();
    const result = await caller.universes.getAll();
    expect(result).toBeDefined();
  });

  it('get rejects empty id', async () => {
    const caller = createPublicCaller();
    await expect(caller.universes.get({ id: '' })).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// profiles
// ---------------------------------------------------------------------------
describe('profiles router', () => {
  it('me rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.profiles.me()).rejects.toThrow(TRPCError);
  });

  it('checkUsername is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.profiles.checkUsername({ username: 'testuser' });
    expect(result).toHaveProperty('available');
  });

  it('discover is public and returns results', async () => {
    const caller = createPublicCaller();
    const result = await caller.profiles.discover({ limit: 5 });
    expect(result).toHaveProperty('profiles');
  });

  it('upsert rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.profiles.upsert({
        displayName: 'Test',
        username: 'testuser',
        visibility: 'private',
      })
    ).rejects.toThrow(TRPCError);
  });
});

// ---------------------------------------------------------------------------
// content
// ---------------------------------------------------------------------------
describe('content router', () => {
  it('feed is public', async () => {
    const caller = createPublicCaller();
    const result = await caller.content.feed({ limit: 5 });
    expect(result).toHaveProperty('items');
  });

  it('create rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.content.create({
        title: 'Test',
        mediaUrl: 'https://example.com/video.mp4',
        mediaType: 'video',
        classification: 'fan',
        ipDeclaration: { isOriginal: true, license: 'all-rights-reserved' },
      })
    ).rejects.toThrow(TRPCError);
  });

  it('myContent rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.content.myContent({})).rejects.toThrow(TRPCError);
  });
});

// ---------------------------------------------------------------------------
// image + generation (replaced deprecated fal router)
// ---------------------------------------------------------------------------
describe('image router', () => {
  it('generateImage rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.image.generateImage({ prompt: 'test' })).rejects.toThrow(TRPCError);
  });
});

describe('generation router', () => {
  it('getStatus rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.generation.getStatus({ id: 'test-id' })).rejects.toThrow(TRPCError);
  });
});

// ---------------------------------------------------------------------------
// storage
// ---------------------------------------------------------------------------
describe('storage router', () => {
  it('upload rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.storage.upload({ url: 'https://example.com/file.mp4' })).rejects.toThrow(
      TRPCError
    );
  });

  it('resolve rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.storage.resolve({ contentHash: 'abc123' })).rejects.toThrow(TRPCError);
  });

  it('uploadStatus rejects unauthenticated callers', async () => {
    // protectedProcedure + IDOR guard: jobIds leak via logs/Sentry, so the
    // status endpoint must verify caller owns the job.
    const caller = createPublicCaller();
    await expect(caller.storage.uploadStatus({ jobId: 'test-job' })).rejects.toThrow(TRPCError);
  });
});

// ---------------------------------------------------------------------------
// nft
// ---------------------------------------------------------------------------
// firebaseStorage (legacy minio → renamed)
// ---------------------------------------------------------------------------
describe('firebaseStorage router', () => {
  it('getPublicUrl rejects a key the caller does not own', async () => {
    const caller = createAuthCaller();
    await expect(caller.firebaseStorage.getPublicUrl({ key: 'videos/test.mp4' })).rejects.toThrow(
      TRPCError
    );
  });

  it('uploadFromUrl rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(
      caller.firebaseStorage.uploadFromUrl({ url: 'https://example.com/file.mp4' })
    ).rejects.toThrow(TRPCError);
  });
});

// ---------------------------------------------------------------------------
// synapse
// ---------------------------------------------------------------------------
// points (gamification leaderboard — read-only)
// ---------------------------------------------------------------------------
describe('points router', () => {
  it('config is public and exposes the award amounts', async () => {
    const caller = createPublicCaller();
    const result = await caller.points.config();
    expect(result).toEqual({ perUniverse: 10, perGeneration: 10 });
  });

  it('leaderboard is public and returns a leaderboard array', async () => {
    const caller = createPublicCaller();
    const result = await caller.points.leaderboard();
    expect(result).toHaveProperty('leaderboard');
    expect(Array.isArray(result.leaderboard)).toBe(true);
  });

  it('leaderboard rejects a limit below 1', async () => {
    const caller = createPublicCaller();
    await expect(caller.points.leaderboard({ limit: 0 })).rejects.toThrow();
  });

  it('leaderboard rejects a limit above 100', async () => {
    const caller = createPublicCaller();
    await expect(caller.points.leaderboard({ limit: 101 })).rejects.toThrow();
  });

  it('me rejects unauthenticated callers', async () => {
    const caller = createPublicCaller();
    await expect(caller.points.me()).rejects.toThrow(TRPCError);
  });

  it('me returns a zeroed standing for an authenticated caller with no points', async () => {
    const caller = createAuthCaller();
    const result = await caller.points.me();
    expect(result).toEqual({
      userId: 'test-uid',
      points: 0,
      universeCount: 0,
      generationCount: 0,
      rank: null,
    });
  });
});
