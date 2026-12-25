import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  universe: {} as Record<string, unknown>,
  episodes: [] as Array<Record<string, unknown>>,
  admin: {} as Record<string, unknown>,
}));
const OWNER = '0xAA';
const ME = '0xbb';
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    universes: { get: { query: async () => ({ data: state.universe }) } },
    episodes: { list: { query: async () => state.episodes } },
  },
}));
vi.mock('@/hooks/useIsUniverseAdmin', () => ({ useIsUniverseAdmin: () => state.admin }));
vi.mock('@/hooks/useWalletAccount', () => ({ useWalletAccount: () => ({ address: ME }) }));
vi.mock('@/hooks/useCircleWrite', () => ({
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));

import { UniversePublishPanel } from '../UniversePublishPanel';

const show = async (
  universeType: 'fun' | 'monetized',
  episode: Record<string, unknown>,
  admin: Record<string, unknown> = {},
  universe: Record<string, unknown> = {}
) => {
  state.universe = { universeType, creator: OWNER, ...universe };
  state.episodes = [{ id: 'e', title: 'Pilot', clips: [], ...episode }];
  state.admin = {
    isAdmin: false,
    isSafe: false,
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

  it('tells a team member only the owner can publish on-chain canon', async () => {
    await show('monetized', { isCanon: false });
    expect(button('Publish')).toBeNull();
    expect(screen.getByText(/Only the universe owner can publish here/)).toBeTruthy();
  });

  it.each([
    ['the owner of a monetized universe', 'monetized', { isAdmin: true, adminAddress: '0xBB' }],
    ['a signer of a multi-sig universe', 'monetized', { isAdmin: true, isSafe: true }],
    ['anyone when the admin lookup failed', 'monetized', { isError: true }],
    ['a team member of a fun universe', 'fun', {}],
  ] as const)('lets %s publish', async (_who, type, admin) => {
    await show(type, { isCanon: false }, admin);
    expect(button('Publish')).toBeTruthy();
  });

  it('blocks a LOAR admin who is not the on-chain owner', async () => {
    await show('monetized', { isCanon: false }, { isAdmin: true });
    expect(button('Publish')).toBeNull();
  });

  it('only offers a public launch to the owner', async () => {
    await show('fun', { isCanon: false }, {}, { isPrivate: true });
    expect(button('Launch Publicly')).toBeNull();
    cleanup();
    await show('fun', { isCanon: false }, { isAdmin: true }, { isPrivate: true });
    expect(button('Launch Publicly')).toBeTruthy();
  });

  it("offers approval only for an outside author's unapproved auto-canon", async () => {
    const auto = { isCanon: true, autoCanon: true, creatorId: '0xcc' };
    await show('fun', auto);
    expect(button('Approve')).toBeTruthy();
    cleanup();
    await show('fun', { ...auto, canonizedBy: OWNER });
    expect(button('Approve')).toBeNull();
    cleanup();
    await show('fun', { ...auto, creatorId: '0xaa' });
    expect(button('Approve')).toBeNull();
  });
});
