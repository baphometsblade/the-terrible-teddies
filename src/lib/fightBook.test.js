import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let book;
// A page of its own: the module keeps the book in hand when storage refuses it.
beforeEach(async () => {
  vi.resetModules();
  localStorage.clear();
  book = await import('./fightBook');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const DAY = 24 * 60 * 60_000;
const row = (id, over) => ({ id, owner: 'anna', at: Date.now(), won: true, damage: 3, healing: 0, coins: 30, ...over });
const ids = (uid) => book.rowsFor(uid).map(({ id }) => id);

describe('the book of finished fights', () => {
  it('keeps a row until it is dropped, and leaves nothing behind', () => {
    book.addRow(row('one'));
    book.addRow(row('two'));
    book.editRow('one', (kept) => ({ ...kept, tries: 1 }));
    expect(book.rowsFor('anna')).toMatchObject([{ id: 'one', tries: 1 }, { id: 'two' }]);
    book.editRow('one', () => null);
    expect(ids('anna')).toEqual(['two']);
    book.editRow('two', () => null);
    expect(localStorage.getItem(book.FIGHT_BOOK_KEY)).toBeNull();
  });

  // Two tabs hold the same rows. One settles a fight, and the other's send
  // fails a moment later.
  it('does not bring back a row that another tab has settled', () => {
    book.addRow(row('one'));
    localStorage.removeItem(book.FIGHT_BOOK_KEY);
    book.editRow('one', (kept) => ({ ...kept, tries: 1 }));
    expect(ids('anna')).toEqual([]);
  });

  it('shows an account its own rows, and an unnamed one to anybody it is not known to be wrong for', () => {
    book.addRow(row('annas'));
    book.addRow(row('unnamed', { owner: null, notFor: ['bert'] }));
    expect(ids('anna')).toEqual(['annas', 'unnamed']);
    expect(ids('bert')).toEqual([]);
    expect(book.fightsWaiting('anna')).toBe(true);
    expect(book.fightsWaiting('bert')).toBe(false);
  });

  it('keeps each account its own newest twenty', () => {
    book.addRow(row('annas'));
    for (let n = 1; n <= 22; n += 1) book.addRow(row(`berts-${n}`, { owner: 'bert' }));
    expect(ids('anna')).toEqual(['annas']);
    expect(ids('bert')).toHaveLength(20);
    expect(ids('bert')[0]).toBe('berts-3');
  });

  // The server throws a ticket nobody redeemed away after two days, at the
  // next nightly prune. A row of an account that never comes back goes too.
  it('lets go of a result three days after it was won, however often it was tried', () => {
    vi.useFakeTimers();
    book.addRow(row('one'));
    vi.advanceTimersByTime(3 * DAY - 1000);
    book.editRow('one', (kept) => ({ ...kept, tries: 9 }));
    expect(ids('anna')).toEqual(['one']);
    vi.advanceTimersByTime(1000);
    expect(ids('anna')).toEqual([]);
    book.addRow(row('two'));
    expect(JSON.parse(localStorage.getItem(book.FIGHT_BOOK_KEY)).rows).toMatchObject([{ id: 'two' }]);
  });

  it('counts what was filed under a clock set forward from now, once it is put right', () => {
    vi.useFakeTimers();
    const right = Date.now();
    vi.setSystemTime(right + 30 * DAY);
    book.addRow(row('one', { ticketId: 't', ticketAt: Date.now(), next: Date.now() + 60_000 }));
    book.noteSent('anna');
    book.noteTable('anna', 'two');
    vi.setSystemTime(right);
    expect(book.rowsFor('anna')).toMatchObject([{ id: 'one', at: right, ticketAt: 0, next: 0 }]);
    expect(book.readBook()).toMatchObject({ sentAt: {}, tables: {} });
    book.editRow('one', (kept) => ({ ...kept, tries: 1 }));
    vi.setSystemTime(right + 3 * DAY);
    expect(ids('anna')).toEqual([]);
  });

  it('holds the book in hand while the browser stores nothing', () => {
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    book.addRow(row('one'));
    expect(ids('anna')).toEqual(['one']);
    expect(localStorage.getItem(book.FIGHT_BOOK_KEY)).toBeNull();
    refuse.mockRestore();
    book.addRow(row('two'));
    expect(JSON.parse(localStorage.getItem(book.FIGHT_BOOK_KEY)).rows.map(({ id }) => id)).toEqual(['one', 'two']);
  });

  it.each(['{nonsense', 'null', '7', '{"rows":{}}', '{"rows":[null,{}]}'])('reads %s as an empty book', (junk) => {
    localStorage.setItem(book.FIGHT_BOOK_KEY, junk);
    localStorage.setItem(book.OLD_RESULTS_KEY, junk);
    localStorage.setItem(book.OLD_REPORTS_KEY, junk);
    expect(book.rowsFor('anna')).toEqual([]);
  });

  // For the other tabs of the game, whose reports would close its ticket.
  it('says which account has a fight the server dealt on a table, for an hour', () => {
    vi.useFakeTimers();
    book.noteTable('anna', 'one');
    expect(book.atATable('anna')).toBe(true);
    expect(book.atATable('bert')).toBe(false);
    book.noteTable('anna', 'two');
    // The board of the first goes, and the second is still being played.
    book.clearTable('one');
    expect(book.atATable('anna')).toBe(true);
    book.addRow(row('three'));
    expect(book.atATable('anna')).toBe(true);
    vi.advanceTimersByTime(book.HOLD_MS);
    expect(book.atATable('anna')).toBe(false);
    book.noteTable('anna', 'four');
    book.clearTable('four');
    book.editRow('three', () => null);
    expect(localStorage.getItem(book.FIGHT_BOOK_KEY)).toBeNull();
  });

  it('says what a row is owed next', () => {
    expect(book.owes({ ticketId: 't', actions: [] })).toBe('replay');
    expect(book.owes({ ticketId: 't', paid: true })).toBe('bonus');
    expect(book.owes({ ticketId: 't', won: true })).toBe('pack');
    expect(book.owes({ won: true })).toBe('report');
  });
});

// Two lists of their own, from before the book: results for a replay, and
// reports of fights the board dealt.
describe('what an older bundle left waiting', () => {
  const result = { ticketId: 't1', actions: [{ t: 'concede' }], owner: 'anna', at: Date.now() - DAY };
  const report = {
    fightId: 'f1', won: true, damageDealt: 7, healingDone: 2, coinsEarned: 30, owner: 'anna', battlesBefore: 4,
  };

  it('is taken over once, and its keys go', () => {
    localStorage.setItem(book.OLD_RESULTS_KEY, JSON.stringify([result, { ...result, ticketId: 't2', paid: true }]));
    localStorage.setItem(book.OLD_REPORTS_KEY, JSON.stringify({ rows: [report] }));
    expect(book.rowsFor('anna')).toMatchObject([
      { id: 't1', ticketId: 't1', actions: result.actions, at: result.at },
      { id: 't2', paid: true },
      { id: 'f1', won: true, damage: 7, healing: 2, coins: 30, before: { battles: 4 } },
    ]);
    expect(localStorage.getItem(book.OLD_RESULTS_KEY)).toBeNull();
    expect(localStorage.getItem(book.OLD_REPORTS_KEY)).toBeNull();
    expect(ids('anna')).toEqual(['t1', 't2', 'f1']);
  });

  it('is read in its oldest shape too, one report with no list and no id', () => {
    localStorage.setItem(book.OLD_REPORTS_KEY, JSON.stringify({ won: false, damageDealt: 7, coinsEarned: 5, owner: 'anna' }));
    expect(book.rowsFor('anna')).toMatchObject([{ id: expect.any(String), won: false, damage: 7 }]);
  });

  // The last of them kept the books as they were when the report went out, and
  // said when none had. Its other count was taken before the fight.
  it('keeps the books a report went out against, and none for one that never did', () => {
    const sentBooks = { battles: 4, wins: 2, losses: 2, damage: 50, healing: 3 };
    localStorage.setItem(book.OLD_REPORTS_KEY, JSON.stringify({
      rows: [{ ...report, attempted: true, sentBooks }, { ...report, fightId: 'f2', attempted: false, sentBooks: null }],
    }));
    const [sent, unsent] = book.rowsFor('anna');
    expect(sent.before).toEqual(sentBooks);
    expect(unsent.before).toBeUndefined();
  });

  // The replay is what pays a fight the server dealt, and that is in the other
  // list. Sent as well, it would count the fight a second time.
  it('is taken over without the reports of fights the server dealt', () => {
    localStorage.setItem(book.OLD_REPORTS_KEY, JSON.stringify({ rows: [{ ...report, verified: true }] }));
    expect(book.rowsFor('anna')).toEqual([]);
  });
});
