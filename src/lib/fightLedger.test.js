import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODIFIERS, nightOn } from './dailyFight';
import { HOUSE_ENGINES } from './houseEngine';

// The ledger against a server that keeps its books the way the SQL does: one
// ticket open at a time, handed back for 15 seconds, no pay inside the floor,
// and a report that writes nothing and says nothing. What a test asks at the
// end is what the player would: is every fight on the books, once.
const here = vi.hoisted(() => {
  const server = {
    uid: 'anna', // who is signed in here
    books: {}, // uid -> { battles, packs, tickets, reportedAt }
    net: {}, // op -> what the next calls meet: 'lost', 'hang', 'unheard', 'slow'
    calls: [],
    owned: true, // whether the function will lock this account's deck
  };
  const of = (uid) => { server.books[uid] ||= { battles: 0, wins: 0, damage: 0, packs: 0, bonuses: 0, tickets: [], reportedAt: -1e12 }; return server.books[uid]; };
  const age = (ticket) => Date.now() - ticket.at;
  const find = (uid, id) => of(uid).tickets.find((ticket) => ticket.id === id);

  function issue(uid, kind) {
    const { tickets } = of(uid);
    const last = tickets.at(-1);
    if (last?.open && last.kind === kind && age(last) < 15_000) return { ok: true, ticket_id: last.id, deal: last.deal, seed: 7, replay: true };
    if (last?.open) Object.assign(last, { open: false, coins: null });
    const ticket = { id: `${uid}-${tickets.length + 1}`, kind, at: Date.now(), open: true, deal: null };
    tickets.push(ticket);
    return { ok: true, ticket_id: ticket.id, deal: null, seed: 7, replay: false };
  }
  const answers = {
    issue(uid, body) {
      if (!server.owned) return { ok: false, reason: 'deck' };
      const got = issue(uid, body.kind);
      if (got.deal) return got;
      const deal = {
        player_ids: body.player_ids, opponent_ids: [1, 2, 3], difficulty: body.difficulty ?? 'normal',
        rule: body.nightly ? 'standard' : (body.rule ?? 'standard'), nightly: body.nightly ?? null,
        ...(body.match_id ? { match_id: body.match_id } : {}),
      };
      find(uid, got.ticket_id).deal = deal;
      return { ...got, deal };
    },
    verify(uid, { ticket_id: id, actions }) {
      const ticket = find(uid, id);
      if (!ticket) return { ok: false, reason: 'missing' };
      const log = JSON.stringify(actions);
      if (!ticket.open) return { ok: false, replay: true, mismatch: ticket.log !== log, coins: ticket.coins };
      if (age(ticket) < 15_000) return { ok: false, reason: 'early' };
      Object.assign(ticket, { open: false, coins: 25, log });
      if (ticket.kind === 'ladder') return { ok: true, replay: false, won: true, rating: 1016 };
      const books = of(uid);
      books.battles += 1;
      books.wins += 1;
      books.damage += 9;
      return { ok: true, replay: false, coins: 25 };
    },
    issue_reward_ticket: (uid, { p_kind: kind }) => issue(uid, kind),
    close_reward_ticket(uid, { p_ticket: id }) {
      const ticket = find(uid, id);
      if (ticket?.open) Object.assign(ticket, { open: false, coins: null });
      return { ok: true };
    },
    record_pack_win(uid, { p_ticket: id }) {
      const ticket = find(uid, id);
      if (!ticket?.open) return { ok: false, reason: 'spent' };
      if (age(ticket) < 15_000) return { ok: false, reason: 'early' };
      ticket.open = false;
      of(uid).packs += 1;
      return { ok: true };
    },
    claim_verified_fight_bonus: (uid) => { of(uid).bonuses += 1; return { ok: true, coins: 2 }; },
    report(uid, { won, damage }) {
      const books = of(uid);
      if (books.tickets.at(-1)?.deal || Date.now() - books.reportedAt < 20_000) return true;
      books.battles += 1;
      books.wins += won ? 1 : 0;
      books.damage += damage;
      books.reportedAt = Date.now();
      return true;
    },
    profile: (uid) => ({ total_battles: of(uid).battles, total_wins: of(uid).wins, total_damage_dealt: of(uid).damage }),
  };
  async function send(op, args) {
    const uid = server.uid;
    const met = server.net[op]?.shift();
    server.calls.push({ op, uid, id: args?.ticket_id ?? args?.p_ticket, at: Date.now(), body: args });
    if (met === 'hang') return new Promise(() => {});
    if (met === 'lost' || !uid) throw new Error('Failed to fetch');
    const data = answers[op](uid, args);
    if (met === 'unheard') throw new Error('Failed to fetch');
    if (met === 'slow') await new Promise((resolve) => { setTimeout(resolve, 10_000); });
    return data;
  }
  const call = (op, args) => send(op, args).then((data) => ({ data, error: null }), (error) => ({ data: null, error }));
  return { server, of, send, call };
});
const { server, of } = here;

