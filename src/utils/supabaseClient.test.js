import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  supabase, getPlayerSave, putPlayerSave, NO_SESSION,
  ensurePlayerProfile, setPlayerUsername, syncBattleResult, syncPlayerLevel,
  fetchPartyDoor, claimPartyDoorRpc,
} from './supabaseClient';

// With no usable session (an expired token whose refresh is failing, which
// auth-js holds for a minute), supabase-js sends the anon key as the bearer.
// The cloud-save functions refuse anon, and that refusal turned the cloud
// save off for the session. The calls now go with the user's own token, or
// not at all.

// What supabase.rpc() hands back: a builder whose headers and signal the
// test can read, resolving like the real one.
const fakeRpc = () => {
  const sent = { headers: {}, signal: null };
  const builder = {
    setHeader(name, value) { sent.headers[name] = value; return builder; },
    abortSignal(signal) { sent.signal = signal; return Promise.resolve({ data: { rev: 0, save: null }, error: null, status: 200 }); },
  };
  return { sent, builder };
};

afterEach(() => vi.restoreAllMocks());

describe('the cloud-save calls', () => {
  it('send nothing without a session, and answer as a failure to retry', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: null }, error: null });
    const rpc = vi.spyOn(supabase, 'rpc');
    expect(await getPlayerSave()).toEqual(NO_SESSION);
    expect(await putPlayerSave({ coins: 1 }, 3)).toEqual(NO_SESSION);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("send the session's own token, never the anon key", async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 'user-jwt' } }, error: null });
    const { sent, builder } = fakeRpc();
    const rpc = vi.spyOn(supabase, 'rpc').mockReturnValue(builder);
    const res = await putPlayerSave({ coins: 1 }, 3);
    expect(rpc).toHaveBeenCalledWith('put_player_save', { p_save: { coins: 1 }, p_base_rev: 3 });
    expect(sent.headers.Authorization).toBe('Bearer user-jwt');
    expect(sent.signal).toBeInstanceOf(AbortSignal);
    expect(res).toEqual({ data: { rev: 0, save: null }, error: null, status: 200 });
  });
});

describe('profile and battle sync', () => {
  it('do not call without a session', async () => {
    vi.spyOn(supabase.auth, 'getUser').mockResolvedValue({ data: { user: null }, error: null });
    const rpc = vi.spyOn(supabase, 'rpc');
    expect(await ensurePlayerProfile('Ada')).toBeNull();
    // A rename with no session is not a refusal: nothing was asked, so the
    // name was neither taken nor ruled on.
    expect(await setPlayerUsername('Ada')).toEqual({ ok: false, message: 'Couldn’t save that name.', refused: false });
    expect(await syncBattleResult(true, 1, 2, 3)).toBeNull();
    expect(await syncPlayerLevel(2, 40)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('send the payload and never a user id', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { user: { id: 'user-1' } } }, error: null });
    const rpc = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: 'Ada', error: null });
    expect(await ensurePlayerProfile('Ada', 'user-1')).toBe(true);
    expect(await setPlayerUsername('Ada', 'user-1')).toEqual({ ok: true, name: 'Ada' });
    expect(await syncBattleResult(false, 4, 2, 9, 'user-1')).toBe(true);
    expect(await syncPlayerLevel(3, 40, 'user-1')).toBe(true);
    expect(rpc).toHaveBeenNthCalledWith(1, 'upsert_player_profile', { p_username: 'Ada' });
    expect(rpc).toHaveBeenNthCalledWith(2, 'set_player_username', { p_username: 'Ada' });
    expect(rpc).toHaveBeenNthCalledWith(3, 'sync_battle_result', {
      p_won: false,
      p_damage_dealt: 4,
      p_healing_done: 2,
      p_coins_earned: 9,
    });
    expect(rpc).toHaveBeenNthCalledWith(4, 'sync_player_level', { p_level: 3, p_xp: 40 });
    for (const [, args] of rpc.mock.calls) expect(args).not.toHaveProperty('p_user_id');
  });

  // The server writes a battle and a level to the account whose token the
  // request carries, and that is whoever is signed in on the device when it
  // goes. A reset link opened for another account in another tab swaps the
  // session under a battle: the board goes, its loss is booked on the save it
  // was dealt from, and it went to the server as the newcomer's, along with
  // the old account's level.
  it.each([
    ['another account is signed in', { user: { id: 'user-2' } }],
    ['nobody is signed in', null],
  ])('send no battle and no level when %s', async (_when, session) => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session }, error: null });
    const rpc = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: null, error: null });
    expect(await syncBattleResult(false, 4, 2, 5, 'user-1')).toBeNull();
    expect(await syncPlayerLevel(9, 400, 'user-1')).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
});

