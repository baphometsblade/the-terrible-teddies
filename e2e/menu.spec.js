// The menu's shape (Battle first, the tiles in groups with no hole in any row)
// and its Tonight strip: what it says is really there, each thing a press from
// where it happens, and gone once it is done.
import { test, expect, bootToMainMenu, quietChallenges, SLOW } from './helpers/session.js';
import { getCurrentSeason } from '../src/utils/season.js';
import { localDateKey } from '../src/lib/dailyFight.js';
import { LEVEL_TRACK } from '../src/lib/levelTrack.js';
import { PLAQUES } from '../src/lib/plaques.js';
import { STORY_CHAPTERS } from '../src/lib/storyCampaign.js';
import { payWords, QUIET_LINES } from '../src/lib/tonight.js';
import { evergreenCards } from '../src/data/seasonsCatalog.js';
import { CARD_RARITY } from '../src/data/cardRarity.js';

// A Wednesday at noon, on the player's own clock: no Stag Do, no Happy Hour,
// nothing on in the back.
const NOON = new Date(2026, 11, 2, 12);
const KEY = 'terrible-teddies-storage';

// A save with nothing waiting anywhere, and what the test adds to it. The
// shared boot writes its own save on every load, so this goes on top of that.
const settled = {
  lastLoginDate: NOON.toDateString(), totalBattles: 9, totalWins: 4, level: 1, packOpens: 1,
  dailyKey: localDateKey(NOON), dailyResult: 'loss', dailyStreak: 0,
  seasonKey: getCurrentSeason(NOON).key, seasonXP: 0, claimedBattlePassRewards: { free: [1], premium: [] },
  cardPacks: 0, premiumPacks: 0, legendaryPacks: 0, claimedChapters: STORY_CHAPTERS.map((row) => row.id),
  claimedPlaques: PLAQUES.map((row) => row.id),
  ...quietChallenges(NOON),
};
const boot = async (page, patch = {}) => {
  await page.clock.install({ time: NOON });
  await bootToMainMenu(page);
  await page.addInitScript(([key, p]) => {
    const save = JSON.parse(localStorage.getItem(key));
    Object.assign(save.state, p);
    localStorage.setItem(key, JSON.stringify(save));
  }, [KEY, { ...settled, ...patch }]);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
};
const strip = (page) => page.getByRole('region', { name: 'Tonight' });
const tile = (page, name) => page.getByRole('button', { name, exact: true });
const coins = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).state.coins, KEY);

test('something owed in the back is on the strip and the tile, one press away, and gone once it is taken', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const first = LEVEL_TRACK[0]; // coins, and no pack to open afterwards
  await boot(page, { level: first.level });
  const owed = strip(page).getByRole('button');
  await expect(owed).toHaveCount(1);
  await expect(owed).toHaveAccessibleName(`Level ${first.level} pays out back`);
  await expect(owed).toHaveAccessibleDescription(new RegExp(`^${payWords(first)}\\. `));
  await expect(tile(page, 'Back Room')).toHaveAccessibleDescription('1 ready');

  const before = await coins(page);
  await owed.focus();
  await page.keyboard.press('Enter');
  const room = page.getByRole('dialog', { name: 'The back room' });
  await expect(room).toBeVisible(SLOW);
  await room.getByRole('button', { name: `Take level ${first.level}`, exact: true }).click();
  await expect.poll(() => coins(page)).toBe(before + first.coins);
  await page.keyboard.press('Escape');
  await expect(room).toHaveCount(0);

  // Nothing left: the House says so, in the strip's place, and the focus is
  // there rather than on <body>.
  const quiet = strip(page).locator('[data-tonight-quiet]');
  await expect(quiet).toBeFocused();
  expect(QUIET_LINES).toContain(await quiet.textContent());
  await expect(strip(page).getByRole('button')).toHaveCount(0);
  await expect(tile(page, 'Back Room')).toHaveAccessibleDescription('');
});

