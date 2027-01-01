// Accessibility regression guard for Terrible Teddies.
//
// Runs @axe-core/playwright (WCAG 2.2 A/AA) against every screen and dialog
// in the app — main menu, collection, deck builder, battle board, and the six
// dialogs — asserting zero violations on each. Reuses the same hermetic
// session/stubbing boot as e2e/smoke.spec.js (see e2e/helpers/session.js) so
// this spec never touches a real backend.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, bootToMainMenu, passTheLanding, SLOW, sickChips, slowOpener } from './helpers/session.js';
import { getCurrentSeason } from '../src/utils/season.js';
import { EARNED_OPENS_PER_DAY } from '../src/lib/packEconomy.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

// Waits for entrance animations to finish before axe samples the page.
//
// This is not padding: axe composites an element's colour against everything
// behind it, so an element caught mid-fade reports the *blended* colour rather
// than its resting one. The leaderboard's "YOU" badge is night-950 on
// brass-400 — 9.4:1 at rest — but scanned at ~64% opacity it composites to
// #452c15 on #9c6408 and reports a bogus 2.61:1 failure. Note that the
// suite-wide `reducedMotion: 'reduce'` does not prevent this: framer-motion
// treats opacity as vestibular-safe and keeps animating it under reduced
// motion, dropping only the transform/layout part.
//
// The leaderboard staggers its rows 40ms apart, capped at rank 12, so the
// last one starts by ~0.6s (a 0.1s lead plus 0.48s) and its fade is done by
// ~0.95s; the wait for running animations plus the buffer covers that.
async function settle(page) {
  await page
    .waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, {
      timeout: 5_000,
    })
    .catch(() => {}); // framer drives some animations off rAF, not WAAPI — the wait below covers those
  await page.waitForTimeout(900);
}

// Runs axe and asserts zero violations, printing a readable summary (rule,
// impact, node count, and the offending HTML/failure reason for each node)
// in the assertion message when something regresses.
async function expectNoViolations(page, label) {
  await settle(page);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  const summary = results.violations
    .map((v) => {
      const nodes = v.nodes
        .map((n) => `    - ${n.html}\n      ${n.failureSummary.replace(/\n/g, '\n      ')}`)
        .join('\n');
      return `[${v.impact}] ${v.id} (${v.nodes.length} node${v.nodes.length === 1 ? '' : 's'}): ${v.help}\n${nodes}`;
    })
    .join('\n\n');

  expect(
    results.violations,
    `axe found ${results.violations.length} violation type(s) on "${label}":\n\n${summary}`
  ).toHaveLength(0);
}

test.beforeEach(async ({ page, doorPassed }) => {
  // The door's own audit (at the end of this file) is of a device that has
  // not passed it yet, and boots itself.
  if (doorPassed) await bootToMainMenu(page);
});

test('main menu has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await expectNoViolations(page, 'main menu');
});

