// The fights this device has finished and the account has not answered for
// yet. A row is written before anything is awaited, so a page that closes
// leaves it for the next one, and it goes only when the account is known to
// hold the fight. fightLedger.js writes the rows and sends them. The reading is
// a module of its own so that a sign-in can tell whether anything is waiting
// before it fetches the code that sends it (useHouseRewards).
//
// { id, owner, at, won, damage, healing, coins, ticketId, ticketAt, actions,
//   paid, before, tries, next, ladder, notFor }
//
// `owner` is the account the fight was dealt for, `at` when it ended. `before`
// is how many fights the account held when the report was last sent, and
// `next` when a row may be sent again after `tries` that failed.

export const FIGHT_BOOK_KEY = 'terrible-teddies-fight-ledger';
// Where a bundle from before the book left what was waiting, and may again
// from a tab still open on it.
export const OLD_RESULTS_KEY = 'terrible-teddies-house-reward';
export const OLD_REPORTS_KEY = 'terrible-teddies-pending-battle-sync';

// The server throws a ticket nobody redeemed away after two days, at its next
// nightly prune. Without an end, a row of an account that never came back
// stayed for good.
const LIFE_MS = 3 * 24 * 60 * 60_000;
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
        before: row.battlesBefore ?? undefined,
      })),
  ];
}

// The book in hand while the browser takes no writes (private mode, a full
// disk): the page still sends what it holds.
let held = null;

function save({ rows, sentAt }) {
  // When a report last went out is of use for less than a minute.
  const lately = Object.fromEntries(Object.entries(sentAt).filter(([, at]) => Date.now() - at < 60_000));
  try {
    if (rows.length === 0 && Object.keys(lately).length === 0) localStorage.removeItem(FIGHT_BOOK_KEY);
    else localStorage.setItem(FIGHT_BOOK_KEY, JSON.stringify({ rows, sentAt: lately }));
    held = null;
  } catch {
    held = { rows, sentAt: lately };
  }
}

/** `{ rows, sentAt }`: the rows, oldest first, and when each account last sent a report. */
export function readBook() {
  const book = held ?? parsed(FIGHT_BOOK_KEY);
  const rows = Array.isArray(book?.rows) ? book.rows : [];
  const now = { rows, sentAt: book?.sentAt || {} };
  const older = fromOlderBundle();
  if (older.length > 0) {
    now.rows = [...older.filter((row) => !rows.some((known) => known.id === row.id)), ...rows];
    try {
      localStorage.removeItem(OLD_RESULTS_KEY);
      localStorage.removeItem(OLD_REPORTS_KEY);
    } catch { /* read again next time, and known by its id */ }
    save(now);
  }
  return { ...now, rows: now.rows.filter((row) => row?.id && Date.now() - row.at < LIFE_MS) };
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
