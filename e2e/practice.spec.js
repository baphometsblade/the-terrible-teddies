// The way in, after the age door: the cast in words, the live season from
// the server, and one hand with Chuck before an account exists. The hand
// writes the local save. Leaving it asks for the sign-up that keeps the tab.
import AxeBuilder from '@axe-core/playwright';
import { mkdirSync } from 'node:fs';
import { test, expect, stubSupabase, SLOW } from './helpers/session.js';
import { NAUGHTY_LIST_SEASON } from '../src/data/naughtyList.js';
import { PRACTICE } from '../src/lib/practice.js';
import { PUBLIC_TITLE } from '../src/lib/publicCopy.js';
import { SCREEN_TITLES } from '../src/lib/pageTitle.js';
import { floorClock } from '../src/lib/seasonFloorCopy.js';

const ART = '/opt/cursor/artifacts/practice-hand';
const SERVER_NOW = '2026-12-03T00:00:00.000Z';
const ACTIVE = {
  server_now: SERVER_NOW,
  seasons: [{ ...NAUGHTY_LIST_SEASON, status: 'active' }],
};
const VIEWPORTS = [
  { width: 1280, height: 800, name: 'desktop' },
  { width: 390, height: 844, name: 'phone' },
  { width: 320, height: 568, name: 'narrow' },
];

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

test.beforeAll(() => {
  mkdirSync(ART, { recursive: true });
});

test.beforeEach(async ({ page }) => {
  await stubSupabase(page);
  await page.route('**/rest/v1/rpc/open_card_pack**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(ACTIVE),
  }));
});

test('a fresh device can sit one hand, then is asked to keep the tab', async ({ page, pageErrors }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(VIEWPORTS[0]);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
  await expect(page).toHaveTitle(PUBLIC_TITLE);
  await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeFocused();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.reload();
    const signIn = page.getByRole('button', { name: 'Sign In' });
    await expect(signIn).toBeVisible(SLOW);
    const tease = page.locator('[data-season-tease="active"]');
    await expect(tease).toBeVisible(SLOW);
    await expect(tease).toContainText('The Naughty List');
    await expect(tease).toContainText(floorClock('34d 14h'));
    await expect(tease).not.toContainText('odds');
    const cast = page.getByText('Mama Mauls · The Godfluffer · Duke of Dumpsterfire');
    // Desktop draws the fan instead. A 320x568 screen keeps the names for
    // assistive tech and spends the pixels on Sign In.
    if (viewport.width >= 1024 || viewport.height <= 640) await expect(cast).toBeAttached();
    else await expect(cast).toBeVisible();
    const offer = page.getByRole('button', { name: PRACTICE.offer });
    await expect(offer).toBeVisible();
    await expect(page.getByText(PRACTICE.offerNote)).toBeVisible();
    await settle(page);

    const signInBox = await signIn.boundingBox();
    expect(signInBox.y, `Sign In starts above the screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
    expect(signInBox.y + signInBox.height, `Sign In is below the fold at ${viewport.width}`).toBeLessThanOrEqual(viewport.height);
    const offerBox = await offer.boundingBox();
    expect(offerBox.height).toBeGreaterThanOrEqual(44);
    expect(offerBox.width).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `sideways scroll at ${viewport.width}`).toBeLessThanOrEqual(1);
    await axe(page);
    await page.screenshot({ path: `${ART}/signin-${viewport.name}.png`, fullPage: true });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: PRACTICE.offer }).click();
  await expect(page.getByRole('heading', { name: 'Practice battle against Chuck' })).toBeVisible(SLOW);
  await expect(page.locator('[data-practice]')).toHaveText(PRACTICE.chip);
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await expect(page).toHaveTitle(SCREEN_TITLES.game);
  // The opening hand is kept before the coach speaks. A click that removes
  // its own button makes Playwright retry until the test clock runs out, so
  // dispatch the click and then wait for the tip.
  const keep = page.getByRole('button', { name: 'Keep hand' });
  if (await keep.isVisible().catch(() => false)) await keep.dispatchEvent('click');
  await expect(page.locator('[data-first-fight]')).toBeVisible();
  await settle(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible();
    await settle(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `the table runs off at ${viewport.width}`).toBeLessThanOrEqual(1);
    const covered = await page.evaluate(() => {
      const tip = document.querySelector('[data-first-fight]');
      if (!tip) return -1;
      const tipBox = tip.getBoundingClientRect();
      const cards = [...document.querySelectorAll('[data-hand-id]')];
      const hits = cards.filter((card) => {
        const r = card.getBoundingClientRect();
        const overlapX = Math.min(tipBox.right, r.right) - Math.max(tipBox.left, r.left);
        const overlapY = Math.min(tipBox.bottom, r.bottom) - Math.max(tipBox.top, r.top);
        if (overlapX > 0.5 && overlapY > 0.5) return true;
        const points = [
          [r.left + r.width / 2, r.top + Math.min(8, r.height / 2)],
          [r.left + r.width / 2, r.top + r.height / 2],
        ];
        return points.some(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          return hit && (hit === tip || tip.contains(hit));
        });
      });
      return hits.length;
    });
    expect(covered, `the coach covers cards at ${viewport.width}x${viewport.height}`).toBe(0);
    await axe(page);
    await page.screenshot({ path: `${ART}/table-${viewport.name}.png` });
    if (viewport.name === 'phone') await page.screenshot({ path: `${ART}/coach-phone.png` });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Concede' }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
  const result = page.getByRole('dialog', { name: 'Defeat' });
  await expect(result).toBeVisible(SLOW);
  await expect(result.getByRole('button', { name: PRACTICE.keep })).toBeVisible();
  await expect(result.getByText(PRACTICE.result)).toBeVisible();
  await expect(result.getByRole('button', { name: 'Visit Shop' })).toHaveCount(0);
  await settle(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const keep = result.getByRole('button', { name: PRACTICE.keep });
    await expect(keep).toBeVisible();
    await keep.scrollIntoViewIfNeeded();
    await settle(page);
    const keepBox = await keep.boundingBox();
    expect(keepBox.y, `the sign-up is above the screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
    expect(keepBox.y + keepBox.height, `the sign-up is below the fold at ${viewport.width}`).toBeLessThanOrEqual(viewport.height);
    await axe(page);
    await page.screenshot({ path: `${ART}/result-${viewport.name}.png` });
  }

  await result.getByRole('button', { name: PRACTICE.keep }).click();
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
  await expect(page.getByText(PRACTICE.kept)).toBeVisible();
  await expect(page.getByRole('button', { name: PRACTICE.offer })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign Up' })).toBeFocused();

  expect(pageErrors, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`).toEqual([]);
});

test('a device that already belongs to an account is not offered a practice hand', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('terrible-teddies-storage', JSON.stringify({
      state: { ownerUserId: '11111111-1111-4111-8111-111111111111' },
      version: 3,
    }));
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
  await expect(page.getByRole('button', { name: PRACTICE.offer })).toHaveCount(0);
  await expect(page.getByText(PRACTICE.kept)).toHaveCount(0);
});
