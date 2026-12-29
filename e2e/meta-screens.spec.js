import { test, expect, bootToMainMenu, SLOW } from './helpers/session.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getDailyChallenges } from '../src/stores/challenges.js';
import { HOUSE_RANKS, houseRank, rankLevels } from '../src/lib/houseRank.js';

// The progression and information screens around the menu: the tutorial,
// Challenges, the leaderboard, Daily Rewards and Player Stats.

// Writes over the seeded save and reloads with it. An init script, because
// the boot's own seed is one and re-runs on every navigation: registered
// after it, this runs after it too, so its fields win.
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

test.describe('tutorial', () => {
  // A pager's controls stay under the thumb. The panel used to take each
  // step's natural height and re-centre, so Next moved by up to 190px from one
  // step to the next on a phone, and tapping through landed on the scrim.
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }, { width: 320, height: 640 }]) {
    test(`Previous and Next hold still from step to step at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await bootToMainMenu(page);
      await page.getByRole('button', { name: 'How to play' }).click();
      const dialog = page.getByRole('dialog', { name: 'How to play' });
      await expect(dialog).toBeVisible(SLOW);
      const tops = new Set();
      for (let step = 1; step <= 9; step += 1) {
        await expect(dialog.getByText(`Step ${step} of 9`)).toBeVisible();
        const nav = dialog.getByRole('button', { name: step === 9 ? 'Start Playing!' : 'Next' });
        const box = await nav.boundingBox();
        tops.add(Math.round(box.y));
        // Every step can still be read to its end: a long one scrolls.
        const body = dialog.getByRole('region');
        const fits = await body.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
          const last = el.firstElementChild.getBoundingClientRect();
          return last.bottom <= el.getBoundingClientRect().bottom + 1;
        });
        expect(fits, `step ${step} cannot be scrolled to its end`).toBe(true);
        if (step < 9) await nav.click();
      }
      expect([...tops], 'Next moved between steps').toHaveLength(1);
    });
  }

  // The densest steps run past the frame on most screens. The body used to
  // stop at its edge with nothing to say there was more (three of the eight
  // abilities sat below it on a phone): now its foot fades while words are
  // hidden below, and the fade goes once the step is read to its end. On a
  // phone the frame is the whole screen, not a 44rem box in an empty scrim.
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }, { width: 320, height: 640 }]) {
    test(`a step that runs past the frame says so until it is read at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await bootToMainMenu(page);
      await page.getByRole('button', { name: 'How to play' }).click();
      const dialog = page.getByRole('dialog', { name: 'How to play' });
      await expect(dialog).toBeVisible(SLOW);
      if (viewport.width < 640) {
        // The scrim's 12px padding at each end, and nothing else.
        const panel = await dialog.locator(':scope > div').boundingBox();
        expect(Math.round(panel.height)).toBe(viewport.height - 24);
      }
      const body = dialog.getByRole('region');
      // Words below the frame: what overflows, less the step's own padding.
      const hidden = () => body.evaluate((el) => {
        const pad = parseFloat(getComputedStyle(el.firstElementChild).paddingBottom);
        return el.scrollHeight - el.clientHeight - el.scrollTop - pad;
      });
      const cued = () => body.evaluate((el) => el.hasAttribute('data-more') && getComputedStyle(el).maskImage !== 'none');
      let overflowing = 0;
      for (let step = 1; step <= 9; step += 1) {
        await expect(dialog.getByText(`Step ${step} of 9`)).toBeVisible();
        await expect.poll(async () => (await hidden()) > 1 === (await cued()), `step ${step}: the cue disagrees with the step`).toBe(true);
        if ((await hidden()) > 1) {
          overflowing += 1;
          await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
          await expect.poll(cued, `step ${step}: the cue stays once it is read to the end`).toBe(false);
        }
        if (step < 9) await dialog.getByRole('button', { name: 'Next' }).click();
      }
      // The Regulars overflows at every one of these sizes, so the cue was seen.
      expect(overflowing).toBeGreaterThan(0);
    });
  }

  // The fade is a mask, and a mask fades everything its element paints: the
  // step's focus ring was drawn on the masked scroller, so it faded out down
  // the sides and was gone along the foot. Whatever the focus draws now must
  // be clear of every mask, and frame the whole step.
  test("the step's focus ring is whole while its foot fades", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await bootToMainMenu(page);
    await page.getByRole('button', { name: 'How to play' }).click();
    const dialog = page.getByRole('dialog', { name: 'How to play' });
    await expect(dialog).toBeVisible(SLOW);
    // One step at a time, each seen before the next press, as the tests
    // above walk them: a press during a step's entrance can be lost.
    for (let step = 1; step < 4; step += 1) {
      await expect(dialog.getByText(`Step ${step} of 9`)).toBeVisible();
      await dialog.getByRole('button', { name: 'Next' }).click();
    }
    await expect(dialog.getByText('Step 4 of 9')).toBeVisible();
    const body = dialog.getByRole('region');
    await expect(body).toHaveAttribute('data-more', '');

    const shadows = () => dialog.evaluate((root) => [...root.querySelectorAll('*')].map((el) => getComputedStyle(el).boxShadow));
    await dialog.getByRole('button', { name: 'Previous' }).focus();
    const before = await shadows();
    await page.keyboard.press('Shift+Tab');
    await expect(body).toBeFocused();
    const drawn = await dialog.evaluate((root, was) => {
      const region = root.querySelector('[role="region"]').getBoundingClientRect();
      const masked = (el) => {
        for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).maskImage !== 'none') return true;
        return false;
      };
      return [...root.querySelectorAll('*')]
        .filter((el, i) => { const now = getComputedStyle(el).boxShadow; return now !== 'none' && now !== was[i]; })
        .map((el) => {
          const r = el.getBoundingClientRect();
          const frames = Math.abs(r.top - region.top) <= 1 && Math.abs(r.bottom - region.bottom) <= 1
            && Math.abs(r.left - region.left) <= 1 && Math.abs(r.right - region.right) <= 1;
          return { masked: masked(el), frames };
        });
    }, before);
    expect(drawn.length, 'focusing the step drew no ring').toBeGreaterThan(0);
    expect(drawn.filter((d) => d.masked), 'the ring is under the fade').toEqual([]);
    expect(drawn.some((d) => d.frames), 'no ring frames the step').toBe(true);
  });

  // Previous is aria-disabled on the first step, not disabled: disabling it
  // under a keyboard user's focus dropped the focus to <body>, and the next
  // Tab started again at Close.
  test('Previous keeps the focus when it steps back onto the first step', async ({ page }) => {
    await bootToMainMenu(page);
    await page.getByRole('button', { name: 'How to play' }).click();
    const dialog = page.getByRole('dialog', { name: 'How to play' });
    await dialog.getByRole('button', { name: 'Next' }).click();
    await expect(dialog.getByText('Step 2 of 9')).toBeVisible();
    const previous = dialog.getByRole('button', { name: 'Previous' });
    await previous.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByText('Step 1 of 9')).toBeVisible();
    await expect(previous).toBeFocused();
    await expect(previous).toHaveAttribute('aria-disabled', 'true');
    // On the first step it does nothing, and Tab goes on to Next.
    await page.keyboard.press('Enter');
    await expect(dialog.getByText('Step 1 of 9')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Next' })).toBeFocused();
  });
});

