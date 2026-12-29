// The fights this device has finished and the account has not answered for
// yet. A row is written before anything is awaited, so a page that closes
// leaves it for the next one, and it goes only when the account is known to
// hold the fight. fightLedger.js writes the rows and sends them. The reading is
// a module of its own so that a sign-in can tell whether anything is waiting
// before it fetches the code that sends it (useHouseRewards).
//
// { id, owner, at, won, damage, healing, coins, ticketId, ticketAt, actions,
//   paid, sentAt, before, beforeAt, tries, next, ladder, notFor }
//
// `owner` is the account the fight was dealt for, `at` when it ended. `before`
// is the account's books when the report was last sent ({ battles, wins, damage,
// healing }) and `beforeAt` when they were read, `sentAt` is when a log first
// went to the replay, and `next` when a row may be sent again after `tries` that
// failed. Beside the rows, `tables` says which account has a fight the server
// dealt on a table on this device: { id, at } by account, whichever tab it is in.

export const FIGHT_BOOK_KEY = 'terrible-teddies-fight-ledger';
// Where a bundle from before the book left what was waiting, and may again
// from a tab still open on it.
export const OLD_RESULTS_KEY = 'terrible-teddies-house-reward';
export const OLD_REPORTS_KEY = 'terrible-teddies-pending-battle-sync';

// The server throws a ticket nobody redeemed away after two days, at its next
// nightly prune. Without an end, a row of an account that never came back
// stayed for good.
const LIFE_MS = 3 * 24 * 60 * 60_000;
// How long a ticket that has to stay open holds up the account's reports: one a
// result is still owed on, or one a fight is being played on. A tab that died
// with a fight on its table never says that it is over.
export const HOLD_MS = 60 * 60_000;
// Each account's own: one player's fights never push out what another has
// waiting here.
const ROWS_MAX = 20;

/**
 * What a row still owes the account, and so what is sent next.
 * `replay`: a fight the server dealt, paid by replaying its log on its ticket.
 * `bonus`: the replay has paid, and the Coin Doubler's and the night's share
 * is still to ask for. `pack`: a win on the board's own deal, which counts
 * toward packs through a ticket of its own. `report`: the result itself, for
 * a fight no replay has paid.
 */
export const owes = (row) => {
  if (row.paid) return 'bonus';
  if (row.actions) return 'replay';
  return row.ticketId ? 'pack' : 'report';
};

/**
 * Whether `uid` may send this row. One from before rows named their account is
 * anyone's to try, except those the server has already told that it is not
 * theirs (`notFor`).
 */
const maySend = (row, uid) => (row.owner ? row.owner === uid : !(row.notFor || []).includes(uid));

const parsed = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
};

// The two older lists, as rows. A report of a fight that was sent for a replay
// (`verified`) never counted for anything: the replay is what pays.
function fromOlderBundle() {
  const results = parsed(OLD_RESULTS_KEY);
  const reports = parsed(OLD_REPORTS_KEY);
  return [
    ...(Array.isArray(results) ? results : []).filter((row) => row?.ticketId).map((row) => ({
      id: row.ticketId, owner: row.owner ?? null, at: row.at, ticketId: row.ticketId,
      actions: row.actions, paid: row.paid, notFor: row.notFor,
    })),
    ...(Array.isArray(reports?.rows) ? reports.rows : [reports])
      .filter((row) => typeof row?.won === 'boolean' && !row.verified)
      .map((row, index) => ({
        id: row.fightId || `older-${Date.now()}-${index}`, owner: row.owner ?? null, at: Date.now(), won: row.won,
        damage: row.damageDealt || 0, healing: row.healingDone || 0, coins: row.coinsEarned || 0,
        // The books as it was sent. The bundle before that one noted only how
        // many fights were on them, and this one's says when none has gone out.
        before: row.sentBooks ?? (row.attempted === undefined && Number.isInteger(row.battlesBefore)
          ? { battles: row.battlesBefore } : undefined),
      })),
  ];
}

// The book in hand while the browser takes no writes (private mode, a full
// disk): the page still sends what it holds.
let held = null;

const since = (at, ms) => Date.now() >= at && Date.now() - at < ms;
const only = (named, keep) => Object.fromEntries(Object.entries(named || {}).filter(([, value]) => keep(value)));

function save(book) {
  try {
    if (Object.values(book).every((part) => Object.keys(part).length === 0)) localStorage.removeItem(FIGHT_BOOK_KEY);
    else localStorage.setItem(FIGHT_BOOK_KEY, JSON.stringify(book));
    held = null;
  } catch {
    held = book;
  }
}

// A device clock set forward and back again leaves rows from the future. Those
// count from now, or nothing would go out until their hour had come.
const inTime = (row) => (row.at > Date.now() ? { ...row, at: Date.now(), ticketAt: 0, next: 0 } : row);

/** `{ rows, sentAt, tables }`: the rows, oldest first, and by account when it last sent a report and what is on its table. */
export function readBook() {
  const book = held ?? parsed(FIGHT_BOOK_KEY);
  const rows = Array.isArray(book?.rows) ? book.rows : [];
  const now = {
    rows,
    // When a report last went out is of use for less than a minute.
    sentAt: only(book?.sentAt, (at) => since(at, 60_000)),
    tables: only(book?.tables, (table) => since(table?.at, HOLD_MS)),
  };
  const older = fromOlderBundle();
  if (older.length > 0) {
    now.rows = [...older.filter((row) => !rows.some((known) => known.id === row.id)), ...rows];
    try {
      localStorage.removeItem(OLD_RESULTS_KEY);
      localStorage.removeItem(OLD_REPORTS_KEY);
    } catch { /* read again next time, and known by its id */ }
    save(now);
  }
  return { ...now, rows: now.rows.filter((row) => row?.id && Date.now() - row.at < LIFE_MS).map(inTime) };
}

/** What `uid` may send, oldest first. */
export const rowsFor = (uid) => readBook().rows.filter((row) => maySend(row, uid));

/** Whether anything `uid` may send is waiting on this device. */
export const fightsWaiting = (uid) => rowsFor(uid).length > 0;

export function addRow(row) {
  const book = readBook();
  const theirs = book.rows.filter((known) => known.owner === row.owner);
  const over = theirs.slice(0, Math.max(0, theirs.length + 1 - ROWS_MAX));
  save({ ...book, rows: [...book.rows.filter((known) => !over.includes(known)), row] });
}

/**
 * Change one row, or drop it with a change that answers null. A row that has
 * gone stays gone: another tab may have settled it meanwhile.
 */
export function editRow(id, change) {
  const book = readBook();
  save({ ...book, rows: book.rows.map((row) => (row.id === id ? change(row) : row)).filter(Boolean) });
}

/** Note that a report of `uid`'s goes out now. */
export function noteSent(uid) {
  const book = readBook();
  save({ ...book, sentAt: { ...book.sentAt, [uid]: Date.now() } });
}

/** Whether `uid` has a fight the server dealt on a table on this device. */
export const atATable = (uid) => Boolean(readBook().tables[uid]);

/** Note that fight `id`, dealt to `uid` by the server, is on the table. */
export function noteTable(uid, id) {
  const book = readBook();
  save({ ...book, tables: { ...book.tables, [uid]: { id, at: Date.now() } } });
}

/** Fight `id` is off the table. One dealt to the account since stays noted. */
export function clearTable(id) {
  const book = readBook();
  if (Object.values(book.tables).some((table) => table.id === id)) {
    save({ ...book, tables: only(book.tables, (table) => table.id !== id) });
  }
}
