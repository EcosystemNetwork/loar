/**
 * sceneAudio reads and writes must not leak or mutate another universe's
 * voice profiles, history, or sound nodes.
 */
import { describe, expect, it } from 'vitest';
import { appRouter } from '../routers/index';

const TEST_CLIENT_IP = '127.0.0.1';
const CALLER = {
  uid: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  email: 'caller@example.com',
};

function caller() {
  return appRouter.createCaller({
    user: CALLER,
    clientIp: TEST_CLIENT_IP,
  });
}

describe('sceneAudio authorization', () => {
  it('rejects getVoiceProfiles when the caller cannot read the universe', async () => {
    await expect(
      caller().sceneAudio.getVoiceProfiles({ universeId: 'private-uni' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects getHistory when the caller cannot read the universe', async () => {
    await expect(
      caller().sceneAudio.getHistory({ universeId: 'private-uni' })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('rejects listSoundNodes when the caller cannot read the universe', async () => {
    await expect(
      caller().sceneAudio.listSoundNodes({ universeId: 'private-uni' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects bulkUpdateVolume for a node the caller does not own', async () => {
    await expect(
      caller().sceneAudio.bulkUpdateVolume({
        updates: [{ nodeId: 'foreign-node', volume: 0.2 }],
      })
    ).rejects.toThrow(/not found|authorized/i);
  });

  it('rejects createSoundNode when the caller is not a universe collaborator', async () => {
    await expect(
      caller().sceneAudio.createSoundNode({
        universeId: 'private-uni',
        kind: 'sfx',
        prompt: 'door slam in a stone hall',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