// WCAG 1.4.4: text resized to 200% must not lose content or controls. The
// game's own Larger setting is a separate step; this is the browser zoom a
// player actually uses.
test('main screens keep their controls at 200% text', async ({ page }) => {
  // 320px is the reflow width; 200% root text is WCAG 1.4.4. Together they
  // catch both a zoomed phone and type that no longer fits its slot.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collection', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `menu scrolls ${overflow}px sideways at 200% text`).toBeLessThanOrEqual(1);

  await page.getByRole('button', { name: 'Collection', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Card Collection' })).toBeVisible(SLOW);
  await expect(page.getByRole('button', { name: '← Menu' })).toBeVisible();

  await page.getByRole('button', { name: '← Menu' }).click();
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await expect(page.getByRole('button', { name: '← Menu' })).toBeVisible();
});

// Past the first night: the Tonight strip at its fullest, and every badge a
// tile can wear, on a phone and on a desk.
for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
  test(`the menu with things to do has no WCAG 2.1 A/AA violations at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      const save = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
      Object.assign(save.state, { totalBattles: 9, totalWins: 6, currentWinStreak: 3, level: 14, cardPacks: 2 });
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(save));
    });
    await page.reload();
    await expect(page.locator('[data-tonight-item]')).toHaveCount(3, SLOW);
    await expectNoViolations(page, `main menu with things to do (${viewport.width}px)`);
  });
}

test('collection has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Collection', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Card Collection' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'collection');
});

test('battle board has no WCAG 2.1 A/AA violations', async ({ page }) => {
  // Chuck's opening quip fades in, stays 3.2 s, and fades out. axe composites
  // colours, so a bubble caught mid-fade reports a blended colour. Waiting
  // for it to be opaque was not enough: the 900 ms settle plus the scan
  // could run into its fade-out under a loaded run, and nothing that waits
  // in Node can hold a page timer (axe itself stalls on a paused page clock).
  // So the bubble is copied, in the frame it is first fully opaque, into a
  // still node at the same place in the felt, and the board is audited once
  // the real one has gone: the copy keeps its colours under audit, and
  // nothing on the page is mid-fade.
  const copied = page.waitForFunction(() => {
    const bubble = [...document.querySelectorAll('[data-speech="opponent"]')].find((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        if (Number(getComputedStyle(n).opacity) < 1) return false;
      }
      return true;
    });
    if (!bubble) return false;
    const still = bubble.cloneNode(true);
    still.removeAttribute('data-speech');
    still.id = 'a11y-still-quip';
    Object.assign(still.style, { opacity: '1', transform: 'none' });
    bubble.parentElement.appendChild(still);
    return true;
  }, null, { timeout: 30_000, polling: 'raf' });
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await copied;
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await expect(page.locator('[data-speech]')).toHaveCount(0, SLOW);
  await expect(page.locator('#a11y-still-quip')).toBeVisible();
  await expectNoViolations(page, 'battle board');
});

// The question "← Menu" and Concede ask before giving up a live battle. It
// replaced a window.confirm, which axe could never see.
test('leave-battle dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.addInitScript(() => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    stored.state.currentWinStreak = 2; // so the streak line is audited too
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: '← Menu' }).click();
  await expect(page.getByRole('dialog', { name: 'Leave this battle?' })).toBeVisible();
  // Chuck's opening line is still fading out behind the scrim for a few
  // seconds, and axe composites a half-faded bubble into a colour it never
  // rests at; audit the settled page.
  await expect(page.locator('[data-speech="opponent"]:visible')).toHaveCount(0, SLOW);
  await expectNoViolations(page, 'leave-battle dialog');
});

// The result panel and the Tab it prints. The receipt is cream paper under dark
// ink in a dark panel: its own contrast is only checked if axe can work out
// the paper (a plain colour, with the ring stain as a layer of its own), and
// the panel is audited with the most on it, a level-up, a Battle Pass tier and
// the shop nudge, and again short, where the itemized rows are screen-reader
// only.
for (const viewport of [{ width: 390, height: 844 }, { width: 390, height: 640 }]) {
  test(`result panel (the Tab) has no WCAG 2.1 A/AA violations at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript((extra) => {
      const raw = localStorage.getItem('terrible-teddies-storage');
      const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
      Object.assign(stored.state, extra);
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    }, { level: 1, xp: 95, seasonXP: 90, seasonKey: getCurrentSeason().key, gems: 0, cardPacks: 0 });
    await page.reload();
    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    await page.getByRole('button', { name: 'Concede', exact: true }).click();
    await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
    const panel = page.getByRole('dialog', { name: 'Defeat' });
    await expect(panel).toBeVisible(SLOW);
    await expect(panel.locator('[data-level-up]')).toBeVisible();
    await expect(panel.locator('[data-pass-tier]')).toBeVisible();
    await expectNoViolations(page, 'result panel');
  });
}

