// A seeded house fight is dealt from the server's ticket, and the old
// "I won" RPC is not what records it. The replay itself is covered by the
// unit tests; this checks the board still comes up and the proof request
// is the one the table sends.

import { test, expect, stubSupabase, seedSignedIn, SESSION, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';
import { FIGHT_BOOK_KEY, OLD_RESULTS_KEY } from '../src/lib/fightBook.js';

const TICKET = '11111111-1111-4111-8111-111111111111';

const dealFor = (body, ticketId) => ({
  ok: true,
  ticket_id: ticketId,
  seed: 7,
  kind: 'house',
  deal: {
    player_ids: body.player_ids,
    opponent_ids: [101, 102, 103, 104],
    difficulty: body.difficulty || 'easy',
    rule: 'standard',
    nightly: null,
    modifier: null,
    crew: 'the Proof Crew',
  },
});
const waiting = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{"rows":[]}').rows, FIGHT_BOOK_KEY);
// The board plays a deal only when it is of the fight it asked for, so the deck
// and the difficulty a test deals are the ones the player is set to.
const setTable = (page, currentDeck, difficulty) => page.addInitScript(([deck, level]) => {
  const save = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
  Object.assign(save.state, { currentDeck: deck, ownedCards: [...new Set(deck)], difficulty: level });
  localStorage.setItem('terrible-teddies-storage', JSON.stringify(save));
}, [currentDeck, difficulty]);

test('a server seed deals the fight and a win is not the old pack RPC', async ({ page }, testInfo) => {
  const rpcNames = [];
  await stubSupabase(page);
  await page.route('**testproject.supabase.co/rest/v1/rpc/**', async (route) => {
    const name = route.request().url().split('/rpc/')[1]?.split('?')[0];
    rpcNames.push(name);
    await route.fulfill({ json: null });
  });
  await page.route('**testproject.supabase.co/functions/v1/verify-house-reward', async (route) => {
    const body = route.request().postDataJSON();
    if (body?.op === 'issue') {
      await route.fulfill({ json: dealFor(body, TICKET) });
      return;
    }
    await route.fulfill({ json: { ok: false, reason: 'unfinished' } });
  });
  await seedSignedIn(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  const log = page.getByRole('log');
  await expect(log.getByText(/the Proof Crew/)).toBeVisible(SLOW);
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: /^Play / }).first().click();
  await expect(log).toContainText(/Played /);
  await page.getByRole('button', { name: 'End Turn' }).click();
  await expect(log).toContainText(/Chuck/);
  await expect(page.getByText(/Turn 2/)).toBeVisible(SLOW);
  await expect(log).toContainText(/Drew /);
  await page.screenshot({ path: artifactPath(testInfo, 'house-reward', 'seeded-table.png') });
  expect(rpcNames).not.toContain('record_pack_win');
});

// The page that fought them is gone, and was an older bundle's, which kept them
// under a key of its own. App sends them at the sign-in (useHouseRewards), with
// no battle opened, and only the account's own.
test('a result left by an earlier page is sent at the sign-in, and another account\'s stays', async ({ page }) => {
  const sent = [];
  const claimed = [];
  await stubSupabase(page);
  await page.route('**testproject.supabase.co/functions/v1/verify-house-reward', async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true, won: true, counted: true, replay: false, coins: 30, xp: 50 } });
  });
  await page.route('**testproject.supabase.co/rest/v1/rpc/claim_verified_fight_bonus', async (route) => {
    claimed.push(route.request().postDataJSON().p_ticket);
    await route.fulfill({ json: { ok: true, replay: false, coins: 0, kind: 'fight' } });
  });
  await seedSignedIn(page);
  const actions = [{ t: 'mulligan', toss: [] }, { t: 'concede' }];
  await page.addInitScript(([key, rows]) => {
    localStorage.setItem(key, JSON.stringify(rows.map((row) => ({ ...row, at: Date.now() }))));
  }, [OLD_RESULTS_KEY, [
    { ticketId: 'mine', actions, owner: SESSION.user.id },
    { ticketId: 'theirs', actions, owner: '22222222-2222-4222-8222-222222222222' },
  ]]);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  await expect.poll(async () => (await waiting(page)).map((row) => row.ticketId), SLOW).toEqual(['theirs']);
  // Sets, because a session renewed meanwhile sends it again. It is paid once.
  expect(sent[0]).toEqual({ op: 'verify', ticket_id: 'mine', actions });
  expect([...new Set(sent.map((body) => body.ticket_id))]).toEqual(['mine']);
  expect([...new Set(claimed)]).toEqual(['mine']);
});

