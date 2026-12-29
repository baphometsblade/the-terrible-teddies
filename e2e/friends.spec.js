import { test, expect, stubSupabase, seedSignedIn, SLOW } from './helpers/session.js';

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

const room = { ok: true, cup: { played: 0, entered: false }, referral_code: 'abc1234567' };

const pals = [{
  user_id: '22222222-2222-4222-8222-222222222222',
  username: 'DreadBear',
  discord_name: 'dread',
  x_name: 'dreadbear',
  rating: 1050,
  tier: 'Getting Handsy',
  since: '2026-11-01T00:00:00Z',
}];

const ticket = {
  ok: true,
  mode: 'ghost',
  match_id: '33333333-3333-4333-8333-333333333333',
  rival_name: 'DreadBear',
  label: 'Saved deck',
  deck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  rival_rating: 1050,
  your_rating: 1100,
  kind: 'challenge',
  seam: 'ladder_matches',
};

async function boot(page) {
  await stubSupabase(page);
  await page.route('**/auth/v1/settings**', (route) => route.fulfill({
    json: { external: { discord: true, twitter: true } },
  }));
  await page.route('**/rest/v1/rpc/my_social', (route) => route.fulfill({ json: standing }));
  await page.route('**/rest/v1/rpc/weekly_board', (route) => route.fulfill({ json: [] }));
  await page.route('**/rest/v1/rpc/my_room', (route) => route.fulfill({ json: room }));
  await page.route('**/rest/v1/rpc/list_friends', (route) => route.fulfill({ json: pals }));
  await page.route('**/rest/v1/rpc/list_friend_requests', (route) => route.fulfill({ json: [] }));
  await page.route('**/rest/v1/rpc/suggest_friends', (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  await page.route('**/rest/v1/rpc/my_links', (route) => route.fulfill({
    json: {
      ok: true,
      discord: { linked: false, name: null },
      x: { linked: false, name: null },
      appear_offline: false,
    },
  }));
  await page.route('**/rest/v1/rpc/friend_ghosts', (route) => route.fulfill({ json: pals.map((row) => ({
    ...row, code: 'bbbbbbbbbb', label: 'Saved deck',
  })) }));
  await page.route('**/rest/v1/rpc/friends_board', (route) => route.fulfill({ json: [
    { place: 1, username: 'DreadBear', rating: 1050, tier: 'Getting Handsy', week_wins: 1, week_losses: 0, week_delta: 12, code: 'bbbbbbbbbb', is_me: false, user_id: pals[0].user_id },
    { place: 2, username: 'QA Bear', rating: 1100, tier: 'Getting Handsy', week_wins: 2, week_losses: 1, week_delta: 20, code: 'abcdef1234', is_me: true, user_id: '11111111-1111-4111-8111-111111111111' },
  ] }));
  await page.route('**/rest/v1/rpc/create_friend_invite', (route) => route.fulfill({
    json: { ok: true, code: 'abcdef123456' },
  }));
  await page.route('**/rest/v1/rpc/challenge_friend', (route) => route.fulfill({ json: ticket }));
  await seedSignedIn(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
}

test.describe('pals', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('lists a friend and challenges their deck', async ({ page }) => {
    await boot(page);
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await dialog.getByRole('tab', { name: 'The room' }).click();
    await expect(dialog.getByRole('heading', { name: 'Pals' })).toBeVisible();
    await dialog.getByRole('button', { name: /DreadBear/ }).click();
    await dialog.getByRole('button', { name: 'Slide into their DMs. Well, their deck.' }).click();
    await expect(page.getByRole('log').getByText('DreadBear stepped out.')).toBeVisible(SLOW);
  });

  test('invite link, QR, and the X share do not call X', async ({ page }) => {
    const xCalls = [];
    page.on('request', (request) => {
      if (/api\.(x|twitter)\.com/.test(request.url())) xCalls.push(request.url());
    });
    await boot(page);
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await dialog.getByRole('tab', { name: 'The room' }).click();
    await dialog.getByRole('button', { name: 'Write an invite' }).click();
    await expect(dialog.getByText('https://terribleteddies.vercel.app/?friend=abcdef123456')).toBeVisible();
    await expect(dialog.getByRole('img', { name: 'Invite QR code' })).toBeVisible();
    const share = dialog.getByRole('link', { name: 'Share the invite on X' });
    await expect(share).toHaveAttribute('href', /x\.com\/intent\/post/);
    expect(xCalls).toEqual([]);
  });

  test('Discord linking asks for identify and guilds, and stays put when mocked', async ({ page }) => {
    let authorize = '';
    await boot(page);
    await page.route('**/auth/v1/user/identities/authorize**', (route) => {
      authorize = route.request().url();
      return route.fulfill({ json: { url: 'https://example.test/discord-oauth' } });
    });
    await page.route('https://example.test/**', (route) => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>discord</title>',
    }));
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await dialog.getByRole('tab', { name: 'The room' }).click();
    await dialog.getByRole('button', { name: 'Link Discord' }).click();
    await page.waitForURL('**/discord-oauth');
    expect(decodeURIComponent(authorize)).toContain('provider=discord');
    expect(decodeURIComponent(authorize)).toContain('scopes=identify guilds');
    expect(authorize).not.toMatch(/follows/);
  });

  test('the friends ladder ranks pals only', async ({ page }) => {
    await boot(page);
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await dialog.getByRole('tab', { name: 'This week' }).click();
    await dialog.getByRole('tab', { name: 'Friends' }).click();
    await expect(dialog.getByRole('button', { name: /DreadBear/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /QA Bear/ })).toBeVisible();
  });
});