// Every stop in the tab order must be a real control. axe checks the controls
// it can recognise; it cannot see a stop that is NOT a control, because a
// focusable element with no role is not "wrong" markup, merely useless. Two
// such classes have shipped: cards that advertised actions they would not
// perform, and — the one this pins — Framer Motion making every TeddyCard
// focusable because it carried a whileTap gesture, which put a dead stop
// inside every card in the game. Checked on the two densest screens.
const deadTabStops = (page) =>
  page.evaluate(() => {
    const NATIVE = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']);
    const ROLES = new Set(['button', 'link', 'switch', 'checkbox', 'radio', 'tab', 'menuitem',
      'option', 'slider', 'textbox', 'combobox', 'region', 'dialog', 'alertdialog', 'listbox']);
    // One deliberate exception: a Radix toast. Its <li> is focusable so a
    // keyboard user can reach it and dismiss it with Escape (Radix handles the
    // key on the li itself), inside Radix's own labelled notification region.
    // It is a control without a role attribute, not a dead stop.
    const isRadixToast = (el) => el.tagName === 'LI' && el.hasAttribute('data-swipe-direction');
    return [...document.querySelectorAll('[tabindex]')]
      .filter((el) => el.tabIndex >= 0 && el.offsetParent !== null)
      .filter((el) => !NATIVE.has(el.tagName) && !ROLES.has(el.getAttribute('role')) && !isRadixToast(el))
      .map((el) => el.outerHTML.slice(0, 120));
  });

test('every tab stop on the menu and the battle board is a real control', async ({ page }) => {
  expect(await deadTabStops(page), 'menu').toEqual([]);

  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await expect.poll(() => page.getByRole('button', { name: /^Play / }).count(), SLOW).toBeGreaterThan(0);
  expect(await deadTabStops(page), 'battle board').toEqual([]);
});

test('shop dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Shop', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Shop' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'shop dialog');
});

// The Shop opens on Card Packs, so the audit above never reaches Buy Gems.
// With the till closed that tab is the free-gem routes, the poll, and the
// developer's Patreon link.
test('the closed Buy Gems tab, Patreon link and all, has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Shop', exact: true }).click();
  const shop = page.getByRole('dialog', { name: 'Shop' });
  await expect(shop).toBeVisible(SLOW);
  await shop.getByRole('button', { name: 'Buy Gems' }).click();
  await expect(shop.locator('[data-patreon="shop"]')).toBeVisible(SLOW);
  await expectNoViolations(page, 'closed Buy Gems tab');
});

test('challenges dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Challenges', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Challenges' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'challenges dialog');
});

test('nightly dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Nightly', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Nightly' });
  await expect(dialog).toBeVisible(SLOW);
  await expect(dialog.locator('[data-nightly-next]')).toBeVisible();
  await expectNoViolations(page, 'nightly dialog');
});

test('settings dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'settings dialog');
});

test('wardrobe dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Wardrobe', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Wardrobe' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'wardrobe dialog');
});

test('deck builder has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Deck Builder', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Deck Builder' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'deck builder');
});

// The two dialogs that live on the card screens rather than the menu. Neither
// was ever audited here: smoke.spec.js checks their focus and Escape handling,
// which says nothing about contrast or names. The redesign gave both new
// controls (a header close button, an icon medallion, a length counter).
test('collection card-detail dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Collection', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Card Collection' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: /^View / }).first().click();
  await expect(page.getByRole('dialog', { name: /details$/ })).toBeVisible(SLOW);
  await expectNoViolations(page, 'card-detail dialog');
});

test('deck builder Save-deck dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Deck Builder', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Deck Builder' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Save As...' }).click();
  await expect(page.getByRole('dialog', { name: 'Save deck' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'save-deck dialog');
});