// The boxes of the visible controls in `dialog` that `box` overlaps.
const controlsUnder = async (dialog, box) => {
  const hits = [];
  for (const control of await dialog.locator('button, [tabindex="0"]').all()) {
    if (!(await control.isVisible())) continue;
    const r = await control.boundingBox();
    const ox = Math.min(r.x + r.width, box.x + box.width) - Math.max(r.x, box.x);
    const oy = Math.min(r.y + r.height, box.y + box.height) - Math.max(r.y, box.y);
    if (ox > 0 && oy > 0) hits.push((await control.getAttribute('aria-label')) || (await control.textContent()));
  }
  return hits;
};

test.describe('daily rewards', () => {
  // The reward is collected by a tap. It used to be granted the moment the
  // panel mounted, so there was nothing to press, and the card it drew was
  // never shown. A player who closes without claiming keeps the reward, and
  // the menu keeps saying so.
  test('waits for Claim, shows the card it drew, and reopens on the countdown', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await bootToMainMenu(page);
    const yesterday = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toDateString(); });
    await page.addInitScript((y) => {
      const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
      // Yesterday's claim on record: today is day 2, a card day.
      Object.assign(stored.state, { lastLoginDate: y, consecutiveLogins: 1, ownedCards: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    }, yesterday);
    await page.reload();

    // First launch of the day: the panel opens itself, and waits.
    const dialog = page.getByRole('dialog', { name: 'Daily Rewards' });
    await expect(dialog).toBeVisible(SLOW);
    await expect(dialog.getByRole('button', { name: 'Claim', exact: true })).toBeFocused();
    await expect(dialog.locator('[data-day="2"]')).toHaveAttribute('data-look', 'today');
    const coins = async () => page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.coins);
    const before = await coins();

    // Closed unclaimed: nothing granted, and the menu still offers it.
    await dialog.getByRole('button', { name: 'Close daily rewards' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await coins()).toBe(before);
    const menuButton = page.getByRole('button', { name: 'Daily rewards — a reward is ready to claim' });
    await expect(menuButton).toBeVisible();

    await menuButton.click();
    await dialog.getByRole('button', { name: 'Claim', exact: true }).click();
    await expect(dialog.locator('[data-day="2"]')).toHaveAttribute('data-look', 'stamped');
    await expect(dialog.locator('[data-stamp]')).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText(/^Day 2 claimed: 75 coins and 1 card\. New card: .+ \((Common|Uncommon|Rare|Epic|Legendary)\)\.$/);
    // The card it drew is on the table, and it is one the player did not own.
    const card = dialog.locator('[data-granted-card]');
    await expect(card).toHaveCount(1);
    const grantedId = await card.getAttribute('data-granted-card');
    expect(grantedId).toBeTruthy();
    // Starters 1–10 were already owned. A prefixed id is not a number; Number()
    // of it is NaN and would fail the comparison even when the card is new.
    if (/^-?\d+$/.test(grantedId)) expect(Number(grantedId)).toBeGreaterThan(10);
    await expect(card.locator('[data-reveal-card="up"]')).toBeVisible(SLOW);
    expect(await coins()).toBe(before + 75);

    const go = dialog.getByRole('button', { name: 'Continue' });
    await expect(go).toBeFocused();
    await expect(go).toBeInViewport();
    await go.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Daily rewards', exact: true })).toBeVisible();

    // Reopened: today stamped, tomorrow marked, and when the next one comes.
    await page.getByRole('button', { name: 'Daily rewards', exact: true }).click();
    await expect(dialog.locator('[data-day="2"]')).toHaveAttribute('data-look', 'stamped');
    await expect(dialog.locator('[data-day="3"]')).toHaveAttribute('data-look', 'tomorrow');
    await expect(dialog).toContainText(/Next reward in \d+h \d+m/);
    await expect(dialog.getByRole('button', { name: 'Claim', exact: true })).toHaveCount(0);
  });

  // The reopened panel marks the next day. Its chip said "Tomorrow", which
  // ran 5px past both sides of a day's tile at 320 and 3px at 640, where the
  // row goes eight across. Day 2 claimed puts it on the narrow Day 3.
  for (const viewport of [{ width: 320, height: 640 }, { width: 640, height: 800 }]) {
    test(`every day's contents stay inside its tile, reopened, at ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await bootToMainMenu(page);
      await seed(page, { consecutiveLogins: 2 });
      await page.getByRole('button', { name: 'Daily rewards', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Daily Rewards' });
      await expect(dialog.locator('[data-day="3"]')).toHaveAttribute('data-look', 'tomorrow', SLOW);
      const spills = await dialog.locator('[data-day]').evaluateAll((tiles) => tiles.flatMap((tile) => {
        const t = tile.getBoundingClientRect();
        return [...tile.querySelectorAll('*')]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 1 && (r.left < t.left - 0.5 || r.right > t.right + 0.5);
          })
          .map((el) => `day ${tile.dataset.day}: "${el.textContent.trim()}"`);
      }));
      expect(spills).toEqual([]);
    });
  }

  // Once a reward could be left unclaimed, App's auto-open fired again on
  // every new session object, and supabase-js makes one each time the tab
  // comes back into view (and on every token refresh): the panel landed on
  // top of a battle in progress. It opens by itself once a day, and after
  // that the menu's glow carries the reward.
  test('opens by itself once: a tab return does not bring it back over a battle', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await bootToMainMenu(page);
    const yesterday = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toDateString(); });
    await page.addInitScript((y) => {
      const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
      Object.assign(stored.state, { lastLoginDate: y, consecutiveLogins: 1 });
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    }, yesterday);
    await page.reload();
    const dialog = page.getByRole('dialog', { name: 'Daily Rewards' });
    await expect(dialog).toBeVisible(SLOW);
    await dialog.getByRole('button', { name: 'Close daily rewards' }).click();
    await expect(dialog).toHaveCount(0);

    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-screen', 'battle', SLOW);
    // The tab comes back into view. supabase-js listens on document.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
    // The auto-open waits 500ms after the session lands; give it well past that.
    await page.waitForTimeout(2000);
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-screen', 'battle');
  });

  // It opens onto a bare menu only. The first open of a new day used to land
  // wherever the player was: on a battle the Battle shortcut started (or one
  // that crossed midnight), or over another dialog. Held back, it opens once
  // the player is on the menu with nothing else open.
  const seedNewDay = (page) => page.addInitScript(() => {
    const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
    Object.assign(stored.state, { lastLoginDate: 'Mon Jan 01 2001', consecutiveLogins: 1 });
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });

  test('waits out a battle the Battle shortcut starts, and opens back on the menu', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await bootToMainMenu(page);
    await seedNewDay(page);
    await page.goto('/?action=battle');
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: '← Menu' }).click();
    await page.getByRole('dialog', { name: 'Leave this battle?' })
      .getByRole('button', { name: 'Concede — counts as a loss' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await expect(page.getByRole('dialog', { name: 'Daily Rewards' })).toBeVisible(SLOW);
  });

  test('waits for another dialog to close', async ({ page }) => {
    await bootToMainMenu(page);
    await seedNewDay(page);
    await page.goto('/?action=shop');
    const shop = page.getByRole('dialog', { name: 'Shop' });
    await expect(shop).toBeVisible(SLOW);
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(shop).toHaveCount(0, SLOW);
    await expect(page.getByRole('dialog', { name: 'Daily Rewards' })).toBeVisible(SLOW);
  });

  // Opened by the player (the Daily Rewards shortcut here, or its menu button
  // before the auto-open fired), it is today's opening: closed unclaimed, it
  // stays closed. Only the auto-open marked the day, and that is held back
  // while a dialog is open, so this one reopened the moment it was closed.
  test('opened by its shortcut, stays closed once closed unclaimed', async ({ page }) => {
    await bootToMainMenu(page);
    await seedNewDay(page);
    await page.goto('/?action=rewards');
    const daily = page.getByRole('dialog', { name: 'Daily Rewards' });
    await expect(daily).toBeVisible(SLOW);
    await expect(daily.getByRole('button', { name: 'Claim', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(daily).toHaveCount(0, SLOW);
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // The menu's button still opens it.
    await page.getByRole('button', { name: /Daily rewards/i }).first().click();
    await expect(daily).toBeVisible(SLOW);
  });

  // A new player who claims and goes straight into a battle: the tutorial,
  // a second after Daily Rewards closed, landed on their first battle.
  test('nor does the tutorial land on a battle started the moment it closed', async ({ page }) => {
    await bootToMainMenu(page);
    await page.addInitScript(() => {
      const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
      Object.assign(stored.state, { lastLoginDate: null, consecutiveLogins: 0, tutorialCompleted: false });
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    });
    await page.reload();
    const daily = page.getByRole('dialog', { name: 'Daily Rewards' });
    await expect(daily).toBeVisible(SLOW);
    await daily.getByRole('button', { name: 'Claim', exact: true }).click();
    await daily.getByRole('button', { name: 'Continue' }).click();
    await expect(daily).toHaveCount(0, SLOW);
    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    await page.waitForTimeout(2000);
    await expect(page.getByRole('dialog', { name: 'How to play' })).toHaveCount(0);
    // Back on the menu, a fight has been sat: the tutorial is no longer due
    // (tutorialDue), and the First Night checklist, fight ticked, stands in
    // for it. The help button still opens it.
    await page.getByRole('button', { name: '← Menu' }).click();
    await page.getByRole('dialog', { name: 'Leave this battle?' })
      .getByRole('button', { name: 'Concede — counts as a loss' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog', { name: 'How to play' })).toHaveCount(0);
    await expect(page.locator('[data-first-step="fight"]')).toHaveAttribute('data-done', 'yes');
    await page.getByRole('button', { name: 'How to play' }).click();
    await expect(page.getByRole('dialog', { name: 'How to play' })).toBeVisible(SLOW);
  });
});

test.describe('challenge claims', () => {
  // A claim pays out on the card (a rising "+100" and the words in the
  // dialog's status region) instead of in a toast, which landed on the
  // dialog's Close on a phone and on the bonus Claim on a desktop. A toast that
  // still arrives over a dialog (here the level-up the claimed XP causes) goes
  // to the top-left corner, clear of every control, and lets taps through.
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }, { width: 320, height: 640 }]) {
    test(`a claim pays out in place, and the toast that follows keeps off the controls at ${viewport.width}`, async ({ page }) => {
      // A day whose four include the one XP challenge ("Walk Of Shame Round Five") and no
      // other game-count challenge, as board.spec.js picks it.
      const day = [...Array(60).keys()]
        .map((i) => new Date(Date.UTC(2027, 0, 1 + i, 12)))
        .find((d) => {
          const ids = getDailyChallenges(d).map((c) => c.id);
          return ids.includes('d5') && !ids.includes('d4') && !ids.includes('d6');
        });
      await page.clock.setFixedTime(day);
      await page.setViewportSize(viewport);
      await bootToMainMenu(page);
      await seed(page, {
        level: 1, xp: 0, todayBattles: 5, dailyStatsDate: day.toDateString(), claimedChallenges: [],
      });
      await page.getByRole('button', { name: 'Challenges', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Challenges' });
      await expect(dialog).toBeVisible(SLOW);
      await dialog.getByRole('button', { name: 'Claim', exact: true }).click();

      await expect(dialog.getByRole('status')).toHaveText('Walk Of Shame Round Five claimed: 100 XP.');
      await expect(dialog.locator('[data-claim-float]')).toHaveText('+100');
      // The float is decoration, and it goes.
      await expect(dialog.locator('[data-claim-float]')).toHaveCount(0, { timeout: 3000 });

      const toast = page.locator('.toast-viewport > li').filter({ hasText: 'Level 2!' });
      await expect(toast).toBeVisible(SLOW);
      // The only toast: the claim no longer raises one of its own.
      await expect(page.locator('.toast-viewport > li')).toHaveCount(1);
      await expect(toast).toHaveCSS('pointer-events', 'none');
      expect(await controlsUnder(dialog, await toast.boundingBox()), 'the toast covers dialog controls').toEqual([]);
      // Close works while it is up.
      await dialog.getByRole('button', { name: 'Close challenges' }).click();
      await expect(dialog).toHaveCount(0);
    });
  }
});

// The achievement with the longest toast line. The toast itself is built in
// the page by App's own achievementToast (its badge on a medallion, the
// reward with a coin icon), so this measures what a player sees. It used to
// rebuild App's wording here, emoji and all.
const LONGEST_ACHIEVEMENT = (() => {
  const src = readFileSync(resolve(process.cwd(), 'src/stores/gameStore.js'), 'utf8');
  const table = src.slice(src.indexOf('export const ACHIEVEMENTS = ['));
  return [...table.slice(0, table.indexOf('];')).matchAll(/name: '([^']+)'.*?reward: (\d+), icon: '([^']+)'/g)]
    .map(([, name, reward, icon]) => ({ name, reward: Number(reward), icon }))
    .sort((a, b) => `${b.name}${b.reward.toLocaleString('en-US')}`.length - `${a.name}${a.reward.toLocaleString('en-US')}`.length)[0];
})();

test.describe('a toast over a dialog', () => {
  // The tutorial's step bar is the highest control under any dialog's
  // header, 77px down at 320. The longest achievement toast takes three
  // lines there and reached 9px into it; set tighter, it ends above it.
  // The toast is raised through the app's own toast module, which only the
  // dev server serves at its source path.
  //
  // 360 and 1280x800 joined when the tutorial's frame grew to the screen on
  // a phone and to 48rem from sm: the panel then starts at the top of the
  // scrim at both, and the step bar sat 5px (360) and 1px (1280) into a
  // toast that reaches 86px / 98px down.
  test.skip(!!process.env.E2E_PREVIEW, 'imports the toast module from /src');
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 740 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    test(`the longest achievement toast clears the tutorial's controls at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await bootToMainMenu(page);
      await page.getByRole('button', { name: 'How to play' }).click();
      const dialog = page.getByRole('dialog', { name: 'How to play' });
      await expect(dialog.getByText('Step 1 of 9')).toBeVisible(SLOW);
      // And the one announcement for a pile of them, at its longest: all of them.
      const wholeWall = await page.evaluate(async () => {
        const { ACHIEVEMENTS } = await import('/src/stores/gameStore.js');
        return (await import('/src/lib/achievementProgress.js')).backdatedNotice(ACHIEVEMENTS);
      });
      for (const entry of [LONGEST_ACHIEVEMENT, wholeWall]) {
        await page.evaluate(async (a) => {
          const { toast } = await import('/src/components/ui/use-toast.js');
          const { achievementToast } = await import('/src/lib/achievementToast.jsx');
          toast({ ...achievementToast(a), duration: 60000 });
        }, entry);
        const toast = page.locator('.toast-viewport > li').filter({ hasText: entry.name });
        await expect(toast).toBeVisible();
        // Measured once the slide-in and the dialog's entrance have settled: on
        // a loaded machine the first visible frame can still be moving. An
        // overlap that persists still fails, after the poll's few seconds.
        await expect.poll(async () => controlsUnder(dialog, await toast.boundingBox()), { message: `the toast for ${entry.name} covers dialog controls`, timeout: 5000 }).toEqual([]);
      }
    });
  }

  // A level-up that reaches a house rank adds the rank's line under the bonus
  // (lib/levelUpToast). Over a dialog the toast holds a one-line title and two
  // lines of description, and the narrowest case is a 360px phone: the
  // medallion is back and the description is 162px wide, where the bonus under
  // its longer label took two lines and the rank's line made three, over the
  // tutorial's step bar and Player Stats' pencil. So every rung's line is
  // measured in the real toast, with the bonus the level pays (100 a level,
  // four digits from level 10) and, for the top rung, the five digits a jump
  // over every rung pays. Raised through the store's own addXP, so it is the
  // entry App really queues.
  const LAST_RUNG = HOUSE_RANKS[HOUSE_RANKS.length - 1];
  const REACHES = [
    ...HOUSE_RANKS.slice(1).map((row) => ({ from: row.min - 1, to: row.min, row })),
    { from: 1, to: LAST_RUNG.min, row: LAST_RUNG },
  ];
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 740 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    test(`a level-up's rank line is one line under the bonus and clears the dialogs' controls at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await bootToMainMenu(page);
      for (const [opener, name] of [['How to play', 'How to play'], ['View player stats', 'Player stats']]) {
        await page.getByRole('button', { name: opener, exact: true }).click();
        const dialog = page.getByRole('dialog', { name });
        await expect(dialog).toBeVisible(SLOW);
        for (const { from, to, row } of REACHES) {
          await page.evaluate(async ([fromLevel, toLevel]) => {
            const { useGameStore, getXPForLevel } = await import('/src/stores/gameStore.js');
            let xp = 0;
            for (let l = fromLevel; l < toLevel; l += 1) xp += getXPForLevel(l);
            // The achievements for these levels are earned already: their own
            // toasts would queue ahead of this one.
            useGameStore.setState({ level: fromLevel, xp: 0, completedAchievements: ['level_10', 'level_25', 'level_50'] });
            useGameStore.getState().addXP(xp);
          }, [from, to]);
          const toast = page.locator('.toast-viewport > li').filter({ hasText: `Level ${to}!` });
          await expect(toast).toBeVisible(SLOW);
          await expect(toast.locator('[data-rank-up]')).toHaveText(row.promoted);
          // The settled layout, as above: not a frame of the slide-in. A line
          // is counted by the height it takes over its line-height.
          await expect.poll(() => toast.evaluate((li) => {
            const lines = (el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
            return {
              title: lines(li.querySelector('.toast-title')),
              description: lines(li.querySelector('.toast-description')),
              rankLine: lines(li.querySelector('[data-rank-up]')),
            };
          }), { message: `${row.name}'s toast over ${name}`, timeout: 5000 }).toEqual({ title: 1, description: 2, rankLine: 1 });
          await expect.poll(async () => controlsUnder(dialog, await toast.boundingBox()), { message: `the ${row.name} toast covers ${name}'s controls`, timeout: 5000 }).toEqual([]);
          // Below lg Player Stats' tabs come up when its profile scrolls away
          // (on a screen under 600px the scrim scrolls the whole panel).
          if (name === 'Player stats' && viewport.width < 1024 && viewport.height >= 600) {
            const scroller = dialog.locator('[data-stats-scroll]');
            await scroller.evaluate((el) => el.scrollTo(0, 600));
            await expect(dialog.locator('[data-stats-name]')).toBeVisible();
            await expect.poll(async () => {
              const [over, tab] = [await toast.boundingBox(), await dialog.locator('[data-tab="stats"]').boundingBox()];
              return tab.y - (over.y + over.height);
            }, { message: `the ${row.name} toast covers the pinned tabs`, timeout: 5000 }).toBeGreaterThanOrEqual(0);
            await scroller.evaluate((el) => el.scrollTo(0, 0));
          }
          await page.evaluate(async () => (await import('/src/components/ui/use-toast.js')).resetToasts());
        }
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0, SLOW);
      }
    });
  }

  // A season's delivery is the longest announcement: it lists what it
  // handed over. With the season's whole name in its title and a preamble
  // before the list it ran to five lines, over Challenges' tabs, the step bar
  // and Player Stats' pencil, at every width. Raised through the store, so it
  // is App's own copy: the longest season name, a two-digit season, and the
  // three longest card names (the most a summary names) plus a cosmetic.
  for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 640, height: 800 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1280, height: 800 }]) {
    test(`a season's delivery clears the dialogs' controls at ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await bootToMainMenu(page);
      for (const [opener, name] of [['Challenges', 'Challenges'], ['How to play', 'How to play'], ['View player stats', 'Player stats']]) {
        await page.getByRole('button', { name: opener, exact: true }).click();
        const dialog = page.getByRole('dialog', { name });
        await expect(dialog).toBeVisible(SLOW);
        const summary = await page.evaluate(async () => {
          const { useGameStore, ALL_CARDS } = await import('/src/stores/gameStore.js');
          const { describeGrants } = await import('/src/lib/battlePass.js');
          const { SEASON_NAMES } = await import('/src/utils/season.js');
          const longest = (list, key) => [...list].sort((a, b) => key(b).length - key(a).length);
          const receipts = [
            { coins: 1250 }, { gems: 30 }, { packs: 3 },
            ...longest(ALL_CARDS, (c) => c.name).slice(0, 3).map((card) => ({ card })),
            { cosmetic: 'Confetti Cannon Emote' },
          ];
          const season = `Season 12: ${longest(SEASON_NAMES, (n) => n)[0]}`;
          useGameStore.setState({ pendingSeasonDeliveries: [{ id: Math.random(), season, receipts, summary: describeGrants(receipts) }] });
          return describeGrants(receipts);
        });
        const toast = page.locator('.toast-viewport > li').filter({ hasText: 'Sent over:' });
        await expect(toast).toBeVisible(SLOW);
        // The settled layout, as above: not a frame of the slide-in.
        await expect.poll(async () => controlsUnder(dialog, await toast.boundingBox()), { message: `the toast covers ${name}'s controls`, timeout: 5000 }).toEqual([]);
        await expect(toast.locator('.toast-title')).toHaveText('Season 12 rewards');
        // Cut short on screen only: the whole list is still the toast's text,
        // which is what Radix reads out.
        await expect(toast.locator('.toast-description')).toHaveText(`Sent over: ${summary}.`);
        await page.evaluate(async () => (await import('/src/components/ui/use-toast.js')).resetToasts());
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0, SLOW);
      }
    });
  }
});

