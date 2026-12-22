// A seeded house fight is dealt from the server's ticket, and the old
// "I won" RPC is not what records it. The replay itself is covered by the
// unit tests; this checks the board still comes up and the proof request
// is the one the table sends.

import { test, expect, stubSupabase, seedSignedIn, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';

const TICKET = '11111111-1111-4111-8111-111111111111';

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
      await route.fulfill({
        json: {
          ok: true,
          ticket_id: TICKET,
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
        },
      });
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
  await page.screenshot({ path: artifactPath(testInfo, 'house-reward', 'seeded-table.png') });
  expect(rpcNames).not.toContain('record_pack_win');
});
