// A seeded house fight is dealt from the server's ticket, and the old
// "I won" RPC is not what records it. The replay itself is covered by the
// unit tests; this checks the board still comes up and the proof request
// is the one the table sends.

import { test, expect, stubSupabase, seedSignedIn, SESSION, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';
import { HOUSE_QUEUE_KEY } from '../src/lib/rewardTicket.js';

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
const waiting = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '[]'), HOUSE_QUEUE_KEY);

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
  await expect(log).toContainText(/Drew |Your turn/);
  await page.screenshot({ path: artifactPath(testInfo, 'house-reward', 'seeded-table.png') });
  expect(rpcNames).not.toContain('record_pack_win');
});

// The page that fought them is gone. App sends them at the sign-in
// (useHouseRewards), with no battle opened, and only the account's own.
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
  }, [HOUSE_QUEUE_KEY, [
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
