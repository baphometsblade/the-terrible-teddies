// Tonight's door on the live Naughty List. The laptop clock does not open
// it: the stub is the server. A second claim is the same purse, so the
// coins move once.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, stubSupabase, seedSignedIn, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';
import { NAUGHTY_LIST_SEASON } from '../src/data/naughtyList.js';
import { PARTY_BUTTON, PARTY_DOOR_COINS, PARTY_DONE, PARTY_SEE, partyShut } from '../src/lib/partyDoor.js';

const OPEN = {
  ok: true,
  open: true,
  season_id: 'naughty-list',
  door_date: '2026-12-05',
  night: 5,
  nights: 37,
  coins: PARTY_DOOR_COINS,
  fresh: false,
  purse: 0,
  opened: [],
};
const CLAIMED = {
  ...OPEN,
  fresh: true,
  purse: PARTY_DOOR_COINS,
  opened: ['2026-12-05'],
};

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
    json: {
      server_now: '2026-12-05T02:00:00.000Z',
      seasons: [{ ...NAUGHTY_LIST_SEASON, status: 'active' }],
    },
  }));
  await seedSignedIn(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
});

test('a signed-in player opens tonight once, on every phone', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  let claimed = false;
  await page.route('**/rest/v1/rpc/party_door_view**', (route) => route.fulfill({
    json: claimed ? CLAIMED : OPEN,
  }));
  await page.route('**/rest/v1/rpc/claim_party_door**', (route) => {
    claimed = true;
    return route.fulfill({ json: CLAIMED });
  });

  const shots = [
    { width: 1280, height: 800, name: 'desktop' },
    { width: 390, height: 844, name: 'phone' },
    { width: 320, height: 568, name: 'narrow' },
  ];

  for (const viewport of shots) {
    claimed = false;
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.reload();
    const banner = page.getByRole('region', { name: 'The Naughty List' });
    await expect(banner).toBeVisible(SLOW);
    await expect(banner.locator('[data-party-door]')).toHaveText(partyShut(5, 37));
    const see = banner.getByRole('button', { name: PARTY_SEE, exact: true });
    await expect(see).toBeVisible();
    const seeBox = await see.boundingBox();
    expect(seeBox.height).toBeGreaterThanOrEqual(44);
    expect(seeBox.width).toBeGreaterThanOrEqual(44);
    await settle(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `menu runs off at ${viewport.width}`).toBeLessThanOrEqual(1);
    await axe(page);
    await page.screenshot({ path: artifactPath(testInfo, 'party-door', `menu-${viewport.name}.png`), fullPage: true });

    await see.click();
    const shop = page.getByRole('dialog', { name: 'Shop' });
    await expect(shop).toBeVisible(SLOW);
    const door = shop.locator('[data-party-door]');
    await expect(door).toBeVisible();
    await expect(door).toContainText('Night 5 of 37.');
    await expect(door).toContainText(`${PARTY_DOOR_COINS} coins. Once.`);
    const open = door.getByRole('button', { name: PARTY_BUTTON, exact: true });
    const openBox = await open.boundingBox();
    expect(openBox.height).toBeGreaterThanOrEqual(44);
    await settle(page);
    const shopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(shopOverflow, `shop runs off at ${viewport.width}`).toBeLessThanOrEqual(1);
    await axe(page);
    await door.screenshot({ path: artifactPath(testInfo, 'party-door', `door-${viewport.name}.png`) });

    if (viewport.name === 'desktop') {
      await open.click();
      await expect(door).toContainText(PARTY_DONE);
      await expect(door.getByRole('button', { name: PARTY_BUTTON })).toHaveCount(0);
      await expect(page.getByRole('banner').getByText('1,274')).toBeVisible();
      await expect(page.getByText('1,314')).toHaveCount(0);
      await settle(page);
      await axe(page);
      await door.screenshot({ path: artifactPath(testInfo, 'party-door', 'door-claimed-desktop.png') });
    }
    await page.getByRole('button', { name: 'Close shop' }).click();
    await expect(shop).toBeHidden();
  }
});

test("a dropped read does not hide tonight's door: the menu asks again", async ({ page }) => {
  test.setTimeout(90_000);
  let asked = 0;
  await page.route('**/rest/v1/rpc/party_door_view**', (route) => {
    asked += 1;
    // The first two reads never reach the house, as on a phone between
    // towers. Each used to read as "no door tonight", and nothing asked
    // again until Brisbane midnight or a reload.
    if (asked <= 2) return route.abort('failed');
    return route.fulfill({ json: OPEN });
  });
  await page.reload();
  const banner = page.getByRole('region', { name: 'The Naughty List' });
  await expect(banner).toBeVisible(SLOW);
  await expect(banner.locator('[data-party-door]')).toHaveText(partyShut(5, 37), { timeout: 30_000 });
  expect(asked).toBeGreaterThanOrEqual(3);
});
