import AxeBuilder from '@axe-core/playwright';
import { test, expect, bootToMainMenu, SLOW } from './helpers/session.js';
import { STORY_CHAPTERS } from '../src/lib/storyCampaign.js';
import { STORY_LINES, scriptFor } from '../src/lib/storyScript.js';
import { PLAQUES } from '../src/lib/plaques.js';
import { LEVEL_GOALS, LEVEL_TRACK, normalizeLevelClaims } from '../src/lib/levelTrack.js';

const seed = async (page, patch) => {
  await page.addInitScript((p) => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 7 };
    Object.assign(stored.state, p);
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  }, patch);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
};

const saved = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state[k], key);

const enter = async (page) => {
  await page.getByLabel('View player stats').click();
  await page.getByRole('dialog', { name: 'Player stats' }).getByRole('button', { name: 'The back room', exact: true }).click(SLOW);
  const room = page.getByRole('dialog', { name: 'The back room' });
  await expect(room).toBeVisible(SLOW);
  return room;
};

// Below lg the room is three corners behind three keys. The key's name can
// carry what is waiting behind it, so it is matched by how it starts.
const corner = (room, name) => room.getByRole('group', { name: 'Corners of the room' }).getByRole('button', { name: new RegExp(`^${name}`) });

test('the back room opens from the rap sheet and keeps its sections on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await bootToMainMenu(page);
  await page.getByLabel('View player stats').click();
  const stats = page.getByRole('dialog', { name: 'Player stats' });
  await expect(stats).toBeVisible(SLOW);
  const door = stats.getByRole('button', { name: 'The back room', exact: true });
  const box = await door.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
  await door.click();
  const room = page.getByRole('dialog', { name: 'The back room' });
  await expect(room).toBeVisible();
  for (const [key, heading] of [['Tonight', 'Bar crawl'], ['The wall', 'The house tab'], ['Story', 'The First Round']]) {
    await corner(room, key).click();
    await expect(corner(room, key)).toHaveAttribute('aria-pressed', 'true');
    await expect(room.getByRole('heading', { name: heading })).toBeVisible();
    const overflow = await room.evaluate((dialog) => dialog.scrollWidth > dialog.clientWidth + 1);
    expect(overflow).toBe(false);
  }
});

test('saying you are in arms the night, and a level on the tab pays out', async ({ page }) => {
  // Wednesday 4 Nov 2026, 18:30 local: happy hour, and no special day.
  await page.clock.install({ time: new Date(2026, 10, 4, 18, 30) });
  await page.setViewportSize({ width: 390, height: 844 });
  await bootToMainMenu(page);
  const today = await page.evaluate(() => new Date().toDateString());
  await seed(page, { level: 2, coins: 10, claimedLevelRewards: [], lastLoginDate: today });
  await page.getByLabel('View player stats').click();
  await page.getByRole('dialog', { name: 'Player stats' }).getByRole('button', { name: 'The back room', exact: true }).click();
  const room = page.getByRole('dialog', { name: 'The back room' });
  await corner(room, 'Tonight').click();
  await expect(room.getByRole('heading', { name: 'Happy Hour' })).toBeVisible();
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.coins);
  await room.getByRole('button', { name: 'I’m in', exact: true }).click();
  await expect(room.getByRole('button', { name: 'You are in', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await room.getByRole('button', { name: 'Take level 2', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.coins)).toBe(before + 40);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.eventArmed)).toBe('happy_hour');
  await page.keyboard.press('Escape');
  await expect(room).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Player stats' })).toBeVisible();
});

test('hair of the dog pays the morning after a fight', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await bootToMainMenu(page);
  const yesterday = await page.evaluate(() => {
    const date = new Date();
    date.setDate(date.getDate() - 1);
    return date.toDateString();
  });
  await seed(page, { lastBattleDate: yesterday, morningAfterDate: null, coins: 100 });
  await page.getByRole('button', { name: /^Daily rewards/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Daily Rewards' });
  await expect(dialog).toBeVisible(SLOW);
  await dialog.getByRole('button', { name: 'Hair of the dog', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.coins)).toBe(140);
});

// Fifteen of the starting cards and some, one win, three fights: enough for
// the first chapter and not for the second. What they have already earned is
// paid already: the sign-in pays an achievement that is not, and these count coins.
const FIRST_NIGHT = {
  completedAchievements: ['first_win'],
  ownedCards: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 30, 31, 40, 41, 42],
  totalWins: 5, totalBattles: 9, totalDamageDealt: 61, level: 2, xp: 0,
  coins: 100, cardPacks: 0, claimedLevelRewards: [2], claimedChapters: [], seasonXP: 0,
};