vi.mock('@/utils/supabaseClient', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: here.server.uid ? { access_token: 't', user: { id: here.server.uid } } : null } }) },
    functions: { invoke: (_fn, { body }) => here.call(body.op, body) },
    rpc: (name, args) => here.call(name, args),
  },
  fetchPlayerProfile: () => here.send('profile').catch(() => null),
  syncBattleResult: (won, damage) => here.send('report', { won, damage }).catch(() => false),
}));

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const ASK = { kind: 'house', player_ids: [1, 6, 30], difficulty: 'easy', rule: 'standard', nightly: null };
const BRAWL = { kind: 'ladder', player_ids: [1, 6, 30], match_id: 'c1' };
const LOG = [{ t: 'end' }];

let ledger;
let book;
// The page is loaded, for the first time or again. What it knew is gone, and
// what is on the device stays.
async function newPage() {
  const now = Date.now();
  // Which turns the clock back as well.
  vi.clearAllTimers();
  vi.setSystemTime(now);
  vi.resetModules();
  ledger = await import('./fightLedger');
  book = await import('./fightBook');
}
const pass = (ms) => vi.advanceTimersByTimeAsync(ms);
const sent = (op) => server.calls.filter((call) => call.op === op);
const waiting = (uid = 'anna') => book.rowsFor(uid);

// Open a fight and wait for the table, as the board does.
async function open(ask = ASK, owner = 'anna') {
  let table = null;
  const from = Date.now();
  ledger.openFight({ owner, ask }).then((opened) => { table = { ...opened, after: Date.now() - from }; });
  for (let i = 0; i < 700 && !table; i += 1) await pass(100);
  return table;
}
const end = (fight, over = {}) => ledger.finishFight(fight, { owner: 'anna', won: true, damage: 9, healing: 1, coins: 30, actions: LOG, ...over });
// A whole fight, longer than the server's floor unless told otherwise.
async function play({ ask = ASK, lasts = 40 * SECOND, ...result } = {}) {
  const table = await open(ask);
  await pass(lasts);
  end(table.fight, result);
  return table;
}

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  localStorage.clear();
  Object.assign(server, { uid: 'anna', books: {}, net: {}, calls: [], owned: true });
  await newPage();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a fight the server dealt', () => {
  it('is paid once by its replay, with the bonus, and leaves nothing waiting', async () => {
    const onAnswered = vi.fn();
    const { deal } = await play({ onAnswered });
    expect(deal).toMatchObject({ ticket_id: 'anna-1', deal: { opponent_ids: [1, 2, 3] } });
    await pass(0);
    expect(of('anna')).toMatchObject({ battles: 1, bonuses: 1 });
    expect(sent('verify')).toMatchObject([{ id: 'anna-1', body: { actions: LOG } }]);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: true, coins: 25 }));
    // The replay writes the books, and a report as well would count it twice.
    expect(sent('report')).toEqual([]);
    expect(localStorage.getItem(book.FIGHT_BOOK_KEY)).toBeNull();
  });

  // A page closed while the first send was out used to leave nothing here.
  it('is on the device before anything is awaited', async () => {
    const { fight } = await open();
    end(fight);
    expect(waiting()).toMatchObject([{ owner: 'anna', ticketId: 'anna-1', actions: LOG, won: true, coins: 30 }]);
  });

  it('is booked once, however often the board says that it ended', async () => {
    const { fight } = await open();
    end(fight);
    end(fight, { won: false });
    expect(waiting()).toHaveLength(1);
  });

  it('is not sent before the server\'s floor, and is sent by itself just past it', async () => {
    await play({ lasts: 3 * SECOND });
    await pass(12 * SECOND);
    expect(sent('verify')).toEqual([]);
    await pass(3 * SECOND);
    expect(of('anna').battles).toBe(1);
    expect(sent('verify')).toHaveLength(1);
  });

  it('is asked about again when the answer was lost, and is not paid twice', async () => {
    server.net.verify = ['unheard'];
    await play();
    await pass(16 * SECOND);
    expect(sent('verify')).toHaveLength(2);
    expect(of('anna')).toMatchObject({ battles: 1, bonuses: 1 });
    expect(waiting()).toEqual([]);
  });

  it('keeps asking for the bonus alone when only that did not get through', async () => {
    server.net.claim_verified_fight_bonus = ['lost', 'hang'];
    await play();
    await pass(0);
    expect(waiting()).toMatchObject([{ paid: true, ticketId: 'anna-1' }]);
    await pass(60 * SECOND);
    expect(of('anna').bonuses).toBe(1);
    expect(sent('verify')).toHaveLength(1);
    expect(waiting()).toEqual([]);
  });

  // A refusal is an answer: that the log is illegal, or that the ticket closed
  // unpaid under another one. No replay will pay it, so it is reported.
  it.each(['illegal', 'unfinished', 'legacy', 'deck'])('is reported when its replay is refused as %s', async (reason) => {
    const { fight } = await open();
    await pass(40 * SECOND);
    const { supabase } = await import('@/utils/supabaseClient');
    vi.spyOn(supabase.functions, 'invoke').mockResolvedValueOnce({ data: { ok: false, reason }, error: null });
    end(fight);
    await pass(40 * SECOND);
    expect(of('anna').battles).toBe(1);
    expect(sent('report')).toHaveLength(1);
    expect(waiting()).toEqual([]);
  });

  it('is reported when another tab\'s ticket closed its own', async () => {
    const { fight } = await open();
    await pass(40 * SECOND);
    Object.assign(of('anna').tickets[0], { open: false, coins: null });
    of('anna').tickets.push({ id: 'other', kind: 'house', at: Date.now(), open: true, deal: null });
    end(fight);
    await pass(40 * SECOND);
    expect(of('anna').battles).toBe(1);
    expect(waiting()).toEqual([]);
  });
});

