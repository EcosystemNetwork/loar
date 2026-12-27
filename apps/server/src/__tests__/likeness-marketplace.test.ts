/**
 * Tests for the `likenessMarketplace` tRPC router.
 *
 * NO MOCKS: uses the REAL Firestore emulator + the REAL tRPC router. The
 * only signal we control is the env (`getOnChainEnv` returns null because
 * we don't set the address vars in test mode), which forces the Firestore-
 * only validation paths — exactly the gates we want to lock down.
 *
 * Every test case in this file fails BEFORE `verifyAndClaimTx` is called,
 * so no on-chain RPC happens and no real txHashes are needed.
 *
 * Prereq: firebase emulator running.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { TRPCError } from '@trpc/server';
// Side-effect import — routes `../lib/firebase` to the real emulator-backed
// client. Must come BEFORE any code that imports firebase so the hoisted
// `vi.mock` factory registers in time.
import './_real-firebase';

const SELLER = '0x1234567890abcdef1234567890abcdef12345678';
const TEST_CLIENT_IP = '127.0.0.1';

let entityId: string;

beforeEach(() => {
  entityId = `entity-mkt-${Math.random().toString(36).slice(2, 10)}`;
});

/**
 * Mount JUST `likenessMarketplaceRouter` (the full appRouter trips a
 * Vitest 4 + tRPC 11 hoisting bug on a procedure name in another router
 * that isn't related to this work).
 */
async function createTestCaller(overrides?: { uid?: string; address?: string }) {
  const { router } = await import('../lib/trpc');
  const { likenessMarketplaceRouter } =
    await import('../routers/likenessMarketplace/likenessMarketplace.routes');
  const appRouter = router({ likenessMarketplace: likenessMarketplaceRouter });
  return appRouter.createCaller({
    user: {
      uid: overrides?.uid ?? 'test-uid',
      address: overrides?.address ?? SELLER,
      email: 'test@example.com',
    },
    clientIp: TEST_CLIENT_IP,
  });
}

async function writeVoiceEntity(opts?: { creator?: string }): Promise<void> {
  const { db } = await import('../lib/firebase');
  await db
    .collection('entities')
    .doc(entityId)
    .set({
      id: entityId,
      name: 'My Voice',
      description: '',
      kind: 'voice',
      universeAddress: null,
      parentId: null,
      nodeIds: [],
      imageUrl: null,
      metadata: { elevenLabsVoiceId: `el_voice_mkt_${entityId}` },
      creator: (opts?.creator ?? SELLER).toLowerCase(),
      monetized: false,
      rightsDeclaration: null,
      unstoppableDomain: null,
      referenceBundle: null,
      visualDescriptor: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
}

async function writeConsent(overrides?: Record<string, unknown>): Promise<void> {
  const { db } = await import('../lib/firebase');
  const consentId = `consent-mkt-${Math.random().toString(36).slice(2, 10)}`;
  await db
    .collection('likenessConsents')
    .doc(entityId)
    .collection('revisions')
    .doc(consentId)
    .set({
      id: consentId,
      entityId,
      rightsHolderAddress: SELLER.toLowerCase(),
      rightsHolderUid: 'test-uid',
      modalities: ['full'],
      allowedUseCases: ['narrative_film', 'audiobook'],
      prohibitions: [],
      permitSale: true,
      permitLease: true,
      permitLicense: true,
      realPerson: true,
      verified: false,
      attestationText: 'placeholder',
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    });
  await db.collection('likenessConsents').doc(entityId).set({
    latestRevisionId: consentId,
    rightsHolderUid: 'test-uid',
    rightsHolderAddress: SELLER.toLowerCase(),
    updatedAt: new Date(),
  });
}

describe('submitConsent (real Zod + Firestore writes)', () => {
  it('rejects when no deal type is permitted', async () => {
    await writeVoiceEntity();
    const caller = await createTestCaller();
    const { LIKENESS_ATTESTATION_TEXT_V1 } = await import('../routers/entities/entities.types');
    await expect(
      caller.likenessMarketplace.submitConsent({
        entityId,
        modalities: ['full'],
        allowedUseCases: ['narrative_film'],
        prohibitions: [],
        permitSale: false,
        permitLease: false,
        permitLicense: false,
        realPerson: true,
        attestationText: LIKENESS_ATTESTATION_TEXT_V1,
      })
    ).rejects.toThrow(/at least one of sale.*lease.*license/i);
  });

  it('rejects when the attestation text drifts from the canonical v1 string', async () => {
    await writeVoiceEntity();
    const caller = await createTestCaller();
    await expect(
      caller.likenessMarketplace.submitConsent({
        entityId,
        modalities: ['full'],
        allowedUseCases: ['narrative_film'],
        prohibitions: [],
        permitSale: true,
        permitLease: true,
        permitLicense: true,
        realPerson: true,
        attestationText: 'I am the rights holder.', // wrong text → zod literal mismatch
      })
    ).rejects.toBeInstanceOf(TRPCError);
  });

  it('writes a consent revision + pointer doc + readable via getMyConsent', async () => {
    await writeVoiceEntity();
    const caller = await createTestCaller();
    const { LIKENESS_ATTESTATION_TEXT_V1 } = await import('../routers/entities/entities.types');
    const consent = await caller.likenessMarketplace.submitConsent({
      entityId,
      modalities: ['full'],
      allowedUseCases: ['narrative_film', 'documentary'],
      prohibitions: [],
      permitSale: false,
      permitLease: true,
      permitLicense: true,
      realPerson: true,
      attestationText: LIKENESS_ATTESTATION_TEXT_V1,
    });
    expect(consent.status).toBe('active');
    expect(consent.permitSale).toBe(false);
    expect(consent.permitLease).toBe(true);

    // Round-trip via getMyConsent (also a real Firestore read).
    const got = await caller.likenessMarketplace.getMyConsent({ entityId });
    expect(got).not.toBeNull();
    expect(got?.id).toBe(consent.id);
    expect(got?.allowedUseCases).toContain('documentary');
  });
});
