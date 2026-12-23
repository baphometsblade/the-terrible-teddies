// The Little Black Book (src/components/AchievementWall.jsx): what an old save
// is paid when it comes back, how the wall reads, and that it holds on a phone.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, stubSupabase, SESSION, REF, SLOW } from './helpers/session.js';
import { getCurrentSeason } from '../src/utils/season.js';

const STORAGE_KEY = 'terrible-teddies-storage';

// A save from the release before the wall counted anything (persist version 9),
// at level 9 with its old claims, played far enough to have earned some of it.
const oldSave = (extra = {}) => ({
  tutorialCompleted: true, lastLoginDate: new Date().toDateString(), seasonKey: getCurrentSeason().key,
  playerName: 'Old Regular', coins: 1000, gems: 120, level: 9, xp: 400,
  totalWins: 101, totalBattles: 180, currentWinStreak: 2, bestWinStreak: 7, comebackWins: 1,
  totalDamageDealt: 5000, totalHealingDone: 220, packOpens: 61, dailyBest: 4, consecutiveLogins: 3,
  ownedCards: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22],
  completedAchievements: ['first_win', 'win_10', 'win_50', 'win_100', 'win_streak_5', 'play_100', 'deal_1000_damage', 'comeback', 'perfect_win', 'collect_20'],
  claimedLevelRewards: [2, 3, 5, 8], claimedPlaques: [],
  ...extra,
});

const comeIn = async (page, save) => {
  await stubSupabase(page);
  await page.addInitScript(([authKey, session, key, state]) => {
    localStorage.setItem(authKey, JSON.stringify(session));
    // Once: a reload is played on the save the game wrote.
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ state, version: 9 }));
  }, [`sb-${REF}-auth-token`, SESSION, STORAGE_KEY, save]);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
};
const stored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).state, STORAGE_KEY);
const openWall = async (page) => {
  await page.getByLabel('View player stats').click();
  const dialog = page.getByRole('dialog', { name: 'Player stats' });
  await expect(dialog).toBeVisible(SLOW);
  await dialog.locator('[data-tab="achievements"]').click();
  await expect(dialog.getByRole('heading', { name: 'The Little Black Book' })).toBeVisible();
  return dialog;
};
const settled = (page) => expect.poll(() => page.evaluate(() => (
  [...document.querySelectorAll('[data-closest], [aria-label="Achievements"] section')].every((el) => getComputedStyle(el).opacity === '1')
))).toBe(true);

test('an old save is paid for what it had already done, once, in one announcement', async ({ page }) => {
  await comeIn(page, oldSave());
  const toasts = page.locator('.toast-viewport > li');
  await expect(toasts.filter({ hasText: '3 achievements backdated' })).toBeVisible(SLOW);
  await expect(toasts.filter({ hasText: '3 achievements backdated' })).toContainText('+800');
  await expect(toasts).toHaveCount(1);
  // level_10 (level 8 now), nightly_3, packs_50.
  await expect.poll(async () => (await stored(page)).coins).toBe(1000 + 500 + 100 + 200);
  const save = await stored(page);
  expect(save.completedAchievements.slice(-3).sort()).toEqual(['level_10', 'nightly_3', 'packs_50']);
  expect(save.feats).toEqual({ hard: 0, clean: 1, brawls: 0, crawls: 0 });

  const dialog = await openWall(page);
  await expect(dialog.locator('[data-tab="achievements"]')).toHaveAccessibleName(/13 of \d+ unlocked/);
  await expect(dialog.locator('li[data-achievement="packs_50"]')).toContainText('Good With Wrappers, unlocked');

  // The next visit has nothing to pay and nothing to say.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  await page.waitForTimeout(1500);
  await expect(toasts).toHaveCount(0);
  expect((await stored(page)).coins).toBe(1800);
});

test('a level reward claimed before the levels moved is not offered again, and the new ones are', async ({ page }) => {
  await comeIn(page, oldSave({ level: 10, claimedLevelRewards: [2, 3, 5, 8, 10], claimedPlaques: ['plaque_10'] }));
  await page.getByLabel('View player stats').click();
  await page.getByRole('dialog', { name: 'Player stats' }).getByRole('button', { name: 'The back room' }).click();
  const claims = await page.evaluate(async () => {
    const { useGameStore } = await import('/src/stores/gameStore.js');
    const { LEVEL_TRACK } = await import('/src/lib/levelTrack.js');
    const { PLAQUES } = await import('/src/lib/plaques.js');
    const s = useGameStore.getState();
    return {
      open: LEVEL_TRACK.filter((r) => s.level >= r.level && !s.claimedLevelRewards.includes(r.level)).map((r) => r.level),
      plaques: PLAQUES.filter((p) => s.level >= p.level && !s.claimedPlaques.includes(p.id)).map((p) => p.id),
    };
  });
  expect(claims).toEqual({ open: [9], plaques: [] });
});

