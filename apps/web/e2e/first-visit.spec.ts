/**
 * First visit: what a new person types must survive sign-in, and a new
 * account must not be shown other people's universes as its own.
 */
import { test, expect, injectMockSession, TEST_WALLET } from './fixtures';

const IDEA = 'A lighthouse city on the back of a whale & its keepers';

test('the homepage idea survives sign-in and fills the new universe form', async ({ page }) => {
  await page.goto('/login');
  await page.goto(`/cinematicUniverseCreate?description=${encodeURIComponent(IDEA)}`);
  await expect(page).toHaveURL(/\/login\?redirect=/);
  const loginUrl = page.url();

  await injectMockSession(page);
  await page.goto(loginUrl);
  await expect(page).toHaveURL(/\/cinematicUniverseCreate/);
  await expect(page.locator('#description')).toHaveValue(IDEA);
});

test('a prompt typed on Create while signed out survives sign-in', async ({ page }) => {
  await page.goto('/create');
  const prompt = page.getByRole('textbox', { name: 'Prompt' });
  await prompt.fill(IDEA);
  await page.getByRole('link', { name: 'Sign in to create' }).click();
  await expect(page).toHaveURL(/\/login\?redirect=/);
  const loginUrl = page.url();

  await injectMockSession(page);
  await page.goto(loginUrl);
  await expect(page).toHaveURL(/\/create\?/);
  await expect(page.locator('textarea').first()).toHaveValue(IDEA);
});

test("the dashboard asks only for the signed-in account's universes", async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/trpc/')) calls.push(decodeURIComponent(r.url()));
  });
  await injectMockSession(page);
  await page.goto('/dashboard');
  await expect
    .poll(() => calls.some((u) => u.includes('universes.getByCreator') && u.includes(TEST_WALLET)))
    .toBe(true);
});
