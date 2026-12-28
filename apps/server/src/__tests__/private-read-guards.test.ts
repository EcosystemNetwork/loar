/**
 * Reads of universe data. Each one is replayed as a stranger,
 * signed out and signed in, and then as the owner.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({ store: new Map<string, any>() }));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);
vi.unmock('../lib/universe-admin');

import { appRouter } from '../routers/index';
import { createAdminCaller, createAuthCaller, createPublicCaller } from './helpers';

const account = (byte: string) => {
  const address = '0x' + byte.repeat(20);
  return { uid: address, address };
};
const OWNER = account('11');
const STRANGER = account('22');
const PRIVATE = '0x' + 'a1'.repeat(20);
const PUBLIC = '0x' + 'a2'.repeat(20);

/** One record of each kind, all naming `universe`, with ids ending in `tag`. */
function seed(universe: string, tag: string) {
  const at = new Date('2026-12-20T00:00:00Z');
  const put = (path: string, data: object) => mem.store.set(path, { createdAt: at, ...data });
  put(`eventWikis/${universe}-e1`, { universeId: universe, eventId: 'e1', wikiData: {} });
  put(`characters/ch-${tag}`, { universe_id: universe, character_name: 'Ada' });
  put(`canonSubmissions/s-${tag}`, { universeId: universe, status: 'ACCEPTED' });
  put(`canonVotes/v-${tag}`, { submissionId: `s-${tag}` });
  put(`universeStyles/${universe}`, { stylePrompt: 'secret look', locked: true });
  put(`polls/p-${tag}`, { universeAddress: universe, title: 'Q', options: [], endsAt: at });
  put(`entities/en-${tag}`, { universeAddress: universe, creator: OWNER.address, name: 'Ada' });
  put(`mediaAttachments/m-${tag}`, {
    targetType: 'entity',
    targetId: `en-${tag}`,
    creator: OWNER.address,
    url: 'https://x/y.png',
  });
  put(`content/c-${tag}`, { universeId: universe, visibility: 'public', creatorUid: OWNER.uid });
  put(`comments/k-${tag}`, {
    targetId: `c-${tag}`,
    targetType: 'content',
    parentId: null,
    text: 'hi',
  });
  put(`sceneIndex/x-${tag}`, {
    contentId: `c-${tag}`,
    universeAddress: universe,
    caption: 'dragon',
  });
  put(`listings/l-${tag}`, { universeId: universe, status: 'ACTIVE', title: 'Pack' });
  put(`aiAgents/a-${tag}`, {
    universeId: universe,
    createdByUid: OWNER.uid,
    status: 'active',
  });
}

beforeEach(() => {
  mem.store.clear();
  mem.store.set(`cinematicUniverses/${PRIVATE}`, { creator: OWNER.address, isPrivate: true });
  mem.store.set(`cinematicUniverses/${PUBLIC}`, { creator: OWNER.address });
  seed(PRIVATE, 'private');
  seed(PUBLIC, 'public');
});

type Caller = ReturnType<typeof createPublicCaller>;
const READS: Record<string, (c: Caller, universe: string, tag: string) => Promise<unknown>> = {
  'wiki.getWiki': (c, u) => c.wiki.getWiki({ universeId: u, eventId: 'e1' }),
  'wiki.getUniverseWikis': async (c, u) => (await c.wiki.getUniverseWikis({ universeId: u })).items,
  'wiki.character': (c, _, t) => c.wiki.character({ id: `ch-${t}` }),
  'marketplace.getByUniverse': (c, u) => c.marketplace.getByUniverse({ universeId: u }),
  'marketplace.getCanon': (c, u) => c.marketplace.getCanon({ universeId: u }),
  'marketplace.getSubmission': (c, _, t) => c.marketplace.getSubmission({ id: `s-${t}` }),
  'marketplace.getVotes': (c, _, t) => c.marketplace.getVotes({ submissionId: `s-${t}` }),
  'universeStyle.get': (c, u) => c.universeStyle.get({ universeAddress: u }),
  'universeStyle.getStylePrompt': (c, u) => c.universeStyle.getStylePrompt({ universeAddress: u }),
  'polls.list': async (c, u) => (await c.polls.list({ universeAddress: u })).polls,
  'polls.get': (c, _, t) => c.polls.get({ pollId: `p-${t}` }),
  'polls.getResults': (c, _, t) => c.polls.getResults({ pollId: `p-${t}` }),
  'media.listByTarget': (c, _, t) =>
    c.media.listByTarget({ targetType: 'entity', targetId: `en-${t}` }),
  'comments.list': async (c, _, t) =>
    (await c.comments.list({ targetType: 'content', targetId: `c-${t}` })).comments,
  'vlm.search': (c, u) => c.vlm.search.query({ q: 'dragon', universeAddress: u }),
  'listings.get': (c, _, t) => c.listings.get({ listingId: `l-${t}` }),
  'listings.universeStorefront': async (c, u) =>
    (await c.listings.universeStorefront({ universeId: u })).listings,
  'aiAgents.get': (c, _, t) => c.aiAgents.get({ agentId: `a-${t}` }),
  'aiAgents.listByUniverse': (c, u) => c.aiAgents.listByUniverse({ universeId: u }),
};