// The server closes a ticket when it issues the next (issue_reward_ticket).
test('Play Again sends a result that did not get through before it asks for a deal', async ({ page }) => {
  const log = [];
  let offline = true;
  await stubSupabase(page);
  await page.route('**testproject.supabase.co/functions/v1/verify-house-reward', async (route) => {
    const body = route.request().postDataJSON();
    if (body.op === 'issue') {
      const id = `t${log.filter((line) => line.startsWith('issue')).length + 1}`;
      log.push(`issue ${id}`);
      await route.fulfill({ json: dealFor(body, id) });
      return;
    }
    log.push(`verify ${body.ticket_id}${offline ? ' lost' : ''}`);
    if (offline) await route.abort();
    else await route.fulfill({ json: { ok: false, won: false, counted: false, replay: false, coins: 5, xp: 20 } });
  });
  await seedSignedIn(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Concede', exact: true }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
  await expect.poll(() => log, SLOW).toEqual(['issue t1', 'verify t1 lost']);
  offline = false;
  await page.getByRole('button', { name: /Play Again/ }).click();
  await expect.poll(() => log, SLOW).toEqual(['issue t1', 'verify t1 lost', 'verify t1', 'issue t2']);
});

// The fight the server dealt is told like any other. What each line says, the
// order of his turn and the replay it all ends on are pinned by the unit tests
// (fightStory.test.js, GameBoard.dealt.test.jsx); this is the player's own way
// through a round of it.
test.describe('a round of a fight the server dealt', () => {
  const SEED = 26;
  const DECK = [1, 3, 5, 9, 10, 17, 40, 41, 44, 30];
  const CREW = [101, 102, 103, 104, 105, 106, 108, 2];

  const sitDown = async (page) => {
    const sent = [];
    await stubSupabase(page);
    await page.route('**testproject.supabase.co/functions/v1/verify-house-reward', async (route) => {
      const body = route.request().postDataJSON();
      if (body?.op !== 'issue') {
        sent.push(body);
        await route.fulfill({ json: { ok: true, won: false, counted: true, replay: false, coins: 5, xp: 20 } });
        return;
      }
      const issued = dealFor(body, TICKET);
      await route.fulfill({
        json: { ...issued, seed: SEED, deal: { ...issued.deal, opponent_ids: CREW, engine: 2 } },
      });
    });
    await seedSignedIn(page);
    await setTable(page, DECK, 'hard');
    await page.goto('/');
    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    return sent;
  };
  const lines = (page) => page.getByRole('log').locator('> *').allTextContents();

  test('is written to the log, and Chuck takes his turn a step at a time until he is hurried', async ({ page }) => {
    await sitDown(page);
    const log = page.getByRole('log');
    await page.getByRole('button', { name: 'Play Fluffy McFuckface' }).first().click();
    await expect(log).toContainText('Played Fluffy McFuckface');

    await page.getByRole('button', { name: 'End Turn' }).click();
    const hurry = page.getByRole('button', { name: 'Hurry him up' });
    await expect(hurry).toBeVisible();
    // His turn is his: nothing on the table takes a press but the hurry, and
    // the way out.
    await expect(page.getByRole('button', { name: 'End Turn' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Play |to attack$/ })).toHaveCount(0);
    const box = await hurry.boundingBox();
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
    await expect(log).toContainText(/Your round: played 1/);
    const early = await lines(page);

    // The first tap after End Turn's own is ignored (it may be its second), so
    // press until it takes.
    await expect(async () => {
      if (await hurry.count()) await hurry.click({ timeout: 1000 });
      await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible({ timeout: 700 });
    }).toPass(SLOW);
    const after = await lines(page);
    expect(after.length).toBeGreaterThan(early.length);
    await expect(log).toContainText(/Chuck's round: /);
    await expect(page.getByText(/Turn 2/)).toBeVisible();
    await expect(hurry).toHaveCount(0);
  });

  test('can be hurried from the keyboard, and the focus comes back to the turn', async ({ page }) => {
    await sitDown(page);
    await page.getByRole('button', { name: 'End Turn' }).press('Enter');
    const hurry = page.getByRole('button', { name: 'Hurry him up' });
    await expect(hurry).toBeVisible();
    await expect(async () => {
      if (await hurry.count()) await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: 'End Turn' })).toBeFocused({ timeout: 2000 });
    }).toPass(SLOW);
    // The keys that hurried him did not end the next turn too.
    await expect(page.getByText(/Turn 2/)).toBeVisible();
  });

  test('left while he is still swinging, sends every move made and one concede', async ({ page }) => {
    const sent = await sitDown(page);
    await page.getByRole('button', { name: /^Play / }).first().click();
    await page.getByRole('button', { name: 'End Turn' }).click();
    await expect(page.getByRole('button', { name: 'Hurry him up' })).toBeVisible();
    await page.getByRole('button', { name: '← Menu' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /counts as a loss/ }).click();
    await expect.poll(() => sent.length, SLOW).toBeGreaterThan(0);
    expect(sent[0].ticket_id).toBe(TICKET);
    expect(sent[0].actions.map((move) => move.t)).toEqual(['mulligan', 'play', 'end', 'concede']);
  });
});

