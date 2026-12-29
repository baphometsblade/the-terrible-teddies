// How a fight reaches the account. The board says when one opens (openFight)
// and how it ended (finishFight), and the rest is here: the ticket the server
// deals it on, the log it is replayed from, and the report of a fight the
// board dealt itself.
//
// A result is a row on this device (fightBook.js) before anything is awaited,
// and the row goes only when the account is known to hold the fight. One line
// of work talks to the server at a time, because every ticket opened closes
// the one before it. Each call in it has an end, and the board waits for the
// line only so long before it deals its own fight.
//
// A ladder fight that never locked a deal does not come through here: the
// ladder takes the old attested report.

import { fetchPlayerProfile, supabase, syncBattleResult } from '@/utils/supabaseClient';
import { claimVerifiedFightBonus } from '@/lib/coinGrantClient';
import { sessionIsFor } from '@/lib/gemCharge';
import { closeRewardTicket, issueRewardTicket, syncPackWin } from '@/lib/packSync';
import { LEGACY_WAVE } from '@/data/legacyWave';
import { nightAsPosted } from '@/lib/dailyFight';
import {
  addRow, atATable, clearTable, editRow, HOLD_MS, noteSent, noteTable, owes, readBook, rowsFor,
} from '@/lib/fightBook';
import { isWhatWasAsked } from '@/lib/houseDeal';
import { HOUSE_ENGINES } from '@/lib/houseEngine';
import { REWARD_RETRY_MS } from '@/lib/rewardTicket';

// How long the board waits for its deal, the line ahead of it included.
export const DEAL_WAIT_MS = 8000;
// A brawl's deal is locked to its match, and one the board dealt itself would
// not count, so that one is waited for longer.
export const BRAWL_WAIT_MS = 60_000;
// No call holds the line for longer than this.
export const CALL_MS = 15_000;
// sync_battle_result counts one result in 20 seconds and says nothing about
// one it drops.
export const REPORT_GAP_MS = 21_000;
// The wait doubles with every send that fails, up to this.
const RETRY_MAX_MS = 60 * 60_000;
// Answers that settle nothing: the floor, a server that could not look, and
// two wins too close together.
const AGAIN = ['early', 'slow', 'repeat'];

let live = null; // the fight on the table
let line = Promise.resolve();
let timer = null;
// The account whose newest ticket is, as far as this page knows, one with no
// locked deal. A report writes nothing while it is a locked one.
let plain = null;
// Tickets this page has already played a fight on.
const played = new Set();
// What the board wants told once its fight has been answered for, by row.
const onAnswer = new Map();

const inLine = (job) => {
  line = line.then(job).catch(() => null);
  return line;
};

// What a call answered, or null when it failed or took too long.
const answered = (job, ms = CALL_MS) => {
  let over;
  const end = new Promise((resolve) => { over = setTimeout(resolve, ms, null); });
  return Promise.race([job.catch(() => null), end]).finally(() => clearTimeout(over));
};

async function sessionHere() {
  const { data } = await supabase.auth.getSession();
  return data?.session ?? null;
}

// A ticket is one account's, and the server has no such ticket for anyone
// else. So nothing goes out under another account's session (sessionIsFor).
const askHouse = (body, uid, ms = CALL_MS) => answered((async () => {
  if (!sessionIsFor(await sessionHere(), uid)) return null;
  const { data, error } = await supabase.functions.invoke('verify-house-reward', { body, timeout: ms });
  return error ? null : data;
})(), ms);

// What the account has on its books, or null when nobody could say.
const booksOf = async (uid) => {
  const row = await answered(fetchPlayerProfile(uid));
  return Number.isInteger(row?.total_battles) ? {
    battles: row.total_battles, wins: row.total_wins, damage: row.total_damage_dealt, healing: row.total_healing_done,
  } : null;
};

// The books with this fight on them as well. A figure nobody knows stays so,
// and the server takes no more than 10,000 of either from one fight.
const add = (sum, more) => (Number.isInteger(sum) && Number.isInteger(more) ? sum + Math.min(10_000, Math.max(0, more)) : null);
const withFight = (books, { won, damage, healing }) => ({
  battles: books.battles + 1,
  wins: add(books.wins, typeof won === 'boolean' ? Number(won) : null),
  damage: add(books.damage, damage),
  healing: add(books.healing, healing),
});