test.describe('pals on a narrow phone', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('the pals list fits', async ({ page }) => {
    await boot(page);
    await page.getByRole('button', { name: 'Rankings', exact: true }).click();
    await page.getByRole('button', { name: 'The ladder', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'The ladder' });
    await dialog.getByRole('tab', { name: 'The room' }).click();
    await expect(dialog.getByRole('heading', { name: 'Pals' })).toBeVisible(SLOW);
    const box = await dialog.boundingBox();
    expect(box.width).toBeLessThanOrEqual(320);
    const overflow = await page.evaluate(() => (
      document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    ));
    expect(overflow).toBe(false);
  });
});

// The room is three phones tall and used to answer every press at the top of
// itself, so a wrong tag, a refused gang and a copied code all looked like
// nothing had happened. On the shortest phone the whole dialog scrolls rather
// than the panel, and the answer has to be in sight there too.
for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  test(`the room answers where the player is looking at ${viewport.width}x${viewport.height}`, async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize(viewport);
    await boot(page);
    await page.route('**/rest/v1/rpc/join_gang', (route) => route.fulfill({ json: { ok: false, reason: 'missing' } }));
    await page.route('**/rest/v1/rpc/set_greeting', (route) => route.fulfill({ json: { ok: false, reason: 'deck' } }));
    const dialog = await openRoom(page);
    const answers = async (button, said) => {
      await button.scrollIntoViewIfNeeded();
      await button.click();
      const line = dialog.getByRole('status').getByText(said, { exact: true });
      await expect(line).toBeVisible();
      // On the screen, and nothing drawn over it.
      await expect.poll(() => line.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const middle = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return box.top >= 0 && box.bottom <= window.innerHeight && (middle === node || node.contains(middle));
      })).toBe(true);
      // And the button is still in sight under it.
      await expect(button).toBeInViewport();
    };
    const button = (name) => dialog.getByRole('button', { name, exact: true });
    await answers(button('Start a gang'), 'A gang needs a name and a 3 or 4 letter tag.');
    await dialog.getByLabel('Join one').fill('ABCD');
    await answers(button('Join that tag'), 'No gang wears that tag.');
    await answers(button('Follow'), 'That is not a code.');
    await answers(button('I go all night. Your deck will not.'), 'Leave a deck on the bar first.');
    await answers(button('Copy your code'), 'Code copied. Give it to someone who owes you.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(room.referral_code);
    await answers(button('Cash a referral'), 'That is not a code.');
    // Said on one tab, gone on the next.
    await dialog.getByRole('tab', { name: 'Brawls' }).click();
    await expect(dialog.getByText('That is not a code.')).toHaveCount(0);
  });
}

