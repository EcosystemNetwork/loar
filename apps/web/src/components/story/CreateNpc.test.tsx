import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  universes: vi.fn(),
  create: vi.fn(),
  setNpc: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    universes: { getEditableByMe: { query: h.universes } },
    entities: { create: { mutate: h.create } },
    showrunner: { setNpc: { mutate: h.setNpc } },
  },
}));
vi.mock('@/lib/wallet-auth', () => ({ useWalletAuth: () => ({ address: '0xMe' }) }));
vi.mock('@/lib/upload-file', () => ({ uploadFile: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => h.navigate,
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

import { CreateNpc } from './CreateNpc';

const show = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CreateNpc />
    </QueryClientProvider>
  );
const type = (name: RegExp, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });

beforeEach(() => {
  vi.resetAllMocks();
  h.universes.mockResolvedValue({
    data: [
      { id: 'other', name: 'Other', creator: '0xelse', roles: ['creator'] },
      { id: 'team', name: 'Team', creator: '0xelse', roles: ['team_member'] },
      { id: 'mine', name: 'Orion', creator: '0xme', roles: ['creator'] },
    ],
  });
  h.create.mockResolvedValue({ id: 'mira' });
  h.setNpc.mockResolvedValue({});
});
afterEach(cleanup);

it('creates the character in your own universe, publishes it and opens its settings', async () => {
  show();
  const universe = (await screen.findByRole('combobox')) as HTMLSelectElement;
  expect([...universe.options].map((o) => o.text)).toEqual(['Orion', 'Other']);
  type(/^Name/, ' Mira ');
  type(/^Who they are/, 'Night watch.');
  type(/^How they speak/, 'Dry.');
  fireEvent.click(screen.getByRole('button', { name: 'Create NPC' }));
  await waitFor(() => expect(h.navigate).toHaveBeenCalled());
  expect(h.create).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'person',
      name: 'Mira',
      description: 'Night watch.',
      universeAddress: 'mine',
    })
  );
  expect(h.setNpc).toHaveBeenCalledWith({
    universeId: 'mine',
    characterId: 'mira',
    enabled: true,
    style: 'Dry.',
    greeting: '',
  });
  expect(h.navigate).toHaveBeenCalledWith({
    to: '/story/$universeId',
    params: { universeId: 'mine' },
    search: { character: 'mira', tab: 'npcs' },
  });
});

it('does not add a second character when saving the settings is tried again', async () => {
  h.setNpc.mockRejectedValueOnce(new Error('Server busy'));
  show();
  await screen.findByRole('combobox');
  type(/^Name/, 'Mira');
  type(/^Who they are/, 'Night watch.');
  fireEvent.click(screen.getByRole('button', { name: 'Create NPC' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Mira is in your wiki');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(h.navigate).toHaveBeenCalled());
  expect(h.create).toHaveBeenCalledTimes(1);
  expect(h.setNpc).toHaveBeenCalledTimes(2);
});

it('points to creating a universe when you have none', async () => {
  h.universes.mockResolvedValue({ data: [] });
  show();
  expect(await screen.findByRole('link', { name: 'Create a universe' })).toBeTruthy();
});