// Whether this fight is among what the books have gained since `before`. A
// single one is another device's unless every figure on it is this one's. Of
// two or more nobody can say, and it is taken for landed: a fight left off the
// ranking does less harm than one that is on it twice.
const hasLanded = (row, before, books) => {
  if (books.battles !== before.battles + 1) return books.battles > before.battles;
  const would = withFight(before, row);
  return ['wins', 'damage', 'healing'].every((key) => would[key] === null || !Number.isInteger(books[key]) || would[key] === books[key]);
};

const redeemable = (row) => (row.ticketAt || 0) + REWARD_RETRY_MS;
const needsItsTicket = (row) => ['replay', 'pack'].includes(owes(row));
// What `uid` is still owed on a ticket that has to stay open for it. One opened
// for a report closes that one, unpaid.
const owedOnTickets = (uid) => rowsFor(uid).filter((row) => needsItsTicket(row) && Date.now() - row.at < HOLD_MS);
const reportsFrom = (uid) => (readBook().sentAt[uid] || 0) + REPORT_GAP_MS;

const later = (id) => editRow(id, (row) => {
  const tries = (row.tries || 0) + 1;
  return { ...row, tries, next: Date.now() + Math.min(REWARD_RETRY_MS * 2 ** (tries - 1), RETRY_MAX_MS) };
});

const tell = (id, answer) => {
  onAnswer.get(id)?.(answer);
  onAnswer.delete(id);
};

// The replay paid the base. The doubler and the night scale, if either is due,
// are a second grant that ignores any amount this client would name. Not
// waited for: no deal depends on it, since a paid ticket is not closed by the
// next.
function askForBonus(row, uid) {
  later(row.id);
  claimVerifiedFightBonus(row.ticketId, uid)
    .then((grant) => { if (grant) editRow(row.id, () => null); })
    .catch(() => {});
}

// One more fight on the account's books. A report sent earlier, whose answer
// never came, knows its own landing by a rise in them, and must not take this
// one for it. Only books read before this one went out are short of it: counted
// into books that had it on them already, it hid the other's own landing, and
// that report was sent and paid again.
const countOne = (uid, fight, wentOut = Infinity) => rowsFor(uid)
  .filter((row) => row.before && (row.beforeAt || 0) < wentOut)
  .forEach(({ id }) => editRow(id, (row) => ({ ...row, before: withFight(row.before, fight) })));

// Every tab sends the same list. The first to hear settles the row and counts
// the fight, and the others only tell their own board.
const stillOwed = (uid, row) => rowsFor(uid).find((kept) => kept.id === row.id && owes(kept) === owes(row));

// The function has answered for a fight it dealt.
function settle(sent, answer, uid) {
  const row = stillOwed(uid, sent);
  if (!row) {
    tell(sent.id, answer);
    return;
  }
  // The server has no such ticket for the account that asked. For a result
  // that does not say whose it is, that settles only that it is not theirs.
  if (answer.reason === 'missing' && !row.owner) {
    editRow(row.id, (kept) => ({ ...kept, notFor: [...(kept.notFor || []), uid] }));
    return;
  }
  if (row.ladder) {
    editRow(row.id, () => null);
    tell(row.id, answer);
    return;
  }
  // A loss has no reason and still paid the consolation. A receipt with no
  // coins on it is of a ticket another one closed, and `mismatch` is the
  // receipt of some other fight: this one was not paid by either.
  const paid = (!answer.reason || answer.reason === 'capped') && !answer.mismatch
    && !(answer.replay && answer.coins === null);
  if (paid) {
    editRow(row.id, (kept) => ({ id: kept.id, owner: uid, at: kept.at, ticketId: kept.ticketId, paid: true }));
    // A receipt handed out again is of a fight that landed on an earlier send
    // nobody heard back from. One with no coins is a brawl's, which is not on the
    // books at all (a row an older bundle left does not say that it is one).
    if (Number.isInteger(answer.coins)) countOne(uid, row, answer.replay ? row.sentAt || 0 : Infinity);
    askForBonus(row, uid);
    tell(row.id, answer);
    return;
  }
  // No replay will pay it now, so it is reported like a fight the board dealt.
  // One from before rows kept the result has nothing to report.
  editRow(row.id, (kept) => (typeof kept.won === 'boolean'
    ? { ...kept, actions: undefined, ticketId: undefined, sentAt: undefined, tries: 0, next: 0 }
    : null));
}

