/**
 * Universe editor: drag files, characters and past generations onto the canvas.
 * The API and the upload endpoint are mocked, so nothing is stored or billed.
 */
import { test, expect, injectMockSession, TEST_WALLET } from './fixtures';
import type { Page } from '@playwright/test';

// The app's service worker would fetch media itself, past the mocks below.
test.use({ serviceWorkers: 'block' });

const UNIVERSE = 'fun_editor_drop';
const CLIP = 'https://storage.googleapis.com/loar-mock/scene-1.webm';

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

const MIRA = {
  id: 'ent-mira',
  kind: 'person',
  name: 'Mira',
  imageUrl: 'https://storage.googleapis.com/loar-mock/mira.png',
  metadata: {},
};

const replies = (): Record<string, unknown> => ({
  'universes.get': {
    success: true,
    data: { id: UNIVERSE, name: 'Drop Test', description: '', creator: TEST_WALLET },
  },
  'universes.adminInfo': { isAdmin: true, isSafe: false, owners: [], threshold: 0 },
  'offChainNodes.list': { nodes: [node(1, 'Opening'), node(2, 'Chase')], total: 2 },
  'offChainNodes.create': { nodeId: 3 },
  'universeEvents.get': { events: {} },
  'universeEvents.upsert': { ok: true },
  'graphLayouts.get': { positions: {}, updatedAt: null },
  'graphLayouts.save': { ok: true },
  'credits.getFeatureFlags': { generationEnabled: true },
  'wiki.characters': { characters: [] },
  'entities.list': { entities: [MIRA], total: 1, nextCursor: null },
  'image.imageToImage': {
    status: 'completed',
    imageUrl: 'https://storage.googleapis.com/loar-mock/frame.png',
  },
  'generation.generateVideo': {
    videoUrl: 'https://storage.googleapis.com/loar-mock/regenerated.webm',
  },
});