test('a chapter closes, pays once, says how it ended and can be read again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await bootToMainMenu(page);
  await seed(page, FIRST_NIGHT);
  let room = await enter(page);
  const [first, second] = STORY_CHAPTERS;

  // The dot on the key has words for whoever cannot see it.
  await expect(corner(room, 'Story')).toHaveAccessibleName(/a chapter to close/);
  await expect(room.locator('[data-beat="win"]')).toHaveText('1 of 1 win');
  await room.getByRole('button', { name: `Close ${first.name}`, exact: true }).click();
  await expect(room.getByText(first.closing)).toBeFocused();
  await expect(room.getByText(scriptFor(first.id).after)).toBeVisible();
  await expect(room.getByRole('status')).toHaveText(`${first.name} is closed. 150 coins and 1 card pack.`);
  await expect.poll(() => saved(page, 'coins')).toBe(100 + first.coins);
  expect(await saved(page, 'cardPacks')).toBe(first.packs);
  expect(await saved(page, 'claimedChapters')).toEqual([first.id]);

  await expect(async () => {
    await room.getByRole('button', { name: `Next: ${second.name}`, exact: true }).click({ timeout: 1000 });
    await expect(room.getByRole('heading', { name: second.name })).toBeFocused({ timeout: 1000 });
  }).toPass();
  await expect(room.locator('[data-beat="wins"]')).toHaveText('5 of 8 wins');
  await expect(room.getByRole('progressbar', { name: 'Win eight fights: 5 of 8 wins' })).toBeVisible();

  // The last one is shut: it teases, and gives nothing away.
  const last = STORY_CHAPTERS.at(-1);
  await room.getByRole('button', { name: `Chapter 8, ${last.name}, shut`, exact: true }).click();
  await expect(room.getByRole('heading', { name: last.name })).toBeFocused();
  await expect(room.getByText(scriptFor(last.id).tease)).toBeVisible();
  await expect(room.getByText(STORY_LINES.shut(STORY_CHAPTERS.at(-2).name))).toBeVisible();
  await expect(room.getByText(last.opening)).toHaveCount(0);

  // Out and back in: closed is closed, and it reads from the start.
  await page.keyboard.press('Escape');
  await expect(room).toHaveCount(0);
  await page.getByRole('dialog', { name: 'Player stats' }).getByRole('button', { name: 'The back room', exact: true }).click();
  room = page.getByRole('dialog', { name: 'The back room' });
  await expect(room.getByRole('heading', { name: second.name })).toBeVisible();
  await room.getByRole('button', { name: `Chapter 1, ${first.name}, closed`, exact: true }).click();
  await expect(room.getByText(first.opening)).toBeVisible();
  await expect(room.getByText(first.closing)).toBeVisible();
  await expect(room.getByRole('button', { name: `Close ${first.name}`, exact: true })).toHaveCount(0);
  expect(await saved(page, 'coins')).toBe(100 + first.coins);
});