/** True when the read returned a record; refusing and returning nothing both count as closed. */
const reveals = (read: Promise<unknown>) =>
  read.then(
    (r) => (Array.isArray(r) ? r.length > 0 : r != null),
    (e) => {
      if (e.code === 'NOT_FOUND') return false;
      throw e;
    }
  );

describe('private universe reads', () => {
  it.each(Object.entries(READS))('%s', async (_name, read) => {
    expect(await reveals(read(createPublicCaller(), PRIVATE, 'private'))).toBe(false);
    expect(await reveals(read(createAuthCaller(STRANGER), PRIVATE, 'private'))).toBe(false);
    expect(await reveals(read(createAuthCaller(OWNER), PRIVATE, 'private'))).toBe(true);
    expect(await reveals(read(createPublicCaller(), PUBLIC, 'public'))).toBe(true);
  });

  it('are left out of site-wide lists', async () => {
    const c = createPublicCaller();
    const ids = (rows: any[]) => rows.map((r) => r.id ?? r.contentId);
    expect(ids((await c.listings.browse({})).listings)).toEqual(['l-public']);
    expect(ids(await c.media.listByCreator({ creator: OWNER.address }))).toEqual(['m-public']);
    expect(ids(await c.vlm.search.query({ q: 'dragon' }))).toEqual(['c-public']);
  });
});

describe('private working records', () => {
  it('has no public feed of raw generations', () => {
    expect(Object.keys(appRouter._def.procedures)).not.toContain('generation.gallery');
  });

  it('keeps prompts, terms and history with the people they belong to', async () => {
    const own = { createdByUid: OWNER.uid, aiAgentId: 'a', userId: OWNER.uid };
    mem.store.set('aiAgentPipelines/pl', own);
    mem.store.set('cutdowns/cd', own);
    mem.store.set('agentContracts/ct', { agentUid: '0xagent', creatorUid: OWNER.uid });
    const stranger = createAuthCaller(STRANGER);
    expect(await stranger.aiPipelines.get({ pipelineId: 'pl' })).toBeNull();
    expect(await stranger.aiPipelines.listByAgent({ aiAgentId: 'a' })).toEqual([]);
    expect(await stranger.talentAgents.getContract({ contractId: 'ct' })).toBeNull();
    await expect(stranger.editJobs.listVersions({ contentId: 'c-public' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    await expect(stranger.cutdown.get({ cutdownId: 'cd' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    const owner = createAuthCaller(OWNER);
    expect(await owner.cutdown.get({ cutdownId: 'cd' })).toBeTruthy();
    expect(await owner.aiPipelines.get({ pipelineId: 'pl' })).not.toBeNull();
    expect(await owner.talentAgents.getContract({ contractId: 'ct' })).not.toBeNull();
  });

  it('shows moderation scores to the creator and admins only', async () => {
    mem.store.set('vlmRiskScores/c-public', { score: 1 });
    const input = { contentId: 'c-public' };
    expect(await createAuthCaller(STRANGER).vlm.moderation.riskScore(input)).toBeNull();
    expect(await createAuthCaller(OWNER).vlm.moderation.riskScore(input)).toEqual({ score: 1 });
    expect(await createAdminCaller().vlm.moderation.riskScore(input)).toEqual({ score: 1 });
    await expect(
      createAuthCaller(STRANGER).vlm.moderation.batchRiskScores({ contentIds: ['c-public'] })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