// The rename answers the way the social client's calls do, because PlayerStats
// applies the name before the server answers and has to settle it three ways.
// A bare null for every failure sent the player "other players still see your
// old one" for a name that was never judged, and never the server's reason.
describe('the rename', () => {
  const NOT_SAVED = 'Couldn’t save that name.';
  const answer = (error, data = null) => vi.spyOn(supabase, 'rpc').mockResolvedValue({ data, error });

  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('hands back the name the server stored, which is the one to keep', async () => {
    const rpc = answer(null, 'Ada Lovelace');
    expect(await setPlayerUsername('  Ada Lovelace  ', 'user-1')).toEqual({ ok: true, name: 'Ada Lovelace' });
    expect(rpc).toHaveBeenCalledWith('set_player_username', { p_username: '  Ada Lovelace  ' });
    // A server that says nothing back took what it was sent, as before.
    for (const data of [null, undefined, '', 5, { name: 'x' }]) {
      answer(null, data);
      expect(await setPlayerUsername('Ada', 'user-1'), String(data)).toEqual({ ok: true, name: 'Ada' });
    }
  });

  // What PostgREST sends for a RAISE EXCEPTION in set_player_username: SQLSTATE
  // P0001 and the function's own words.
  it.each([
    ['a reserved name', 'That name is spoken for'],
    ['a name of the wrong length', 'Username must be 2 to 20 characters'],
    ['a name with characters it does not allow', 'Username contains disallowed characters'],
  ])('says what the rule said, as a refusal, for %s', async (_what, message) => {
    answer({ code: 'P0001', message, details: null, hint: null });
    expect(await setPlayerUsername('Support', 'user-1')).toEqual({ ok: false, message, refused: true });
  });

  it('calls any other rule of the server a refusal too, and keeps the words that are for a player', async () => {
    for (const code of ['PT400', '22023']) {
      answer({ code, message: `Rule ${code}` });
      expect(await setPlayerUsername('Ada', 'user-1'), code).toEqual({ ok: false, message: `Rule ${code}`, refused: true });
    }
    // A constraint speaks of tables, and a pace refusal is a word for the client.
    for (const [code, said, message] of [
      ['23505', 'duplicate key value violates unique constraint "players_username_key"', NOT_SAVED],
      ['23514', 'new row for relation "players" violates check constraint', NOT_SAVED],
      ['PT429', 'slow down', 'Too many tries. Wait a while, then try again.'],
    ]) {
      answer({ code, message: said });
      expect(await setPlayerUsername('Ada', 'user-1'), code).toEqual({ ok: false, message, refused: true });
    }
    // A rule with nothing to say still gets a line to show.
    for (const message of ['', '   ', undefined]) {
      answer({ code: 'P0001', message });
      expect(await setPlayerUsername('Ada', 'user-1')).toEqual({ ok: false, message: NOT_SAVED, refused: true });
    }
  });

  it('does not call a dropped connection a refusal', async () => {
    for (const message of ['TypeError: Failed to fetch', 'TypeError: Load failed', 'TypeError: NetworkError when attempting to fetch resource.']) {
      answer({ code: '', message, details: '', hint: '' });
      expect(await setPlayerUsername('Ada', 'user-1'), message).toEqual({
        ok: false, message: 'No answer from the server. Check before you try again.', refused: false,
      });
    }
  });

  it('does not call a call that threw a refusal, and never throws itself', async () => {
    const rpc = vi.spyOn(supabase, 'rpc');
    rpc.mockImplementationOnce(() => { throw new TypeError('Failed to fetch'); });
    expect(await setPlayerUsername('Ada', 'user-1')).toEqual({
      ok: false, message: 'No answer from the server. Check before you try again.', refused: false,
    });
    rpc.mockRejectedValueOnce('an answer that is not even an error');
    expect(await setPlayerUsername('Ada', 'user-1')).toEqual({ ok: false, message: NOT_SAVED, refused: false });
    // The lookup of whose account it is can throw too.
    vi.spyOn(supabase.auth, 'getUser').mockRejectedValue(new Error('storage gone'));
    expect(await setPlayerUsername('Ada')).toEqual({ ok: false, message: 'storage gone', refused: false });
    expect(console.error).toHaveBeenCalled();
  });

  // The server answered, but about its own plumbing and not about the name:
  // the name was neither taken nor ruled on, so it is not a refusal, and the
  // caller must not undo the player's rename for it.
  it('does not call an answer from the server\'s plumbing a refusal', async () => {
    for (const code of [
      'PGRST202', 'PGRST205', 'PGRST301', 'PGRST000', 'PGRST116',
      '42883', '42P01', '42501',
      '08006', '40001', '40P01', '53300', '57014', '57P01', '58030', 'XX000',
    ]) {
      answer({ code, message: `plumbing ${code}` });
      expect(await setPlayerUsername('Ada', 'user-1'), code).toEqual({
        ok: false, message: code === 'PGRST301' ? 'Your session ended. Sign in again.' : NOT_SAVED, refused: false,
      });
    }
  });

  it('answers the same for a project that has not got the function', async () => {
    answer({
      code: 'PGRST202',
      message: 'Could not find the function public.set_player_username(p_username) in the schema cache',
    });
    const result = await setPlayerUsername('Ada', 'user-1');
    expect(result.ok).toBe(false);
    expect(result.refused).toBe(false);
  });
});

