import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ isAdmin: false, isMember: vi.fn() }));
vi.mock('@/utils/trpc', () => ({
  trpcClient: { universeTeam: { isMember: { query: state.isMember } } },
}));
vi.mock('@/hooks/useWalletAccount', () => ({ useWalletAccount: () => ({ address: '0xbb' }) }));
vi.mock('@/hooks/useIsUniverseAdmin', () => ({
  useIsUniverseAdmin: () => ({ isAdmin: state.isAdmin, isLoading: false }),
}));

import { useCanPublishCanon } from '../useCanPublishCanon';

const run = (isAdmin: boolean, membership: { role: string } | null) => {
  state.isAdmin = isAdmin;
  state.isMember.mockReset().mockResolvedValue({ isMember: !!membership, membership });
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...renderHook(() => useCanPublishCanon('u'), { wrapper }) };
};

describe('useCanPublishCanon', () => {
  it('is true for the universe admin without a team lookup', () => {
    expect(run(true, null).result.current).toBe(true);
    expect(state.isMember).not.toHaveBeenCalled();
  });

  it.each(['admin', 'moderator'])('is true for a team %s', async (role) => {
    const { result } = run(false, { role });
    await waitFor(() => expect(result.current).toBe(true));
  });

  it.each([[{ role: 'contributor' }], [null]])('is false for %o', async (membership) => {
    const { result, client } = run(false, membership);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(state.isMember).toHaveBeenCalled();
    expect(result.current).toBe(false);
  });
});