// Send what is owed on tickets, oldest first.
async function redeem(uid, force) {
  let deaf = false;
  for (const row of rowsFor(uid)) {
    const due = owes(row);
    const waiting = !force && Date.now() < (row.next || 0);
    if (due === 'bonus' && !waiting) askForBonus(row, uid);
    if (!needsItsTicket(row) || waiting || Date.now() < redeemable(row)) continue;
    if (due === 'pack') {
      const answer = await answered(syncPackWin(row.ticketId, () => {}, uid));
      if (!answer || AGAIN.includes(answer.reason)) later(row.id);
      else editRow(row.id, (kept) => ({ ...kept, ticketId: undefined, tries: 0, next: 0 }));
    } else if (!deaf) {
      if (!row.sentAt) editRow(row.id, (kept) => ({ ...kept, sentAt: Date.now() }));
      const answer = await askHouse({ op: 'verify', ticket_id: row.ticketId, actions: row.actions }, uid);
      deaf = !answer;
      if (!answer || AGAIN.includes(answer.reason)) later(row.id);
      else settle(row, answer, uid);
    }
  }
}

// Make the account's newest ticket one with no locked deal. The server hands
// back a ticket from the last 15 seconds, a locked one included, so that is
// closed first. The fight on the table, if the board dealt it, takes this one:
// a win on it counts toward packs.
async function openPlain(uid) {
  for (let i = 0; i < 2; i += 1) {
    const ticket = await answered(issueRewardTicket('house', uid));
    if (!ticket) return;
    if (!ticket.deal?.opponent_ids) {
      plain = uid;
      if (boardDealt(uid)) Object.assign(live, { ticketId: ticket.ticket_id, ticketAt: Date.now() });
      return;
    }
    await answered(closeRewardTicket(ticket.ticket_id, uid));
  }
}
const boardDealt = (uid) => Boolean(live) && live.owner === uid && !live.dealing && !live.locked && live.kind === 'house';

// Send one report, and know it for delivered only when it is on the account's
// books: sync_battle_result answers the same when it wrote nothing.
async function report(uid, force) {
  const row = rowsFor(uid).find((kept) => owes(kept) === 'report' && (force || Date.now() >= (kept.next || 0)));
  if (!row || Date.now() < reportsFrom(uid)) return;
  const books = await booksOf(uid);
  // An earlier send landed and its answer was lost.
  const earlier = Boolean(books && row.before) && hasLanded(row, row.before, books);
  let landed = earlier;
  if (books && !landed) {
    if (plain !== uid || row.tries) await openPlain(uid);
    editRow(row.id, (kept) => ({ ...kept, before: books, beforeAt: Date.now() }));
    noteSent(uid);
    await answered(syncBattleResult(row.won, row.damage, row.healing, row.coins, uid));
    const after = await booksOf(uid);
    landed = Boolean(after) && hasLanded(row, books, after);
  }
  if (landed) {
    const mine = stillOwed(uid, row);
    editRow(row.id, () => null);
    if (mine) countOne(uid, row, earlier ? row.beforeAt || 0 : Infinity);
    tell(row.id, null);
  } else {
    later(row.id);
  }
}

async function work(force) {
  const uid = (await answered(sessionHere()))?.user?.id;
  clearTimeout(timer);
  // The next sign-in, return to the tab or reconnection starts it again.
  if (!uid) return;
  await redeem(uid, force);
  // The fight on the table keeps its lock, in this tab or in another, and a
  // result still owed on a ticket keeps that ticket. Reports wait for both.
  const open = () => !(live?.locked && live.owner === uid) && !atATable(uid) && owedOnTickets(uid).length === 0;
  if (open()) {
    if (boardDealt(uid) && !live.ticketId) await openPlain(uid);
    await report(uid, force);
  }
  const next = rowsFor(uid)
    .filter((row) => owes(row) !== 'report' || open())
    .map((row) => Math.max(row.next || 0, needsItsTicket(row) ? redeemable(row) : 0, owes(row) === 'report' ? reportsFrom(uid) : 0));
  if (next.length > 0) timer = setTimeout(deliver, Math.max(1000, Math.min(...next) - Date.now()));
}

/**
 * Send what is due for the account signed in here, and only that: another
 * account's rows stay for its own next sign-in. `force` does not wait out the
 * back-off, for a sign-in, a return and a reconnection (useHouseRewards). The
 * server's own clocks are waited out either way.
 */
export function deliver({ force = false } = {}) {
  return inLine(() => work(force));
}