// Thirty fights for the slate: every kind, every difficulty, two given up, the
// last one won on one health. An hour apart, ending an hour ago.
const FIGHTS = Array.from({ length: 30 }, (_, i) => {
  const mode = ['house', 'house', 'nightly', 'house', 'ladder', 'practice', 'house', 'pub', 'house', 'house'][i % 10];
  const won = i % 5 !== 1 && i % 7 !== 2;
  return {
    t: Math.floor(Date.now() / 1000) - (30 - i) * 3600,
    w: won ? 1 : 0,
    m: mode,
    ...(mode === 'ladder' || mode === 'pub' ? {} : { d: ['easy', 'normal', 'hard'][i % 3] }),
    ...(i % 6 === 0 ? { r: 'twoDrink' } : {}),
    n: 4 + ((i * 5) % 13),
    h: won ? 1 + (((29 - i) * 7) % 29) : i % 10 === 1 ? 17 : 0,
    b: [4, 'lg-knight', 16, 4][i % 4],
    ...(!won && i % 10 === 1 ? { q: 1 } : {}),
  };
});

// Every achievement id, read from the store's table so a new one is counted.
const ACHIEVEMENT_IDS = (() => {
  const src = readFileSync(resolve(process.cwd(), 'src/stores/gameStore.js'), 'utf8');
  const table = src.slice(src.indexOf('export const ACHIEVEMENTS = ['));
  return [...table.slice(0, table.indexOf('];')).matchAll(/id: '([^']+)'/g)].map((m) => m[1]);
})();