test('the strip has three things at most, the most pressing first, and each opens where it happens', async ({ page }) => {
  await boot(page, { lastLoginDate: new Date(2026, 11, 1).toDateString(), dailyKey: null, dailyResult: null, level: LEVEL_TRACK[2].level, cardPacks: 1 });
  // An unclaimed gift opens Daily Rewards by itself on the way in; the menu
  // has the same thing to say once that is waved away.
  const rewards = page.getByRole('dialog', { name: 'Daily Rewards' });
  await expect(async () => {
    await page.clock.runFor(1000);
    await expect(rewards).toBeVisible({ timeout: 500 });
  }).toPass(SLOW);
  await page.keyboard.press('Escape');
  await expect(rewards).toHaveCount(0);

  const items = strip(page).getByRole('button');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveAccessibleName('Today’s gift is unclaimed');
  await expect(items.nth(1)).toHaveAccessibleName('3 things owed out back');
  await expect(items.nth(2)).toHaveAccessibleName('Sit tonight’s Nightly');
  for (const [i, name] of [[0, 'Daily Rewards'], [1, 'The back room'], [2, 'Nightly']]) {
    await items.nth(i).click();
    const dialog = page.getByRole('dialog', { name });
    await expect(dialog).toBeVisible(SLOW);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // Nothing was taken, so the press's own button still has the focus.
    await expect(items.nth(i)).toBeFocused();
  }
});

test('a finished set opens the Collection at its sets, where the claim is', async ({ page }) => {
  // The table's keys are strings; a card filed under a number is owned by it.
  const commons = Object.keys(CARD_RARITY).filter((id) => CARD_RARITY[id] === 'common')
    .map((id) => ({ id: Number(id) || id }));
  await boot(page, { ownedCards: evergreenCards(commons).map((card) => card.id) });
  const owed = strip(page).getByRole('button', { name: 'A full set to claim', exact: true });
  await expect(owed).toBeVisible(SLOW);
  await expect(tile(page, 'Collection')).toHaveAccessibleDescription('1 ready');
  const before = await coins(page);
  await owed.click();
  const claim = page.getByRole('button', { name: /^Claim/ }).first();
  await expect(claim).toBeVisible(SLOW);
  await claim.click();
  await expect.poll(() => coins(page)).toBeGreaterThan(before);
  await page.getByRole('button', { name: '← Menu' }).click();
  await expect(tile(page, 'Collection')).toHaveAccessibleDescription('', SLOW);
  await expect(strip(page).getByRole('button', { name: 'A full set to claim', exact: true })).toHaveCount(0);

  // The tile itself still opens at the cards.
  await tile(page, 'Collection').click();
  await expect(page.getByRole('button', { name: 'The notches', exact: true })).toHaveAttribute('aria-pressed', 'false', SLOW);
});

test.describe('the Back Room, from its tile', () => {
  test('opens over the menu, and Escape and Back each close it and hand the focus back', async ({ page }) => {
    await boot(page);
    const door = tile(page, 'Back Room');
    const room = page.getByRole('dialog', { name: 'The back room' });
    await door.focus();
    await page.keyboard.press('Enter');
    await expect(room).toBeVisible(SLOW);
    await page.keyboard.press('Escape');
    await expect(room).toHaveCount(0);
    await expect(door).toBeFocused();

    const url = page.url();
    await page.keyboard.press('Enter');
    await expect(room).toBeVisible(SLOW);
    await expect.poll(() => page.evaluate(() => window.history.state?.tt ?? null), SLOW).toBe('tt-back-guard');
    await page.goBack();
    await expect(room).toHaveCount(0);
    await expect(door).toBeFocused();
    expect(page.url()).toBe(url);
  });

  test('can be given up on while it is still loading', async ({ page }) => {
    test.skip(!!process.env.E2E_PREVIEW, 'holds the room back by its source path');
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/src/components/BackRoom.jsx*', async (route) => {
      await held;
      await route.continue();
    });
    await boot(page);
    await tile(page, 'Back Room').click();
    const loader = page.locator('.dialog-scrim[role="status"]').filter({ hasText: 'Loading' });
    await expect(loader).toBeVisible(SLOW);
    await page.keyboard.press('Escape');
    await expect(loader).toHaveCount(0);
    release();
    await expect(page.getByRole('dialog', { name: 'The back room' })).toHaveCount(0);
    await tile(page, 'Back Room').click();
    await expect(page.getByRole('dialog', { name: 'The back room' })).toBeVisible(SLOW);
  });
});

