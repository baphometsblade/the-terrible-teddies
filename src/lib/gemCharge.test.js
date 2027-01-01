// The two calls that charge bought gems. What they answer decides whether the
// save waits for a charge, so the answers here come from the installed
// supabase-js itself, over a fetch this file controls: its own error shapes,
// not a guess at them.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';

vi.mock('@/utils/supabaseClient', () => ({ supabase: { auth: { getSession: vi.fn() }, rpc: vi.fn() } }));

import { supabase } from '@/utils/supabaseClient';
import { claimDailyBonus, claimMorningBonus, extendCoinDoubler } from './coinGrantClient';
import { requestPackRoll, syncConvenience } from './packSync';

const network = vi.fn();
const client = createClient('http://localhost:1', 'anon', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (...args) => network(...args) },
});
const signedInAs = (id) => supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't', user: { id } } } });
const answers = (status, body) => network.mockImplementation(async () => (
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
));

beforeEach(() => {
  network.mockReset();
  supabase.auth.getSession.mockReset();
  supabase.rpc.mockReset();
  supabase.rpc.mockImplementation((fn, args) => client.rpc(fn, args));
  signedInAs('account-a');
});

describe.each([
  ['a shortcut', (who) => syncConvenience('shield-1', 'streak_shield', who), 'buy_convenience', { p_nonce: 'shield-1', p_sku: 'streak_shield' }],
  ['the Coin Doubler', (who) => extendCoinDoubler('doubler-1', who), 'extend_coin_doubler', { p_nonce: 'doubler-1' }],
])('the answer to %s', (_name, ask, fn, args) => {
  it('is the server’s receipt when it charged', async () => {
    const receipt = { ok: true, charged: 15, balance: 85, replay: false };
    answers(200, receipt);
    expect(await ask('account-a')).toEqual(receipt);
    expect(supabase.rpc).toHaveBeenCalledWith(fn, args);
  });

  it.each([
    ['not enough bought gems', 403, 'PT403'],
    ['the daily cap, or too fast', 429, 'PT429'],
    ['a shortcut it does not sell', 400, '22023'],
    ['a session it no longer takes', 401, 'PGRST301'],
    ['a backend without the function', 404, 'PGRST202'],
  ])('is a refusal, with nothing charged: %s', async (_why, status, code) => {
    answers(status, { code, message: 'no', details: null, hint: null });
    expect(await ask('account-a')).toEqual({ ok: false, reason: code });
  });

  // PT403 is also what not having the gems is called. Only the sentence tells
  // them apart, and only this one means the player has paid before.
  it('says so when the refusal is that the account has it already', async () => {
    answers(403, { code: 'PT403', message: 'already owned', details: null, hint: null });
    expect(await ask('account-a')).toEqual({ ok: false, reason: 'owned' });
    answers(403, { code: 'PT403', message: 'not enough gems', details: null, hint: null });
    expect(await ask('account-a')).toEqual({ ok: false, reason: 'short' });
  });

  it('is a refusal when something in front of the server turned the call away', async () => {
    answers(403, '<html>Forbidden</html>');
    expect(await ask('account-a')).toEqual({ ok: false, reason: '403' });
  });

  it.each([
    ['the server fell over', () => answers(500, { code: 'XX000', message: 'oops' })],
    ['the gateway gave up waiting', () => answers(504, 'upstream request timeout')],
    ['the request timed out', () => answers(408, 'timeout')],
    ['the answer could not be read', () => answers(200, '{"ok": tr')],
    ['the connection dropped', () => network.mockRejectedValue(new TypeError('Failed to fetch'))],
    ['the call itself threw', () => supabase.rpc.mockImplementation(() => { throw new Error('no'); })],
  ])('is null when nobody knows whether it charged: %s', async (_why, happens) => {
    happens();
    expect(await ask('account-a')).toBeNull();
  });

  it('is a refusal, and nothing is sent, when nobody is signed in', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: null } });
    expect(await ask('account-a')).toEqual({ ok: false, reason: 'not-sent' });
    supabase.auth.getSession.mockRejectedValue(new Error('storage'));
    expect(await ask('account-a')).toEqual({ ok: false, reason: 'not-sent' });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  // The session is looked up after the press. By then it can be another
  // player's, and theirs are the gems the server would take.
  it('never charges the account that signed in since', async () => {
    signedInAs('account-b');
    expect(await ask('account-a')).toEqual({ ok: false, reason: 'not-sent' });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('is sent for a save that has no account yet', async () => {
    answers(200, { ok: true, charged: 15, balance: 85, replay: false });
    expect(await ask(null)).toMatchObject({ ok: true });
  });
});