test('what is waiting is at the top in every corner, and one press takes it all', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await bootToMainMenu(page);
  await seed(page, {
    ...FIRST_NIGHT, level: 10, claimedLevelRewards: [], claimedPlaques: [], coins: 0,
    completedAchievements: ['first_win', ...Object.keys(LEVEL_GOALS).filter((id) => LEVEL_GOALS[id] <= 10)],
  });
  const room = await enter(page);
  const due = LEVEL_TRACK.filter((row) => row.level <= 10);
  const takeAll = room.getByRole('button', { name: `Take all ${due.length + 1}`, exact: true });
  for (const key of ['Tonight', 'The wall', 'Story']) {
    await corner(room, key).click();
    await expect(takeAll).toBeInViewport({ ratio: 1 });
  }
  // Each one is a press away as well.
  await room.getByRole('button', { name: `Show all ${due.length + 1}`, exact: true }).click();
  await room.getByRole('button', { name: `Nail up ${PLAQUES[0].name}`, exact: true }).click();
  await expect.poll(() => saved(page, 'claimedPlaques')).toEqual([PLAQUES[0].id]);
  await room.getByRole('button', { name: `Take all ${due.length}`, exact: true }).click();
  const coins = PLAQUES[0].coins + due.reduce((sum, row) => sum + row.coins, 0);
  await expect.poll(() => saved(page, 'coins')).toBe(coins);
  expect(await saved(page, 'claimedLevelRewards')).toEqual(normalizeLevelClaims(due.map((row) => row.level)));
  await expect(room.locator('[data-claim-tray]')).toContainText('The bar is clear.');
  await expect(takeAll).toHaveCount(0);
});

// Half way through: three chapters closed, a walk on, a plaque up and one
// waiting, so every kind of row in the room is drawn.
const HALF_WAY = () => ({
  ownedCards: [...Array.from({ length: 24 }, (_, i) => i + 1), 30, 31, 40, 41, 42, 'ck-chuck'],
  totalWins: 37, totalBattles: 61, totalDamageDealt: 1411, packOpens: 12, level: 25, xp: 0, seasonXP: 0,
  coins: 14_234, gems: 156, cardPacks: 12, premiumPacks: 2, legendaryPacks: 1,
  claimedLevelRewards: [2, 3, 5], claimedPlaques: ['plaque_10'],
  claimedChapters: STORY_CHAPTERS.slice(0, 3).map((row) => row.id),
  weekBattles: 6, weekWins: 4, weekDamage: 12, weekCards: 22,
  crawlTimer: true, crawlGateUntil: Date.now() + 2.5 * 60 * 60 * 1000, crawlGatedStop: 'loss',
});

for (const viewport of [
  { width: 320, height: 568 }, { width: 360, height: 640 }, { width: 390, height: 844 },
  { width: 768, height: 1024 }, { width: 1366, height: 768 },
]) {
  test(`every part of the room fits, reads and can be pressed at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await bootToMainMenu(page);
    await seed(page, HALF_WAY());
    const room = await enter(page);

    const holds = async (label) => {
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 5000 }).catch(() => {});
      const { wide, small } = await room.evaluate((dialog) => {
        const shown = (el) => el.getClientRects().length > 0;
        const named = (el) => el.getAttribute('aria-label') || el.textContent;
        return {
          wide: [dialog, ...dialog.querySelectorAll('*')].filter((el) => shown(el) && el.clientWidth > 1 // sr-only words are a pixel wide
            && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible').map((el) => el.className),
          small: [...dialog.querySelectorAll('button')].filter(shown)
            .map((el) => ({ name: named(el), ...el.getBoundingClientRect().toJSON() }))
            .filter(({ width, height }) => width < 44 || height < 44)
            .map(({ name, width, height }) => `${name} ${Math.round(width)}x${Math.round(height)}`),
        };
      });
      expect(wide, `${label}: nothing runs off sideways`).toEqual([]);
      expect(small, `${label}: every button is 44px`).toEqual([]);
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(violations, `${label}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
    };

    await holds('the chapter in play');
    if (viewport.width < 1024) {
      await corner(room, 'Tonight').click();
      await expect(room.getByRole('button', { name: /^Skip the walk/ })).toBeVisible();
      await holds('tonight');
      await corner(room, 'The wall').click();
      await holds('the wall');
      await corner(room, 'Story').click();
    } else {
      // No keys: every part of the room is out at once.
      await expect(room.getByRole('group', { name: 'Corners of the room' })).toBeHidden();
      for (const heading of ['The Missing Belt', 'Bar crawl', 'Plaques', 'The house tab']) {
        await expect(room.getByRole('heading', { name: heading })).toBeVisible();
      }
    }
    await room.getByRole('button', { name: /^Chapter 1,/ }).click();
    await holds('a closed chapter');
    await room.getByRole('button', { name: /^Chapter 7,/ }).click();
    await holds('a shut chapter');
  });
}
