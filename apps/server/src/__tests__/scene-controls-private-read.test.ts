/**
 * Scene-control reads must not expose a private universe's node settings to
 * callers who cannot read that universe. The batch read missed the gate that
 * the single-node read already had.
 */
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { assertReadable, collection, get } = vi.hoisted(() => {
  const get = vi.fn();
  const query = { where: vi.fn(() => query), doc: vi.fn(() => ({ get })), get };
  return { assertReadable: vi.fn(), collection: vi.fn(() => query), get };
});

vi.mock('../lib/firebase', () => ({ db: { collection }, firebaseAvailable: true }));
vi.mock('../lib/universe-access', () => ({ assertUniverseReadable: assertReadable }));

import { sceneControlsRouter } from '../routers/sceneControls/sceneControls.routes';

const VIEWER = { uid: '0xaaaa', address: '0xaaaa' };
const caller = (user: typeof VIEWER | null) =>
  sceneControlsRouter.createCaller({ user, clientIp: '127.0.0.1' } as never);

describe('scene-control reads on private universes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue({
      exists: true,
      data: () => ({ nodeId: '1', cameraPreset: 'dolly_in_slow' }),
      docs: [{ data: () => ({ nodeId: '1', cameraPreset: 'dolly_in_slow' }) }],
    });
  });

  it.each([null, VIEWER])('refuses both reads before touching Firestore (viewer %o)', async (u) => {
    assertReadable.mockRejectedValue(
      new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' })
    );
    await expect(
      caller(u).getUniverseNodeControls({ universeId: 'private-uni' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      caller(u).getNodeControls({ universeId: 'private-uni', nodeId: '1' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(assertReadable).toHaveBeenCalledWith('private-uni', u);
    expect(collection).not.toHaveBeenCalled();
  });

  it('returns controls keyed by node when the viewer can read the universe', async () => {
    assertReadable.mockResolvedValue(undefined);
    await expect(caller(VIEWER).getUniverseNodeControls({ universeId: 'uni' })).resolves.toEqual({
      '1': { nodeId: '1', cameraPreset: 'dolly_in_slow' },
    });
  });
});
