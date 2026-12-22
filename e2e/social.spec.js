import { test, expect, stubSupabase, seedSignedIn, SLOW } from './helpers/session.js';
import { challengeUrl } from '../src/lib/social/ladder.js';
import { shareTextOf, victorySpec } from '../src/lib/social/victoryCard.js';

const standing = {
  ok: true,
  username: 'QA Bear',
  rating: 1100,
  peak_rating: 1100,
  tier: 'Getting Handsy',
  wins: 4,
  losses: 1,
  week_wins: 2,
  week_losses: 1,
  week_delta: 20,
  season_id: '2026-W45',
  day_room: 60,
  code: 'abcdef1234',
  label: 'Saved deck',
  open_match: null,
};

const week = [
  {
    place: 1, username: 'QA Bear', rating: 1100, tier: 'Barfly',
    week_wins: 2, week_losses: 1, week_delta: 20, code: 'abcdef1234', is_me: true,
  },
  {
    place: 2, username: 'DreadBear', rating: 1050, tier: 'Barfly',
    week_wins: 1, week_losses: 2, week_delta: -8, code: 'bbbbbbbbbb', is_me: false,
  },
];

test.describe('house ladder', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await stubSupabase(page);
    await page.route('**/rest/v1/rpc/my_social', (route) => route.fulfill({ json: standing }));
    await page.route('**/rest/v1/rpc/weekly_board', (route) => route.fulfill({ json: week }));
    await page.route('**/rest/v1/rpc/public_card', (route) => route.fulfill({
      json: [{
        username: 'DreadBear', tier: 'Barfly', rating: 1050, peak_rating: 1100,
        wins: 3, losses: 2, week_wins: 1, week_losses: 2, week_delta: -8,
        label: 'Saved deck', is_me: false,
      }],
    }));
    await seedSignedIn(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  });

  test('opens from the rankings, shows the week, and stays on the screen', async ({ page }) => {
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await expect(dialog).toBeVisible(SLOW);
    await expect(dialog.getByText('Getting Handsy', { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText(/leaned in/)).toBeVisible();
    await dialog.getByRole('tab', { name: 'This week' }).click();
    await dialog.getByRole('button', { name: /DreadBear/ }).click();
    await expect(dialog.getByRole('button', { name: 'Have a go' })).toBeVisible();
    const overflow = await page.evaluate(() => (
      document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    ));
    expect(overflow).toBe(false);
  });

  // Its result had been waiting to be sent and went ahead of the deal, so the
  // brawl is on the books when the board asks for it. The board used to deal a
  // fight of its own, which could not count.
  test('goes back to the ladder when the brawl to finish is over already', async ({ page }) => {
    let over = false;
    await page.route('**/rest/v1/rpc/my_social', (route) => route.fulfill({
      json: {
        ...standing,
        open_match: over ? null : {
          match_id: '11111111-1111-4111-8111-111111111111', rival_name: 'DreadBear',
          label: 'Saved deck', deck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        },
      },
    }));
    await page.route('**/functions/v1/verify-house-reward', (route) => {
      over = true;
      return route.fulfill({ json: { ok: false, reason: 'match' } });
    });
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await dialog.getByRole('tab', { name: 'Brawls' }).click(SLOW);
    await dialog.getByRole('button', { name: 'Finish it' }).click(SLOW);
    await expect(dialog.getByText('That brawl is already on the books.')).toBeVisible(SLOW);
    await dialog.getByRole('tab', { name: 'Brawls' }).click();
    await expect(dialog.getByRole('button', { name: 'Finish it' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'End Turn' })).toHaveCount(0);
    // Once is enough: the next look at the ladder does not say it again.
    await dialog.getByRole('button', { name: 'Close the ladder' }).click();
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    await expect(dialog.getByText('Getting Handsy', { exact: true }).first()).toBeVisible(SLOW);
    await expect(dialog.getByText('That brawl is already on the books.')).toBeHidden();
  });

  // The card goes out with the dare to fight the deck on the bar: through the
  // share sheet with the drawn card, or, with no sheet, as the line and the
  // link on the clipboard.
  const openCard = async (page) => {
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await expect(dialog.getByRole('button', { name: 'Show it off' })).toBeVisible(SLOW);
    await page.waitForTimeout(300); // the card's file is made when it is drawn
    return dialog;
  };

  test('shows off the card with the dare to fight its deck', async ({ page }) => {
    await page.evaluate(() => {
      window.__shared = [];
      navigator.share = (data) => {
        window.__shared.push({ text: data.text, url: data.url, files: (data.files || []).length });
        return Promise.resolve();
      };
      navigator.canShare = (data) => Boolean(data && data.files);
    });
    const dialog = await openCard(page);
    await dialog.getByRole('button', { name: 'Show it off' }).click();
    await expect(dialog.getByText('Sent. Let them squirm.')).toBeVisible();
    const [sent] = await page.evaluate(() => window.__shared);
    expect(sent.url).toBe(challengeUrl(standing.code));
    expect(sent.files).toBe(1);
  });

  test('without a share sheet, copies the line and the dare', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    });
    const dialog = await openCard(page);
    await dialog.getByRole('button', { name: 'Show it off' }).click();
    await expect(dialog.getByText('Dare copied. Send it to someone with terrible judgment.')).toBeVisible();
    const spec = victorySpec({ name: standing.username, tier: standing.tier, rating: standing.rating, code: standing.code });
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${shareTextOf(spec)} ${challengeUrl(standing.code)}`);
  });
});

test.describe('house ladder on a narrow phone', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('the ladder fits a 320-wide screen', async ({ page }) => {
    await stubSupabase(page);
    await page.route('**/rest/v1/rpc/my_social', (route) => route.fulfill({ json: standing }));
    await page.route('**/rest/v1/rpc/weekly_board', (route) => route.fulfill({ json: week }));
    await seedSignedIn(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await expect(dialog.getByRole('tab', { name: 'Your card' })).toBeVisible(SLOW);
    await dialog.getByRole('tab', { name: 'The room' }).click();
    await expect(dialog.getByText(/back room is not open/i)).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box.width).toBeLessThanOrEqual(320);
    const overflow = await page.evaluate(() => (
      document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    ));
    expect(overflow).toBe(false);
  });
});

// A dare link (?duel=CODE), a room link (?social=room) and a brawl's receipt
// are each what one opening of the ladder is for. They used to stay with it:
// until a reload, every later opening landed on the old challenger, or in the
// room, or read the last brawl out again.
test.describe('the ladder opened by a link', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  const DARE = 'bbbbbbbbbb';
  const ladder = (page) => page.getByRole('dialog', { name: 'The ladder' });
  const expectOn = (page, tab) => expect(ladder(page).getByRole('tab', { name: tab, exact: true }))
    .toHaveAttribute('aria-selected', 'true', SLOW);
  const closeLadder = async (page) => {
    await ladder(page).getByRole('button', { name: 'Close the ladder' }).click();
    await expect(ladder(page)).toHaveCount(0);
  };
  // From the menu, the long way round, to the player's own standing.
  const reopen = async (page) => {
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    await expectOn(page, 'Your card');
    await expect(ladder(page).getByRole('button', { name: 'Show it off' })).toBeVisible(SLOW);
  };

  // The challengers' cards asked for, by code.
  let asked;
  test.beforeEach(async ({ page }) => {
    asked = [];
    await stubSupabase(page);
    await page.route('**/rest/v1/rpc/my_social', (route) => route.fulfill({ json: standing }));
    await page.route('**/rest/v1/rpc/weekly_board', (route) => route.fulfill({ json: week }));
    await page.route('**/rest/v1/rpc/public_card', (route) => {
      asked.push(route.request().postDataJSON()?.p_code);
      return route.fulfill({
        json: [{
          username: 'DreadBear', tier: 'Barfly', rating: 1050, peak_rating: 1100,
          wins: 3, losses: 2, week_wins: 1, week_losses: 2, week_delta: -8,
          label: 'Saved deck', is_me: false,
        }],
      });
    });
    await seedSignedIn(page);
  });

  test('a dare link opens Brawls on the challenger once, and the next opening is the player\'s own card', async ({ page }) => {
    await page.goto(`/?duel=${DARE}`);
    await expect(ladder(page)).toBeVisible(SLOW);
    await expectOn(page, 'Brawls');
    await expect(ladder(page).getByLabel('Their code')).toHaveValue(DARE, SLOW);
    await expect.poll(() => asked).toContain(DARE);
    // Who left it, and the one button that takes them on.
    const challenger = ladder(page).getByRole('region', { name: 'The challenger' });
    await expect(challenger.getByRole('heading', { name: 'DreadBear' })).toBeVisible(SLOW);
    await expect(challenger.getByRole('button', { name: 'Have a go' })).toBeVisible();

    await closeLadder(page);
    const before = asked.length;
    await reopen(page);
    await ladder(page).getByRole('tab', { name: 'Brawls', exact: true }).click();
    await expect(ladder(page).getByLabel('Their code')).toHaveValue('');
    expect(asked).toHaveLength(before);
  });

  test('a room link opens the room once, and the next opening is the player\'s own card', async ({ page }) => {
    await page.goto('/?social=room');
    await expect(ladder(page)).toBeVisible(SLOW);
    await expectOn(page, 'The room');
    await page.keyboard.press('Escape');
    await expect(ladder(page)).toHaveCount(0);
    await reopen(page);
  });

  test('a friend invite is redeemed for the player signed in, leaves the address, and opens the room once', async ({ page }) => {
    const redeemed = [];
    await page.route('**/rest/v1/rpc/redeem_friend_invite', (route) => {
      redeemed.push(route.request().postDataJSON()?.p_code);
      return route.fulfill({ json: { ok: true, user_id: '22222222-2222-4222-8222-222222222222', username: 'DreadBear' } });
    });
    await page.goto('/?friend=abcdef123456');
    await expect(ladder(page)).toBeVisible(SLOW);
    await expectOn(page, 'The room');
    expect(redeemed).toEqual(['abcdef123456']);
    expect(new URL(page.url()).search).toBe('');
    await closeLadder(page);
    await reopen(page);
  });

  // A friend invite that is answered while the ladder is open on a dare. Its
  // welcome waits for the bare menu, and leaving the ladder is what makes it bare.
  const answerOverDare = async (page) => {
    let answer;
    const answered = new Promise((resolve) => { answer = resolve; });
    await page.route('**/rest/v1/rpc/redeem_friend_invite', async (route) => {
      await answered;
      await route.fulfill({ json: { ok: true, user_id: '22222222-2222-4222-8222-222222222222', username: 'DreadBear' } });
    });
    await page.goto(`/?duel=${DARE}&friend=abcdef123456`);
    await expectOn(page, 'Brawls');
    const landed = page.waitForResponse('**/rest/v1/rpc/redeem_friend_invite');
    answer();
    await landed;
    await page.waitForTimeout(300); // the app has read it by now
    await expectOn(page, 'Brawls');
  };

  // Opened in the moment the ladder shut, the room kept the ladder that was
  // leaving: it stayed up on the dare, and Back looked dead.
  test('a friend invite answered while the ladder is open lets Back close it, then opens the room', async ({ page }) => {
    await answerOverDare(page);
    await page.goBack();
    await expect(ladder(page)).toHaveCount(0);
    await expectOn(page, 'The room');
    await closeLadder(page);
    await reopen(page);
  });

  // Daily Rewards waits for the same bare menu, on a day not claimed yet.
  test('a friend invite opens the room before Daily Rewards, never with it', async ({ page }) => {
    await page.addInitScript(() => {
      const save = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
      save.state.lastLoginDate = null;
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(save));
    });
    await answerOverDare(page);
    await closeLadder(page);
    await expectOn(page, 'The room');
    const daily = page.getByRole('dialog', { name: 'Daily Rewards' });
    await page.waitForTimeout(700); // longer than Daily Rewards waits
    await expect(daily).toHaveCount(0);
    await closeLadder(page);
    await expect(daily).toBeVisible(SLOW);
    await expect(ladder(page)).toHaveCount(0);
  });

  test('a brawl taken from a dare link comes back to the card with its receipt, which is read out once', async ({ page }) => {
    await page.route('**/rest/v1/rpc/open_challenge', (route) => route.fulfill({
      json: {
        ok: true, match_id: '33333333-3333-4333-8333-333333333333', rival_name: 'DreadBear',
        label: 'Saved deck', deck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        rival_rating: 1050, your_rating: 1100, kind: 'challenge',
      },
    }));
    await page.route('**/rest/v1/rpc/report_ladder_result', (route) => route.fulfill({
      json: { ok: true, won: false, delta: -8, tier: 'Getting Handsy', rating: 1092, rival_name: 'DreadBear' },
    }));
    await page.goto(`/?duel=${DARE}`);
    await expect(ladder(page).getByLabel('Their code')).toHaveValue(DARE, SLOW);
    await ladder(page).getByRole('button', { name: 'Take this code' }).click();
    await expect(page.getByRole('log').getByText('DreadBear stepped out.')).toBeVisible(SLOW);
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);

    await page.getByRole('button', { name: '← Menu' }).click();
    await page.getByRole('dialog', { name: 'Leave this battle?' })
      .getByRole('button', { name: 'Concede — counts as a loss' }).click();
    const receipt = ladder(page).getByText('They finished. -8 on the ladder. Now Getting Handsy, 1092.');
    await expect(receipt).toBeVisible(SLOW);
    await expectOn(page, 'Your card');

    await closeLadder(page);
    await reopen(page);
    await expect(receipt).toHaveCount(0);
  });
});