// The question "← Menu" asks when the deck has edits that are not the battle
// deck yet, with the "Unsaved changes" line showing behind it.
// A deck card's flavor line open under its row: the toggle's name and
// expanded state, the line's contrast on the row's recessed well.
test('deck builder with a flavor line open has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Deck Builder', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Deck Builder' })).toBeVisible(SLOW);
  const toggle = page.locator('[data-deck-panel] [data-flavor-toggle]').first();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-flavor-panel] p')).toBeVisible();
  await expectNoViolations(page, 'deck builder, a flavor line open');
});

test('deck builder leave-without-saving dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Deck Builder', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Deck Builder' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: /^Remove .+ from deck$/ }).first().click();
  await page.getByRole('button', { name: '← Menu' }).click();
  await expect(page.getByRole('dialog', { name: 'Leave without saving?' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'leave-without-saving dialog');
});

// The card screens lay out differently on a phone: the collection's tier dots
// and scrolling filter row, and the Deck Builder's bar, exist only there.
test.describe('card screens on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('collection has no WCAG 2.1 A/AA violations', async ({ page }) => {
    await page.getByRole('button', { name: 'Collection', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Card Collection' })).toBeVisible(SLOW);
    await expectNoViolations(page, 'collection (phone)');
  });

  test('card-detail dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
    await page.getByRole('button', { name: 'Collection', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Card Collection' })).toBeVisible(SLOW);
    await page.getByRole('button', { name: /^View / }).first().click();
    await expect(page.getByRole('dialog', { name: /details$/ })).toBeVisible(SLOW);
    await expectNoViolations(page, 'card-detail dialog (phone)');
  });

  test('deck builder has no WCAG 2.1 A/AA violations', async ({ page }) => {
    await page.getByRole('button', { name: 'Deck Builder', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Deck Builder' })).toBeVisible(SLOW);
    // With an edit, so the bar's unsaved mark and the panel's line are audited.
    await page.getByRole('button', { name: /^Remove .+ from deck$/ }).first().click();
    await expect(page.locator('[data-deck-bar]')).toBeVisible();
    await expectNoViolations(page, 'deck builder (phone)');
  });
});

// The remaining dialogs are all reached the same way and only need their
// trigger + accessible dialog name, so they share one table-driven test
// rather than five near-identical copies.
const DIALOGS = [
  { trigger: 'Battle Pass', dialog: 'Battle Pass' },
  { trigger: 'Rankings', dialog: 'Leaderboard' },
  { trigger: 'Card Packs', dialog: 'Card packs' },
  { trigger: 'Back Room', dialog: 'The back room' },
];

test('house ladder dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Rankings', exact: true }).click();
  await page.getByRole('button', { name: 'The ladder', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'The ladder' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'house ladder');
});

for (const { trigger, dialog } of DIALOGS) {
  test(`${dialog} dialog has no WCAG 2.1 A/AA violations`, async ({ page }) => {
    await page.getByRole('button', { name: trigger, exact: true }).click();
    await expect(page.getByRole('dialog', { name: dialog })).toBeVisible(SLOW);
    await expectNoViolations(page, `${dialog} dialog`);
  });
}

// The Premium confirm, short of gems: its term, its totals, and the brass
// "Get gems" that replaced a dead Purchase.
test('battle pass premium confirm has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Battle Pass', exact: true }).click();
  const pass = page.getByRole('dialog', { name: 'Battle Pass' });
  await expect(pass).toBeVisible(SLOW);
  await pass.getByRole('button', { name: /^Unlock Premium/ }).click();
  const confirm = page.getByRole('dialog', { name: 'Unlock Premium Pass' });
  await expect(confirm.getByRole('button', { name: 'Get gems' })).toBeVisible();
  await expectNoViolations(page, 'battle pass premium confirm');
});

