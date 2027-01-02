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
  const event = { universeId: universe, rootAssetId: `ev-${tag}`, prompt: 'secret' };
  put(`assetEvents/ev-${tag}`, { ...event, parentAssetId: null });
  put(`assetEvents/ev2-${tag}`, { ...event, parentAssetId: `ev-${tag}` });
  put(`shotTemplates/st-${tag}`, {
    universeId: universe,
    createdBy: '0xsomeone',
    name: 'Low angle',
    basePrompt: 'secret',
    updatedAt: at,
  });
  put(`episodes/ep-${tag}`, { universeId: universe, title: 'Pilot', isCanon: true });
  put(`watchSessions/w-${tag}`, { episodeId: `ep-${tag}`, userId: 'u', secondsWatched: 9 });
  put(`entityEditHistory/en-${tag}/edits/h1`, { oldValue: 'secret', timestamp: at });
  put(`analytics/${universe}`, { totalViews: 7 });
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
  'lineage.getEvent': (c, _, t) => c.lineage.getEvent({ assetId: `ev-${t}` }),
  'lineage.ancestors': (c, _, t) => c.lineage.ancestors({ assetId: `ev2-${t}` }),
  'lineage.descendants': (c, _, t) => c.lineage.descendants({ assetId: `ev-${t}` }),
  'lineage.tree': (c, _, t) => c.lineage.tree({ rootAssetId: `ev-${t}` }),
  'lineage.byUniverse': (c, u) => c.lineage.byUniverse({ universeId: u, range: 'all' }),
  'shotTemplates.get': (c, _, t) => c.shotTemplates.get({ shotTemplateId: `st-${t}` }),
  'virality.scoreEpisode': (c, _, t) => c.virality.scoreEpisode({ episodeId: `ep-${t}` }),
  'virality.scoreUniverse': (c, u) => c.virality.scoreUniverse({ universeId: u }),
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

describe('reads for signed-in users', () => {
  const SIGNED_IN: typeof READS = {
    'shotTemplates.list': (c, u) => c.shotTemplates.list({ universeId: u }),
    'collaboration.getEditHistory': (c, _, t) =>
      c.collaboration.getEditHistory({ entityId: `en-${t}` }),
    'collaboration.getSession': (c, _, t) => c.collaboration.getSession({ entityId: `en-${t}` }),
  };
  it.each(Object.entries(SIGNED_IN))('%s', async (_name, read) => {
    expect(await reveals(read(createAuthCaller(STRANGER), PRIVATE, 'private'))).toBe(false);
    expect(await reveals(read(createAuthCaller(OWNER), PRIVATE, 'private'))).toBe(true);
    expect(await reveals(read(createAuthCaller(STRANGER), PUBLIC, 'public'))).toBe(true);
  });
});

describe('reads that mix several records', () => {
  it('lineage checks both the universe id and the address', async () => {
    mem.store.set('assetEvents/ev-addr', { universeAddress: PRIVATE, createdAt: new Date() });
    const c = createPublicCaller();
    const both = { universeId: PUBLIC, universeAddress: PRIVATE, range: 'all' as const };
    expect(await c.lineage.byUniverse(both)).toEqual([]);
    expect(await c.lineage.getEvent({ assetId: 'ev-addr' })).toBeNull();
  });

  it('lineage hides private and moderated content, but not from its creator', async () => {
    const mine = { universeId: PUBLIC, creatorUid: OWNER.uid };
    mem.store.set('content/ev-public', { ...mine, visibility: 'private' });
    mem.store.set('content/ev2-public', { ...mine, contentStatus: 'removed' });
    const input = { universeId: PUBLIC, range: 'all' as const };
    expect(await createPublicCaller().lineage.byUniverse(input)).toEqual([]);
    expect(await createAuthCaller(OWNER).lineage.byUniverse(input)).toHaveLength(2);
  });

  it('the gallery family tree leaves out private relatives', async () => {
    const mine = { creatorUid: OWNER.uid, parentGenerationId: 'g0', createdAt: new Date() };
    mem.store.set('content/root', { generationId: 'g0', visibility: 'public' });
    mem.store.set('content/kid-open', { ...mine, visibility: 'public' });
    mem.store.set('content/kid-private', { ...mine, visibility: 'private' });
    const kids = async (c: Caller) =>
      (await c.gallery.lineage({ contentId: 'root' })).derivatives.map((d) => d.id).sort();
    expect(await kids(createPublicCaller())).toEqual(['kid-open']);
    expect(await kids(createAuthCaller(OWNER))).toEqual(['kid-open', 'kid-private']);
  });

  it('draft episodes are not scored for strangers', async () => {
    const draft = { universeId: PUBLIC, creatorId: OWNER.uid, title: 'Draft', isCanon: false };
    mem.store.set('episodes/ep-public', draft);
    const input = { episodeId: 'ep-public' };
    await expect(createAuthCaller(STRANGER).virality.scoreEpisode(input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await createAuthCaller(OWNER).virality.scoreEpisode(input)).title).toBe('Draft');
    expect(await createPublicCaller().virality.scoreUniverse({ universeId: PUBLIC })).toEqual([]);
  });

  it('view counts leave out private universes', async () => {
    const c = createPublicCaller();
    const trending = (await c.analytics.getTrending({})) as Array<{ id: string }>;
    expect(trending.map((r) => r.id)).toEqual([PUBLIC]);
    const batch = await c.analytics.getUniversesMetricsBatch({ universeIds: [PRIVATE, PUBLIC] });
    expect([batch[PRIVATE].totalViews, batch[PUBLIC].totalViews]).toEqual([0, 7]);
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
