import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ generate: vi.fn(), castList: vi.fn() }));
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    cast: { list: { query: api.castList } },
    episodes: {
      generateFromScript: { mutate: api.generate },
      scriptJobStatus: { query: () => new Promise(() => {}) },
      controlJob: { mutate: vi.fn() },
    },
  },
}));

import { ScriptToEpisode } from './ScriptToEpisode';

afterEach(cleanup);

it('sends the picked cast, up to the server limit of five', async () => {
  api.castList.mockResolvedValue(
    [1, 2, 3, 4, 5, 6].map((n) => ({ id: `c${n}`, name: `Actor ${n}`, referenceImageUrls: [] }))
  );
  api.generate.mockResolvedValue({ jobId: 'job' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ScriptToEpisode universeId="u1" onClose={() => {}} />
    </QueryClientProvider>
  );

  await screen.findByText('Actor 6', undefined, { timeout: 4000 });
  for (const n of [1, 2, 3, 4, 5]) {
    fireEvent.click(screen.getByRole('button', { name: `Actor ${n}` }));
  }
  const sixth = screen.getByRole<HTMLButtonElement>('button', { name: 'Actor 6' });
  expect(sixth.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Actor 1' }));

  fireEvent.change(screen.getByPlaceholderText(/futuristic city/), {
    target: { value: 'Mira opens the vault.' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^generate/i }));
  await waitFor(() => expect(api.generate).toHaveBeenCalled());
  expect(api.generate.mock.calls[0][0].castMemberIds).toEqual(['c2', 'c3', 'c4', 'c5']);
  expect(api.generate.mock.calls[0][0].audio).toBe(true);
});