// The stub serves an empty board, so the audit above only ever saw the empty
// state. A full one has the podium, fifty rows and a "50+" rank to check.
test('leaderboard with a full board has no WCAG 2.1 A/AA violations', async ({ page }) => {
  const rows = Array.from({ length: 50 }, (_, i) => ({
    username: i === 0 ? 'GrizzlyAdamsFamily' : `Rival${i + 1}`,
    wins: 200 - i * 3, losses: 10, experience: 4000 - i * 50, best_win_streak: i < 4 ? 9 - i : 2,
  }));
  await page.route('**/rest/v1/leaderboard**', (route) => route.fulfill({ json: rows }));
  await page.getByRole('button', { name: 'Rankings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Leaderboard' });
  await expect(dialog.getByText('Outside the top 50')).toBeAttached(SLOW);
  await expectNoViolations(page, 'leaderboard, full board');
});

// Daily Rewards auto-opens on the first launch of each day, so for most
// players it is the first dialog they ever see — and it was the one dialog
// this suite never audited (the session seed marks today as already visited,
// so it never auto-opens here). Opened from its header button instead.
test('daily rewards dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: /^Daily rewards/ }).click();
  await expect(page.getByRole('dialog', { name: 'Daily Rewards' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'daily rewards dialog');
});

// The seed above has today already claimed, so that audit sees the reopened
// panel. The claim itself has two more states: waiting for the tap, and the
// payout with the card it drew.
test('daily rewards before and after the claim have no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.addInitScript(() => {
    const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
    const y = new Date();
    y.setDate(y.getDate() - 1);
    Object.assign(stored.state, { lastLoginDate: y.toDateString(), consecutiveLogins: 1 });
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'Daily Rewards' });
  await expect(dialog.getByRole('button', { name: 'Claim', exact: true })).toBeVisible(SLOW);
  await expectNoViolations(page, 'daily rewards, ready to claim');
  await dialog.getByRole('button', { name: 'Claim', exact: true }).click();
  await expect(dialog.locator('[data-reveal-card="up"]')).toBeVisible(SLOW);
  await expectNoViolations(page, 'daily rewards, claimed');
});