test.describe('player stats', () => {
  // Every count takes a thousands separator, as the result panel and the
  // achievement toast write them: this screen printed "340 / 1139 XP" and
  // "+2000" beside them.
  test('writes its counts with thousands separators', async ({ page }) => {
    await bootToMainMenu(page);
    // Level 7 needs 1,139 XP.
    await seed(page, { level: 7, xp: 1000, totalBattles: 4321 });
    await page.getByLabel('View player stats').click();
    const dialog = page.getByRole('dialog', { name: 'Player stats' });
    await expect(dialog).toBeVisible(SLOW);
    await expect(dialog.getByText('1,000 / 1,139 XP')).toBeVisible();
    await expect(dialog.getByRole('progressbar', { name: 'Level 7 XP progress: 1,000 of 1,139' })).toBeVisible();
    await expect(dialog.getByText('4,321', { exact: true })).toBeVisible();
    await dialog.locator('[data-tab="achievements"]').click();
    const rewards = await dialog.getByRole('listitem').evaluateAll((items) => items.map((li) => li.lastElementChild.textContent.trim()));
    expect(rewards.length).toBe(ACHIEVEMENT_IDS.length);
    for (const reward of rewards) expect(reward).toMatch(/^\+\d{1,3}(?:,\d{3})*coins$/);
    expect(rewards.some((r) => r.includes(',')), 'no achievement pays a thousand or more').toBe(true);
  });

  // The house rank for the level sits under the name, in small caps: the rank,
  // then the levels it covers. Worked out from the level, so a save from before
  // ranks shows one. Checked on the shortest rank and the longest (the longest
  // name with the longest label wraps to a second line at 320), against the
  // name above it, the level row below, and the panel's edges.
  for (const width of [320, 390, 1280]) {
    for (const row of [HOUSE_RANKS[0], HOUSE_RANKS[HOUSE_RANKS.length - 1]]) {
      test(`shows the ${row.name} rank under the name, inside the header, at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await bootToMainMenu(page);
        await seed(page, { level: row.min, xp: 40, playerName: 'Twenty Characters Bear' });
        await page.getByLabel('View player stats').click();
        const dialog = page.getByRole('dialog', { name: 'Player stats' });
        await expect(dialog).toBeVisible(SLOW);
        const line = dialog.locator('[data-house-rank]');
        await expect(line).toBeVisible();
        await expect(line).toContainText(houseRank(row.min).name);
        await expect(line).toContainText(rankLevels(row.min).label);
        const box = await line.boundingBox();
        const name = await dialog.getByRole('heading', { name: 'Twenty Characters Bear' }).boundingBox();
        const chip = await dialog.getByText(`Lv. ${row.min}`, { exact: true }).boundingBox();
        const panel = await dialog.locator(':scope > div').boundingBox();
        expect(box.y, 'the rank is above the name').toBeGreaterThanOrEqual(name.y + name.height - 1);
        expect(box.y + box.height, 'the rank runs into the level row').toBeLessThanOrEqual(chip.y + 1);
        expect(box.x, 'the rank leaves the panel on the left').toBeGreaterThanOrEqual(panel.x);
        expect(box.x + box.width, 'the rank leaves the panel on the right').toBeLessThanOrEqual(panel.x + panel.width);
        // Small print, not smaller than the floor the screens hold (8px).
        expect(parseFloat(await line.evaluate((p) => getComputedStyle(p).fontSize))).toBeGreaterThanOrEqual(11);
        // It is print: nothing to Tab to.
        expect(await line.evaluate((p) => p.querySelectorAll('button, a, [tabindex]').length)).toBe(0);
      });
    }
  }

  // The fight log is written where a fight is booked, whichever way it ends.
  // Both ways of not finishing one, in the real game: Concede, and a page that
  // goes away with the fight still on it.
  test('a fight given up and a fight walked out on are both on the slate', async ({ page }) => {
    const toBattle = async () => {
      await page.getByRole('button', { name: 'Battle', exact: true }).click();
      await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    };
    await bootToMainMenu(page);
    await toBattle();
    await page.getByRole('button', { name: 'Concede', exact: true }).click();
    await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
    await expect(page.getByRole('dialog', { name: 'Defeat' })).toBeVisible(SLOW);
    await page.getByRole('dialog', { name: 'Defeat' }).getByRole('button', { name: /Menu/ }).click();
    await toBattle();
    // The page goes into the back-forward cache and comes out of it: the one
    // way to leave a page and still have it here to look at.
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await expect(page.getByRole('dialog', { name: 'Defeat' })).toBeVisible(SLOW);
    await page.getByRole('dialog', { name: 'Defeat' }).getByRole('button', { name: /Menu/ }).click();
    await page.getByLabel('View player stats').click();
    const dialog = page.getByRole('dialog', { name: 'Player stats' });
    await expect(dialog.locator('[data-pip="lost"]')).toHaveCount(2, SLOW);
    await expect(dialog.locator('[data-pip="won"]')).toHaveCount(0);
    const fights = dialog.locator('[data-fight="lost"]');
    await expect(fights).toHaveCount(2);
    for (const i of [0, 1]) await expect(fights.nth(i)).toContainText(/^LGave up against Chuck on \w+ on turn 1 with \d+ health left\./);
  });

  test("a clean slate's button sits the player down to a fight", async ({ page }) => {
    await bootToMainMenu(page);
    await page.getByLabel('View player stats').click();
    const dialog = page.getByRole('dialog', { name: 'Player stats' });
    await dialog.getByRole('button', { name: 'Start a fight' }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    await expect(dialog).toHaveCount(0);
  });

  // The whole of Player Stats with a full slate, at every size the game is
  // played at. A desktop has the player down the left and the figures beside
  // them; anything narrower stacks. Nothing scrolls sideways, nothing leaves
  // the panel, and the picture of the ranks is drawn only where it has a wall.
  for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [1024, 768], [1280, 560], [1366, 768]]) {
    test(`a full slate is laid out for ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await bootToMainMenu(page);
      await seed(page, { fightLog: FIGHTS, level: HOUSE_RANKS[4].min, totalBattles: 61, totalWins: 37 });
      await page.getByLabel('View player stats').click();
      const dialog = page.getByRole('dialog', { name: 'Player stats' });
      await expect(dialog.locator('[data-pip]')).toHaveCount(10, SLOW);
      // It opens at its top, with the focus on the pencil and Close in reach.
      await expect(dialog.getByRole('button', { name: 'Edit player name' })).toBeFocused();
      await expect(dialog.getByRole('button', { name: 'Close stats' })).toBeInViewport({ ratio: 1 });
      await dialog.getByRole('button', { name: 'Show all 30 fights' }).click();
      await expect(dialog.locator('[data-fight]')).toHaveCount(30);
      const seen = await dialog.evaluate((root) => {
        const panel = root.querySelector('.dialog-panel').getBoundingClientRect();
        const region = root.querySelector('[role="region"]');
        const avatar = root.querySelector('[data-avatar]').getBoundingClientRect();
        const chart = root.querySelector('[data-height-chart]');
        const mine = root.querySelector('[data-mark="mine"]').getBoundingClientRect();
        const out = [];
        for (const el of region.querySelectorAll('*')) {
          const b = el.getBoundingClientRect();
          if (b.width > 1 && (b.left < panel.left - 0.5 || b.right > panel.right + 0.5)) out.push(el.textContent.slice(0, 40));
        }
        // A label in small caps is one line: two broke in half at 320.
        const broken = [...region.querySelectorAll('.label-caps')]
          .filter((el) => el.closest('[data-slate]') && el.getBoundingClientRect().height > 20).map((el) => el.textContent);
        return {
          out,
          broken,
          sideways: Math.max(region.scrollWidth - region.clientWidth, document.documentElement.scrollWidth - window.innerWidth),
          beside: avatar.right <= region.getBoundingClientRect().left,
          chart: chart.getBoundingClientRect().height > 0,
          standsOn: Math.abs(avatar.bottom - mine.bottom),
          width: panel.width / window.innerWidth,
        };
      });
      expect(seen.out, 'leaves the panel').toEqual([]);
      expect(seen.broken, 'a label takes two lines').toEqual([]);
      expect(seen.sideways, 'scrolls sideways').toBeLessThanOrEqual(0);
      expect(seen.beside).toBe(width >= 1024);
      expect(seen.chart).toBe(width >= 1024);
      if (width >= 1024) {
        expect(seen.standsOn, 'the bear is not on its rung').toBeLessThanOrEqual(1.5);
        expect(seen.width, 'the panel leaves a desktop empty').toBeGreaterThan(0.8);
      }
      // The figures are under the same scroller as the fights: the button that
      // opened the list can still be reached under all thirty of them.
      await dialog.getByRole('button', { name: 'Show the last 10' }).click();
      await expect(dialog.locator('[data-fight]')).toHaveCount(10);
    });
  }

  // The avatar, the name, the rank, the bar and the wallet stayed put while the
  // rest scrolled, so on a small phone every fight and all the achievements were
  // read through the bottom half of the screen. They scroll away now, and the
  // tabs stop under Close, clear of the corner a toast takes over a dialog.
  for (const [width, height] of [[320, 640], [360, 740], [390, 844]]) {
    test(`the profile scrolls away and the tabs and Close stay, at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await bootToMainMenu(page);
      await seed(page, { completedAchievements: ACHIEVEMENT_IDS.slice(0, 12), fightLog: FIGHTS });
      await page.getByLabel('View player stats').click();
      const dialog = page.getByRole('dialog', { name: 'Player stats' });
      await expect(dialog).toBeVisible(SLOW);
      await dialog.locator('[data-tab="achievements"]').click();
      const list = dialog.getByRole('region', { name: 'Achievements' });
      await expect(list).toBeVisible();
      const well = dialog.locator('[data-tab="achievements"]').locator('..');
      const wide = await well.boundingBox();
      await page.mouse.move(width / 2, height - 120);
      await page.mouse.wheel(0, 900);
      await expect.poll(async () => { const b = await well.boundingBox(); return b.y + b.height; }, { message: 'the list starts this far down' })
        .toBeLessThan(160);
      // What is read is the list, from right under the tabs to the bottom.
      const reads = await list.evaluate((region, ys) => ys.map((y) => region.contains(document.elementFromPoint(window.innerWidth / 2, y))), [165, height / 2, height - 60]);
      expect(reads).toEqual([true, true, true]);
      // Close and the tabs are whole and clear of each other, and the row
      // beside Close says whose file it is.
      const close = await dialog.getByRole('button', { name: 'Close stats' }).boundingBox();
      const tabs = await well.boundingBox();
      expect(close.y).toBeGreaterThanOrEqual(0);
      expect(tabs.y, 'the tabs run under Close').toBeGreaterThanOrEqual(close.y + close.height);
      expect(tabs.width).toBeCloseTo(wide.width, 0);
      await expect(dialog.locator('[data-stats-name]')).toBeVisible();
      // The other tab opens at its own top, still under the pinned tabs.
      await dialog.locator('[data-tab="stats"]').click();
      const slate = await dialog.locator('[data-slate]').boundingBox();
      expect(slate.y, 'the other tab opens part way down').toBeGreaterThanOrEqual(tabs.y + tabs.height - 1);
      expect(slate.y).toBeLessThan(tabs.y + tabs.height + 80);
      // Nothing in the list draws over the pinned rows as it passes under them:
      // a card's badges carry a z-index of their own.
      const through = await dialog.locator('[data-stats-scroll]').evaluate(async (scroller) => {
        const list = scroller.querySelector('[role="region"]');
        const found = [];
        const { left, top } = scroller.getBoundingClientRect();
        for (let step = 0; step < 60; step += 1) {
          await new Promise((done) => { requestAnimationFrame(done); });
          for (let dy = 4; dy < 130; dy += 9) {
            for (let dx = 8; dx < scroller.clientWidth; dx += 12) {
              const hit = document.elementFromPoint(left + dx, top + dy);
              if (list.contains(hit)) found.push(`${hit.tagName} ${hit.textContent.trim().slice(0, 20)}`);
            }
          }
          scroller.scrollTop += 10;
        }
        return [...new Set(found)];
      });
      expect(through, 'the list draws over the pinned tabs').toEqual([]);
      // Back at the top everything is where it was.
      await page.mouse.move(width / 2, height - 120);
      await page.mouse.wheel(0, -4000);
      await expect(dialog.getByRole('button', { name: 'Edit player name' })).toBeInViewport({ ratio: 1 });
      await expect(dialog.locator('[data-stats-name]')).toHaveCount(0);
      expect((await well.boundingBox()).y).toBeCloseTo(wide.y, 0);
    });
  }

  // On a desktop the bear stands on the mark of its own rank, all of it on the
  // wall, from the floor to the top rung.
  test('the bear stands on its own rung, whatever the rank', async ({ page }) => {
    await bootToMainMenu(page);
    await page.getByLabel('View player stats').click();
    await expect(page.locator('[data-height-chart]')).toBeAttached(SLOW);
    const bad = [];
    for (const [width, height] of [[1024, 768], [1024, 600], [1280, 560], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      for (const row of HOUSE_RANKS) {
        const seen = await page.evaluate(async (level) => {
          const { useGameStore } = await import('/src/stores/gameStore.js');
          useGameStore.setState({ level });
          await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); });
          const box = (selector) => document.querySelector(`.dialog-panel ${selector}`).getBoundingClientRect();
          const bear = box('[data-avatar]');
          return { off: Math.abs(bear.bottom - box('[data-mark="mine"]').bottom), over: box('[data-height-chart]').top - bear.top };
        }, row.min);
        if (seen.off > 1.5 || seen.over > 0) bad.push(`${row.name} at ${width}x${height}: ${JSON.stringify(seen)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  // Escape in the rename field reached the dialog's own Escape and closed
  // Player Stats, dropping the typed name. It cancels the edit now, the way
  // Escape backs out of the innermost thing everywhere else.
  test('Escape in the rename field cancels the edit, not the dialog', async ({ page }) => {
    await bootToMainMenu(page);
    await page.getByLabel('View player stats').click();
    const dialog = page.getByRole('dialog', { name: 'Player stats' });
    await expect(dialog).toBeVisible(SLOW);
    const pencil = dialog.getByRole('button', { name: 'Edit player name' });
    await pencil.click();
    // exact: "Edit player name" (the pencil) contains it.
    const field = dialog.getByLabel('Player name', { exact: true });
    await field.fill('Someone Else');
    await page.keyboard.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'QA Bear' })).toBeVisible();
    // The focus goes back to the control that opened the field.
    await expect(pencil).toBeFocused();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.playerName)).toBe('QA Bear');
    // Reopened, the field holds the name, not the abandoned edit.
    await pencil.click();
    await expect(field).toHaveValue('QA Bear');
    // Out of the field, Escape is the dialog's again.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  // "Achievements (0/16)" wrapped to two lines at 390 (and below), so its tab
  // stood taller than Statistics and off-centre. Each tab is one line now,
  // the count in the pill Challenges' tabs use. A two-digit count ("10/16")
  // at 320 then needed a pixel more than the switch had, and the pill sat on
  // its rim, so the full count is checked against the well too.
  for (const width of [320, 390]) {
    for (const done of [0, ACHIEVEMENT_IDS.length]) {
      test(`each tab is one line, the same height as the other, inside the switch, at ${width} with ${done} unlocked`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await bootToMainMenu(page);
        if (done) await seed(page, { completedAchievements: ACHIEVEMENT_IDS.slice(0, done) });
        await page.getByLabel('View player stats').click();
        const dialog = page.getByRole('dialog', { name: 'Player stats' });
        await expect(dialog).toBeVisible(SLOW);
        const achievements = dialog.getByRole('button', { name: new RegExp(`^Achievements\\s*\\(${done} of \\d+ unlocked\\)$`) });
        await expect(achievements).toBeVisible();
        const tabs = await dialog.locator('[data-tab]').evaluateAll((els) => els.map((b) => {
          const lines = new Set([...b.children]
            .filter((c) => c.getBoundingClientRect().width > 1)
            .map((c) => { const r = c.getBoundingClientRect(); return Math.round(r.top + r.height / 2); }));
          return { height: Math.round(b.getBoundingClientRect().height), lines: lines.size, overflows: b.scrollWidth > b.clientWidth };
        }));
        expect(tabs).toHaveLength(2);
        expect(tabs.map((t) => t.lines), 'a tab wrapped onto a second line').toEqual([1, 1]);
        expect(tabs[0].height).toBe(tabs[1].height);
        expect(tabs.some((t) => t.overflows), 'a tab runs out of its segment').toBe(false);
        // The well's content box holds both tabs: its padding is the rim.
        const fit = await dialog.locator('[data-tab]').first().evaluate((tab) => {
          const well = tab.parentElement;
          const w = well.getBoundingClientRect();
          const pad = parseFloat(getComputedStyle(well).paddingRight);
          const last = well.lastElementChild.getBoundingClientRect();
          return { lastRight: last.right, contentRight: w.right - pad, scrolls: well.scrollWidth > well.clientWidth };
        });
        expect(fit.lastRight, 'a tab runs onto the switch\'s rim').toBeLessThanOrEqual(fit.contentRight + 0.5);
        expect(fit.scrolls).toBe(false);
        await expect(achievements.locator('[data-count]')).toHaveCSS('border-radius', /px/);
      });
    }
  }
});

