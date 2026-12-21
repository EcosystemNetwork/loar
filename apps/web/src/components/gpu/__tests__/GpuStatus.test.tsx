import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GpuStatus } from '../GpuStatus';

const list = vi.hoisted(() => vi.fn());
vi.mock('@/utils/trpc', () => ({ trpcClient: { gpu: { list: { query: list } } } }));
vi.mock('@/lib/wallet-auth', () => ({
  useWalletAuth: () => ({ address: '0x1', isAuthenticated: true }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

const gpu = (over = {}) => ({
  id: 'a',
  name: 'Studio PC',
  gpuName: 'RTX 3080 Ti',
  online: false,
  lastSeenAt: null,
  ...over,
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <GpuStatus />
    </QueryClientProvider>
  );
  return client;
}

afterEach(() => {
  cleanup();
  list.mockReset();
});

describe('GpuStatus', () => {
  it('shows nothing when no GPU is connected', async () => {
    list.mockResolvedValue([]);
    const client = show();
    await waitFor(() => expect(client.getQueryData(['gpu', 'list'])).toEqual([]));
    expect(screen.queryByText('My GPU')).toBeNull();
  });

  it('tells running, stopped and never-started machines apart', async () => {
    const seen = '2026-12-20T10:00:00.000Z';
    list.mockResolvedValue([
      gpu({ id: 'a', online: true, lastSeenAt: seen }),
      gpu({ id: 'b', lastSeenAt: seen }),
      gpu({ id: 'c' }),
    ]);
    show();
    expect(await screen.findByText('Running')).toBeTruthy();
    expect(screen.getByText(/^Not running · last seen /)).toBeTruthy();
    expect(screen.getByText('Not started yet')).toBeTruthy();
  });

  it('stops saying Running when the status can no longer be refreshed', async () => {
    list.mockResolvedValueOnce([gpu({ online: true })]);
    const client = show();
    await screen.findByText('Running');
    list.mockRejectedValue(new Error('offline'));
    await client.refetchQueries({ queryKey: ['gpu', 'list'] });
    expect(await screen.findByText("Can't check right now")).toBeTruthy();
    expect(screen.queryByText('Running')).toBeNull();
  });
});