test('player stats dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  // Opened from the avatar chip in the menu header, not a menu tile.
  await page.getByLabel('View player stats').click();
  await expect(page.getByRole('dialog', { name: 'Player stats' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'player stats dialog');
});

// The same dialog with fights on its slate, on a phone and on a desktop, where
// the profile is a column of its own with the ranks drawn up the wall.
for (const [width, height] of [[390, 844], [1366, 768]]) {
  test(`player stats with a full slate has no WCAG 2.1 A/AA violations at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => {
      const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage') || '{"state":{},"version":3}');
      stored.state.fightLog = Array.from({ length: 12 }, (_, i) => ({
        t: Math.floor(Date.now() / 1000) - (12 - i) * 3600, w: i % 3 ? 1 : 0, m: 'house', d: i % 2 ? 'hard' : 'easy', n: 9, h: i % 3 ? 3 : 0, b: 4,
      }));
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    });
    await page.reload();
    await page.getByLabel('View player stats').click();
    const dialog = page.getByRole('dialog', { name: 'Player stats' });
    await expect(dialog.locator('[data-pip]')).toHaveCount(10, SLOW);
    await expect(dialog.locator('[data-split]')).toHaveCount(2);
    await expectNoViolations(page, `player stats, a full slate, ${width}`);
  });
}

// axe cannot catch this class of defect, which is exactly why it needs its own
// test: an element with role="button", a tab stop and a good accessible name
// is valid markup even when its handler declines to do anything. The battle
// board used to gate every interaction INSIDE the handler —
// `pressable(() => phase === 'main' && playCard(card), …)` — so a keyboard or
// screen-reader player tabbed through as many as sixteen cards announcing
// "Play Whiskey Bear, button" / "Attack Chuck's Goon, button" while it was not
// even their turn, and activating any of them did nothing at all. Sighted
// players never saw it: they can see whose turn it is.
// The Tutorial was the one dialog this suite never opened, and that gap had a
// cost: its nine step dots render no text and carried no aria-label, so they
// were anonymous buttons — exactly what axe reports as a violation — and axe
// never got to look at them. Every dialog the app can open belongs here.
test('tutorial dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'How to play' }).click();
  await expect(page.getByRole('button', { name: /Go to step 1 of \d+/ })).toBeVisible(SLOW);
  await expectNoViolations(page, 'tutorial dialog');
});

// The battle board's announcements must reach a screen reader at EVERY
// viewport. The only live region on the board used to carry md:hidden, so from
// 768px up it sat in a display:none subtree — out of the accessibility tree —
// and the whole opponent turn passed in silence. A desktop viewport is the
// default here, which is precisely the case that was broken.
test('the battle board has a live region that survives the desktop viewport', async ({ page }) => {
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);

  // Present, non-empty, and actually rendered (not display:none) — the last of
  // those is the part md:hidden broke while leaving the element in the DOM.
  const live = page.locator('[aria-live="polite"]:not([aria-hidden="true"])');
  await expect.poll(() => live.count(), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(live.first()).not.toBeEmpty();
  expect(
    await live.first().evaluate((el) => getComputedStyle(el).display)
  ).not.toBe('none');
});

// The announcer used to be one line of text holding the newest entry. Chuck's
// turn writes several entries in a single render — his opener, each play, each
// hit, a kill and then the face damage — so the text jumped straight to the
// last of them and a screen-reader player was never told, for one, that their
// creature had died. It is now a log of separate entries, each announced as it
// is added. Pinned by structure: after a full Chuck turn the region must hold
// more than one entry (the single-text version held none).
test('the board announcer keeps every entry of a batch, not just the last', async ({ page }) => {
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  const endTurn = page.getByRole('button', { name: 'End Turn' });
  await expect(endTurn).toBeVisible(SLOW);
  await endTurn.click();
  await expect(page.getByText(/Turn 2/)).toBeVisible(SLOW);
  await expect(endTurn).toBeVisible(SLOW);

  const log = page.locator('[role="log"][aria-live="polite"]');
  await expect(log).toHaveCount(1);
  await expect.poll(() => log.locator(':scope > *').count(), SLOW).toBeGreaterThan(1);
});

test('cards only advertise themselves as buttons when they can actually be used', async ({ page }) => {
  await slowOpener(page); // the creature played has to live through Chuck's first turn
  // Force a deck of cheap action cards (as e2e/smoke.spec.js does) so the
  // first play is affordable on 3 energy and lands a creature on the field —
  // the default deck shuffles in specials, which never reach the field at all.
  await page.addInitScript(() => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    stored.state.currentDeck = [1, 2, 3, 4, 5, 6];
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await page.reload();

  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  const endTurn = page.getByRole('button', { name: 'End Turn' });
  await expect(endTurn).toBeVisible(SLOW);

  const playable = page.getByRole('button', { name: /^Play / });
  const selectable = page.getByRole('button', { name: /to attack$/ });
  const attackable = page.getByRole('button', { name: /^Attack .+/ });

  // The player's turn: the hand is playable. This is also the control case —
  // without it a change that made nothing focusable would pass here
  // vacuously. Nothing is on the player's side yet, and an enemy card is a
  // target only once an attacker has been chosen, so neither may claim to be
  // a button.
  await expect.poll(() => playable.count(), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(selectable).toHaveCount(0);
  await expect(attackable).toHaveCount(0);

  await playable.first().click();

  // The turn is one phase, so the hand stays live after a play. The creature
  // just played is warming up and cannot attack, so it must not claim to be
  // an attacker. (This step used to press a "⚔️ Battle" phase button, after
  // which the hand went dead and every creature became selectable; merging
  // the phases removed both halves of that.)
  // Exact: the cards' screen-reader descriptions say "Warming Up" too.
  await expect(sickChips(page)).toHaveCount(2);
  await expect.poll(() => playable.count(), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(selectable).toHaveCount(0);
  await expect(attackable).toHaveCount(0);

  // On the opponent's turn nothing of the player's is actionable.
  await endTurn.click();
  await expect
    .poll(() => playable.count().then((p) => selectable.count().then((c) => p + c)), {
      timeout: 15_000,
    })
    .toBe(0);

  // Back on the player's turn the ready creature and the hand are live at the
  // same time, with no phase switch in between.
  await expect(page.getByText(/Turn 2/)).toBeVisible(SLOW);
  await expect.poll(() => selectable.count(), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(() => playable.count(), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(attackable).toHaveCount(0);
  // Choosing an attacker is what makes Chuck's cards targets.
  await selectable.first().click();
  await expect.poll(() => attackable.count(), { timeout: 15_000 }).toBeGreaterThan(0);
});

// The store and pack surfaces added with the storefront and reveal rework:
// the Shop's odds dialog, a pack mid-reveal (face-down cards are buttons, a
// rare-or-better one named by its light), and the empty Card Packs state.
test('pack odds dialog has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.getByRole('button', { name: 'Shop', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Shop' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'View odds' }).click();
  await expect(page.getByRole('dialog', { name: 'Pack odds' })).toBeVisible(SLOW);
  await expectNoViolations(page, 'pack odds dialog');
});

test('a pack mid-reveal has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.addInitScript(() => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    Object.assign(stored.state, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Card Packs', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Card packs' });
  await expect(dialog).toBeVisible(SLOW);
  await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
  // One card turned, the rest still face down and turnable.
  await dialog.getByRole('button', { name: /^Turn over card 1(,|$)/ }).click();
  await expect(dialog.getByRole('button', { name: /^Turn over card 2(,|$)/ })).toBeVisible(SLOW);
  await expectNoViolations(page, 'pack reveal');
});

test('the empty Card Packs table has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.addInitScript(() => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    // Affordable, so the panel's Buy control is on the page to be audited.
    Object.assign(stored.state, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 0, coins: 250, gems: 0 });
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Card Packs', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Card packs' });
  await expect(dialog.getByRole('heading', { name: 'No packs to open' })).toBeVisible(SLOW);
  await expect(dialog.getByRole('button', { name: 'Buy a Card Pack' })).toBeVisible();
  // The Nightly row and its route are on the page to be audited too.
  await expect(dialog.getByRole('button', { name: 'Open the Nightly' })).toBeVisible();
  await expectNoViolations(page, 'empty card packs table');
});

test("the Card Packs table at the day's open limit has no WCAG 2.1 A/AA violations", async ({ page }) => {
  await page.addInitScript((used) => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    Object.assign(stored.state, {
      cardPacks: 1, premiumPacks: 0, legendaryPacks: 0, earnedOpensToday: used, earnedOpensDay: new Date().toDateString(),
    });
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  }, EARNED_OPENS_PER_DAY);
  await page.reload();
  await page.getByRole('button', { name: 'Card Packs', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Card packs' });
  await expect(dialog.locator('[data-opens-cap]')).toBeVisible(SLOW);
  await expectNoViolations(page, 'card packs at the open limit');
});

// The menu's bar-clock sign hangs in the hero from md up (and the Battle
// button's line follows the same clock): audited in each part of the night,
// since each is a different tone, and CLOSED a half-lit one with a note.
// The sign is decoration (aria-hidden), but its colours are measured anyway.
const NIGHT = [
  ['early', 10], ['afternoon', 13], ['happy hour', 17], ['late', 22], ['last call', 1], ['closed', 3],
];
for (const [part, hour] of NIGHT) {
  test(`the menu has no WCAG 2.1 A/AA violations at ${part}, with its sign lit`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(2026, 9, 31, hour, 30));
    await page.reload();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await expect(page.locator('.neon')).toBeVisible();
    await expectNoViolations(page, `main menu at ${part}`);
  });
}

// A new account's checklist. The seeded menu already has the tutorial done and
// no fights, so the list is on the menu the audits above scan; this pins it
// by name, including the step that is only a tick.
test('the first-night checklist has no WCAG 2.1 A/AA violations', async ({ page }) => {
  const list = page.getByRole('region', { name: 'First night' });
  await expect(list).toBeVisible(SLOW);
  await expect(list.getByRole('button', { name: 'Sit one fight' })).toBeVisible();
  await expectNoViolations(page, 'first night');
});

// The finished pull's Share control. The tally is public; the card's name is
// not part of the button.
test('a finished pack with its share control has no WCAG 2.1 A/AA violations', async ({ page }) => {
  await page.addInitScript(() => {
    const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
    Object.assign(stored.state, { cardPacks: 1, premiumPacks: 0, legendaryPacks: 0, animationsEnabled: false });
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Card Packs', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Card packs' });
  await expect(dialog).toBeVisible(SLOW);
  await dialog.getByRole('button', { name: /^Open Pack/ }).click();
  const share = dialog.getByRole('button', { name: /Share this pull/ });
  await expect(share).toBeVisible(SLOW);
  const label = await share.getAttribute('aria-label');
  const shown = await dialog.locator('[data-flavor-name]').textContent();
  expect(label).toMatch(/18 plus/);
  expect(label).not.toContain(shown.trim());
  await expectNoViolations(page, 'finished pack');
});

// The install offer only exists once the browser asks. Dispatch that event
// and audit the menu with the two new controls on it.
test('the home-screen offer has no WCAG 2.1 A/AA violations', async ({ page }) => {
  // The offer waits for a fight. A first visit stays quiet.
  await page.addInitScript(() => {
    const saved = JSON.parse(localStorage.getItem('terrible-teddies-storage') || '{"state":{}}');
    saved.state.totalBattles = 1;
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    event.prompt = () => {};
    event.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(event);
  });
  const offer = page.getByRole('region', { name: 'Add to Home Screen' });
  await expect(offer).toBeVisible();
  await expect(offer.getByRole('button', { name: 'Take the bar home' })).toBeVisible();
  await expectNoViolations(page, 'home screen offer');
});

// Terms and privacy are the pages linked from the door. They are not the
// game, and the door does not wrap them.
test.describe('the legal pages', () => {
  test.use({ doorPassed: false });

  for (const [path, heading] of [['/terms', 'Terms of use'], ['/privacy', 'Privacy']]) {
    test(`${heading} has no WCAG 2.1 A/AA violations`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible(SLOW);
      await expectNoViolations(page, heading);
    });
  }
});

// The door: what a device that has never answered it sees (the specs above
// start past it). Its scene and its plain turning away are each audited,
// here as at the other widths in e2e/door.spec.js.
test.describe('the door', () => {
  test.use({ doorPassed: false });

  test('has no WCAG 2.1 A/AA violations, and no dead tab stops', async ({ page }) => {
    await page.route('**testproject.supabase.co/**', (route) => route.fulfill({ json: {} }));
    await page.goto('/');
    await passTheLanding(page);
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    await expect(page.locator('form[data-armed="true"]')).toBeVisible();
    await expectNoViolations(page, 'the door');
    expect(await deadTabStops(page), 'the door').toEqual([]);

    const today = new Date();
    const day = String(Math.min(today.getDate(), 28)).padStart(2, '0');
    const month = String(today.getMonth() + 1).padStart(2, '0');
    await page.locator('#door-dob-year').selectOption(String(today.getFullYear() - 12));
    await page.locator('#door-dob-month').selectOption(String(Number(month)));
    await page.locator('#door-dob-day').selectOption(String(Number(day)));
    await page.getByRole('button', { name: 'Check my age' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Sorry, this room is 18+.' })).toBeVisible();
    await expectNoViolations(page, 'the turning away');
  });
});
