import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';

const ADMIN = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const updateConfig = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('@/lib/wallet-auth', () => ({
  useWalletAuth: () => ({ isAuthenticated: true, address: ADMIN }),
}));
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    admin: {
      getConfig: {
        query: async () => ({
          generationEnabled: true,
          voiceDictationEnabled: false,
          characterTalkEnabled: false,
          draftVoicesEnabled: false,
          sharedDeepgramKeyEnabled: true,
          monthlySpendCapCredits: 1,
        }),
      },
      updateConfig: { mutate: updateConfig },
      listAbuseFlags: { query: async () => ({ items: [] }) },
    },
  },
}));
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));

import { Route } from '@/routes/admin/ops';

beforeEach(() => vi.stubEnv('VITE_ADMIN_ADDRESSES', ADMIN));

it('shows each voice switch and turns one on', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const Ops = Route.options.component as React.ComponentType;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Ops />
    </QueryClientProvider>
  );
  const row = (label: string) => within(screen.getByText(label).closest('.border') as HTMLElement);

  await screen.findByText('Voice features (Deepgram)');
  expect(row('Dictation').getByText('DISABLED')).toBeTruthy();
  expect(row('Draft voices').getByText('DISABLED')).toBeTruthy();
  expect(row('Shared Deepgram key').getByText('ENABLED')).toBeTruthy();

  fireEvent.click(row('Talk to characters').getByRole('button', { name: 'Enable' }));
  await waitFor(() => expect(updateConfig).toHaveBeenCalledWith({ characterTalkEnabled: true }));
});
