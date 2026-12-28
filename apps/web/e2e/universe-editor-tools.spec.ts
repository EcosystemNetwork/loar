/**
 * Universe editor: run an AI tool on a scene and put the result back on the
 * timeline without leaving the canvas. The API is mocked, so nothing is billed.
 */
import { test, expect, injectMockSession, TEST_WALLET } from './fixtures';
import type { Page } from '@playwright/test';

const UNIVERSE = 'fun_editor_tools';
const CLIP = 'https://media.test/scene-1.webm';
const RESTYLED = 'https://media.test/restyled.webm';

const node = (nodeId: number, title: string) => ({
  nodeId,
  title,
  plot: title,
  videoUrl: CLIP,
  previousNodeId: nodeId - 1,
  children: nodeId === 1 ? [2] : [],
  canon: false,
  universeId: UNIVERSE,
});

const REPLIES: Record<string, unknown> = {
  'universes.get': {
    success: true,
    data: { id: UNIVERSE, name: 'Tool Test', description: '', creator: TEST_WALLET },
  },
  'universes.adminInfo': { isAdmin: true, isSafe: false, owners: [], threshold: 0 },
  'offChainNodes.list': { nodes: [node(1, 'Opening'), node(2, 'Chase')], total: 2 },
  'universeEvents.get': { events: {} },
  'universeEvents.upsert': { ok: true },
  'credits.getFeatureFlags': { generationEnabled: true },
  'wiki.characters': { characters: [] },
  'editing.listModels': [
    {
      id: 'restyle-wan-v2v',
      operation: 'restyle',
      displayName: 'Wan',
      tier: 'standard',
      creditCost: 12,
    },
  ],
  'editing.restyle': { jobId: 'j1', videoUrl: RESTYLED, model: 'Wan' },
};

async function openEditor(page: Page) {
  const calls: { path: string; body: string | null }[] = [];
  await page.route('**/trpc/**', async (route) => {
    const request = route.request();
    const cors = {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const paths = new URL(request.url()).pathname.split('/trpc/')[1].split(',');
    for (const path of paths) calls.push({ path, body: request.postData() });
    await route.fulfill({
      headers: cors,
      json: paths.map((path) =>
        path in REPLIES
          ? { result: { data: REPLIES[path] } }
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
  await page.route('https://media.test/**', (route) => route.abort());
  await injectMockSession(page);
  await page.goto(`/universe/${UNIVERSE}`);
  await expect(page.locator('.react-flow__node[data-id="blockchain-node-1"]')).toBeVisible();
  return calls;
}

const scene = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

test('restyles a scene and swaps the clip, keeping the old one', async ({ page }) => {
  const calls = await openEditor(page);

  await scene(page, 'blockchain-node-1').click({ button: 'right' });
  await page.getByRole('button', { name: /AI Tools/ }).click();

  const tools = page.getByRole('complementary', { name: 'AI tools' });
  await expect(tools).toBeVisible();
  await tools.getByRole('button', { name: 'Restyle' }).click();
  await expect(tools.getByText('12 points')).toBeVisible();
  await tools.getByPlaceholder(/Anime style/).fill('ink wash');
  await tools.getByRole('button', { name: 'Apply Restyle' }).click();
  await tools.getByRole('button', { name: 'Replace scene video' }).click();

  const sent = calls.find((c) => c.path.includes('editing.restyle'));
  expect(sent?.body).toContain(CLIP);
  const stored = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? '{}'),
    `universe_events_${UNIVERSE}`
  );
  expect(stored['1'].videoUrl).toBe(RESTYLED);
  expect(stored['1'].videoVersions.map((v: any) => v.videoUrl)).toEqual([CLIP]);
});

test('turns a result into the next scene', async ({ page }) => {
  await openEditor(page);
  await scene(page, 'blockchain-node-2').click({ button: 'right' });
  await page.getByRole('button', { name: /AI Tools/ }).click();
  const tools = page.getByRole('complementary', { name: 'AI tools' });
  await tools.getByRole('button', { name: 'Restyle' }).click();
  await tools.getByPlaceholder(/Anime style/).fill('ink wash');
  await tools.getByRole('button', { name: 'Apply Restyle' }).click();
  await tools.getByRole('button', { name: 'Add as next scene' }).click();
  // The create panel opens with the clip loaded, so there is nothing to generate.
  await expect(page.locator(`video[src="${RESTYLED}"]`).last()).toBeVisible();
});

test('command palette finds and opens tools', async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press('/');
  const search = page.getByRole('combobox', { name: 'Search all tools' });
  await search.fill('subtitles');
  await expect(page.getByRole('option')).toContainText(['AI tools for this scene']);
  await expect(page.getByText('Select one scene')).toBeVisible();
  await search.fill('outline');
  await page.keyboard.press('Enter');
  await expect(search).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Node Outline' })).toBeVisible();
});
