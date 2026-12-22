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
import { nightlySpecFor } from '../src/lib/social/nightlyShare.js';
import { SHARE_NOTES } from '../src/lib/social/victoryCard.js';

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

// Stands in for the system share sheet, keeping what it was handed.
const catchShares = (page) => page.evaluate(() => {
  window.__shared = [];
  navigator.share = (data) => {
    window.__shared.push({ text: data.text, url: data.url, files: (data.files || []).length });
    return Promise.resolve();
  };
  navigator.canShare = (data) => Boolean(data && data.files);
});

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
  // What the share must never carry: the night's name and the crew.
  const nightName = (await dialog.getByRole('heading', { level: 2 }).textContent()).trim();
  const crewName = (await dialog.getByText(/^Across the felt: /).textContent()).replace(/^Across the felt: /, '').replace(/\.$/, '');
  await dialog.getByRole('button', { name: 'Take the seat' }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  const turn = Number(/Turn (\d+)/.exec(await page.locator('[data-turn-plaque]').textContent())[1]);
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

  // The sitting can be shown off: the date, the result and the best, with
  // the drawn card and the front door's link, and nothing of the night.
  const share = panel.locator('[data-share-nightly]');
  await expect(share).toBeVisible();
  await expect(share).toHaveAccessibleName(/^Share this Nightly\. Tapped out on turn \d+\. Best \d+\. 18 plus\.$/);
  await catchShares(page);
  await page.waitForTimeout(300); // the card's file is made when it is drawn
  await share.click();
  await expect(panel.locator('[data-share-note]')).toHaveText(SHARE_NOTES.shared);
  const [sent] = await page.evaluate(() => window.__shared);
  const booked = { dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: 0, dailyBest: SHORT };
  expect(sent.url).toBe(nightlySpecFor(booked, TONIGHT).url);
  expect(sent.files).toBe(1);
  expect(sent.text).toBe(nightlySpecFor(booked, TONIGHT, { turn, health: 0 }).shareText);
  for (const secret of [nightName, crewName]) expect(sent.text).not.toContain(secret);

  // At the shortest phones Share sits beside Menu, both whole targets, and
  // nothing scrolls sideways.
  const desk = page.viewportSize();
  for (const phone of [{ width: 320, height: 568 }, { width: 375, height: 553 }]) {
    await page.setViewportSize(phone);
    await menu.scrollIntoViewIfNeeded();
    const [m, s] = [await menu.boundingBox(), await share.boundingBox()];
    expect(Math.abs(m.y - s.y), `${phone.width}: one row`).toBeLessThanOrEqual(1);
    for (const box of [m, s]) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
    }
    expect(await page.evaluate(() => (
      document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    )), `${phone.width}: sideways scroll`).toBe(false);
  }
  await page.setViewportSize(desk);

  await menu.click();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  await expect(page.locator('#menu-badge-nightly')).toHaveText(loss.badge);
  await expect(page.locator('#menu-badge-nightly')).toHaveText('Tomorrow');
  const after = await saved(page);
  expect(after).toMatchObject({ dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: 0, cardPacks: 2 });

  // The briefing for the sat night offers the same share, and no second seat.
  await page.getByRole('button', { name: 'Nightly', exact: true }).click();
  const sat = page.getByRole('dialog', { name: 'Nightly' });
  await expect(sat.locator('[data-share-nightly]')).toBeVisible(SLOW);
  await expect(sat.getByRole('button', { name: 'Take the seat' })).toHaveCount(0);
  await page.waitForTimeout(900); // the panel's entrance, so axe reads resting colours
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([]);
  await sat.locator('[data-share-nightly]').click();
  await expect(sat.locator('[data-share-note]')).toHaveText(SHARE_NOTES.shared);
  const shares = await page.evaluate(() => window.__shared);
  expect(shares.at(-1).text).toBe(nightlySpecFor(after, TONIGHT).shareText);
  await page.keyboard.press('Escape');
  await expect(sat).toHaveCount(0);
  await expect(page.locator('[data-dest="nightly"]')).toBeFocused();
});

test('a shared Nightly link opens tonight\'s briefing for a signed-in player, and leaves the address clean', async ({ page }) => {
  const link = new URL(nightlySpecFor({ dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 1, dailyBest: 1 }, TONIGHT).url);
  await page.goto(`/${link.search}`);
  const dialog = page.getByRole('dialog', { name: 'Nightly' });
  await expect(dialog).toBeVisible(SLOW);
  await expect(dialog.getByRole('button', { name: 'Take the seat' })).toBeVisible();
  // Only the campaign tags stay, for the counter that reads them later in the
  // boot (settledAddress in src/lib/arrival.js).
  expect([...new URL(page.url()).searchParams.keys()]).toEqual(['utm_source', 'utm_medium']);
});
