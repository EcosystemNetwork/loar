import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const characters = vi.hoisted(() => vi.fn());
vi.mock('@/utils/trpc', () => ({
  trpcClient: { showrunner: { characters: { query: characters } } },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    search,
    children,
    ...rest
  }: {
    to: string;
    params?: { universeId: string };
    search?: Record<string, string>;
    children: React.ReactNode;
  }) => (
    <a
      {...rest}
      href={`${to.replace('$universeId', params?.universeId ?? '')}?${new URLSearchParams(search)}`}
    >
      {children}
    </a>
  ),
}));

import { NpcDirectory } from './NpcDirectory';

const character = (id: string, name: string, extra = {}) => ({
  id,
  name,
  imageUrl: null,
  about: '',
  universeId: 'u1',
  universeName: 'Orion',
  ...extra,
});
const show = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NpcDirectory />
    </QueryClientProvider>
  );
afterEach(cleanup);

it('links to the conversation, and to setup only for your own characters', async () => {
  characters.mockResolvedValue({
    mine: [character('mira', 'Mira', { inGames: true })],
    explore: [character('tomas', 'Tomas')],
  });
  show();
  const talk = await screen.findByRole('link', { name: 'Talk to Tomas' });
  expect(talk.getAttribute('href')).toBe('/story/u1?character=tomas');
  expect(screen.getByRole('link', { name: 'Set up Mira' }).getAttribute('href')).toBe(
    '/story/u1?character=mira&tab=npcs'
  );
  expect(screen.queryByRole('link', { name: 'Set up Tomas' })).toBeNull();
  expect(screen.getAllByText('In games')).toHaveLength(1);
});

it('searches by character and universe, and pages long lists', async () => {
  characters.mockResolvedValue({
    mine: [],
    explore: [
      ...Array.from({ length: 30 }, (_, i) => character(`c${i}`, `Guard ${i}`)),
      character('vex', 'Vex', { universeName: 'Neon' }),
    ],
  });
  show();
  expect(await screen.findAllByRole('link', { name: /^Talk to/ })).toHaveLength(24);
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(screen.getAllByRole('link', { name: /^Talk to/ })).toHaveLength(31);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'neon' } });
  expect(screen.getAllByRole('link', { name: /^Talk to/ })).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Talk to Vex' })).toBeTruthy();
});
