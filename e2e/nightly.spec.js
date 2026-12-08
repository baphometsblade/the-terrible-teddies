// The Nightly: one seeded sitting a night, and a streak that pays card packs
// on paying nights (src/lib/dailyFight.js, NIGHTLY_MILESTONES). The menu's
// tile, the briefing and the result all say the night in the same words,
// read here from the same pure module the app uses.
//
// A win cannot be forced from the browser, so the payout itself is pinned by
// the unit tests (gameStore.test.js, GameBoard.test.jsx). This is the live
// streak a player sees on the way in, the question that names it before it is
// given up, and a lost sitting on the way out.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, bootToMainMenu, SLOW } from './helpers/session.js';
import {
  localDateKey, previousLocalDate, nightlyReturn, nightlyNextLine, NIGHTLY_MILESTONES, NIGHTLY_BADGE_MAX,
} from '../src/lib/dailyFight.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const NIGHT = new Date(2026, 11, 8, 21, 0);
const TONIGHT = localDateKey(NIGHT);
// One win short of the first paying night, read from the table.
const SHORT = NIGHTLY_MILESTONES[0].night - 1;
const LIVE = { dailyKey: previousLocalDate(TONIGHT), dailyResult: 'win', dailyStreak: SHORT, dailyBest: SHORT };
// A three-digit win streak beside the nightly one: the leave question's widest
// realistic body.
const WIN_STREAK = 100;

// Writes over the seeded save and reloads with it (the boot's own seed is an
// init script too, registered first, so this one's fields win).
const seed = async (page, patch) => {
  await page.addInitScript((p) => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    Object.assign(stored.state, p);
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  }, patch);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
};

const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NIGHT);
  await bootToMainMenu(page);
});

test('a live streak is on the line on the menu, and the briefing names the next payout', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const tile = page.locator('[data-dest="nightly"]');
  const badge = page.locator('#menu-badge-nightly');

  // The live streak, and the widest badges the budget allows in each form
  // ("N on the line" up to 99 nights, "N at stake" past it): each on one
  // line, inside its tile, at the narrowest phone.
  for (const streak of [58, 99999, LIVE.dailyStreak]) {
    const record = { ...LIVE, dailyStreak: streak, dailyBest: streak };
    await seed(page, record);
    const said = nightlyReturn(record, TONIGHT).badge;
    expect(said).toContain(String(streak));
    expect(said.length).toBeLessThanOrEqual(NIGHTLY_BADGE_MAX);
    await expect(badge).toHaveText(said);
    await tile.scrollIntoViewIfNeeded();
    await page.waitForTimeout(600); // the tiles rise in; measure where they rest
    const [b, t] = [await badge.boundingBox(), await tile.boundingBox()];
    expect(b.x, `${said}: left edge`).toBeGreaterThanOrEqual(t.x);
    expect(b.x + b.width, `${said}: right edge`).toBeLessThanOrEqual(t.x + t.width);
    expect(b.y + b.height, `${said}: bottom edge`).toBeLessThanOrEqual(t.y + t.height);
    const lineHeight = await badge.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect(b.height, `${said}: one line`).toBeLessThan(2 * lineHeight);
  }
  await expect(badge).toHaveText(`${SHORT} on the line`);

  await page.getByRole('button', { name: 'Nightly', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Nightly' });
  await expect(dialog).toBeVisible(SLOW);
  const next = dialog.locator('[data-nightly-next]');
  await expect(next).toHaveText(nightlyNextLine(LIVE, TONIGHT));
  await expect(next).toContainText('1 to go');

  await page.waitForTimeout(900); // the panel's entrance, so axe reads resting colours
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(tile).toBeFocused();
});

test('a lost sitting sends the player back tomorrow, on the result and on the menu', async ({ page }) => {
  await seed(page, { ...LIVE, cardPacks: 2, currentWinStreak: WIN_STREAK });
  await expect(page.locator('#menu-badge-nightly')).toHaveText(`${SHORT} on the line`);

  await page.getByRole('button', { name: 'Nightly', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Nightly' });
  await expect(dialog).toBeVisible(SLOW);
  await dialog.getByRole('button', { name: 'Take the seat' }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Concede', exact: true }).click();
  // The question names the run the menu just put on the line, beside the win
  // streak. Both named is the body's longest form, so on the shortest phone
  // both answers must still be on screen.
  const leave = page.getByRole('dialog', { name: 'Concede this battle?' });
  await expect(leave).toContainText(
    `your ${WIN_STREAK}-win streak and your ${SHORT}-night Nightly streak end here.`,
  );
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 568 });
  for (const name of ['Keep playing', 'Concede — counts as a loss']) {
    await expect.poll(async () => {
      const box = await leave.getByRole('button', { name }).boundingBox();
      return box && box.y >= 0 && box.y + box.height <= 568;
    }, { message: `${name} on screen at 320x568` }).toBe(true);
  }
  await page.setViewportSize(size);
  await leave.getByRole('button', { name: 'Concede — counts as a loss' }).click();

  const panel = page.getByRole('dialog', { name: 'Defeat' });
  await expect(panel).toBeVisible(SLOW);
  const loss = nightlyReturn({ dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: 0 }, TONIGHT);
  await expect(panel.locator('[data-nightly-return]')).toHaveText(loss.line);
  const menu = panel.getByRole('button', { name: 'Menu', exact: true });
  await expect(menu).toBeFocused();

  await menu.click();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  await expect(page.locator('#menu-badge-nightly')).toHaveText(loss.badge);
  await expect(page.locator('#menu-badge-nightly')).toHaveText('Tomorrow');
  const after = await saved(page);
  expect(after).toMatchObject({ dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: 0, cardPacks: 2 });
});