for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1366, height: 768 }]) {
  test(`the wall is grouped, counted and nearest first, and holds at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await comeIn(page, oldSave({ totalWins: 37, completedAchievements: ['first_win', 'win_10', 'win_streak_5'], equippedTitle: null }));
    const dialog = await openWall(page);
    await settled(page);

    // The strip over the groups: three close ones, each with its count.
    const close = dialog.locator('[data-close]');
    await expect(close).toHaveCount(3);
    // A group's open rows run from the nearest to the furthest, finished last.
    const fights = dialog.getByRole('region', { name: 'Fights' }).locator('li[data-achievement]');
    await expect(fights.last()).toContainText('unlocked');
    const rings = await fights.locator('[data-ring]').evaluateAll((els) => els.map((el) => el.dataset.ring));
    const open = rings.filter((r) => r !== 'done').map((r) => Number.parseInt(r, 10));
    expect(open).toEqual([...open].sort((a, b) => b - a));
    expect(rings.slice(0, open.length)).not.toContain('done');
    await expect(dialog.locator('li[data-achievement="win_50"] [data-progress]')).toHaveText('37 of 50 wins');

    // Nothing leaves its row or the panel, and a count stays on one line.
    const bad = await page.evaluate(() => {
      const region = document.querySelector('[role="region"][aria-label="Achievements"]');
      const out = [];
      if (region.scrollWidth > region.clientWidth) out.push(`scrolls sideways (${region.scrollWidth} > ${region.clientWidth})`);
      for (const box of region.querySelectorAll('li[data-achievement], [data-closest]')) {
        const outer = box.getBoundingClientRect();
        for (const el of box.querySelectorAll('div, span:not(.sr-only), button')) {
          const b = el.getBoundingClientRect();
          if (b.width && (b.right > outer.right + 0.5 || b.left < outer.left - 0.5)) out.push(`"${el.textContent}" leaves ${box.dataset.achievement || 'the strip'}`);
        }
      }
      for (const el of region.querySelectorAll('[data-progress]')) {
        if (el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) * 1.5) out.push(`"${el.textContent}" breaks over two lines`);
      }
      return out;
    });
    expect(bad).toEqual([]);

    // An earned title is worn from here, by a finger-sized control.
    const wear = dialog.getByRole('button', { name: 'Wear Lucky Bastard', exact: true });
    await wear.scrollIntoViewIfNeeded();
    expect((await wear.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await wear.click();
    await expect(dialog.getByRole('button', { name: 'Wearing Lucky Bastard', exact: true })).toHaveAttribute('aria-pressed', 'true');

    const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join('\n')}`)).toEqual([]);

    // With the whole book done, every title's button is one line inside its row,
    // worn or not: the longest names used to break in two beside the reward.
    const broken = await page.evaluate(async () => {
      const { useGameStore, ACHIEVEMENTS } = await import('/src/stores/gameStore.js');
      const { TITLES } = await import('/src/lib/titles.js');
      const painted = () => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); });
      useGameStore.setState({ completedAchievements: ACHIEVEMENTS.map((a) => a.id), equippedTitle: null });
      await painted();
      const out = [];
      for (const title of TITLES) {
        const row = document.querySelector(`li[data-achievement="${title.achievementId}"]`);
        for (const worn of [null, title.id]) {
          useGameStore.setState({ equippedTitle: worn });
          await painted();
          const button = row.querySelector('button');
          const text = document.createRange();
          text.selectNodeContents(button);
          const right = button.getBoundingClientRect().right;
          if (text.getClientRects().length !== 1) out.push(`"${button.textContent}" takes ${text.getClientRects().length} lines`);
          if (right > row.getBoundingClientRect().right - 8) out.push(`"${button.textContent}" leaves its row`);
        }
      }
      return out;
    });
    expect(broken).toEqual([]);
  });
}