test.describe('with motion on', () => {
  test.use({ contextOptions: { reducedMotion: 'no-preference' } });

  test('a blow in a fight the server dealt lands: the number floats and the attacker lunges', async ({ page }) => {
    await stubSupabase(page);
    await page.route('**testproject.supabase.co/functions/v1/verify-house-reward', async (route) => {
      const body = route.request().postDataJSON();
      const issued = dealFor(body, TICKET);
      await route.fulfill({
        json: body?.op === 'issue'
          ? {
            ...issued,
            seed: 21,
            deal: {
              ...issued.deal, opponent_ids: [101, 102, 103, 104, 105, 106, 108, 2], engine: 2,
            },
          }
          : { ok: false, reason: 'unfinished' },
      });
    });
    await seedSignedIn(page);
    await setTable(page, [17, 17, 9, 9, 19, 21, 40, 41, 44, 30], 'easy');
    // What floats is up for about a second. Keep a note of each as it is drawn.
    await page.addInitScript(() => {
      window.__floated = [];
      window.__lunged = 0;
      new MutationObserver((records) => {
        for (const { addedNodes, target } of records) {
          for (const node of addedNodes) {
            if (!(node instanceof Element)) continue;
            for (const el of [node, ...node.querySelectorAll('.fx-float')]) {
              if (el.matches('.fx-float')) window.__floated.push(el.textContent);
            }
          }
          if (target instanceof Element && target.matches('.fx-strike-up, .fx-strike-down')) window.__lunged += 1;
        }
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    // A bear sits a turn before it swings.
    await page.getByRole('button', { name: 'Play Shiv-in-a-Pillow' }).first().press('Enter');
    await page.getByRole('button', { name: 'End Turn' }).press('Enter');
    const swing = page.getByRole('button', { name: 'Select Shiv-in-a-Pillow to attack' }).first();
    await expect(swing).toBeVisible(SLOW);
    await page.evaluate(() => { window.__floated = []; window.__lunged = 0; });
    await swing.press('Enter');
    await page.locator('[data-field="opponent"][role="button"], [data-face-attack]').first().press('Enter');
    await expect.poll(() => page.evaluate(() => window.__floated.some((text) => /\d/.test(text)))).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__lunged)).toBeGreaterThan(0);
  });
});

// His table is empty, so the blow goes at his face, up on the rail. In a first
// fight the coach rings what he means, and that mark must not move it: it once
// made the target a thing of no size, which nobody could press.
for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test(`at ${viewport.width}x${viewport.height} his face can be hit, with the coach pointing at it`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await stubSupabase(page);
    await page.route('**testproject.supabase.co/functions/v1/verify-house-reward', async (route) => {
      const body = route.request().postDataJSON();
      const issued = dealFor(body, TICKET);
      return route.fulfill({
        json: body?.op === 'issue'
          ? { ...issued, seed: 21, deal: { ...issued.deal, opponent_ids: [40, 41, 42, 43, 45, 46, 75, 76], engine: 2 } }
          : { ok: false, reason: 'unfinished' },
      });
    });
    await seedSignedIn(page);
    await setTable(page, [17, 17, 9, 9, 19, 21, 40, 41, 44, 30], 'easy');
    await page.goto('/');
    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    await page.getByRole('button', { name: 'Play Shiv-in-a-Pillow' }).first().press('Enter');
    await page.getByRole('button', { name: 'End Turn' }).press('Enter');
    const swing = page.getByRole('button', { name: 'Select Shiv-in-a-Pillow to attack' }).first();
    await expect(swing).toBeVisible(SLOW);
    await swing.press('Enter');

    const face = page.getByRole('button', { name: 'Attack opponent directly' });
    await expect(face).toBeVisible();
    await face.evaluate((el) => el.removeAttribute('data-coach-target'));
    const plain = await face.boundingBox();
    await face.evaluate((el) => el.setAttribute('data-coach-target', ''));
    expect(await face.boundingBox()).toEqual(plain);
    expect(plain.height).toBeGreaterThanOrEqual(44);
    expect(plain.width).toBeGreaterThanOrEqual(150);
    await face.click();
    await expect(page.locator('[role="log"]')).toContainText(/Shiv-in-a-Pillow (smacked|took|decked)/);
  });
}