async function openEditor(page: Page, over: Record<string, unknown> = {}) {
  const calls: { path: string; body: string | null }[] = [];
  const answers = { ...replies(), ...over };
  const cors = () => ({
    'access-control-allow-origin': new URL(page.url()).origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type',
  });
  await page.route('**/trpc/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() });
    const paths = new URL(request.url()).pathname.split('/trpc/')[1].split(',');
    for (const path of paths) calls.push({ path, body: request.postData() });
    await route.fulfill({
      headers: cors(),
      json: paths.map((path) =>
        path in answers
          ? { result: { data: answers[path] } }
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
  await page.route('**/auth/me', (route) =>
    route.fulfill({
      headers: cors(),
      json: { authenticated: true, uid: 'test', address: TEST_WALLET },
    })
  );
  let uploads = 0;
  await page.route('**/api/upload', (route) =>
    route.fulfill({
      headers: cors(),
      json: {
        manifest: {
          uploads: [{ url: `https://storage.googleapis.com/loar-mock/upload-${++uploads}` }],
        },
      },
    })
  );
  await page.route('https://storage.googleapis.com/loar-mock/**', (route) =>
    route.fulfill(
      route.request().resourceType() === 'image'
        ? { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }
        : { contentType: 'video/webm', path: 'e2e/media/clip.webm' }
    )
  );
  await injectMockSession(page);
  await page.goto(`/universe/${UNIVERSE}`);
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  return calls;
}

/** Drops files the way the desktop does: dragover, then drop, at a point. */
async function dropFiles(
  page: Page,
  selector: string,
  names: string[],
  at?: { x: number; y: number }
) {
  await page.evaluate(
    ({ selector, names, at }) => {
      const target = document.querySelector(selector)!;
      const box = target.getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      for (const name of names) dataTransfer.items.add(new File(['x'], name));
      const init = {
        dataTransfer,
        bubbles: true,
        cancelable: true,
        clientX: at?.x ?? box.x + box.width / 2,
        clientY: at?.y ?? box.y + box.height / 2,
      };
      target.dispatchEvent(new DragEvent('dragover', init));
      target.dispatchEvent(new DragEvent('drop', init));
    },
    { selector, names, at }
  );
}

const stored = (page: Page): Promise<Record<string, any>> =>
  page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? '{}'),
    `universe_events_${UNIVERSE}`
  );
const itemOf = async (page: Page, name: string) =>
  Object.values(await stored(page)).find((e) => e.name === name);
const SCENE_1 = '.react-flow__node[data-id="blockchain-node-1"]';
const scene = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

test('a video dropped on empty canvas becomes a scene there, and can be saved', async ({
  page,
}) => {
  const calls = await openEditor(page);
  await expect(page.locator(SCENE_1)).toBeVisible();
  await dropFiles(page, '.react-flow__pane', ['night_market.mp4'], { x: 700, y: 560 });

  const dropped = scene(page, '3');
  await expect(dropped).toContainText('night market');
  const box = (await dropped.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - 700)).toBeLessThan(10);
  expect(Math.abs(box.y + box.height / 2 - 560)).toBeLessThan(10);

  await page.reload();
  await expect(dropped).toContainText('night market');
  await dropped.getByRole('button', { name: 'Unsaved · Save' }).click();
  await expect(page.getByText('Scene saved to the timeline')).toBeVisible();
  const created = calls.find((c) => c.path.includes('offChainNodes.create'));
  expect(created?.body).toContain('https://storage.googleapis.com/loar-mock/upload-1');
  expect(created?.body).toContain('"previousNodeId":2');
  expect(calls.some((c) => c.path.includes('storage.upload'))).toBe(false);
});

test('works in a universe with no scenes yet, and survives a reload', async ({ page }) => {
  await openEditor(page, { 'offChainNodes.list': { nodes: [], total: 0 } });
  await dropFiles(page, '.react-flow__pane', ['first.mp4']);
  await expect(scene(page, '1')).toContainText('first');
  await page.reload();
  await expect(scene(page, '1')).toContainText('first');
});

test('a video dropped on a scene replaces its clip and keeps the old one', async ({ page }) => {
  await openEditor(page);
  await expect(page.locator(SCENE_1)).toBeVisible();
  await dropFiles(page, SCENE_1, ['new.mp4']);
  await expect(page.getByText('Scene video replaced')).toBeVisible();
  const event = (await stored(page))['1'];
  expect(event.videoUrl).toBe('https://storage.googleapis.com/loar-mock/upload-1');
  expect(event.videoVersions.map((v: any) => v.videoUrl)).toEqual([CLIP]);
});

test('sorts mixed files, and says why one was refused', async ({ page }) => {
  await openEditor(page);
  await expect(page.locator(SCENE_1)).toBeVisible();
  await dropFiles(page, SCENE_1, ['alley.png', 'rain.mp3', 'hero.glb']);
  await expect(page.getByText(/hero\.glb: 3D models go in the Character studio/)).toBeVisible();
  await expect.poll(() => itemOf(page, 'rain')).toMatchObject({ kind: 'audio', sceneIds: ['1'] });
  expect(await itemOf(page, 'alley')).toMatchObject({ kind: 'image', sceneIds: ['1'] });
  await expect(page.getByRole('button', { name: 'Lip-sync', exact: true })).toBeVisible();
});

test('a character dragged onto a scene is used when it is regenerated', async ({ page }) => {
  const calls = await openEditor(page, {
    'universeEvents.get': {
      events: { '1': { eventId: '1', videoUrl: CLIP, videoPrompt: 'runs home', timestamp: 1 } },
    },
  });
  await expect(page.locator(SCENE_1)).toBeVisible();
  await page.getByTitle(/^Mira\./).dragTo(page.locator(SCENE_1));
  await expect(page.locator('.react-flow__node-canvasItem')).toContainText('Mira');
  expect(await itemOf(page, 'Mira')).toMatchObject({ entityId: 'ent-mira', sceneIds: ['1'] });

  await page.locator(SCENE_1).hover();
  await page.locator(SCENE_1).getByText('Regenerate').click();
  await expect
    .poll(async () => (await stored(page))['1'].videoUrl)
    .toBe('https://storage.googleapis.com/loar-mock/regenerated.webm');
  expect(calls.find((c) => c.path.includes('image.imageToImage'))?.body).toContain(MIRA.imageUrl);
  expect(calls.find((c) => c.path.includes('generation.generateVideo'))?.body).toContain(
    'https://storage.googleapis.com/loar-mock/frame.png'
  );
  expect(await itemOf(page, 'Mira')).toBeTruthy();
});

test('a character on the canvas starts a new scene', async ({ page }) => {
  await openEditor(page);
  await page.getByRole('button', { name: 'Add Mira to the canvas' }).click();
  await page.getByRole('button', { name: 'New scene with this', exact: true }).click();
  await expect(page.getByText('Characters (1/2)')).toBeVisible();
});

test('a moved scene stays where it was put', async ({ page }) => {
  const calls = await openEditor(page);
  const box = (await page.locator(SCENE_1).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height + 60, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(() => calls.find((c) => c.path.includes('graphLayouts.save'))?.body ?? '')
    .toContain('blockchain-node-1');
});
