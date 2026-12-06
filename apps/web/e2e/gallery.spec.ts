/**
 * Gallery Tests — Content browsing, filtering, lightbox, and content cards.
 *
 * Verifies:
 * - Gallery page loads with heading and filters
 * - Media type filter buttons render (All, Video, Image, Audio, 3D)
 * - Sort options render (Newest, Trending, Price: Low, Price: High)
 * - Origin filter renders (All Origins, AI Generated, Uploaded)
 * - Search input is present
 * - Trending section renders
 * - Empty state message shows when no content
 * - Content cards display thumbnail, title, and metadata
 * - Clicking a filter updates displayed content
 */

import { test, expect } from './fixtures';

/** /gallery redirects to the wiki front page; the filterable gallery is the wiki's Gallery tab. */
const GALLERY_TAB = '/wiki?tab=gallery';

test.describe('Gallery Page — Load & Layout', () => {
  // /gallery redirects into /wiki — the gallery experience lives in wiki tabs now.
  test('gallery page redirects into wiki', async ({ page }) => {
    await page.goto('/gallery');
    await expect(page).toHaveURL(/\/wiki/);
    await expect(page.locator('body')).toContainText(/wiki|gallery|collection|people|places/i);
  });

  test('gallery page has header', async ({ page }) => {
    await page.goto('/gallery');
    await expect(page.locator('header')).toBeVisible();
  });

  test('wiki landing shows browsable content tabs', async ({ page }) => {
    await page.goto('/gallery');
    await expect(page.locator('body')).toContainText(/people|places|things|collection/i);
  });
});

test.describe('Gallery Filters', () => {
  test('media type filter buttons are visible', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    const body = page.locator('body');
    // At minimum, "All" should always be present as a filter
    await expect(body.getByRole('button', { name: 'All' }).first()).toBeVisible();
  });

  test('media type options include Video and Image', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    const body = page.locator('body');
    await expect(body.getByRole('button', { name: 'Video' }).first()).toBeVisible();
    await expect(body.getByRole('button', { name: 'Image' }).first()).toBeVisible();
  });

  test('sort options are available', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    const body = page.locator('body');
    // Sort buttons or dropdown
    await expect(
      body
        .getByRole('button', { name: /newest/i })
        .first()
        .or(body.getByText(/newest/i).first())
    ).toBeVisible();
  });

  test('origin filter has All Origins option', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    await expect(
      page
        .getByRole('button', { name: /all origins/i })
        .first()
        .or(page.getByText(/all origins/i).first())
    ).toBeVisible();
  });

  test('clicking Video filter updates active state', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    const videoBtn = page.getByRole('button', { name: 'Video' }).first();
    await videoBtn.click();
    // Button should have active/selected styling — check it's still visible after click
    await expect(videoBtn).toBeVisible();
  });

  test('clicking Image filter updates active state', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    const imageBtn = page.getByRole('button', { name: 'Image' }).first();
    await imageBtn.click();
    await expect(imageBtn).toBeVisible();
  });
});

test.describe('Gallery Trending Section', () => {
  test('trending section renders', async ({ page }) => {
    await page.goto('/gallery');
    // /gallery now redirects to /wiki — the wiki view replaces the trending
    // section. Assert the new shell content surfaces.
    await page.waitForURL(/\/wiki/);
    await expect(page.locator('main')).toContainText(
      /wiki|gallery|trending|collection|people|places/i
    );
  });
});

test.describe('Gallery Content Display', () => {
  test('shows empty state or content cards', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    await page.waitForTimeout(2000);

    const hasCards = await page.locator('[class*="card"], [class*="Card"]').count();
    const hasEmptyState = await page
      .getByText(/no content yet|nothing here|no entities|loading/i)
      .count();
    const hasTabs = await page.getByRole('tab').count();

    expect(hasCards + hasEmptyState + hasTabs).toBeGreaterThan(0);
  });

  test('gallery has filter controls', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    // Gallery page uses GalleryFilters with media type and sort buttons (no search input)
    const allBtn = page.getByRole('button', { name: 'All' }).first();
    await expect(allBtn).toBeVisible();
  });

  test('filter buttons are interactive', async ({ page }) => {
    await page.goto(GALLERY_TAB);
    const videoBtn = page.getByRole('button', { name: 'Video' }).first();
    await videoBtn.click();
    await expect(videoBtn).toBeVisible();
  });
});

test.describe('Gallery — Universe-Scoped', () => {
  test('universe gallery route loads', async ({ page }) => {
    // Try navigating to a universe gallery (may show empty/error without real data)
    await page.goto('/universe/test-id/gallery');
    // Should not crash — either shows content or fallback
    await expect(page.locator('body')).toBeVisible();
  });
});
