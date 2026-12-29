// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PhoneSignIn } from '../PhoneSignIn';

const auth = vi.hoisted(() => ({
  signInWithPhone: vi.fn(),
  signUpWithPhone: vi.fn(),
  resetPhonePassword: vi.fn(),
  requestPhoneReset: vi.fn(),
}));
vi.mock('@/lib/wallet-auth', () => ({
  useWalletAuth: () => auth,
  requestPhoneReset: auth.requestPhoneReset,
}));

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  render(<PhoneSignIn inputClass="" submitClass="" />);
  type('Phone number', '+15550100000');
});
afterEach(cleanup);

it('signs in and shows what went wrong', async () => {
  auth.signInWithPhone.mockRejectedValue(new Error('Wrong phone number or password'));
  type('Password', 'correct horse');
  click('Sign in');
  expect((await screen.findByRole('alert')).textContent).toBe('Wrong phone number or password');
  expect(auth.signInWithPhone).toHaveBeenCalledWith('+15550100000', 'correct horse');
});

it('creates an account with a recovery email', async () => {
  click('Create an account');
  type('Password', 'short');
  expect(screen.getByRole('button', { name: 'Create account' })).toHaveProperty('disabled', true);
  type('Password', 'correct horse');
  expect(screen.getByRole('button', { name: 'Create account' })).toHaveProperty('disabled', true);
  type('Recovery email', 'me@example.com');
  click('Create account');
  await waitFor(() =>
    expect(auth.signUpWithPhone).toHaveBeenCalledWith(
      '+15550100000',
      'correct horse',
      'me@example.com'
    )
  );
});

it('resets a forgotten password with an emailed code', async () => {
  auth.requestPhoneReset.mockResolvedValue({ ok: true });
  click('Forgot password?');
  click('Email me a code');
  await screen.findByLabelText('6-digit code');
  expect(screen.getByRole('link', { name: 'support@loar.fun' })).toBeTruthy();
  type('6-digit code', '123456');
  type('New password', 'battery staple');
  click('Save password and sign in');
  await waitFor(() =>
    expect(auth.resetPhonePassword).toHaveBeenCalledWith('+15550100000', '123456', 'battery staple')
  );
});
