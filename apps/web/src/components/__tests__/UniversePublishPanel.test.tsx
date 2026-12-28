import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  universe: {} as Record<string, unknown>,
  episodes: [] as Array<Record<string, unknown>>,
  admin: {} as Record<string, unknown>,
}));
const OWNER = '0xAA';
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    universes: { get: { query: async () => ({ data: state.universe }) } },
    episodes: { list: { query: async () => state.episodes } },
  },
}));
vi.mock('@/hooks/useIsUniverseAdmin', () => ({ useIsUniverseAdmin: () => state.admin }));

import { UniversePublishPanel } from '../UniversePublishPanel';

const show = async (
  episode: Record<string, unknown>,
  admin: Record<string, unknown> = {},
  universe: Record<string, unknown> = {}
) => {
  state.universe = { creator: OWNER, ...universe };
  state.episodes = [{ id: 'e', title: 'Pilot', clips: [], ...episode }];
  state.admin = {
    isAdmin: false,
    adminAddress: OWNER,
    isLoading: false,
    isError: false,
    ...admin,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UniversePublishPanel universeId="u" onClose={() => {}} />
    </QueryClientProvider>
  );
  await screen.findByText('Pilot');
};
const button = (name: string) => screen.queryByRole('button', { name });

describe('UniversePublishPanel', () => {
  afterEach(cleanup);

  it('lets the team publish a draft', async () => {
    await show({ isCanon: false });
    expect(button('Publish')).toBeTruthy();
  });

  it('only offers a public launch to the owner', async () => {
    await show({ isCanon: false }, {}, { isPrivate: true });
    expect(button('Launch Publicly')).toBeNull();
    cleanup();
    await show({ isCanon: false }, { isAdmin: true }, { isPrivate: true });
    expect(button('Launch Publicly')).toBeTruthy();
  });

  it("offers approval only for an outside author's unapproved auto-canon", async () => {
    const auto = { isCanon: true, autoCanon: true, creatorId: '0xcc' };
    await show(auto);
    expect(button('Approve')).toBeTruthy();
    cleanup();
    await show({ ...auto, canonizedBy: OWNER });
    expect(button('Approve')).toBeNull();
    cleanup();
    await show({ ...auto, creatorId: '0xaa' });
    expect(button('Approve')).toBeNull();
  });
});
