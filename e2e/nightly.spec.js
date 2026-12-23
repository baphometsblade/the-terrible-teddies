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
  dailyFightFor, localDateKey, previousLocalDate, nightlyReturn, nightlyNextLine, MODIFIERS, NIGHTLY_MILESTONES, NIGHTLY_BADGE_MAX,
} from '../src/lib/dailyFight.js';
import { clockWords, comingNights, lookFor, shiftKey, untilNextNight } from '../src/lib/nightlyPoster.js';
import { NAUGHTY_CREW, NAUGHTY_LIST_SEASON } from '../src/data/naughtyList.js';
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
  const tile = page.locator('[data-dest="nightly"]');
  const badge = page.locator('#menu-badge-nightly');

  // The live streak, and the widest badges the budget allows in each form
  // ("N on the line" up to 99 nights, "N at stake" past it): each on one
  // line, inside its tile, at the narrowest phone. And at 360, where a tile
  // takes its full padding, with the text set to its largest: the longest one
  // ran past the tile's edge there, which cuts it off.
  for (const [streak, width, textSize] of [
    [58, 360, 'larger'], [58, 320, 'default'], [99999, 320, 'default'], [LIVE.dailyStreak, 320, 'default'],
  ]) {
    await page.setViewportSize({ width, height: 568 });
    const record = { ...LIVE, dailyStreak: streak, dailyBest: streak };
    await seed(page, { ...record, textSize });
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

// The first evening after NIGHT for each rule, so every poster is hung once.
const EVENINGS = MODIFIERS.map(({ id }) => {
  for (let day = 0; ; day += 1) {
    const evening = new Date(2026, 11, 8 + day, 21, 0);
    if (dailyFightFor(evening).modifier.id === id) return evening;
  }
});

const openBriefing = async (page) => {
  await page.getByRole('button', { name: 'Nightly', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Nightly' });
  await expect(dialog).toBeVisible(SLOW);
  return dialog;
};

// Whole, on screen, and what a finger there would press.
const inReach = (button) => button.evaluate((el) => {
  const box = el.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return box.top >= 0 && box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth
    && box.height >= 44 && el.contains(hit);
});

const sideways = (page) => page.evaluate(() => {
  const dialog = document.querySelector('[role="dialog"][aria-label="Nightly"]');
  const root = document.documentElement;
  return root.scrollWidth > root.clientWidth + 1 || dialog.scrollWidth > dialog.clientWidth + 1;
});

test('every night hangs its own poster, and the shortest phone reads the rule and reaches the seat', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  for (const evening of EVENINGS) {
    const { modifier, crew } = dailyFightFor(evening);
    const look = lookFor(modifier);
    await page.clock.setFixedTime(evening);
    const dialog = await openBriefing(page);
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(modifier.name);
    await expect(dialog.getByText(`Across the felt: ${crew.name}.`)).toBeVisible();
    await expect(dialog.locator('[data-nightly-stamp]')).toHaveText(look.stamp);

    // Three of the crew, in their own card art and not the emoji it falls
    // back to.
    const art = dialog.locator('[data-poster-bear] img');
    await expect(art).toHaveCount(3);
    await expect.poll(() => art.evaluateAll((imgs) => imgs.every((img) => img.complete && img.naturalWidth > 0)), {
      message: `${modifier.id}: the art loads`,
    }).toBe(true);

    // Nothing scrolled: the seat is whole and hittable, and the rule itself
    // is above it.
    const seat = dialog.getByRole('button', { name: 'Take the seat' });
    await expect.poll(() => inReach(seat), { message: `${modifier.id}: the seat` }).toBe(true);
    expect(await dialog.evaluate((el) => el.scrollTop)).toBe(0);
    const rule = await dialog.locator('[data-daily-rules]').boundingBox();
    const foot = await seat.boundingBox();
    expect(rule.y + rule.height, `${modifier.id}: the rule clears the seat`).toBeLessThanOrEqual(foot.y);
    expect(await sideways(page), `${modifier.id}: sideways scroll`).toBe(false);

    // The small line and the stamp are one line each, inside the sheet.
    for (const part of ['[data-nightly-heading]', '[data-nightly-stamp]']) {
      const line = dialog.locator(part);
      const [box, sheet] = [await line.boundingBox(), await dialog.locator('[data-poster]').boundingBox()];
      expect(box.x, `${modifier.id} ${part}`).toBeGreaterThanOrEqual(sheet.x);
      expect(box.x + box.width, `${modifier.id} ${part}`).toBeLessThanOrEqual(sheet.x + sheet.width);
      expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight < 2 * parseFloat(getComputedStyle(el).lineHeight)), `${modifier.id} ${part}: one line`).toBe(true);
    }

    await page.waitForTimeout(500); // the art and the stamp come to rest before axe reads them
    const results = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(AXE_TAGS).analyze();
    expect(results.violations.map((v) => `${modifier.id} ${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

test('the poster fits every size of screen, open and sat, with the last row in reach', async ({ page }) => {
  const SCREENS = [
    { width: 320, height: 568 }, { width: 360, height: 640 }, { width: 375, height: 553 }, { width: 390, height: 844 },
    { width: 640, height: 360 }, { width: 667, height: 375 }, { width: 844, height: 390 },
    { width: 768, height: 1024 }, { width: 1366, height: 768 },
  ];
  // The widest numbers the row can hold are a hand-edited save's.
  for (const record of [
    { ...LIVE, dailyStreak: 99999, dailyBest: 99999 },
    { dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 6, dailyBest: 12 },
  ]) {
    await seed(page, record);
    const dialog = await openBriefing(page);
    const last = record.dailyKey === TONIGHT
      ? dialog.locator('[data-share-nightly]')
      : dialog.getByRole('button', { name: 'Take the seat' });
    for (const size of SCREENS) {
      const at = `${size.width}x${size.height}, ${record.dailyKey === TONIGHT ? 'sat' : 'open'}`;
      await page.setViewportSize(size);
      await expect.poll(() => inReach(last), { message: `${at}: the last row` }).toBe(true);
      await expect.poll(() => inReach(dialog.getByRole('button', { name: 'Close nightly' })), { message: `${at}: Close` }).toBe(true);
      expect(await sideways(page), `${at}: sideways scroll`).toBe(false);
      // The night's own name is on the first screen, whichever way up.
      const name = await dialog.getByRole('heading', { level: 2 }).boundingBox();
      expect(name.y + name.height, `${at}: the night's name`).toBeLessThanOrEqual((await last.boundingBox()).y);
      // No number of the run is wider than its night.
      expect(await dialog.locator('[data-night][data-state]').evaluateAll((cells) => cells.every((cell) => (
        [...cell.children].every((el) => el.classList.contains('sr-only') || el.getBoundingClientRect().width <= cell.getBoundingClientRect().width + 0.5)
      ))), `${at}: the run`).toBe(true);
    }
    // Scrolled to the end, the button covers none of what is above it.
    await page.setViewportSize({ width: 320, height: 568 });
    // Settings' larger text (index.css) grows the row and not the phone: the
    // nights still stand apart.
    await page.evaluate(() => { document.documentElement.dataset.text = 'larger'; });
    const nights = await dialog.locator('[data-night][data-state] > .rounded-full').evaluateAll((els) => els.map((el) => {
      const { left, right } = el.getBoundingClientRect();
      return { left, right };
    }));
    expect(nights).toHaveLength(7);
    expect(nights.filter(({ left }, i) => i > 0 && left < nights[i - 1].right - 0.1), 'the run in larger text').toEqual([]);
    await page.evaluate(() => { document.documentElement.dataset.text = 'default'; });
    await dialog.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const above = await dialog.locator('[data-nightly-foot]').evaluate((foot) => {
      const box = foot.previousElementSibling.getBoundingClientRect();
      return box.bottom - foot.querySelector('button').getBoundingClientRect().top;
    });
    expect(above, 'the end of the briefing clears the last row').toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

// The last row sticks to the bottom of the screen, which on an installed
// iPhone is under the home indicator (responsive.spec.js has the insets).
test('installed on an iPhone, Close is below the clock and the seat above the home indicator', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } });
  const dialog = await openBriefing(page);
  const seat = dialog.getByRole('button', { name: 'Take the seat' });
  const close = await dialog.getByRole('button', { name: 'Close nightly' }).boundingBox();
  expect(close.y).toBeGreaterThanOrEqual(59);
  for (const end of [false, true]) {
    if (end) await dialog.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(() => inReach(seat)).toBe(true);
    const box = await seat.boundingBox();
    expect(box.y + box.height, end ? 'scrolled to the end' : 'as it opens').toBeLessThanOrEqual(844 - 34);
  }
  // Nothing of the poster shows through under the button.
  await dialog.evaluate((el) => { el.scrollTop = 0; });
  expect(await dialog.evaluate((el) => (
    el.querySelector('[data-nightly-foot]').contains(document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 4))
  ))).toBe(true);
});

