/** 2D and 3D character studios, against a mocked API. */
import { test, expect, type Page } from '@playwright/test';
import { injectMockSession, TEST_WALLET } from './fixtures';

const U = '0x00000000000000000000000000000000000000aa';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwAEhgJ/PchI7wAAAABJRU5ErkJggg==',
  'base64'
);

/** Vex has no art until something is generated; Mara already has a cover. */
async function mockApi(page: Page) {
  const calls: string[] = [];
  let vexCover: string | null = null;
  const entity = (id: string) => ({
    id,
    name: id === 'vex' ? 'Captain Vex' : 'Mara',
    kind: 'person',
    description: '',
    imageUrl: id === 'vex' ? vexCover : 'https://img.example/mara.png',
    universeAddress: U,
    creator: TEST_WALLET,
    metadata: {},
  });
  const row = (id: string) => ({ ...entity(id), modelUrl: null, thumbnailUrl: null, puppet: null });
  const handlers: Record<string, (input: any) => unknown> = {
    'universes.getEditableByMe': () => [{ id: U, name: 'Test Universe' }],
    'universes.adminInfo': () => ({ isAdmin: true, isSafe: false, owners: [], threshold: 1 }),
    'tripo.worldOverview': () => [row('vex'), row('mara')],
    'tripo.listJobs': () => [],
    'entities.get': (i) => entity(i.entityId),
    'media.listByTarget': () => [],
    'characterArt.generate': () => {
      vexCover = 'https://img.example/vex.png';
      return { generationId: 'g', images: [{ id: 'a', url: vexCover }], becameCover: true };
    },
  };
  await page.route('https://img.example/**', (r) =>
    r.fulfill({ contentType: 'image/png', body: PNG })
  );
  await page.route('**/trpc/**', (route) => {
    const url = new URL(route.request().url());
    const names = url.pathname.split('/trpc/')[1].split(',');
    const input = JSON.parse(route.request().postData() ?? url.searchParams.get('input') ?? 'null');
    const batch = url.searchParams.has('batch');
    const out = names.map((name, i) => {
      calls.push(name);
      return { result: { data: handlers[name]?.(batch ? input?.[i] : input) ?? null } };
    });
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(batch ? out : out[0]),
    });
  });
  return calls;
}

test.describe('Character studios', () => {
  test('a character with no art gets it in 2D and is then ready for 3D', async ({ page }) => {
    const calls = await mockApi(page);
    await injectMockSession(page);
    await page.goto(`/studio/characters/3d?universe=${U}&entity=vex`);
    await expect(page.getByRole('heading', { name: 'Captain Vex' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Full build' })).toBeDisabled();

    await page.getByRole('link', { name: 'Make art in the 2D studio' }).click();
    await expect(page).toHaveURL(/\/studio\/characters\/2d\?.*entity=vex/);
    await page.getByRole('button', { name: 'Generate full body' }).click();
    await expect(page.getByText('Cover art', { exact: true })).toBeVisible();
    expect(calls).toContain('characterArt.generate');

    await page.getByRole('link', { name: 'Build cover in 3D' }).click();
    await expect(page).toHaveURL(/\/studio\/characters\/3d\?.*entity=vex/);
    await expect(page.getByRole('button', { name: 'Full build' })).toBeEnabled();
  });

  test('the old address opens 2D and switching studio keeps the character', async ({ page }) => {
    await mockApi(page);
    await injectMockSession(page);
    await page.goto(`/studio/characters?universe=${U}&entity=mara`);
    await expect(page).toHaveURL(/\/studio\/characters\/2d\?.*entity=mara/);
    await page
      .getByRole('navigation', { name: 'Character studios' })
      .getByRole('link', { name: '3D Studio' })
      .click();
    await expect(page).toHaveURL(/\/studio\/characters\/3d\?.*entity=mara/);
    await expect(page.getByRole('heading', { name: 'Mara' })).toBeVisible();
  });
});
