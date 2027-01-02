/** People see usernames, never the 0x account ID behind them. */
import { test, expect, injectMockSession, TEST_WALLET } from './fixtures';

test.beforeEach(async ({ page }) => {
  await injectMockSession(page);
  // Calls are batched: answer each procedure in the URL, in order.
  await page.route('**/trpc/**', (route) => {
    const procedures = new URL(route.request().url()).pathname.split('/trpc/')[1].split(',');
    const answer = (name: string) =>
      name === 'profiles.nameOf'
        ? { username: 'quiet-comet', name: 'quiet-comet', avatarUrl: null }
        : name === 'profiles.me' || name === 'profiles.getByUsername'
          ? {
              id: TEST_WALLET.toLowerCase(),
              username: 'quiet-comet',
              displayName: 'quiet-comet',
              visibility: 'private',
            }
          : null;
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(procedures.map((name) => ({ result: { data: answer(name) } }))),
    });
  });
});

test('the header and dashboard greet people by username', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page.getByLabel('Account menu')).toContainText('@quiet-comet');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('@quiet-comet');
  await expect(page.locator('body')).not.toContainText(/0x[0-9a-f]{4}/i);
});

test('an old profile link with an account ID moves to the username', async ({ page }) => {
  await page.goto(`/profile/${TEST_WALLET}`);
  await expect(page).toHaveURL(/\/profile\/quiet-comet$/);
  await expect(page.locator('body')).not.toContainText(/0x[0-9a-f]{4}/i);
});

test('the profile form needs no display name', async ({ page }) => {
  await page.goto('/profile/edit');
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue('quiet-comet');
  await expect(page.getByLabel(/Display Name/)).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/0x[0-9a-f]{4}/i);
});
