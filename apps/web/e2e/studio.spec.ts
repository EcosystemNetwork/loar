/** Clicking a universe anywhere in the Studio opens its profile page. */
import { test, expect, TEST_WALLET } from './fixtures';

const universe = {
  id: 'fun_studio_test',
  name: 'Studio Test Universe',
  description: 'A universe for the studio click test.',
  creator: TEST_WALLET.toLowerCase(),
  universeType: 'fun',
};

const responses: Record<string, unknown> = {
  'universes.getByCreator': { success: true, data: [universe] },
  'universes.getEditableByMe': { success: true, data: [{ ...universe, roles: ['creator'] }] },
  'universes.get': { success: true, data: universe },
  'episodes.list': [],
  'offChainNodes.list': { nodes: [], total: 0 },
};

test.beforeEach(async ({ authedPage: page }) => {
  await page.route('**/trpc/**', (route) => {
    const url = new URL(route.request().url());
    const results = url.pathname
      .split('/trpc/')[1]
      .split(',')
      .map((name) => ({ result: { data: responses[name] ?? null } }));
    const batched = url.searchParams.has('batch');
    return route.fulfill({ json: batched ? results : results[0] });
  });
  await page.goto('/studio');
});

for (const [where, index] of [
  ['"Generate into" tile', 0],
  ['universe card', 1],
] as const) {
  test(`${where} opens the universe profile`, async ({ authedPage: page }) => {
    await page.getByText(universe.description).nth(index).click();
    await expect(page).toHaveURL(`/universe/${universe.id}/profile`);
    await expect(page.getByRole('heading', { level: 1, name: universe.name })).toBeVisible();
  });
}

test('the tile’s Generate button still opens the generator', async ({ authedPage: page }) => {
  await page.locator(`a[href*="/create?universe=${universe.id}"]`).click();
  await expect(page).toHaveURL(/\/create\?universe=/);
});