// A tab still on an older bundle can be dealt this one's ticket, and be paid for
// its own fight on it first.
it('a fight whose ticket has paid for another one is reported', async () => {
  const { fight } = await open();
  await pass(40 * SECOND);
  here.send('verify', { ticket_id: 'anna-1', actions: [{ t: 'concede' }] });
  end(fight);
  await pass(60 * SECOND);
  expect(of('anna').battles).toBe(2);
  expect(waiting()).toEqual([]);
});

// The function may be older than the page, or newer, and stamps the deal with
// the highest engine both know (houseEngine.js).
describe('the engine a fight is dealt on', () => {
  const stamped = async (stamp) => {
    const { supabase } = await import('@/utils/supabaseClient');
    vi.spyOn(supabase.functions, 'invoke').mockImplementationOnce(async (_fn, { body }) => {
      const answer = await here.call(body.op, body);
      Object.assign(answer.data.deal, stamp);
      return answer;
    });
    return play();
  };

  it('is one of those the page named when it asked', async () => {
    await open();
    expect(sent('issue')[0].body.engines).toEqual([...HOUSE_ENGINES]);
  });

  it('may be the one before, from a function that reads no list', async () => {
    const { deal } = await stamped({ engine: 2, modifier: 'boss' });
    expect(deal).toMatchObject({ ticket_id: 'anna-1', deal: { engine: 2 } });
  });

  it('plays Last Call from a function as new as the page', async () => {
    const { deal } = await stamped({ engine: 3, modifier: 'last-call' });
    expect(deal).toMatchObject({ ticket_id: 'anna-1' });
  });

  // Last Call starts at one turn on version 3 and at another before it. The
  // poster is up before the deal is asked for, so the board deals its own, and
  // that one is counted on a ticket of its own.
  it('is not one that plays the night another way than the poster says', async () => {
    const lastCall = MODIFIERS.find((row) => row.id === 'last-call');
    expect(nightOn(lastCall, 2).fatigueFromTurn).not.toBe(lastCall.fatigueFromTurn);
    const { deal } = await stamped({ engine: 2, modifier: 'last-call' });
    expect(deal).toBeNull();
    expect(sent('close_reward_ticket')).toMatchObject([{ id: 'anna-1' }]);
    await pass(1000);
    expect(sent('verify')).toEqual([]);
    expect(of('anna')).toMatchObject({ battles: 1, packs: 1 });
    expect(waiting()).toEqual([]);
  });
});