// Three reasons in a row under a pal's name were three reports, one press each.
test('a report on a pal takes a reason and a Send, and the answer is in sight', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await boot(page);
  const filed = [];
  await page.route('**/rest/v1/rpc/report_player', (route) => {
    filed.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  const dialog = await openRoom(page);
  await dialog.getByRole('button', { name: /DreadBear/ }).click();
  const report = dialog.getByRole('button', { name: 'Report them' });
  await report.click();
  const reasons = dialog.getByRole('group', { name: 'Report them' });
  const send = reasons.getByRole('button', { name: 'Send the report' });
  await expect(send).toBeDisabled();
  // Unlit, or it is a lit button that does nothing.
  await expect(send).toHaveCSS('opacity', '0.5');
  await reasons.getByRole('button', { name: 'Their name is a problem' }).click();
  expect(filed).toEqual([]);
  await send.click();
  await expect.poll(() => filed.length).toBe(1);
  await expect(reasons).toHaveCount(0);
  await expect(report).toBeFocused();
  await expect(dialog.getByRole('status').getByText('The bar has it. They do not get a copy.', { exact: true })).toBeInViewport({ ratio: 1 });
});

// A block used to be one press with no way back. It takes two now, and a
// server that has list_blocked_players shows who is blocked with an Unblock
// beside each. The suite's catch-all answers every RPC it was not told about
// with null, which reads as an empty list, so the specs above see no section.
const blocked = [
  { user_id: '44444444-4444-4444-8444-444444444444', username: 'Marigold', blocked_at: '2026-12-12T10:00:00Z' },
  { user_id: '55555555-5555-4555-8555-555555555555', username: 'A_Rather_Long_Blocked', blocked_at: '2026-12-11T10:00:00Z' },
];

async function openRoom(page) {
  await page.getByRole('button', { name: 'Rankings', exact: true }).click();
  await page.getByRole('button', { name: 'The ladder', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'The ladder' });
  await dialog.getByRole('tab', { name: 'The room' }).click();
  await expect(dialog.getByRole('heading', { name: 'Pals' })).toBeVisible(SLOW);
  return dialog;
}

test.describe('blocked players', () => {
  test('a block takes two presses and can be lifted from the Blocked list', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const lifted = [];
    let list = blocked.slice();
    await boot(page);
    await page.route('**/rest/v1/rpc/list_blocked_players', (route) => route.fulfill({ json: list }));
    await page.route('**/rest/v1/rpc/unblock_player', (route) => {
      const { p_user: id } = route.request().postDataJSON();
      lifted.push(id);
      list = list.filter((row) => row.user_id !== id);
      return route.fulfill({ json: { ok: true } });
    });
    let blockCalls = 0;
    await page.route('**/rest/v1/rpc/block_player', (route) => {
      blockCalls += 1;
      return route.fulfill({ json: { ok: true } });
    });
    const dialog = await openRoom(page);

    // The list: a real heading, a real list, an Unblock for each.
    await expect(dialog.getByRole('heading', { name: 'Blocked', exact: true })).toBeVisible();
    await expect(dialog.getByText('Unblocking ends the block and nothing else.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^Unblock / })).toHaveCount(2);

    // The first press arms and calls nothing; the second blocks.
    await dialog.getByRole('button', { name: /DreadBear/ }).click();
    await dialog.getByRole('button', { name: 'Block', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Press again to block', exact: true })).toBeVisible();
    expect(blockCalls).toBe(0);
    await page.waitForTimeout(500);
    await dialog.getByRole('button', { name: 'Press again to block', exact: true }).click();
    await expect.poll(() => blockCalls).toBe(1);

    // Lifting one block leaves the other, and says what that did not do.
    await dialog.getByRole('button', { name: 'Unblock Marigold' }).click();
    await expect.poll(() => lifted).toEqual([blocked[0].user_id]);
    await expect(dialog.getByRole('button', { name: /^Unblock / })).toHaveCount(1, SLOW);
    await expect(dialog.getByRole('status').filter({ hasText: 'Unblocked Marigold.' }))
      .toHaveText('Unblocked Marigold. The stool and the follows do not come back.');
    // The button it was pressed on went with its row, and the focus is not lost.
    await expect(dialog.getByRole('heading', { name: 'Blocked', exact: true })).toBeFocused();
  });

  test('on a 320px phone the list fits, and arming Block moves nothing', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await boot(page);
    await page.route('**/rest/v1/rpc/list_blocked_players', (route) => route.fulfill({ json: blocked }));
    const dialog = await openRoom(page);
    const heading = dialog.getByRole('heading', { name: 'Blocked', exact: true });
    await expect(heading).toBeVisible();

    const dialogBox = await dialog.boundingBox();
    for (const unblock of await dialog.getByRole('button', { name: /^Unblock / }).all()) {
      await unblock.scrollIntoViewIfNeeded();
      const box = await unblock.boundingBox();
      // A finger's size, and inside the dialog.
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
    }

    // One word out and one in, in the same box: neither it nor the button
    // above it, which a second tap could land on, moves by a pixel.
    await dialog.getByRole('button', { name: /DreadBear/ }).click();
    const block = dialog.getByRole('button', { name: 'Block', exact: true });
    const standUp = dialog.getByRole('button', { name: 'Stand up', exact: true });
    await block.scrollIntoViewIfNeeded();
    const idle = { block: await block.boundingBox(), standUp: await standUp.boundingBox() };
    await block.click();
    const armed = dialog.getByRole('button', { name: 'Press again to block', exact: true });
    await expect(armed).toBeVisible();
    expect({ block: await armed.boundingBox(), standUp: await standUp.boundingBox() }).toEqual(idle);
    expect(idle.block.height).toBeGreaterThanOrEqual(44);

    const overflow = await page.evaluate(() => (
      document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    ));
    expect(overflow).toBe(false);
    // Escape takes the question back and leaves the dialog where it is.
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('button', { name: 'Block', exact: true })).toBeVisible();
    await expect(dialog).toBeVisible();
  });
});
