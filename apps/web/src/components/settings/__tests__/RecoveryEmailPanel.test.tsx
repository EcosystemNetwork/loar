// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RecoveryEmailPanel } from '../RecoveryEmailPanel';

const auth = vi.hoisted(() => ({ fetchPhoneRecovery: vi.fn(), savePhoneRecovery: vi.fn() }));
vi.mock('@/lib/wallet-auth', () => ({ ...auth, useWalletAuth: () => ({ address: '0xabc' }) }));

const phone = '+15550100000';
const show = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RecoveryEmailPanel />
    </QueryClientProvider>
  );
const fill = async () => {
  fireEvent.change(await screen.findByLabelText('Recovery email'), {
    target: { value: 'me@example.com' },
  });
  fireEvent.change(screen.getByLabelText('Your LOAR password'), {
    target: { value: 'correct horse' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add recovery email' }));
};

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it('adds a recovery email', async () => {
  auth.fetchPhoneRecovery.mockResolvedValue({ phone, recoveryEmail: null });
  auth.savePhoneRecovery.mockResolvedValue({ phone, recoveryEmail: 'me@example.com' });
  show();
  await fill();
  expect(await screen.findByText('me@example.com')).toBeTruthy();
  expect(auth.savePhoneRecovery).toHaveBeenCalledWith('me@example.com', 'correct horse');
});

it('shows what went wrong', async () => {
  auth.fetchPhoneRecovery.mockResolvedValue({ phone, recoveryEmail: null });
  auth.savePhoneRecovery.mockRejectedValue(new Error('Wrong password'));
  show();
  await fill();
  expect((await screen.findByRole('alert')).textContent).toBe('Wrong password');
});

it('has nothing to set up for email accounts', async () => {
  auth.fetchPhoneRecovery.mockResolvedValue({ phone: null, recoveryEmail: null });
  show();
  expect(await screen.findByText(/no LOAR password/)).toBeTruthy();
});