// issue_reward_ticket hands back the ticket it opened in the last 15 seconds,
// whatever it is asked for next.
describe('a fight opened within 15 seconds of another', () => {
  const again = (ask) => open({ ...ASK, ...ask });

  it.each([
    ['another deck', { player_ids: [6, 1, 30] }],
    ['another difficulty', { difficulty: 'hard' }],
    ['another house rule', { rule: 'boss' }],
    ['the Nightly', { nightly: '2026-12-29' }],
  ])('is dealt as asked when it is %s', async (_what, ask) => {
    const first = await open();
    ledger.forgetFight(first.fight);
    const { deal } = await again(ask);
    expect(deal.ticket_id).toBe('anna-2');
    expect(deal.deal).toMatchObject(ask);
    expect(sent('close_reward_ticket')).toMatchObject([{ id: 'anna-1' }]);
  });

  it('is dealt as asked when it is another brawl', async () => {
    const first = await open(BRAWL);
    ledger.forgetFight(first.fight);
    const { deal } = await open({ ...BRAWL, match_id: 'c2' });
    expect(deal).toMatchObject({ ticket_id: 'anna-2', deal: { match_id: 'c2' } });
  });

  // A board drawn twice (StrictMode, a crash screen's Try again).
  it('is the same fight when the same one is asked for and nobody has played it', async () => {
    const first = await open();
    ledger.forgetFight(first.fight);
    const { deal } = await again({});
    expect(deal.ticket_id).toBe('anna-1');
    expect(sent('close_reward_ticket')).toEqual([]);
  });

  // Two quick concedes: the second fight was dealt on the first one's ticket,
  // and the server had already paid it.
  it('is never on a ticket whose result is still waiting', async () => {
    await play({ lasts: 3 * SECOND, won: false });
    const { deal, fight } = await again({});
    expect(deal).toBeNull();
    await pass(30 * SECOND);
    end(fight);
    await pass(60 * SECOND);
    expect(of('anna').battles).toBe(2);
    expect(waiting()).toEqual([]);
  });

  it('is never on a ticket this page has played', async () => {
    const { fight } = await play({ lasts: 3 * SECOND });
    // Settled some other way, and the ticket still open on the server.
    book.editRow(fight.id, () => null);
    const { deal } = await again({});
    expect(deal.ticket_id).toBe('anna-2');
  });

  it('is dealt by the board when the server will not let go of the other ticket', async () => {
    const first = await open();
    ledger.forgetFight(first.fight);
    server.net.close_reward_ticket = ['lost'];
    const { deal } = await again({ difficulty: 'hard' });
    expect(deal).toBeNull();
  });
});

