import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GenerationHistory } from '../GenerationHistory';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/utils/trpc', () => ({ trpcClient: { generation: { history: { query } } } }));
vi.mock('@/lib/wallet-auth', () => ({
  useWalletAuth: () => ({ address: '0x1', isAuthenticated: true }),
}));

const gen = (id: string, over = {}) => ({
  id,
  prompt: `prompt ${id}`,
  status: 'completed',
  finalModelId: 'comfy-wan-t2v',
  videoUrl: `https://cdn.test/${id}.mp4`,
  createdAt: { _seconds: 1797849395, _nanoseconds: 0 },
  latencyMs: 2_012_000,
  ...over,
});

const show = (props = {}) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <GenerationHistory {...props} />
    </QueryClientProvider>
  );

afterEach(() => {
  cleanup();
  query.mockReset();
});

describe('GenerationHistory', () => {
  it('shows finished, running and failed videos', async () => {
    query.mockResolvedValue([
      gen('a'),
      gen('b', { status: 'running', progress: 42, videoUrl: null }),
      gen('c', { status: 'failed', failureReason: 'GPU ran out of memory', videoUrl: null }),
    ]);
    const { container } = show();
    expect(await screen.findByText('Ready')).toBeTruthy();
    expect(screen.getByText(/2026.*My GPU · 34 min/)).toBeTruthy();
    expect(screen.getByText('Rendering 42%')).toBeTruthy();
    expect(screen.getByText('GPU ran out of memory')).toBeTruthy();
    expect(container.querySelectorAll('video')).toHaveLength(1);
  });

  it('keeps cloud videos out of the own-GPU list', async () => {
    query.mockResolvedValue([gen('mine'), gen('cloud', { finalModelId: 'veo31-t2v' })]);
    show({ ownGpuOnly: true });
    expect(await screen.findByText('prompt mine')).toBeTruthy();
    expect(screen.queryByText('prompt cloud')).toBeNull();
  });

  it('says so when a file will not load, and when history will not', async () => {
    query.mockResolvedValue([gen('a')]);
    const { container } = show();
    await screen.findByText('Ready');
    fireEvent.error(container.querySelector('video')!);
    expect(screen.getByText(/could not be loaded/)).toBeTruthy();
    cleanup();
    query.mockRejectedValue(new Error('down'));
    show();
    expect(await screen.findByText(/Could not load your history/)).toBeTruthy();
  });
});