// The House's lines are measured in the real dialogs, line by line, from the
// tables: a character count is only a first check (a 24-character line of wide
// capitals is wider than a 24-character line of narrow ones). Dev server only:
// the tables are imported from their source paths.
test.describe('the House lines fit their slots', () => {
  test.skip(!!process.env.E2E_PREVIEW, 'imports the line tables from /src');
  // Yesterday's claim on record, so today's is waiting: the ready heading and
  // the Claim button are on screen.
  const claimWaiting = async (page, streak) => {
    const yesterday = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toDateString(); });
    await seed(page, { lastLoginDate: yesterday, consecutiveLogins: streak });
  };
  for (const width of [320, 390]) {
    test(`every Daily kicker is one line inside the header, and the heading and chip fit, at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await bootToMainMenu(page);
      await claimWaiting(page, 3);
      const dialog = page.getByRole('dialog', { name: 'Daily Rewards' });
      await expect(dialog).toBeVisible(SLOW);
      const bad = await page.evaluate(async () => {
        const { DAILY_KICKERS, dayReadyTitle } = await import('/src/lib/dailyLines.js');
        const root = document.querySelector('[role="dialog"][aria-label="Daily Rewards"]');
        const panel = root.firstElementChild.getBoundingClientRect();
        const out = [];
        const oneLine = (el, text, label) => {
          const before = el.textContent;
          el.textContent = text;
          const r = el.getBoundingClientRect();
          const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3;
          if (r.height > lh * 1.5) out.push(`${label}: "${text}" wraps (${Math.round(r.height)}px)`);
          if (r.left < panel.left || r.right > panel.right) out.push(`${label}: "${text}" leaves the panel`);
          el.textContent = before;
        };
        const kicker = root.querySelector('[data-daily-kicker]');
        for (const [band, lines] of Object.entries(DAILY_KICKERS)) for (const line of lines) oneLine(kicker, line, `kicker ${band}`);
        const heading = [...root.querySelectorAll('h3')].find((h) => /Day \d is/.test(h.textContent));
        if (!heading) out.push('the ready heading is not on screen');
        else for (let d = 1; d <= 7; d += 1) oneLine(heading, dayReadyTitle(d), 'heading');
        return out;
      });
      expect(bad).toEqual([]);
    });
  }

  test('the longest bender chip and the claimed lines fit the panel at 320', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await bootToMainMenu(page);
    await claimWaiting(page, 364);
    const dialog = page.getByRole('dialog', { name: 'Daily Rewards' });
    await expect(dialog).toBeVisible(SLOW);
    await dialog.getByRole('button', { name: 'Claim', exact: true }).click();
    // The claimed line is up at the tap. The coin figure waits on the server,
    // and the fit is measured once that figure is in the chip.
    await expect(dialog.locator('[data-paid-sub]')).toBeVisible();
    await expect(dialog.locator('[data-confirmed-coins]')).toHaveAttribute('data-confirmed-coins', /^\d+$/);
    const bad = await page.evaluate(async () => {
      const { DAILY_PAID_SUBS } = await import('/src/lib/dailyLines.js');
      const root = document.querySelector('[role="dialog"][aria-label="Daily Rewards"]');
      const panel = root.firstElementChild.getBoundingClientRect();
      const out = [];
      const chip = root.querySelector('.sr-only').parentElement;
      chip.lastChild.textContent = 'On a 365-day bender';
      const c = chip.getBoundingClientRect();
      if (c.right > panel.right || c.left < panel.left || c.height > 36) out.push(`chip ${Math.round(c.width)}x${Math.round(c.height)}`);
      const sub = root.querySelector('[data-paid-sub]');
      for (const line of DAILY_PAID_SUBS) {
        sub.textContent = line;
        const r = sub.getBoundingClientRect();
        if (r.height > 40 || r.right > panel.right) out.push(`paid sub "${line}" ${Math.round(r.height)}px`);
      }
      return out;
    });
    expect(bad).toEqual([]);
  });

  test('every locked caption and the Little Black Book fit Player Stats at 320 with no sideways scroll', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await bootToMainMenu(page);
    await page.getByLabel('View player stats').click();
    const dialog = page.getByRole('dialog', { name: 'Player stats' });
    await expect(dialog).toBeVisible(SLOW);
    await dialog.locator('[data-tab="achievements"]').click();
    await expect(dialog.getByRole('heading', { name: 'The Little Black Book' })).toBeVisible();
    const bad = await page.evaluate(() => {
      const region = document.querySelector('[role="region"][aria-label="Achievements"]');
      const out = [];
      if (region.scrollWidth > region.clientWidth) out.push(`region scrolls sideways (${region.scrollWidth} > ${region.clientWidth})`);
      const r = region.getBoundingClientRect();
      for (const el of region.querySelectorAll('[data-locked-caption], [data-book-line], h3')) {
        const b = el.getBoundingClientRect();
        if (b.right > r.right + 0.5 || b.left < r.left - 0.5) out.push(`"${el.textContent}" leaves the panel`);
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
        if (el.matches('[data-locked-caption]') && b.height > lh * 2.5) out.push(`"${el.textContent}" takes ${Math.round(b.height)}px`);
      }
      return out;
    });
    expect(bad).toEqual([]);
  });

  test('every remark on the Slate fits its slot in Player Stats at 320', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await bootToMainMenu(page);
    await seed(page, { fightLog: FIGHTS });
    await page.getByLabel('View player stats').click();
    const dialog = page.getByRole('dialog', { name: 'Player stats' });
    await expect(dialog.locator('[data-aside]')).toHaveCount(2, SLOW);
    const bad = await page.evaluate(async () => {
      const lines = await import('/src/lib/slateLines.js');
      const { HOUSE_RULES } = await import('/src/lib/houseRules.js');
      const region = document.querySelector('[role="region"][aria-label="Statistics"]');
      const out = [];
      const fits = (selector, text, rows) => {
        const el = region.querySelector(selector);
        const was = el.textContent;
        el.textContent = text;
        const height = el.getBoundingClientRect().height;
        const line = parseFloat(getComputedStyle(el).lineHeight);
        if (height > line * rows + 1) out.push(`"${text}" takes ${Math.round(height / line)} lines, not ${rows}`);
        if (region.scrollWidth > region.clientWidth) out.push(`"${text}" scrolls the panel sideways`);
        el.textContent = was;
      };
      for (const line of Object.values(lines.FORM_LINES).flat()) fits('[data-form-line]', line, 2);
      for (const line of lines.BEAR_LINES) fits('[data-bear-line]', line, 3);
      for (const line of Object.values(lines.FIGHT_ASIDES).flat()) fits('[data-aside]', line, 2);
      for (const heading of Object.values(lines.SLATE_HEADINGS)) fits('[data-fights] h3', heading, 1);
      for (const run of [1, 2, 30]) for (const won of [true, false]) fits('[data-figure="Form"] dd', lines.runWords({ run, won }), 1);
      // The longest sentence a fight can be, with the longest rule under it.
      const longest = HOUSE_RULES.reduce((a, b) => (b.label.length > a.label.length ? b : a));
      if (lines.ruleWords({ r: longest.id }) !== longest.label) out.push('a rule is not named by its label');
      fits('[data-fight] p', lines.fightWords({ w: 0, q: 1, m: 'nightly', d: 'normal', n: 28, h: 30 }), 3);
      return out;
    });
    expect(bad).toEqual([]);
  });

  test('the challenge dialog reads on the slate and the bonus line states fit at 320', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await bootToMainMenu(page);
    await page.getByRole('button', { name: 'Challenges', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Challenges' });
    await expect(dialog).toBeVisible(SLOW);
    await expect(dialog).toContainText('Slate wipes in');
    await expect(dialog).toContainText('Nothing started. We noticed.');
    await expect(dialog).toContainText('Don’t Stop Now');
    expect((await dialog.textContent()).match(/slate/gi)).toHaveLength(1);
    const bad = await page.evaluate(() => {
      const line = document.querySelector('[data-bonus-line]');
      const panel = document.querySelector('[role="dialog"][aria-label="Challenges"]').firstElementChild.getBoundingClientRect();
      const out = [];
      for (const text of ['All done. Take it before Chuck does.', 'Okay, stop. Back tomorrow.', 'Okay, stop. Back Monday.']) {
        line.textContent = text;
        const b = line.getBoundingClientRect();
        if (b.right > panel.right || b.height > 60) out.push(`"${text}" ${Math.round(b.width)}x${Math.round(b.height)}`);
      }
      return out;
    });
    expect(bad).toEqual([]);
  });
});
