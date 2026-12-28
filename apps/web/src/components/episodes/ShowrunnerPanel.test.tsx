import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  flags: vi.fn(),
  generate: vi.fn(),
  holes: vi.fn(),
  write: vi.fn(),
  review: vi.fn(),
}));
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    credits: { getFeatureFlags: { query: api.flags } },
    cast: { list: { query: async () => [] } },
    showrunner: {
      storySoFar: { query: async () => null },
      findPlotHoles: { mutate: api.holes },
      writeEpisode: { mutate: api.write },
      reviewScript: { mutate: api.review },
    },
    episodes: {
      generateFromScript: { mutate: api.generate },
      scriptJobStatus: { query: () => new Promise(() => {}) },
      controlJob: { mutate: vi.fn() },
    },
  },
}));

import { ScriptToEpisode } from './ScriptToEpisode';

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

function open(showrunnerEnabled: boolean) {
  api.flags.mockResolvedValue({ showrunnerEnabled });
  api.generate.mockResolvedValue({ jobId: 'job' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ScriptToEpisode universeId="u1" onClose={() => {}} />
    </QueryClientProvider>
  );
}
const scriptBox = () => screen.getByPlaceholderText<HTMLTextAreaElement>(/futuristic city/);

it('shows and sends nothing while the switch is off', async () => {
  open(false);
  await waitFor(() => expect(api.flags).toHaveBeenCalled());
  expect(screen.queryByText('AI showrunner')).toBeNull();
  fireEvent.change(scriptBox(), { target: { value: 'One.' } });
  fireEvent.click(screen.getByRole('button', { name: /^generate episode/i }));
  await waitFor(() => expect(api.generate).toHaveBeenCalled());
  expect(api.generate.mock.calls[0][0]).not.toHaveProperty('showrunner');
});

it('writes from a plot hole, fixes it against canon, then generates with shot checks', async () => {
  const canon = { read: 3, omitted: 2 };
  api.holes.mockResolvedValue({
    ...canon,
    issues: [{ problem: 'Two hands', quotes: [], episodeIdea: 'A clockwork hand.' }],
  });
  api.write.mockResolvedValue({ ...canon, title: 'Low Tide', logline: 'L', scenes: ['A.', 'B.'] });
  const fix = {
    scene: 1,
    problem: 'P',
    canon: { title: 'Mira', quote: 'q' },
    before: 'A.',
    after: 'C.',
  };
  api.review
    .mockResolvedValueOnce({ ...canon, scenes: ['C.', 'B.'], fixes: [fix] })
    .mockResolvedValueOnce({ ...canon, scenes: ['C.', 'B.'], fixes: [] });
  open(true);

  fireEvent.click(await screen.findByRole('button', { name: /find plot holes/i }));
  fireEvent.click(await screen.findByRole('button', { name: /write this episode/i }));
  await screen.findByText(/all conflicts found were fixed.*2 didn't fit/i);
  expect(api.write.mock.calls[0][0].premise).toContain('A clockwork hand.');
  expect(scriptBox().value).toBe('C.\n\nB.');

  fireEvent.click(screen.getByRole('button', { name: 'Reshoot once' }));
  screen.getByText(/at most 4 videos for this episode instead of 2/i);
  fireEvent.click(screen.getByRole('button', { name: /^generate episode/i }));
  await waitFor(() => expect(api.generate).toHaveBeenCalled());
  expect(api.generate.mock.calls[0][0]).toMatchObject({
    title: 'Low Tide',
    showrunner: { shotCheck: true, maxReshoots: 1 },
  });
});

it('keeps the script and says so when the canon check fails', async () => {
  api.write.mockResolvedValue({
    read: 1,
    omitted: 0,
    title: 'T',
    logline: 'L',
    scenes: ['A.', 'B.'],
  });
  api.review.mockRejectedValue(new Error('Nebius is busy.'));
  open(true);
  fireEvent.click(await screen.findByRole('button', { name: /write script/i }));
  await screen.findByText(/nebius is busy\..*not checked against canon/i);
  expect(scriptBox().value).toBe('A.\n\nB.');
});
