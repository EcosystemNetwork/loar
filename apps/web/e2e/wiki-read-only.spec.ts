/**
 * The wiki is for reading, even for the owner: no create, generate or edit
 * controls. Everything that makes or changes an entry is on /studio/entry/$id.
 */
import { test, expect, injectMockSession, TEST_WALLET } from './fixtures';
import type { Page } from '@playwright/test';

const UNIVERSE = 'fun_wiki-read-only';
const OTHER = '0x1111111111111111111111111111111111111111';
const entity = {
  id: 'e1',
  name: 'Sable',
  kind: 'person',
  description: '',
  imageUrl: null,
  universeAddress: UNIVERSE,
  creator: TEST_WALLET,
  metadata: {},
  createdAt: '2026-01-01T00:00:00.000Z',
};
const MAKING =
  /^(create|new\b|generate|draft it|add\b|design voice|build|rig|upload\b|open lab|open episode|write the|complete with ai|manage)/i;

async function setup(page: Page, { owner = true } = {}) {
  const replies: Record<string, unknown> = {
    'entities.get': owner ? entity : { ...entity, creator: OTHER },
    'entities.list': { entities: [], nextCursor: null },
    'entities.relations': { relations: [] },
    'entities.children': { children: [] },
    'entities.mentions': { mentions: [] },
    'entities.characterProfile': {
      entityId: 'e1',
      name: 'Sable',
      summary: '',
      sections: [
        {
          id: 'identity',
          title: 'Identity',
          fields: [{ key: 'age', label: 'Age', hint: '', value: '', filled: false }],
        },
      ],
      appearances: [],
      extra: [],
      assets: [],
      completeness: { filled: 0, total: 1, percent: 0, missing: ['age'], hasDescription: false },
    },
    'universes.get': {
      success: true,
      data: { id: UNIVERSE, name: 'Read Only', creator: owner ? TEST_WALLET : OTHER },
    },
    'universes.getAll': { success: true, data: [] },
    'universes.adminInfo': { isAdmin: owner, isSafe: false, owners: [], threshold: 0 },
    'universes.getEditableByMe': { success: true, data: [] },
    'gallery.browse': { items: [], nextCursor: null },
    'gallery.trending': [],
    'characterPipeline.history': [],
    'tripo.listJobs': [],
    'voice.listProfiles': [],
    'credits.getFeatureFlags': { generationEnabled: true },
  };
  await page.route('**/trpc/**', async (route) => {
    const request = route.request();
    const headers = {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const paths = new URL(request.url()).pathname.split('/trpc/')[1].split(',');
    await route.fulfill({
      headers,
      json: paths.map((path) =>
        path in replies
          ? { result: { data: replies[path] } }
          : {
              error: {
                message: `not mocked: ${path}`,
                code: -32004,
                data: { code: 'NOT_FOUND', httpStatus: 404 },
              },
            }
      ),
    });
  });
  await injectMockSession(page);
}

/** Making controls inside the page body (the site header keeps its own Create link). */
async function expectNoMakingControls(page: Page) {
  const body = page.locator('main');
  await expect(body.getByRole('button', { name: MAKING })).toHaveCount(0);
  await expect(body.getByRole('link', { name: MAKING })).toHaveCount(0);
}

test('an owner sees no making controls on an entry, only a way to the studio', async ({ page }) => {
  await setup(page);
  await page.goto('/wiki/entity/e1');
  await expect(page.getByText('Nothing has been written about Sable yet.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit entry' })).toBeVisible();
  await expectNoMakingControls(page);

  await page.getByRole('link', { name: 'Edit entry' }).click();
  await expect(page).toHaveURL(/\/studio\/entry\/e1/);
  for (const name of [/Generate bio with AI/, /Generate 3D character/, /Generate music/]) {
    await expect(page.getByRole('button', { name })).toBeVisible();
  }
  await expect(page.getByLabel('Relationships').getByRole('button', { name: 'Add' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Complete with AI/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Design Voice/ })).toBeVisible();
});

const EMPTY_TABS: Record<string, RegExp> = {
  home: /This archive is still blank/,
  person: /Nothing here yet/,
  'character-profiles': /No character profiles yet/,
  '3d-models': /No 3D models yet/,
  gallery: /No content yet/,
  episodes: /No episodes yet/,
  audio: /No audio yet/,
  'event-timeline': /No events on the timeline yet/,
  'places-map': /No places yet/,
};
for (const [tab, text] of Object.entries(EMPTY_TABS)) {
  test(`the ${tab} tab has no making controls`, async ({ page }) => {
    await setup(page);
    await page.goto(`/wiki?universe=${UNIVERSE}&tab=${tab}`);
    await expect(page.getByText(text).first()).toBeVisible();
    await expectNoMakingControls(page);
  });
}

test('someone else cannot open the entry studio', async ({ page }) => {
  await setup(page, { owner: false });
  await page.goto('/wiki/entity/e1');
  await expect(page.getByText('Nothing has been written about Sable yet.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit entry' })).toHaveCount(0);

  await page.goto('/studio/entry/e1');
  await expect(page.getByText("You can't edit Sable")).toBeVisible();
  await expect(page.getByRole('button', { name: /Generate/ })).toHaveCount(0);
});