// buy_convenience raises two PT403 refusals the store puts right in different
// ways (adoptConvenienceReceipt): the account already holds the unlock, so the
// quote goes back, and the purchased pool could not pay, which for Binder space
// means no unlock was recorded. They arrive as a refusal like any other, with a
// reason that says which. The messages are the ones the migration raises
// (supabase/migrations/20261205191100_pack_spend_races.sql).
describe('the two refusals of a shortcut that say more than nothing was taken', () => {
  const refusedWith = (status, code, message) => answers(status, { code, message, details: null, hint: null });

  it.each([
    ['already owned', 'owned'],
    ['Already Owned', 'owned'],
    ['not enough gems', 'short'],
    ['NOT ENOUGH GEMS', 'short'],
  ])('names "%s" as %s', async (message, reason) => {
    refusedWith(403, 'PT403', message);
    expect(await syncConvenience('n', 'storage', 'account-a')).toEqual({ ok: false, reason });
  });

  it('keeps the code for any other refusal: another PT403, another code, an unreadable answer', async () => {
    for (const [status, code, message] of [
      [403, 'PT403', 'no walk to skip'],
      [403, 'PT403', ''],
      [429, 'PT429', 'already owned'],
      [400, '22023', 'not enough gems'],
      [404, 'PGRST202', 'Could not find the function'],
    ]) {
      refusedWith(status, code, message);
      expect(await syncConvenience('n', 'storage', 'account-a'), `${code} ${message}`).toEqual({ ok: false, reason: code });
    }
    answers(403, '<html>already owned</html>');
    expect(await syncConvenience('n', 'storage', 'account-a')).toEqual({ ok: false, reason: '403' });
  });
});

describe('a pack roll', () => {
  it('is not asked for on another account’s session', async () => {
    const roll = { ok: true, card_ids: ['1'], kept_ids: [], coins: 0, pity: 0, replay: false };
    answers(200, roll);
    expect(await requestPackRoll('pack-1', 'regular', 'account-a')).toEqual(roll);
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    signedInAs('account-b');
    expect(await requestPackRoll('pack-2', 'regular', 'account-a')).toBeNull();
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
  });
});

// These pay without waiting for the server, so what matters is whether it may
// have booked the same thing: null when it cannot have, `unanswered` when nobody
// knows.
describe.each([
  ['a pack roll', () => requestPackRoll('pack-1', 'regular', 'account-a')],
  ['the daily claim', () => claimDailyBonus()],
  ['the morning claim', () => claimMorningBonus()],
])('no receipt for %s', (_name, ask) => {
  it.each([
    ['too fast', 429, { code: 'PT429', message: 'slow down' }],
    ['a session it no longer takes', 401, { code: 'PGRST301', message: 'JWT expired' }],
    ['a backend without the function', 404, { code: 'PGRST202', message: 'no function' }],
  ])('is a plain no when it was turned away: %s', async (_why, status, body) => {
    answers(status, body);
    // A pack the server refused for pace stays on the shelf. The daily and
    // morning claims still treat that refusal as a plain no.
    if (_name === 'a pack roll' && status === 429) {
      expect(await ask()).toEqual({ refused: 'slow' });
      return;
    }
    expect(await ask()).toBeNull();
  });

  it.each([
    ['a gateway that gave up', 504, '<html>upstream request timeout</html>'],
    ['a database that gave up', 500, { code: '57014', message: 'canceling statement due to statement timeout' }],
  ])('is nobody’s word after %s', async (_why, status, body) => {
    answers(status, body);
    expect(await ask()).toEqual({ unanswered: true });
  });

  it('is nobody’s word when the request was dropped', async () => {
    network.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await ask()).toEqual({ unanswered: true });
  });
});
