// The Naughty List once the server has opened it. The laptop clock is not
// what opens the packs: this stub says active, and the page has to show the
// close, the list, and the weight. The shut-door spec stays in
// season-banner.spec.js.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, stubSupabase, seedSignedIn, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';
import { NAUGHTY_LIST_SEASON } from '../src/data/naughtyList.js';
import { floorClock, floorPacks, floorProgress, weightLine } from '../src/lib/seasonFloorCopy.js';
import { peekLine } from '../src/lib/seasonDoorCopy.js';

const SERVER_NOW = '2026-12-03T00:00:00.000Z';
const ACTIVE = {
  server_now: SERVER_NOW,
  seasons: [{ ...NAUGHTY_LIST_SEASON, status: 'active' }],
};
const HELD = ['xm-desk', 'xm-holly', 'xm-nog', 'xm-santa'];

const settle = async (page) => {
  await page.waitForFunction(
    () => document.getAnimations().every((animation) => animation.playState !== 'running'),
    null,
    { timeout: 5_000 },
  ).catch(() => {});
  await page.waitForTimeout(400);
};

const axe = async (page) => {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
};

test.beforeEach(async ({ page }) => {
  await stubSupabase(page);
  await page.route('**/rest/v1/rpc/open_card_pack**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(ACTIVE),
  }));
  await seedSignedIn(page);
  await page.addInitScript((held) => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    const starters = [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42];
    stored.state.ownedCards = [...starters, ...held];
    stored.state.seasonQuest = { seasonId: 'naughty-list', wins: 1, cards: 3, packs: 0, claimed: [] };
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  }, HELD);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
});

test('counts down to the close and shows who is already on the list', async ({ page }) => {
  const banner = page.getByRole('region', { name: 'The Naughty List' });
  await expect(banner).toBeVisible(SLOW);
  await expect(banner).toHaveAttribute('data-season-state', 'active');
  await expect(banner.locator('[data-season-clock]')).toHaveText(floorClock('34d 14h'));
  await expect(banner.locator('[data-season-progress]')).toHaveText(floorProgress(4, 10));
  await expect(banner).not.toContainText('Same odds');
  await expect(banner).not.toContainText(peekLine(10));
});

test('the shop names the weight, the ten, and a quest that is ready', async ({ page }) => {
  await page.getByRole('button', { name: 'The Naughty List', exact: true }).click();
  const shop = page.getByRole('dialog', { name: 'Shop' });
  await expect(shop).toBeVisible(SLOW);
  const panel = shop.locator('[data-season-state="active"]');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(floorPacks(NAUGHTY_LIST_SEASON.pack_weight_boost));
  await expect(panel).toContainText(weightLine(3));
  await expect(panel).toContainText(floorProgress(4, 10));
  await expect(panel).toContainText('Sleazy Santa');
  await expect(panel).toContainText('On your list');
  await expect(panel).toContainText('Not yet');
  await expect(panel).not.toContainText(peekLine(10));
  await expect(panel.getByRole('button', { name: 'Take Stay for the speech' })).toBeVisible();
  await expect(panel.locator('img')).toHaveCount(10);

  await shop.getByRole('button', { name: 'Card Packs', exact: true }).click();
  await shop.getByRole('button', { name: 'View odds' }).click();
  const odds = page.getByRole('dialog', { name: 'Pack odds' });
  await expect(odds).toBeVisible();
  await expect(odds).toContainText(weightLine(3));
  await page.getByRole('button', { name: 'Close pack odds' }).click();
});

test('the album can show just the list, and the notches count it', async ({ page }) => {
  await page.getByRole('button', { name: 'Collection', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Card Collection' })).toBeVisible(SLOW);
  const party = page.locator('#collection-filter-party');
  await expect(party).toBeVisible();
  await page.getByRole('button', { name: 'The List', exact: true }).click();
  await expect(page.getByRole('button', { name: 'View Under-Desk Uma' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'View Sleazy Santa' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'View Reply-All Rita' })).toHaveCount(0);

  await page.getByRole('button', { name: 'The notches', exact: true }).click();
  await expect(page.locator('[data-season-progress]')).toHaveText(floorProgress(4, 10));
  await expect(page.getByRole('heading', { name: 'The Naughty List' })).toBeVisible();
  await expect(page.getByText('Reply-All Rita')).toBeVisible();
});

test('fits the desk and the phone, and has no WCAG 2.1 A/AA violations', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const shots = [
    { width: 1280, height: 800, name: 'desktop' },
    { width: 390, height: 844, name: 'phone' },
    { width: 320, height: 568, name: 'narrow' },
  ];

  for (const viewport of shots) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.reload();
    const banner = page.getByRole('region', { name: 'The Naughty List' });
    await expect(banner).toBeVisible(SLOW);
    await expect(banner.locator('[data-season-clock]')).toHaveText(floorClock('34d 14h'));
    await settle(page);

    const battle = page.getByRole('button', { name: 'Battle', exact: true });
    const cta = await battle.boundingBox();
    expect(cta.y + cta.height, `Battle is below the fold at ${viewport.width}`).toBeLessThanOrEqual(viewport.height);
    const box = await banner.boundingBox();
    expect(box.y, 'the banner covers Battle').toBeGreaterThanOrEqual(cta.y + cta.height - 1);
    expect(box.x + box.width, 'banner runs off the right edge').toBeLessThanOrEqual(viewport.width + 1);
    const button = await page.getByRole('button', { name: 'The Naughty List', exact: true }).boundingBox();
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.width).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `sideways scroll at ${viewport.width}`).toBeLessThanOrEqual(1);
    await axe(page);
    await page.screenshot({ path: artifactPath(testInfo, 'season-live', `menu-${viewport.name}.png`), fullPage: true });

    await page.getByRole('button', { name: 'The Naughty List', exact: true }).click();
    const shop = page.getByRole('dialog', { name: 'Shop' });
    await expect(shop.locator('[data-season-state="active"]')).toBeVisible(SLOW);
    await settle(page);
    const shopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(shopOverflow, `shop runs off at ${viewport.width}`).toBeLessThanOrEqual(1);
    await axe(page);
    await shop.locator('[data-season-state="active"]').screenshot({ path: artifactPath(testInfo, 'season-live', `shop-${viewport.name}.png`) });
    await page.getByRole('button', { name: 'Close shop' }).click();
    await expect(shop).toBeHidden();

    await page.getByRole('button', { name: 'Collection', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Card Collection' })).toBeVisible(SLOW);
    await page.getByRole('button', { name: 'The List', exact: true }).click();
    await expect(page.getByRole('button', { name: 'View Under-Desk Uma' })).toBeVisible(SLOW);
    await settle(page);
    const listOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(listOverflow, `collection runs off at ${viewport.width}`).toBeLessThanOrEqual(1);
    await axe(page);
    await page.screenshot({ path: artifactPath(testInfo, 'season-live', `collection-${viewport.name}.png`), fullPage: true });

    await page.getByRole('button', { name: 'The notches', exact: true }).click();
    await expect(page.locator('[data-season-progress]')).toHaveText(floorProgress(4, 10));
    await settle(page);
    await axe(page);
    await page.screenshot({ path: artifactPath(testInfo, 'season-live', `notches-${viewport.name}.png`), fullPage: true });
  }
});