// Ten equal tiles in rows of four left two holes at the end of the last one.
// Checked with badges up, since a badge is what makes one tile taller.
const BUSY = { level: 14, cardPacks: 2, dailyKey: null, dailyResult: null, claimedBattlePassRewards: { free: [], premium: [] }, currentWinStreak: 3 };
for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [1024, 768], [1366, 768], [1920, 1080]]) {
  test(`every row of tiles is full, and every row lines up, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await boot(page, BUSY);
    await page.waitForTimeout(900); // the tiles' entrance
    const grids = await page.locator('[data-menu-grid]').evaluateAll((els) => els.map((grid) => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top + window.scrollY, b: r.bottom + window.scrollY }; };
      return { ...box(grid), tiles: [...grid.querySelectorAll('[data-dest]')].map(box) };
    }));
    expect(grids).toHaveLength(3);
    const near = (a, b) => Math.abs(a - b) <= 1.5;
    for (const [i, grid] of grids.entries()) {
      const tops = [...new Set(grid.tiles.map((t) => Math.round(t.t)))];
      for (const top of tops) {
        const row = grid.tiles.filter((t) => near(t.t, top));
        expect(near(Math.min(...row.map((t) => t.l)), grid.l), `group ${i}: a row starts late`).toBe(true);
        expect(near(Math.max(...row.map((t) => t.r)), grid.r), `group ${i}: a hole at the end of a row`).toBe(true);
        expect(row.every((t) => near(t.b, row[0].b)), `group ${i}: a row of uneven tiles`).toBe(true);
      }
    }
    if (width >= 768) {
      // The first two stand side by side, row for row.
      expect(grids[0].tiles.map((t) => Math.round(t.t))).toEqual(grids[1].tiles.map((t) => Math.round(t.t)));
      expect(near(grids[0].b, grids[1].b)).toBe(true);
    }
    // Nothing runs off the side (the menu's root would clip it, not scroll).
    const off = await page.locator('main button, main [data-dest]').evaluateAll((els) => els
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < 0 || r.right > window.innerWidth + 0.5); })
      .map((el) => el.textContent));
    expect(off).toEqual([]);
    // The strip's own cells fill their row too.
    const cells = await strip(page).locator('ul').evaluate((ul) => {
      const u = ul.getBoundingClientRect();
      return { left: u.left, right: u.right, items: [...ul.children].map((li) => { const r = li.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top }; }) };
    });
    expect(cells.items).toHaveLength(3);
    expect(near(Math.max(...cells.items.map((c) => c.r)), cells.right)).toBe(true);
    if (width >= 768) expect(new Set(cells.items.map((c) => Math.round(c.t))).size, 'three across').toBe(1);
  });
}

// Every line the strip can say, drawn in its own slot at the narrowest: a
// title keeps to one line and what is under it to three.
test('every line the strip can say fits it at 320', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await boot(page, { level: LEVEL_TRACK[0].level });
  const long = await page.evaluate(async () => {
    const t = await import('/src/lib/tonight.js');
    const { HOUSE_EVENTS, CHRISTMAS_PARTY } = await import('/src/lib/houseEvents.js');
    const { ALL_CARDS } = await import('/src/stores/gameStore.js');
    const { evergreenCards } = await import('/src/data/seasonsCatalog.js');
    const button = document.querySelector('[data-tonight-slot="0"]');
    const title = document.getElementById(button.getAttribute('aria-labelledby'));
    const under = document.getElementById(button.getAttribute('aria-describedby'));
    const nights = [...HOUSE_EVENTS, CHRISTMAS_PARTY];
    const c = t.TONIGHT_COPY;
    const titles = [
      ...Object.keys(c).filter((id) => id !== 'night').map((id) => c[id].title({ count: 12 })),
      ...nights.map((n) => c.night.title({ night: n.name })),
      ...Object.values(t.BACK_ROOM_TITLES).map((say) => say({ id: 100 })),
    ];
    const quips = [
      ...['gift', 'nightstand', 'nightly', 'packs'].map((id) => c[id].quip({})),
      c.streak.quip({ streak: 365 }),
      ...nights.map((n) => c.night.quip({ terms: t.nightTerms(n) })),
      ...evergreenCards(ALL_CARDS).map((card) => c.short.quip({ card: card.name })),
      // The longest thing it can name, before the longest opinion.
      ...['challenges', 'pass', 'album', 'backroom'].map((id) => `${t.payWords({ coins: 1250, gems: 120, packs: 3 })}. ${c[id].quip({})}`),
    ];
    const lines = (el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
    const out = [];
    for (const text of titles) { title.textContent = text; if (lines(title) > 1) out.push(text); }
    for (const text of quips) { under.textContent = text; if (lines(under) > 3) out.push(text); }
    return out;
  });
  expect(long).toEqual([]);
});

test('the arrows cross from one group of tiles to the next on a wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await boot(page);
  await tile(page, 'Pub Brawl').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tile(page, 'Card Packs')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tile(page, 'Deck Builder')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tile(page, 'Rankings')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tile(page, 'Rankings')).toBeFocused();
});