async function dealFor(fight, ask) {
  const uid = fight.owner;
  const gone = () => live !== fight || !fight.dealing;
  const issue = () => askHouse(
    // `waves` tells the server which card waves this page can draw, and
    // `engines` which versions of the table it can play (houseEngine.js).
    { op: 'issue', waves: [LEGACY_WAVE], engines: HOUSE_ENGINES, ...ask },
    uid,
    ask.kind === 'ladder' ? BRAWL_WAIT_MS : CALL_MS,
  );
  if (gone()) return null;
  await redeem(uid, true);
  const owed = owedOnTickets(uid);
  if (owed.length > 0) {
    // Any new ticket would close the one still owed, or be it: the server
    // hands back what it opened in the last 15 seconds. The board deals this
    // fight itself, and it is reported once the other has been paid. A brawl
    // has to have its lock, so it waits for the server's floor instead.
    if (ask.kind !== 'ladder') return null;
    const floor = Math.max(...owed.map(redeemable)) - Date.now();
    if (floor > 0) {
      await new Promise((resolve) => { setTimeout(resolve, floor); });
      if (!gone()) await redeem(uid, true);
    }
  }
  if (gone()) return null;
  plain = null;
  const mine = (got) => !got?.deal?.opponent_ids || (isWhatWasAsked(got.deal, ask) && !played.has(got.ticket_id));
  let got = await issue();
  // The server may have locked the match to a deal this page never heard of, and
  // then refuses a win on any other.
  if (!got && ask.kind === 'ladder' && !gone()) got = await issue();
  if (!mine(got)) {
    await answered(closeRewardTicket(got.ticket_id, uid));
    got = gone() ? null : await issue();
  }
  // A ticket for a board that has gone stays open: the next one that asks for
  // the same fight gets it, and any other closes it.
  if (gone() || !mine(got)) return null;
  // A server older than this page can deal tonight's fight on a table where the
  // night plays another way than the poster just said. The board deals its own.
  if (!nightAsPosted(got?.deal)) {
    await answered(closeRewardTicket(got.ticket_id, uid));
    return null;
  }
  if (got?.ticket_id && got.deal?.opponent_ids) {
    Object.assign(fight, { ticketId: got.ticket_id, ticketAt: Date.now(), locked: true });
    noteTable(uid, fight.id);
  }
  return got;
}

/**
 * A fight begins, for `owner`, the account whose deck is being played.
 * Resolves with `{ fight, deal }`: what the board hands back to finishFight,
 * and what the server answered to `ask`. That is a deal, a refusal
 * (`{ ok: false, reason }`), or null when there is none in time and the board
 * deals its own.
 */
export async function openFight({ owner, ask }) {
  const fight = {
    id: `fight-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    owner, kind: ask.kind, ticketId: null, ticketAt: 0, locked: false, dealing: true, over: false,
  };
  live = fight;
  const deal = owner
    ? await answered(inLine(() => dealFor(fight, ask)), ask.kind === 'ladder' ? BRAWL_WAIT_MS : DEAL_WAIT_MS)
    : null;
  fight.dealing = false;
  if (!fight.locked && live === fight) deliver();
  return { fight, deal };
}

/** The deal cannot be drawn on this page. The fight goes on as the board's own. */
export function refuseDeal(fight) {
  Object.assign(fight, { ticketId: null, locked: false });
  clearTable(fight.id);
  deliver();
}

/** The board has gone without a result: left at the mulligan, or not this account's to book any more. */
export function forgetFight(fight) {
  if (!fight || live !== fight) return;
  live = null;
  fight.dealing = false;
  clearTable(fight.id);
  deliver();
}

/**
 * A fight ends, once. The row is on the device before this returns. `owner` is
 * whose save booked it, for a fight dealt from a save nobody owned yet.
 * `onAnswered` is told when the account holds it: with the replay's receipt,
 * or null for a fight that was reported.
 */
export function finishFight(fight, { owner = null, won, damage = 0, healing = 0, coins = 0, actions = [], onAnswered } = {}) {
  if (!fight || fight.over) return;
  fight.over = true;
  if (live === fight) live = null;
  clearTable(fight.id);
  const uid = fight.owner ?? owner;
  if (!uid) return;
  if (fight.ticketId) played.add(fight.ticketId);
  if (onAnswered) onAnswer.set(fight.id, onAnswered);
  addRow({
    id: fight.id, owner: uid, at: Date.now(), won: Boolean(won), damage, healing, coins,
    // A loss on the board's own deal has nothing to ask of its ticket.
    ...(fight.locked || won ? { ticketId: fight.ticketId ?? undefined, ticketAt: fight.ticketAt } : {}),
    ...(fight.locked ? { actions } : {}),
    ...(fight.kind === 'ladder' ? { ladder: true } : {}),
  });
  deliver();
}