describe('a fight the board dealt itself', () => {
  beforeEach(() => { server.owned = false; });

  it('is reported on a ticket of its own, and a win counts toward packs', async () => {
    const onAnswered = vi.fn();
    const { deal } = await play({ onAnswered });
    expect(deal).toEqual({ ok: false, reason: 'deck' });
    await pass(1000);
    expect(of('anna')).toMatchObject({ battles: 1, packs: 1 });
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(null);
    expect(waiting()).toEqual([]);
  });

  it('is not reported again when it landed and the answer was lost', async () => {
    server.net.report = ['unheard'];
    server.net.profile = [undefined, 'lost'];
    await play();
    await pass(5 * 60 * SECOND);
    expect(of('anna').battles).toBe(1);
    expect(sent('report')).toHaveLength(1);
    expect(waiting()).toEqual([]);
  });

  // The books have gone up by one, and it was another device's fight.
  it.each([
    ['the other result', { wins: 0, damage: 9 }],
    ['other damage', { wins: 1, damage: 12 }],
  ])('is still sent when the one fight more on the books has %s', async (_what, { wins, damage }) => {
    server.net.report = ['lost'];
    await play();
    await pass(1000);
    const books = of('anna');
    Object.assign(books, { battles: books.battles + 1, wins: books.wins + wins, damage: books.damage + damage });
    await pass(5 * 60 * SECOND);
    expect(books.battles).toBe(2);
    expect(sent('report')).toHaveLength(2);
    expect(waiting()).toEqual([]);
  });

  // The server drops this one, and counts another device's in the same moment.
  it('does not take that one for its own as it goes out, either', async () => {
    const report = vi.spyOn(await import('@/utils/supabaseClient'), 'syncBattleResult');
    report.mockImplementationOnce(async () => { of('anna').battles += 1; return true; });
    await play();
    await pass(5 * 60 * SECOND);
    expect(of('anna').battles).toBe(2);
    expect(report).toHaveBeenCalledTimes(2);
    expect(waiting()).toEqual([]);
  });

  it('is known for landed by the next page when this one closed before the answer', async () => {
    server.net.report = ['unheard'];
    server.net.profile = [undefined, 'hang'];
    await play();
    await pass(1000);
    expect(waiting()).toHaveLength(1);
    await newPage();
    ledger.deliver({ force: true });
    await pass(60 * SECOND);
    expect(of('anna').battles).toBe(1);
    expect(sent('report')).toHaveLength(1);
    expect(waiting()).toEqual([]);
  });

  it('is not sent while the books cannot be read', async () => {
    server.net.profile = Array(3).fill('lost');
    await play();
    await pass(40 * SECOND);
    expect(sent('report')).toEqual([]);
    await pass(5 * 60 * SECOND);
    expect(of('anna').battles).toBe(1);
    expect(sent('report')).toHaveLength(1);
  });

  // sync_battle_result writes one in 20 seconds and answers the same for one it
  // drops.
  it('is spaced from the one before', async () => {
    await play({ lasts: 16 * SECOND });
    await play({ lasts: 5 * SECOND, won: false });
    await play({ lasts: 5 * SECOND, won: false });
    await pass(2 * 60 * SECOND);
    expect(of('anna').battles).toBe(3);
    const at = sent('report').map((call) => call.at);
    expect(at).toHaveLength(3);
    expect(Math.min(at[1] - at[0], at[2] - at[1])).toBeGreaterThanOrEqual(ledger.REPORT_GAP_MS);
  });

  // Each noted the same count when it went out. Once the first had landed, the
  // others took the rise for their own.
  it('is still sent when others that failed beside it have landed', async () => {
    server.net.report = ['lost', 'lost', 'lost'];
    for (let i = 0; i < 3; i += 1) await play();
    await pass(10 * 60 * SECOND);
    expect(of('anna').battles).toBe(3);
    expect(waiting()).toEqual([]);
  });

  // The second went out after the first had landed, so the books it noted as it
  // went have the first on them already.
  it('is not sent again once the one before it turns out to have landed', async () => {
    server.net.report = ['lost', 'unheard', 'unheard'];
    server.net.profile = [undefined, undefined, undefined, 'lost', undefined, 'lost'];
    await play({ damage: 3 });
    await pass(24 * SECOND);
    expect(waiting()).toEqual([expect.objectContaining({ damage: 3, tries: 2, before: expect.objectContaining({ battles: 0 }) })]);
    await play({ lasts: 22 * SECOND, damage: 5 });
    await pass(SECOND);
    expect(waiting().map(({ before }) => before.battles)).toEqual([0, 1]);
    await pass(10 * 60 * SECOND);
    expect(of('anna')).toMatchObject({ battles: 2, damage: 8 });
    expect(sent('report')).toHaveLength(3);
    expect(waiting()).toEqual([]);
  });

  // Both tabs find the first landed, and only one of them takes it off the list.
  it('is not sent again when another tab found the one before it landed as well', async () => {
    const books = { battles: 0, wins: 0, damage: 0, healing: null };
    Object.assign(of('anna'), { battles: 2, wins: 2, damage: 8 });
    const row = { owner: 'anna', at: Date.now(), won: true, healing: 1, coins: 30, tries: 1, next: 0, beforeAt: Date.now() };
    book.addRow({ ...row, id: 'a', damage: 3, before: books });
    book.addRow({ ...row, id: 'b', damage: 5, before: books });
    // The other tab settles it between this one's look at the books and its
    // reading of them.
    const looks = vi.spyOn(await import('@/utils/supabaseClient'), 'fetchPlayerProfile');
    looks.mockImplementationOnce(async () => {
      book.editRow('a', () => null);
      book.editRow('b', (kept) => ({ ...kept, before: { battles: 1, wins: 1, damage: 3, healing: null } }));
      return { total_battles: 2, total_wins: 2, total_damage_dealt: 8 };
    });
    ledger.deliver({ force: true });
    await pass(10 * 60 * SECOND);
    expect(of('anna').battles).toBe(2);
    expect(sent('report')).toEqual([]);
    expect(waiting()).toEqual([]);
  });

  // The replay's answer was lost, and its receipt says only that it was paid
  // some time ago. It was after this one's books were read.
  it('is still sent when two the server dealt have landed since, unheard', async () => {
    const at = Date.now() - 60 * SECOND;
    server.net.report = ['lost'];
    server.owned = false;
    await play({ damage: 3 });
    await pass(1000);
    expect(waiting()).toEqual([expect.objectContaining({ before: expect.objectContaining({ battles: 0 }) })]);
    // The two, as redeem files them: a ticket each, and the answer never came.
    server.net.verify = ['unheard', 'unheard'];
    server.owned = true;
    for (const id of ['x', 'y']) {
      of('anna').tickets.push({ id, kind: 'house', at, open: true, deal: { opponent_ids: [1] } });
      book.addRow({ id, owner: 'anna', at, ticketId: id, ticketAt: at, actions: [{ t: id }], won: true, damage: 9, healing: 1, coins: 30 });
    }
    ledger.deliver({ force: true });
    await pass(20 * SECOND);
    ledger.deliver({ force: true });
    await pass(20 * SECOND);
    await pass(2 * HOUR);
    expect(of('anna')).toMatchObject({ battles: 3, damage: 21 });
    expect(waiting()).toEqual([]);
  });

  it('is reported for the account that claimed the save it was dealt from', async () => {
    const { fight } = await open(ASK, null);
    expect(server.calls).toEqual([]);
    await pass(40 * SECOND);
    end(fight, { owner: 'anna' });
    await pass(1000);
    expect(of('anna').battles).toBe(1);
  });

  it('books nothing while nobody owns the save', async () => {
    const { fight } = await open(ASK, null);
    end(fight, { owner: null });
    expect(localStorage.getItem(book.FIGHT_BOOK_KEY)).toBeNull();
  });
});