describe("tonight's party door", () => {
  const OPEN = {
    ok: true, open: true, season_id: 'naughty-list', door_date: '2026-12-05',
    night: 5, nights: 37, coins: 40, purse: 0, opened: [],
  };

  it('answers the door, or null for a closed season or a signed-out session', async () => {
    const rpc = vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({ data: OPEN, error: null });
    expect(await fetchPartyDoor()).toMatchObject({ doorDate: '2026-12-05', claimed: false });
    expect(rpc).toHaveBeenCalledWith('party_door_view');
    rpc.mockResolvedValueOnce({ data: { ok: true, open: false }, error: null });
    expect(await fetchPartyDoor()).toBeNull();
    rpc.mockResolvedValueOnce({ data: { ok: false, reason: 'signed_out' }, error: null });
    expect(await fetchPartyDoor()).toBeNull();
  });

  it('answers null for a missing migration, which asking again cannot fix', async () => {
    const rpc = vi.spyOn(supabase, 'rpc');
    for (const code of ['PGRST202', 'PGRST205', '42883', '42P01']) {
      rpc.mockResolvedValueOnce({ data: null, error: { code, message: 'missing' } });
      expect(await fetchPartyDoor()).toBeNull();
    }
  });

  it('throws a dropped connection or a server error rather than reading it as no door', async () => {
    const rpc = vi.spyOn(supabase, 'rpc');
    rpc.mockResolvedValueOnce({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } });
    await expect(fetchPartyDoor()).rejects.toThrow('Failed to fetch');
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } });
    await expect(fetchPartyDoor()).rejects.toMatchObject({ code: 'PGRST301' });
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'PT429', message: 'slow down' } });
    await expect(claimPartyDoorRpc()).rejects.toMatchObject({ code: 'PT429' });
    expect(rpc).toHaveBeenLastCalledWith('claim_party_door');
  });
});
