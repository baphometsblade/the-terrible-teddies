// How the result panel opens. It is taller than a phone once it carries the
// tab, a level-up, the replay buttons and (on the ladder) the taunts, and it
// used to be scrolled down to Play Again as it opened: the player's first look
// at a win was the middle of a receipt, with an achievement across the
// headline. It opens at the top now, with its buttons in a foot of their own.
//
// Each fight ends once, on the shortest phone, and the panel is measured as it
// opened there and then at the other sizes. A real win is fought for the house
// panel, because only a win prints the longest one: brass, a level-up, a
// Battle Pass tier and an achievement on its way.
import { test, expect, stubSupabase, seedSignedIn, quietChallenges, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';
import { getCurrentSeason } from '../src/utils/season.js';

const TICKET = '11111111-1111-4111-8111-111111111111';
const MATCH = '22222222-2222-4222-8222-222222222222';
const PHONES = [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
  { width: 390, height: 664 },
  { width: 390, height: 844 },
];

// Three cheap hitters for the player and nothing but Ashtray Annie (1/2) for
// Chuck, from a seed that puts the hitters in the opening hand: a win on turn 7
// for anyone who plays what they can and swings. The save has to hold the
// same ten: a deal of any other deck is not the one the board asked for, and it
// would deal a fight of its own, which nobody is sure to win.
const DECK = [15, 62, 1, 51, 10, 9, 17, 21, 18, 82];
const CREW = [55, 55, 55, 55, 55, 55, 55, 55];
const deal = (body) => ({
  ok: true,
  ticket_id: TICKET,
  seed: 34,
  kind: body.kind || 'house',
  deal: {
    player_ids: DECK,
    opponent_ids: CREW,
    difficulty: body.kind === 'ladder' ? 'normal' : 'easy',
    rule: 'standard',
    nightly: body.kind === 'nightly' ? body.nightly ?? null : null,
    modifier: null,
    crew: 'the Proof Crew',
    engine: 2,
    ...(body.kind === 'ladder' ? { match_id: MATCH, ghost_deck: body.player_ids } : {}),
  },
});

// One fight short of level 2 and of a Battle Pass tier, and out of gems, so
// the shop nudge is on the panel as well.
const FULL = {
  level: 1, xp: 95, seasonXP: 90, seasonKey: getCurrentSeason().key, gems: 0, cardPacks: 0, ...quietChallenges(),
  currentDeck: DECK, ownedCards: DECK,
};

async function sitDown(page, state = {}) {
  await stubSupabase(page);
  await page.route('**testproject.supabase.co/functions/v1/verify-house-reward', async (route) => {
    const body = route.request().postDataJSON();
    await route.fulfill({
      json: body?.op === 'issue' ? deal(body) : { ok: true, won: true, counted: true, replay: false, coins: 30, xp: 50 },
    });
  });
  await seedSignedIn(page);
  await page.addInitScript((extra) => {
    const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
    Object.assign(stored.state, extra);
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  }, { ...FULL, ...state });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
}

// Play what can be played, swing with what can swing, end the turn, until the
// panel is up. The presses are keys: the point here is the end of the fight.
async function fightItOut(page) {
  const over = page.getByRole('dialog', { name: 'Victory' });
  const end = page.getByRole('button', { name: 'End Turn' });
  const press = (locator) => locator.first().press('Enter', { timeout: 5000 });
  for (let turn = 0; turn < 12; turn += 1) {
    await expect(end.or(over)).toBeVisible(SLOW);
    for (let move = 0; move < 12 && await end.isVisible(); move += 1) {
      const attacker = page.getByRole('button', { name: /^Select .* to attack$/ });
      if (await attacker.count()) {
        await press(attacker);
        await press(page.locator('[role="button"][aria-label^="Attack "]'));
        continue;
      }
      const card = page.getByRole('button', { name: /^Play / });
      if (await card.count() === 0) break;
      const before = await card.count();
      await press(card);
      if (await card.count() === before) break;
    }
    if (await over.isVisible()) return over;
    await press(end);
    const hurry = page.getByRole('button', { name: 'Hurry him up' });
    await expect(async () => {
      if (await hurry.count()) await hurry.click({ timeout: 1000 });
      await expect(end.or(over)).toBeVisible({ timeout: 700 });
    }).toPass(SLOW);
  }
  return over;
}

async function concede(page) {
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Concede', exact: true }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
  return page.getByRole('dialog', { name: 'Defeat' });
}

const FIGHTS = {
  'a house win with a level-up': async (page, state) => {
    await sitDown(page, state);
    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    const panel = await fightItOut(page);
    await expect(panel.locator('[data-level-up]')).toBeVisible(SLOW);
    return panel;
  },
  'a Nightly': async (page, state) => {
    await sitDown(page, state);
    await page.getByRole('button', { name: 'Nightly', exact: true }).click();
    await page.getByRole('dialog', { name: 'Nightly' }).getByRole('button', { name: 'Take the seat' }).click(SLOW);
    const panel = await concede(page);
    await expect(panel.locator('[data-nightly-return]')).toBeVisible(SLOW);
    return panel;
  },
  'a ladder fight': async (page, state) => {
    await sitDown(page, state);
    await page.route('**/rest/v1/rpc/my_social', (route) => route.fulfill({
      json: {
        ok: true, username: 'QA Bear', rating: 1100, peak_rating: 1100, tier: 'Getting Handsy',
        wins: 4, losses: 1, week_wins: 2, week_losses: 1, week_delta: 20, season_id: '2026-W45',
        day_room: 60, code: 'abcdef1234', label: 'Saved deck',
        open_match: { match_id: MATCH, rival_name: 'DreadBear', label: 'Saved deck', deck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
      },
    }));
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const ladder = page.getByRole('dialog', { name: 'The ladder' });
    await ladder.getByRole('tab', { name: 'Brawls' }).click(SLOW);
    await ladder.getByRole('button', { name: 'Finish it' }).click(SLOW);
    const panel = await concede(page);
    await expect(panel.getByText('Leave them a line')).toBeVisible(SLOW);
    return panel;
  },
};

// Where the things that must be on screen are, and what lies across them.
const measure = (panel) => panel.evaluate((dialog) => {
  const rect = (el) => {
    const { top, bottom, left, right } = el.getBoundingClientRect();
    return { top, bottom, left, right };
  };
  const buttons = [...dialog.querySelectorAll('[data-result-foot] button')]
    .map((el) => ({ name: el.textContent.trim(), ...rect(el) }));
  const inside = dialog.querySelector('[data-result-scroll]');
  const toast = document.querySelector('.toast-viewport > li[data-state="open"]');
  return {
    screen: { width: window.innerWidth, height: window.innerHeight },
    headline: rect(dialog.querySelector('h2')),
    focus: rect(dialog.querySelector('[data-autofocus]')),
    buttons,
    toast: toast && rect(toast),
    scrolled: inside ? inside.scrollTop : null,
    goesOn: inside ? inside.scrollHeight - inside.clientHeight > 1 : null,
    says: Number(getComputedStyle(dialog.querySelector('[data-result-more]') ?? dialog).opacity),
  };
});
const across = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5
  && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

async function expectBothEnds(page, panel, where) {
  // Polled: the panel is still arriving at 85% of its size for a moment.
  await expect(async () => {
    const m = await measure(panel);
    const on = (box, what) => {
      expect(box.top, `${where}: ${what} is above the top`).toBeGreaterThanOrEqual(0);
      expect(box.bottom, `${where}: ${what} is below the fold`).toBeLessThanOrEqual(m.screen.height);
      expect(box.left, `${where}: ${what} starts off the side`).toBeGreaterThanOrEqual(0);
      expect(box.right, `${where}: ${what} runs off the side`).toBeLessThanOrEqual(m.screen.width);
      if (m.toast) expect(across(box, m.toast), `${where}: the announcement lies over ${what}`).toBe(false);
    };
    on(m.headline, 'the headline');
    on(m.focus, 'the focused button');
    expect(m.buttons.length, `${where}: no buttons in the foot`).toBeGreaterThan(0);
    for (const button of m.buttons) on(button, button.name);
    expect(m.scrolled, `${where}: opened scrolled`).toBe(0);
    // Longer than its room, it says so; whole, it does not.
    expect(m.says, `${where}: ${m.goesOn ? 'nothing says there is more' : 'it promises more than there is'}`).toBe(m.goesOn ? 1 : 0);
  }).toPass({ timeout: 10_000 });
}

// An announcement as long as they come, held up for the whole of the test.
const announce = (page) => page.evaluate(async () => {
  const { toast, clearAnnouncements } = await import('/src/components/ui/use-toast.js');
  clearAnnouncements();
  toast({ queue: true, duration: 120_000, title: 'Achievement Unlocked!', description: 'Complete Collection — +10,000 coins and the bar owes you a drink' });
});

for (const [name, fight] of Object.entries(FIGHTS)) {
  test.describe(name, () => {
    test.use({ viewport: PHONES[0] });

    test('opens on its headline with the buttons in reach, and no announcement across either', async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      const panel = await fight(page);
      await expectBothEnds(page, panel, 'as it opened');
      await page.screenshot({ path: artifactPath(testInfo, 'result-panel', `${name.replace(/ /g, '-')}-as-it-opened.png`) });
      await expect(panel.locator('[data-autofocus]')).toBeFocused();
      await announce(page);
      await expect(page.locator('.toast-viewport > li').filter({ hasText: 'the bar owes you a drink' })).toBeVisible(SLOW);
      for (const size of [...PHONES, { width: 667, height: 375 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(size);
        await expectBothEnds(page, panel, `${size.width}x${size.height}`);
        await page.screenshot({ path: artifactPath(testInfo, 'result-panel', `${name.replace(/ /g, '-')}-${size.width}x${size.height}.png`) });
      }
      // Scrolled to its end, the last line is clear of the foot and nothing
      // says there is more.
      await page.setViewportSize(PHONES[0]);
      await panel.locator('[data-result-scroll]').evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await expect.poll(async () => (await panel.locator('[data-result-more]').evaluate((el) => Number(getComputedStyle(el).opacity)))).toBe(0);
    });
  });
}

test.describe('with larger text', () => {
  test.use({ viewport: PHONES[0] });

  test('a house win with a level-up still opens on its headline with the buttons in reach', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const panel = await FIGHTS['a house win with a level-up'](page, { textSize: 'larger' });
    await announce(page);
    await expect(page.locator('.toast-viewport > li').filter({ hasText: 'the bar owes you a drink' })).toBeVisible(SLOW);
    // 1136 is the narrowest window with the toast in the corner, and the panel
    // and the toast both grow with the text.
    for (const size of [...PHONES, { width: 1136, height: 768 }]) {
      await page.setViewportSize(size);
      await expectBothEnds(page, panel, `${size.width}x${size.height}, larger text`);
      await page.screenshot({ path: artifactPath(testInfo, 'result-panel', `larger-text-${size.width}x${size.height}.png`) });
    }
  });
});

// The replay opens over the result. The announcement's place on the result's
// foot is the replay's controls, so there it goes back to the corner every
// other dialog keeps clear.
test.describe('with the replay open over it', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('an announcement goes to the corner, as over any other dialog', async ({ page }) => {
    const panel = await FIGHTS['a Nightly'](page);
    await announce(page);
    const toast = page.locator('.toast-viewport > li').filter({ hasText: 'the bar owes you a drink' });
    const middle = () => toast.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return (top + bottom) / 2 / window.innerHeight;
    });
    await expect(toast).toBeVisible(SLOW);
    await expect.poll(middle, 'over the result it stands on the foot').toBeGreaterThan(0.5);
    await panel.getByRole('button', { name: 'Watch it back' }).click();
    const replay = page.locator('[data-replay-root]');
    await expect(replay).toBeVisible(SLOW);
    await expect.poll(middle, 'over the replay it is in the corner').toBeLessThan(0.2);
    await page.keyboard.press('Escape');
    await expect(replay).toHaveCount(0);
    await expect.poll(middle, 'and back on the foot once the replay is shut').toBeGreaterThan(0.5);
  });
});
