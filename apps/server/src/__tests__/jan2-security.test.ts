/**
 * Regression coverage for the Jan 2 access-control reports: canon-lock,
 * shot templates, public-in-private creator listings, and owner webhooks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({ store: new Map<string, any>() }));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);
vi.unmock('../lib/universe-admin');
vi.stubEnv('WEBHOOK_SIGNING_SECRET', 'test-platform-secret');

const OWNER = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HASH = 'ab'.repeat(32);

beforeEach(() => mem.store.clear());

describe('canon submit ownership', () => {
  it("refuses to submit another creator's content hash", async () => {
    mem.store.set('cinematicUniverses/fun_attack', { creator: OTHER, isPrivate: false });
    mem.store.set('content/victim', {
      creatorUid: OWNER,
      universeId: 'fun_victim',
      contentHash: HASH,
    });
    const { createAuthCaller } = await import('./helpers');
    const attacker = createAuthCaller({ uid: OTHER, address: OTHER });
    await expect(
      attacker.marketplace.submit({
        universeId: 'fun_attack',
        submissionType: 'CHARACTER',
        title: 'Stolen canon',
        description: 'Trying to lock someone else content as canon',
        contentHash: HASH,
        metadataURI: 'ipfs://meta',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('shot templates', () => {
  it('hides a private template and refuses to list a private universe', async () => {
    mem.store.set('cinematicUniverses/fun_private', { creator: OWNER, isPrivate: true });
    mem.store.set('shotTemplates/tpl-1', {
      createdBy: OWNER,
      universeId: 'fun_private',
      name: 'secret',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { createPublicCaller, createAuthCaller } = await import('./helpers');
    await expect(
      createPublicCaller().shotTemplates.get({ shotTemplateId: 'tpl-1' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      createAuthCaller({ uid: OTHER, address: OTHER }).shotTemplates.list({
        universeId: 'fun_private',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it("refuses to inject a template into someone else's universe", async () => {
    mem.store.set('cinematicUniverses/fun_private', { creator: OWNER, isPrivate: true });
    const { createAuthCaller } = await import('./helpers');
    await expect(
      createAuthCaller({ uid: OTHER, address: OTHER }).shotTemplates.create({
        universeId: 'fun_private',
        name: 'injected',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('content.getByCreator universe privacy', () => {
  it('does not list public content that lives in a private universe', async () => {
    mem.store.set('cinematicUniverses/fun_private', { creator: OWNER, isPrivate: true });
    mem.store.set('content/canary', {
      creatorUid: OWNER,
      universeId: 'fun_private',
      visibility: 'public',
      contentStatus: 'active',
      title: 'PoC Public-in-Private Canary',
      description: 'secret',
      mediaUrl: 'https://cdn.example/canary.mp4',
      createdAt: { toDate: () => new Date() },
    });
    const { createPublicCaller } = await import('./helpers');
    const result = await createPublicCaller().content.getByCreator({ creatorUid: OWNER });
    expect(result.items.map((item: { id: string }) => item.id)).not.toContain('canary');
  });
});

describe('owner webhook access', () => {
  it('does not route owner events after the subscriber loses the universe', async () => {
    const { isUniverseAdmin } = await import('../lib/universe-admin');
    mem.store.set('cinematicUniverses/fun_u', { creator: OTHER, isPrivate: false });
    await expect(isUniverseAdmin('fun_u', OWNER)).resolves.toBe(false);
  });

  it('refuses an ex-owner reactivating or rotating an owner webhook', async () => {
    mem.store.set('cinematicUniverses/fun_u', { creator: OTHER, isPrivate: false });
    mem.store.set('universeApiWebhooks/whk_ex', {
      universeId: 'fun_u',
      subscriber: OWNER,
      audience: 'owner',
      url: 'https://ex.example/hook',
      events: ['submission.created'],
      nonce: 'n',
      active: false,
    });
    const { updateWebhook } = await import('../services/universe-api/webhooks');
    await expect(
      updateWebhook('fun_u', { uid: OWNER, address: OWNER }, 'whk_ex', { active: true }, false)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      updateWebhook(
        'fun_u',
        { uid: OWNER, address: OWNER },
        'whk_ex',
        { rotateSecret: true },
        false
      )
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
