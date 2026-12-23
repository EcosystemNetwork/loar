/**
 * content.create must not attach caller-supplied lineage or universe ids
 * without verifying ownership / write access.
 */
import { describe, expect, it } from 'vitest';
import { appRouter } from '../routers/index';

const TEST_CLIENT_IP = '127.0.0.1';
const CALLER = {
  uid: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  email: 'creator@example.com',
};

const BASE_INPUT = {
  title: 'Test piece',
  mediaUrl: 'https://example.com/video.mp4',
  mediaType: 'video' as const,
  classification: 'fan' as const,
  ipDeclaration: { isOriginal: true, license: 'all-rights-reserved' as const },
};

function caller() {
  return appRouter.createCaller({
    user: CALLER,
    clientIp: TEST_CLIENT_IP,
  });
}

describe('content.create lineage authorization', () => {
  it('rejects a universeId the caller cannot write to', async () => {
    await expect(
      caller().content.create({ ...BASE_INPUT, universeId: 'foreign-universe' })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('rejects a sourceGenerationId that does not resolve to an owned parent', async () => {
    await expect(
      caller().content.create({ ...BASE_INPUT, sourceGenerationId: 'missing-parent' })
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('looks up 3D and voice generation records as lineage parents', async () => {
    const { LINEAGE_PARENT_COLLECTIONS } = await import('../routers/content/content.routes');
    expect(LINEAGE_PARENT_COLLECTIONS).toEqual(
      expect.arrayContaining(['threeDGenerations', 'voiceGenerations'])
    );
  });
});