// The auditor's states: what the network did, and what the player was owed.
describe('a network that fails', () => {
  const all = (n, uid = 'anna') => {
    expect(waiting(uid)).toEqual([]);
    expect(of(uid).battles).toBe(n);
  };
  const DOWN = ['issue', 'verify', 'issue_reward_ticket', 'report'];

  it('while the last result is sent: the next fight is dealt, and both count', async () => {
    server.net.verify = ['hang'];
    await play();
    const { deal, after } = await play();
    expect(deal).toBeNull();
    expect(after).toBeLessThanOrEqual(ledger.DEAL_WAIT_MS);
    await pass(2 * 60 * SECOND);
    all(2);
  });

  it('for the deal and for the board\'s own ticket', async () => {
    await play();
    server.net.issue = ['lost'];
    server.net.issue_reward_ticket = ['lost'];
    await play();
    await pass(2 * 60 * SECOND);
    all(2);
  });

  it('with a deal that never comes, and one that comes late', async () => {
    await play();
    server.net.issue = ['hang'];
    for (let i = 0; i < 3; i += 1) {
      const { after } = await play();
      expect(after).toBeLessThanOrEqual(ledger.DEAL_WAIT_MS);
    }
    await pass(3 * 60 * SECOND);
    all(4);
  });

  // The board gives up on a deal before the call does. One that lands between
  // the two is of no fight: the board is playing its own by then, and that one
  // has no log for the replay.
  it('with a deal that lands once the board has dealt its own', async () => {
    server.net.issue = ['slow'];
    const { deal } = await play();
    expect(deal).toBeNull();
    await pass(60 * SECOND);
    expect(sent('verify')).toEqual([]);
    expect(of('anna').packs).toBe(1);
    all(1);
  });

  it('with a report that landed and never answered', async () => {
    server.owned = false;
    const report = vi.spyOn(await import('@/utils/supabaseClient'), 'syncBattleResult');
    report.mockImplementationOnce((won, damage) => { here.send('report', { won, damage }); return new Promise(() => {}); });
    await play();
    await play();
    await pass(2 * 60 * SECOND);
    all(2);
  });

  it('for good, on the page that finished: the next page sends it', async () => {
    await play();
    await pass(0);
    for (const op of DOWN) server.net[op] = Array(9).fill('hang');
    await play();
    server.net = {};
    await newPage();
    ledger.deliver({ force: true });
    await play();
    await pass(3 * 60 * SECOND);
    all(3);
  });

  it('for three fights in a row', async () => {
    await play();
    await pass(0);
    for (const op of DOWN) server.net[op] = Array(99).fill('lost');
    for (let i = 0; i < 3; i += 1) await play();
    server.net = {};
    ledger.deliver({ force: true });
    await pass(3 * 60 * SECOND);
    all(4);
  });

  // Every try used to come 16 seconds after the last, for good.
  it('for a day: the sends grow further apart, up to an hour', async () => {
    server.net.verify = Array(999).fill('lost');
    await play();
    await pass(24 * HOUR);
    const at = sent('verify').map((call) => call.at);
    const waits = at.slice(1).map((time, i) => time - at[i]);
    expect(waits.slice(0, 4)).toEqual([16, 32, 64, 128].map((n) => n * SECOND));
    expect(Math.max(...waits)).toBe(HOUR);
    expect(at.length).toBeLessThan(40);
    expect(waiting()).toHaveLength(1);
  });

  // The lock of a result that is owed is worth more than a report, but not for
  // ever: the server prunes it in the end.
  it('for one result, and the reports behind it wait an hour for it and no longer', async () => {
    server.net.verify = Array(999).fill('lost');
    await play();
    await play();
    await pass(50 * 60 * SECOND);
    expect(of('anna').battles).toBe(0);
    await pass(30 * 60 * SECOND);
    expect(of('anna').battles).toBe(1);
  });

  it('while the browser stores nothing either', async () => {
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    server.net.verify = ['lost'];
    await play();
    await pass(60 * SECOND);
    refuse.mockRestore();
    all(1);
  });
});

