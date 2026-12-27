import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({ generate: vi.fn(), update: vi.fn(), list: vi.fn() }));
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    characterArt: { generate: { mutate: api.generate } },
    entities: { update: { mutate: api.update } },
    media: { listByTarget: { query: api.list } },
  },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

import { CharacterWorkspace2D } from './CharacterWorkspace2D';
import { groupArt } from './art';

const vex = { id: 'vex', name: 'Vex', kind: 'person', imageUrl: null as string | null };
const show = (over: Partial<typeof vex> = {}, canManage = true) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CharacterWorkspace2D entity={{ ...vex, ...over }} canManage={canManage} />
    </QueryClientProvider>
  );

beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockResolvedValue([]);
  api.update.mockResolvedValue({});
  api.generate.mockResolvedValue({
    images: [{ id: 'a', url: 'https://x/n.png' }],
    becameCover: true,
  });
});

describe('CharacterWorkspace2D', () => {
  it('lets a character with no art start here, and locks sheets until there is a cover', async () => {
    show();
    expect(screen.getByRole('button', { name: /Turnaround/ }).hasAttribute('disabled')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Generate full body' }));
    await waitFor(() =>
      expect(api.generate).toHaveBeenCalledWith(
        expect.objectContaining({ entityId: 'vex', kind: 'full_body', numImages: 1 })
      )
    );
  });

  it('sets a gallery picture as the cover', async () => {
    api.list.mockResolvedValue([
      { id: 'p', url: 'https://x/p.png', category: 'image', subCategory: 'portrait', label: 'Pic' },
    ]);
    show({ imageUrl: 'https://x/cover.png' });
    expect(screen.getByText('Cover art')).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Open Pic' }));
    await userEvent.click(screen.getByRole('button', { name: 'Set as cover' }));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith({ entityId: 'vex', imageUrl: 'https://x/p.png' })
    );
  });

  it('is read-only for people who cannot manage the character', () => {
    show({}, false);
    expect(screen.queryByRole('button', { name: /Generate/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Upload/ })).toBeNull();
  });
});

describe('groupArt', () => {
  it('groups images by kind and drops other media', () => {
    const a = (id: string, category: string, subCategory: string | null) =>
      ({ id, url: `https://x/${id}`, category, subCategory }) as never;
    const groups = groupArt([
      a('1', 'image', 'outfit'),
      a('2', 'image', 'full_body'),
      a('3', '3d', 'web'),
      a('4', 'image', null),
    ]);
    expect(groups.map((g) => g.id)).toEqual(['full_body', 'outfit', 'other']);
  });
});
