/**
 * Sign in on the login page, create a universe, and find it again.
 * Real server and Firestore emulator; see create-real.spec.ts for how to run.
 */
import { test, expect } from '@playwright/test';
import { newAccount } from './session';

test('email sign-in, then create a universe and see it on the dashboard', async ({ page }) => {
  const { email } = newAccount();
  const name = `E2E World ${Date.now()}`;

  await page.goto('/login?redirect=/cinematicUniverseCreate');
  const started = page.waitForResponse((r) => r.url().endsWith('/auth/email/start'));
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="email"]').press('Enter');
  const { _devOtp: code } = await (await started).json();
  await page.locator('input[autocomplete="one-time-code"]').fill(code);
  await page.locator('input[autocomplete="one-time-code"]').press('Enter');

  await expect(page).toHaveURL(/cinematicUniverseCreate/);
  await page.getByLabel(/name/i).first().fill(name);
  await page
    .getByLabel(/description/i)
    .first()
    .fill('A world made by the end-to-end test.');
  await page.getByRole('button', { name: /^create universe$/i }).click();
  await expect(page.getByRole('heading', { name: 'Universe created!' })).toBeVisible();
  await page.getByText('Open the editor').click();
  await expect(page).toHaveURL(/\/universe\//);
  await expect(page.getByTestId('node-count-chip')).toBeVisible();

  await page.goto('/dashboard');
  await expect(page.getByText(name).first()).toBeVisible();
});
