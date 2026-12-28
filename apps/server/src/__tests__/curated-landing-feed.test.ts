/**
 * The landing page shows curated content only. `episodes.feed({ curatedOnly })`
 * must drop episodes from universes that aren't featured, and episodes a
 * stranger published into a featured universe (the Dec 2026 canon-injection PoC).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({ store: new Map<string, any>() }));
vi.mock('../lib/firebase', async () => {
  const mod: any = (await import('./_memory-firestore')).memoryFirebase(mem.store);
  mod.db.getAll ??= (...refs: any[]) => Promise.all(refs.map((r) => r.get()));
  return mod;
});
// setup.ts stubs this module; the ownership rule is what is under test here.
vi.unmock('../lib/universe-admin');

import { createPublicCaller } from './helpers';
import { getPublicFeatured } from '../services/platformConfig';

const OWNER = '0x' + 'aa'.repeat(20);
const STRANGER = '0x' + 'cc'.repeat(20);
const SOLANA = 'H9E6T6KyaL4xZMhttKAprcayQGonswqUnvXmtcb8a9kL';

const universe = (id: string, over = {}) =>
  mem.store.set(`cinematicUniverses/${id}`, { name: id, creator: OWNER, ...over });
const episode = (id: string, universeId: string, over = {}) =>
  mem.store.set(`episodes/${id}`, {
    id,
    universeId,
    title: id,
    isCanon: true,
    creatorId: OWNER,
    createdAt: '2026-12-01T00:00:00.000Z',
    clips: [],
    ...over,
  });
const feature = (...ids: string[]) =>
  vi.mocked(getPublicFeatured).mockResolvedValue({ featuredUniverseIds: ids } as any);
const curated = async () =>
  (await createPublicCaller().episodes.feed({ curatedOnly: true })).map((e: any) => e.id);

describe('episodes.feed curatedOnly', () => {
  beforeEach(() => {
    mem.store.clear();
    universe('fun_a');
    universe('fun_b');
    universe(SOLANA);
  });

  it('is empty when nothing is featured', async () => {
    feature();
    episode('own', 'fun_a');
    expect(await curated()).toEqual([]);
  });

  it('shows only featured universes, newest first', async () => {
    feature('fun_a', SOLANA);
    episode('old', 'fun_a');
    episode('new', SOLANA, { createdAt: '2026-12-02T00:00:00.000Z' });
    episode('other', 'fun_b');
    episode('draft', 'fun_a', { isCanon: false });
    expect(await curated()).toEqual(['new', 'old']);
  });

  it("drops a stranger's canon episode in a featured universe", async () => {
    feature('fun_a');
    episode('own', 'fun_a');
    episode('backfilled', 'fun_a', { creatorId: undefined });
    episode('injected', 'fun_a', { creatorId: STRANGER });
    expect((await curated()).sort()).toEqual(['backfilled', 'own']);
  });

  it("shows a stranger's auto-canon episode only once the owner approves it", async () => {
    feature('fun_a');
    episode('auto', 'fun_a', { creatorId: STRANGER, autoCanon: true });
    expect(await curated()).toEqual([]);
    episode('auto', 'fun_a', { creatorId: STRANGER, autoCanon: true, canonizedBy: OWNER });
    expect(await curated()).toEqual(['auto']);
  });

  it('never shows a private universe, even if featured', async () => {
    feature('fun_p');
    universe('fun_p', { isPrivate: true });
    episode('secret', 'fun_p');
    expect(await curated()).toEqual([]);
  });
});
