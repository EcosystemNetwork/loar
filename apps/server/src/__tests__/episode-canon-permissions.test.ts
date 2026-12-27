/**
 * Canon belongs to the universe owner. Regression for the Dec 2026 PoC where a
 * stranger created an episode in someone else's fun universe and published it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({ store: new Map<string, any>() }));
vi.mock('../lib/firebase', async () => {
  const mod: any = (await import('./_memory-firestore')).memoryFirebase(mem.store);
  mod.db.batch ??= () => {
    const ops: Array<() => Promise<void>> = [];
    return {
      update: (ref: any, d: any) => ops.push(() => ref.update(d)),
      set: (ref: any, d: any) => ops.push(() => ref.set(d)),
      commit: async () => {
        for (const op of ops) await op();
      },
    };
  };
  return mod;
});
vi.unmock('../lib/safe-admin');
vi.mock('../services/canon-check', () => ({
  runEpisodeCanonCheck: vi.fn().mockResolvedValue(null),
  shouldBlockCanonPublish: () => false,
}));
vi.mock('../routers/physics/physics.handlers', async (orig) => ({
  ...(await orig<object>()),
  validateAgainstLaws: vi.fn().mockResolvedValue({ violations: [] }),
}));

import { createAuthCaller } from './helpers';

const wallet = (c: string) => '0x' + c.repeat(40);
const OWNER = wallet('a');
const MEMBER = wallet('b');
const STRANGER = wallet('c');
const U = 'fun_victim';

const as = (uid: string, over = {}) => createAuthCaller({ uid, address: uid, ...over });
const team = (role: string, status = 'active') =>
  mem.store.set(`universeTeamMembers/${U}-${MEMBER}`, { role, status });
const clip = {
  nodeId: 'n',
  label: 'n',
  videoUrl: 'https://x.test/a.mp4',
  trimStart: 0,
  trimEnd: 0,
};
const draftBy = async (uid: string) =>
  (await as(uid).episodes.create({ universeId: U, title: 'Ep', clips: [clip] })).id;
const isCanon = (id: string) => mem.store.get(`episodes/${id}`).isCanon;

describe('who can publish canon', () => {
  beforeEach(() => {
    mem.store.clear();
    mem.store.set(`cinematicUniverses/${U}`, { creator: OWNER, universeType: 'fun' });
  });

  it("refuses a stranger's own episode in someone else's universe", async () => {
    const id = await draftBy(STRANGER);
    await expect(as(STRANGER).episodes.publishAsCanon({ episodeId: id })).rejects.toThrow(
      /Only the universe owner/
    );
    expect(isCanon(id)).toBe(false);
  });

  it("lets the owner publish, including someone else's draft", async () => {
    const id = await draftBy(STRANGER);
    await as(OWNER).episodes.publishAsCanon({ episodeId: id });
    expect(mem.store.get(`episodes/${id}`)).toMatchObject({ isCanon: true, canonizedBy: OWNER });
  });

  it.each(['admin', 'moderator'])('lets a team %s publish', async (role) => {
    team(role);
    const id = await draftBy(MEMBER);
    await as(MEMBER).episodes.publishAsCanon({ episodeId: id });
    expect(isCanon(id)).toBe(true);
  });

  it.each([
    ['contributor', 'active'],
    ['admin', 'removed'],
  ])('refuses a %s whose membership is %s', async (role, status) => {
    team(role, status);
    const id = await draftBy(MEMBER);
    await expect(as(MEMBER).episodes.publishAsCanon({ episodeId: id })).rejects.toThrow();
    expect(isCanon(id)).toBe(false);
  });

  it("needs universes.manage on an agent's API key", async () => {
    const id = await draftBy(OWNER);
    const agent = (perms: string[]) => as(OWNER, { apiKeyId: 'k', apiKeyPermissions: perms });
    await expect(
      agent(['entities.update']).episodes.publishAsCanon({ episodeId: id })
    ).rejects.toThrow(/universes\.manage/);
    await agent(['universes.manage']).episodes.publishAsCanon({ episodeId: id });
    expect(isCanon(id)).toBe(true);
  });

  it('recognises a Solana owner, whose uid is lowercased but wallet is not', async () => {
    const SOL_U = 'H9E6T6KyaL4xZMhttKAprcayQGonswqUnvXmtcb8a9kL';
    const SOL_OWNER = '3a7KJKXcKXq1vZ9f5Yb8Wn2mTsLrPd4Eg6HuJkQxRaVt';
    mem.store.set(`cinematicUniverses/${SOL_U}`, { creator: SOL_OWNER, universeType: 'fun' });
    const owner = as(SOL_OWNER.toLowerCase(), { address: SOL_OWNER });
    const { id } = await owner.episodes.create({ universeId: SOL_U, title: 'Ep', clips: [clip] });
    await owner.episodes.publishAsCanon({ episodeId: id });
    expect(isCanon(id)).toBe(true);
  });

  it('lets the owner, but not the author, approve a backfilled canon episode once', async () => {
    const at = '2026-08-01T00:00:00.000Z';
    mem.store.set('episodes/auto', {
      universeId: U,
      creatorId: STRANGER,
      isCanon: true,
      canonizedAt: at,
      autoCanon: true,
    });
    const approve = (uid: string) => as(uid).episodes.publishAsCanon({ episodeId: 'auto' });
    await expect(approve(STRANGER)).rejects.toThrow(/Only the universe owner/);
    await approve(OWNER);
    expect(mem.store.get('episodes/auto')).toMatchObject({ canonizedBy: OWNER, canonizedAt: at });
    await expect(approve(OWNER)).rejects.toThrow(/already canon/);
  });

  it('stops an outside author swapping clips after the owner approved them', async () => {
    const id = await draftBy(STRANGER);
    await as(STRANGER).episodes.update({ episodeId: id, title: 'Still a draft' });
    await as(OWNER).episodes.publishAsCanon({ episodeId: id });
    await expect(as(STRANGER).episodes.update({ episodeId: id, title: 'Swapped' })).rejects.toThrow(
      /Only the universe owner/
    );
    expect(mem.store.get(`episodes/${id}`).title).toBe('Still a draft');
  });
});

describe('publishing a dub onto an episode', () => {
  const dubBy = (uid: string, episodeId: string) =>
    mem.store.set('multilingualDubs/dub1', {
      userId: uid,
      episodeId,
      status: 'complete',
      targetLang: 'es',
      outputVideoUrl: 'https://x.test/es.mp4',
    });
  const tracks = (id: string) => mem.store.get(`episodes/${id}`).languageTracks;

  beforeEach(() => {
    mem.store.clear();
    mem.store.set(`cinematicUniverses/${U}`, { creator: OWNER, universeType: 'fun' });
  });

  it("refuses a dub on someone else's episode", async () => {
    const id = await draftBy(OWNER);
    dubBy(STRANGER, id);
    await expect(as(STRANGER).multilingualDub.publish({ id: 'dub1' })).rejects.toThrow(
      /Not the episode creator/
    );
    expect(tracks(id)).toBeUndefined();
    expect(mem.store.get('multilingualDubs/dub1').publishedToEpisode).toBeUndefined();
  });

  it('lets the creator publish onto their own draft', async () => {
    const id = await draftBy(STRANGER);
    dubBy(STRANGER, id);
    await as(STRANGER).multilingualDub.publish({ id: 'dub1' });
    expect(tracks(id)).toMatchObject([{ lang: 'es', videoUrl: 'https://x.test/es.mp4' }]);
  });

  it('needs canon rights once the episode is canon', async () => {
    const id = await draftBy(STRANGER);
    await as(OWNER).episodes.publishAsCanon({ episodeId: id });
    dubBy(STRANGER, id);
    await expect(as(STRANGER).multilingualDub.publish({ id: 'dub1' })).rejects.toThrow(
      /Only the universe owner/
    );
    expect(tracks(id)).toBeUndefined();
  });
});