describe('a brawl', () => {
  it('goes to its replay and tells the ladder, and never to the till or the ranking', async () => {
    const onAnswered = vi.fn();
    const { deal } = await play({ ask: BRAWL, onAnswered });
    expect(deal.deal.match_id).toBe('c1');
    await pass(60 * SECOND);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: true }));
    expect(sent('report')).toEqual([]);
    expect(sent('claim_verified_fight_bonus')).toEqual([]);
    expect(waiting()).toEqual([]);
  });

  // It is locked to its match however late it comes, and a fight dealt here
  // instead would not count.
  it('is waited for past the house limit', async () => {
    const { supabase } = await import('@/utils/supabaseClient');
    vi.spyOn(supabase.functions, 'invoke').mockImplementationOnce((_fn, { body }) => new Promise((resolve) => {
      setTimeout(() => resolve(here.call(body.op, body)), 3 * ledger.DEAL_WAIT_MS);
    }));
    const { deal, after } = await open(BRAWL);
    expect(after).toBeGreaterThan(ledger.DEAL_WAIT_MS);
    expect(deal.deal.match_id).toBe('c1');
  });

  // The server had locked the match to a deal this page never heard of. A win
  // on the ghost the board dealt instead was refused as unproved.
  it('is asked for again when the answer was lost', async () => {
    server.net.issue = ['unheard'];
    const { deal } = await open(BRAWL);
    expect(deal).toMatchObject({ ticket_id: 'anna-1', deal: { match_id: 'c1' } });
  });

  it('waits out the floor of a result still owed, so that both are paid', async () => {
    await play({ lasts: 2 * SECOND });
    const { deal } = await open(BRAWL);
    expect(deal.deal.match_id).toBe('c1');
    expect(of('anna').battles).toBe(1);
    expect(waiting()).toEqual([]);
  });
});

// A second tab of the game is a page of its own, on the same device.
describe('a fight on the table of another tab', () => {
  let tab1;
  let tab2;
  const owed = { id: 'owed', owner: 'anna', at: Date.now(), won: true, damage: 1, healing: 0, coins: 30 };
  // This tab plays on, and the player looks into the other one, where a report
  // is waiting to go.
  async function lookIntoTheOther() {
    tab1 = ledger;
    vi.resetModules();
    tab2 = await import('./fightLedger');
    book.addRow({ ...owed, at: Date.now() });
    tab2.deliver({ force: true });
    await pass(60 * SECOND);
  }

  // A ticket opened for the report closes the brawl's, and a brawl closed like
  // that is never booked.
  it('keeps its ticket, and the report goes when it is over', async () => {
    const onAnswered = vi.fn();
    const { fight } = await open(BRAWL);
    await lookIntoTheOther();
    expect(of('anna').tickets).toMatchObject([{ id: 'anna-1', open: true }]);
    expect(waiting()).toMatchObject([{ id: 'owed' }]);
    tab1.finishFight(fight, { won: true, actions: LOG, onAnswered });
    await pass(60 * SECOND);
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: true, replay: false }));
    expect(of('anna').battles).toBe(1);
    expect(waiting()).toEqual([]);
  });

  it('holds nothing up once the board has gone without a result', async () => {
    const { fight } = await open();
    ledger.forgetFight(fight);
    await lookIntoTheOther();
    expect(of('anna').battles).toBe(1);
  });

  // The browser threw the page away, and nothing on it could say so.
  it('holds the reports up for an hour and no longer when that tab has died', async () => {
    await open();
    vi.clearAllTimers();
    await lookIntoTheOther();
    expect(of('anna').battles).toBe(0);
    await pass(HOUR);
    tab2.deliver({ force: true });
    await pass(1000);
    expect(of('anna').battles).toBe(1);
  });
});