test('the run, the clock and the nights to come say what the calendar says', async ({ page }) => {
  await page.route('**/rest/v1/rpc/open_card_pack**', (route) => route.fulfill({
    json: { server_now: NIGHT.toISOString(), seasons: [{ ...NAUGHTY_LIST_SEASON, status: 'active' }] },
  }));
  await seed(page, LIVE);
  // The party is on, so its crew has the table: tonight's poster is theirs.
  const dialog = await openBriefing(page);
  await expect(dialog.getByText(`Across the felt: ${NAUGHTY_CREW.name}.`)).toBeVisible(SLOW);
  await expect(dialog.locator('[data-poster-bear="xm-santa"] img')).toBeVisible();

  await expect(dialog.locator('[data-nightly-clock]')).toHaveText(`Seat closes in ${clockWords(untilNextNight(NIGHT))}`);
  const run = dialog.getByRole('list', { name: 'This run, night by night' }).getByRole('listitem');
  await expect(run).toHaveCount(7);
  await expect(run.nth(SHORT - 1)).toContainText('won.');
  await expect(run.nth(SHORT)).toContainText(/tonight: not played yet\. Pays /);

  const coming = comingNights(TONIGHT, { loaded: true, serverNow: NIGHT.toISOString(), seasons: [{ ...NAUGHTY_LIST_SEASON, status: 'active' }] });
  for (const night of coming) {
    expect(night.crew).toBe(NAUGHTY_CREW.name);
    const row = dialog.locator(`[data-coming="${night.key}"]`);
    await expect(row).toContainText(night.modifier.name);
    await expect(row).toContainText(night.modifier.rules);
    await expect(row.locator('[data-coming-crew]')).toHaveText(night.crew);
  }
});

test('midnight takes the old poster down, and the new night has a seat', async ({ page }) => {
  const next = new Date(2026, 11, 9, 0, 0, 1);
  // Tonight is already sat, so there is a share and no seat until midnight.
  await page.clock.setFixedTime(new Date(2026, 11, 8, 23, 59, 57));
  await seed(page, { dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 1, dailyBest: 1 });
  const dialog = await openBriefing(page);
  await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(dailyFightFor(NIGHT).modifier.name);
  await expect(dialog.locator('[data-nightly-clock]')).toHaveText('Next fight in 3s');
  await expect(dialog.getByRole('button', { name: 'Take the seat' })).toHaveCount(0);

  await page.clock.setFixedTime(next);
  await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(dailyFightFor(next).modifier.name);
  await expect(dialog.locator('[data-nightly-clock]')).toHaveText('Seat closes in 23h 59m');
  await expect(dialog.locator('[data-share-nightly]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Take the seat' }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Concede', exact: true }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
  await expect(page.getByRole('dialog', { name: 'Defeat' })).toBeVisible(SLOW);
  expect(await saved(page)).toMatchObject({ dailyKey: shiftKey(TONIGHT, 1), dailyResult: 'loss' });
});
