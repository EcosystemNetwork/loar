/**
 * Captures the screenshots used by the user tutorials (apps/web/src/lib/tutorials.ts,
 * docs/tutorials.md) into apps/web/public/docs/tutorials/.
 *
 *   pnpm docs:screenshots                         # against https://loar.fun
 *   DOCS_BASE=http://localhost:3001 pnpm docs:screenshots
 *   pnpm docs:screenshots create-image login      # only these shots
 *
 * Signed-in screens fake the session check (/auth/me) in the browser, as the
 * e2e fixtures do. Nothing is written to any account and no credits are spent;
 * account-specific data shows as empty.
 */
import { chromium, type Page } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'apps/web/public/docs/tutorials');
const BASE = (process.env.DOCS_BASE ?? 'https://loar.fun').replace(/\/$/, '');
const DEMO_WALLET = '0xDeaDbeefdEAdbeefdEadbEEFdeadbeEFdEaDbeeF';
// A public universe with released episodes, used for the watch and wiki tutorials.
const DEMO_UNIVERSE = process.env.DOCS_UNIVERSE ?? '0x6c3ae0be32a7200f73ba59f1fe95ed9e06d15abe';

type Shot = {
  name: string;
  path: string;
  signedIn?: boolean;
  /** Runs after load, before the screenshot (open a tab, type a prompt, ...). */
  act?: (page: Page) => Promise<void>;
};

const SHOTS: Shot[] = [
  { name: 'home', path: '/' },
  {
    name: 'login-email',
    path: '/login',
    act: async (p) => {
      await p.getByPlaceholder('you@example.com').fill('you@example.com');
    },
  },
  { name: 'discover', path: '/discover' },
  {
    name: 'discover-universes',
    path: '/discover',
    act: async (p) => {
      // "Oldest" puts the established universes, with cover art, first.
      const oldest = p.getByRole('button', { name: 'Oldest', exact: true });
      await oldest.click();
      await p.waitForTimeout(2000);
      await oldest.evaluate((el) =>
        window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 140)
      );
    },
  },
  { name: 'universe-watch', path: `/universe/${DEMO_UNIVERSE}` },
  {
    name: 'universe-episodes',
    path: `/universe/${DEMO_UNIVERSE}`,
    act: async (p) => {
      await p.getByRole('heading', { name: 'Episodes' }).scrollIntoViewIfNeeded();
      await p.evaluate(() => window.scrollBy(0, -80));
    },
  },
  { name: 'wiki', path: '/wiki' },
  {
    name: 'create-prompt',
    path: '/create',
    signedIn: true,
    act: async (p) => {
      await p
        .locator('textarea')
        .first()
        .fill(
          'A rain-soaked neon market at dusk, wide cinematic shot, lanterns reflecting in puddles'
        );
    },
  },
  {
    name: 'create-video',
    path: '/create',
    signedIn: true,
    act: async (p) => {
      await p.getByRole('button', { name: 'Video', exact: true }).first().click();
    },
  },
  {
    name: 'create-world',
    path: '/create',
    signedIn: true,
    act: async (p) => {
      await p.getByRole('button', { name: 'Person', exact: true }).first().click();
    },
  },
  { name: 'universe-create', path: '/cinematicUniverseCreate', signedIn: true },
  { name: 'upload', path: '/upload', signedIn: true },
  { name: 'pricing', path: '/pricing' },
  {
    name: 'pricing-packs',
    path: '/pricing',
    act: async (p) => {
      await p.getByRole('heading', { name: 'Credit packs' }).scrollIntoViewIfNeeded();
      await p.evaluate(() => window.scrollBy(0, -80));
    },
  },
  { name: 'credits', path: '/credits', signedIn: true },
  { name: 'api-keys', path: '/settings/api-keys', signedIn: true },
  { name: 'tokens', path: '/tokens' },
  { name: 'tokens-launch', path: '/tokens/launch' },
  { name: 'market', path: '/market' },
  { name: 'status', path: '/status' },
];

async function fakeSession(page: Page) {
  await page.route('**/auth/me**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        authenticated: true,
        address: DEMO_WALLET,
        provider: 'siwe',
        expiresAt: Date.now() + 86_400_000,
      }),
    })
  );
  await page.route('**/auth/refresh**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, expiresAt: Date.now() + 86_400_000 }),
    })
  );
  await page.addInitScript((addr) => {
    // Keys match apps/web/src/lib/wallet-auth.ts.
    localStorage.setItem('siwe-address', addr);
    localStorage.setItem('siwe-expiry', String(Date.now() + 86_400_000));
    localStorage.setItem('auth-provider', 'siwe');
  }, DEMO_WALLET);
}

async function main() {
  const only = new Set(process.argv.slice(2));
  const shots = only.size ? SHOTS.filter((s) => only.has(s.name)) : SHOTS;
  fs.mkdirSync(OUT, { recursive: true });

  const browser = await chromium.launch();
  let failed = 0;
  for (const shot of shots) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    // Hide the cookie bar: it would cover the bottom of every shot.
    await ctx.addInitScript(() => localStorage.setItem('loar_consent_v1', 'essential'));
    const page = await ctx.newPage();
    if (shot.signedIn) await fakeSession(page);
    try {
      await page.goto(BASE + shot.path, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(2_000);
      if (shot.signedIn && new URL(page.url()).pathname === '/login') {
        throw new Error('redirected to /login: the fake session was not accepted');
      }
      await shot.act?.(page);
      await page.waitForTimeout(800);
      // JPEG keeps the set small enough to serve from the web app's public folder.
      await page.screenshot({
        path: path.join(OUT, `${shot.name}.jpg`),
        type: 'jpeg',
        quality: 85,
      });
      console.log(`ok   ${shot.name}  ${shot.path}`);
    } catch (err) {
      failed++;
      console.log(`FAIL ${shot.name}  ${shot.path}  ${(err as Error).message.split('\n')[0]}`);
    }
    await ctx.close();
  }
  await browser.close();
  console.log(
    `\n${shots.length - failed}/${shots.length} screenshots written to ${path.relative(ROOT, OUT)}`
  );
  if (failed) process.exit(1);
}

main();