// One device, two accounts. A ticket is the account's it was issued to, and the
// server answers "missing" to anyone else's session.
describe('results of more than one account', () => {
  it('wait for their own account, and hold up nobody else', async () => {
    server.net.verify = ['lost'];
    await play();
    server.uid = 'bert';
    await newPage();
    ledger.deliver({ force: true });
    const { fight } = await open(ASK, 'bert');
    await pass(40 * SECOND);
    ledger.finishFight(fight, { owner: 'bert', won: true, actions: LOG });
    await pass(60 * SECOND);
    expect(of('bert').battles).toBe(1);
    expect(of('anna').battles).toBe(0);
    expect(server.calls.filter((call) => call.uid === 'bert' && String(call.id).startsWith('anna'))).toEqual([]);

    server.uid = 'anna';
    ledger.deliver({ force: true });
    await pass(1000);
    expect(of('anna').battles).toBe(1);
    expect(waiting('anna')).toEqual([]);
  });

  it('are not sent with nobody signed in', async () => {
    const { fight } = await open();
    await pass(40 * SECOND);
    server.uid = null;
    end(fight);
    await pass(60 * SECOND);
    expect(sent('verify')).toEqual([]);
    server.uid = 'anna';
    ledger.deliver({ force: true });
    await pass(1000);
    expect(of('anna').battles).toBe(1);
  });

  // The tab dealt for one account, and another tab signed the next one in.
  it('never deal one account a fight on the other\'s ticket', async () => {
    server.uid = 'bert';
    const { deal } = await open(ASK, 'anna');
    expect(deal).toBeNull();
    expect(sent('issue')).toEqual([]);
  });

  // Rows from before they named an account. "missing" only says that the fight
  // was not this account's.
  it('are tried once for each account that signs in, when they name none', async () => {
    ledger.forgetFight((await open()).fight);
    await pass(40 * SECOND);
    localStorage.setItem(book.OLD_RESULTS_KEY, JSON.stringify([{ ticketId: 'anna-1', actions: LOG, at: Date.now() }]));
    server.uid = 'bert';
    await newPage();
    ledger.deliver({ force: true });
    await pass(1000);
    ledger.deliver({ force: true });
    await pass(1000);
    expect(sent('verify')).toHaveLength(1);
    expect(book.fightsWaiting('bert')).toBe(false);
    server.uid = 'anna';
    ledger.deliver({ force: true });
    await pass(1000);
    expect(of('anna')).toMatchObject({ battles: 1, bonuses: 1 });
    expect(localStorage.getItem(book.FIGHT_BOOK_KEY)).toBeNull();
  });
});

// The older bundle filed a brawl's log like any other. Its receipt is of the
// ladder, and the account has no fight more on its books.
it('a brawl an older bundle left waiting is not taken for a fight on the books', async () => {
  ledger.forgetFight((await open(BRAWL)).fight);
  await pass(40 * SECOND);
  localStorage.setItem(book.OLD_RESULTS_KEY, JSON.stringify([{ ticketId: 'anna-1', actions: LOG, at: Date.now(), owner: 'anna' }]));
  // A report that landed, and whose answer was lost.
  Object.assign(of('anna'), { battles: 5, wins: 3 });
  localStorage.setItem(book.OLD_REPORTS_KEY, JSON.stringify({ rows: [{ fightId: 'f1', won: true, owner: 'anna', battlesBefore: 4 }] }));
  await newPage();
  ledger.deliver({ force: true });
  await pass(60 * SECOND);
  expect(of('anna').battles).toBe(5);
  expect(waiting()).toEqual([]);
});

// A player sets the device a month on and back again. What was won meanwhile
// is from the future.
it('a clock that is put right again does not hold up what was filed under it', async () => {
  const right = Date.now();
  vi.setSystemTime(right + 30 * 24 * HOUR);
  server.net.verify = ['lost'];
  await play();
  await pass(0);
  expect(waiting()).toHaveLength(1);
  vi.setSystemTime(right + 60 * SECOND);
  of('anna').tickets[0].at = right;
  await newPage();
  ledger.deliver({ force: true });
  const { deal } = await play();
  expect(deal).toMatchObject({ ticket_id: 'anna-2' });
  await pass(60 * SECOND);
  expect(of('anna').battles).toBe(2);
  expect(waiting()).toEqual([]);
});

describe('a board that has gone', () => {
  it('leaves its ticket for the next one that asks for the same fight', async () => {
    const first = ledger.openFight({ owner: 'anna', ask: ASK });
    ledger.forgetFight(null);
    const second = ledger.openFight({ owner: 'anna', ask: ASK });
    await pass(1000);
    expect((await first).deal).toBeNull();
    expect((await second).deal.ticket_id).toBe('anna-1');
  });

  it('does not close the ticket of the fight being played', async () => {
    const old = await open();
    const now = await open({ ...ASK, difficulty: 'hard' });
    ledger.forgetFight(old.fight);
    await pass(40 * SECOND);
    end(now.fight);
    await pass(1000);
    expect(of('anna').battles).toBe(1);
  });
});

it('a deal the board cannot draw is played as the board\'s own, and reported', async () => {
  const { fight } = await open();
  ledger.refuseDeal(fight);
  await pass(40 * SECOND);
  end(fight);
  await pass(60 * SECOND);
  expect(of('anna').battles).toBe(1);
  expect(sent('verify')).toEqual([]);
  expect(waiting()).toEqual([]);
});
