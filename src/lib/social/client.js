// The ladder's calls. Every write is an RPC whose row is auth.uid() and whose
// rating math runs on the server. A missing function (the migration has not
// landed) is 'unavailable', and the game keeps working without it.

import { supabase } from '../supabase.js';
import { playerFacingError } from '../network.js';
import { PUBLIC_ORIGIN } from './ladder.js';
import { LADDER_RETRY_MS } from '../rewardTicket.js';
import { toGhostId } from './ghostDeck.js';
import { challengePlan } from './friends.js';

const MISSING = new Set(['PGRST202', 'PGRST205', '42883', '42P01']);

export const isMissingRpc = (error, status) =>
  status === 404 || MISSING.has(String(error?.code || ''));

// The calls that only look. Lost on the way, any other may have landed.
const READS = new Set(['my_social', 'my_room', 'match_aside', 'lineup', 'find_players', 'suggest_friends']);

async function call(name, args) {
  const { data, error, status } = await supabase.rpc(name, args);
  if (error) {
    if (isMissingRpc(error, status)) return { ok: false, reason: 'unavailable' };
    const message = playerFacingError(error, 'The bar could not do that.', { writes: !READS.has(name) });
    return { ok: false, reason: 'server', message };
  }
  if (!data || typeof data !== 'object') return { ok: false, reason: 'unavailable' };
  return data;
}

/** The signed-in player's ladder row, ghost and open ticket. */
export const loadSocial = () => call('my_social');

/** Publish the deck the player is fighting with. */
export const publishGhost = (deck, label) => call('publish_ghost', {
  p_deck: (deck || []).map(toGhostId),
  p_label: label,
});

/**
 * Take the player's own deck off the bar. The dare link dies with it; a fight
 * already begun still settles. `removed: false` is a deck that was not there,
 * which is the same outcome and not a failure.
 */
export const unpublishGhost = () => call('unpublish_ghost');

/** Draw a stranger's saved deck. May come back as the ticket already open. */
export const drawGhost = () => call('draw_ghost');

/** Open a friend challenge by its code. */
export const openChallenge = (code) => call('open_challenge', { p_code: code });

/** This week's board. An array, unlike the jsonb calls. */
export async function loadWeekly() {
  const { data, error, status } = await supabase.rpc('weekly_board');
  if (error) {
    if (isMissingRpc(error, status)) return { unavailable: true, rows: [] };
    return { error: playerFacingError(error, 'Could not load the week.'), rows: [] };
  }
  return { rows: Array.isArray(data) ? data : [] };
}

/** A rival's public card, by challenge code. No deck. */
export async function loadCard(code) {
  const { data, error, status } = await supabase.rpc('public_card', { p_code: code });
  if (error) {
    if (isMissingRpc(error, status)) return { unavailable: true };
    return { error: playerFacingError(error, 'Could not load that card.') };
  }
  const row = Array.isArray(data) ? data[0] : null;
  return row ? { card: row } : { card: null };
}

const inflight = new Map();

/**
 * Attest one result. The server ignores a second win on a ticket it has
 * already booked, and refuses a win that arrives before a fight could have
 * happened. That refusal is retried once, after the floor.
 */
export function reportLadderResult(matchId, won, wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), taunt = null) {
  const key = String(matchId);
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    let receipt = await call('report_ladder_result', { p_match_id: matchId, p_won: won });
    if (receipt.reason === 'early') {
      await wait(LADDER_RETRY_MS);
      receipt = await call('report_ladder_result', { p_match_id: matchId, p_won: won });
    }
    const tauntId = Number(taunt);
    if (receipt.ok && Number.isInteger(tauntId) && tauntId >= 1 && tauntId <= 8) {
      await call('set_match_taunt', { p_match_id: matchId, p_taunt: tauntId });
    }
    if (receipt && typeof receipt === 'object') receipt.match_id = matchId;
    return receipt;
  })().finally(() => { inflight.delete(key); });
  inflight.set(key, job);
  return job;
}

/**
 * The replay already paid this ladder fight. Attach the taunt, if the
 * player left one, and hand the receipt back with the match id on it.
 * Does not call report_ladder_result.
 */
export async function finishVerifiedLadder(matchId, receipt, taunt = null) {
  if (!receipt || typeof receipt !== 'object') return null;
  const tauntId = Number(taunt);
  if (receipt.ok && Number.isInteger(tauntId) && tauntId >= 1 && tauntId <= 8) {
    await call('set_match_taunt', { p_match_id: matchId, p_taunt: tauntId });
  }
  return { ...receipt, match_id: matchId };
}

/** Walk away from the open ticket. The server books it as a loss. */
export const forfeitOpen = () => call('forfeit_open_match');

export const loadRoom = () => call('my_room');
export const followPlayer = (code) => call('follow_player', { p_code: code });
export const unfollowPlayer = (code) => call('unfollow_player', { p_code: code });
export const createGang = (name, tag) => call('create_gang', { p_name: name, p_tag: tag });
export const joinGang = (tag) => call('join_gang', { p_tag: tag });
export const leaveGang = () => call('leave_gang');
export const enterCup = () => call('enter_cup');
export const drawCup = () => call('draw_cup');
export const setGreeting = (taunt) => call('set_greeting', { p_taunt: taunt });
export const matchAside = (matchId) => call('match_aside', { p_match_id: matchId });
export const setRival = (code) => call('set_rival', { p_code: code });
export const clearRival = () => call('set_rival', { p_code: '' });
export const submitReport = (code, reason) => call('submit_report', { p_code: code, p_reason: reason });
export const redeemReferral = (code) => call('redeem_referral', { p_code: code });
export const loadLineup = (code) => call('lineup', { p_code: code });

const rowsOf = async (name, args, emptyMessage) => {
  const { data, error, status } = await supabase.rpc(name, args);
  if (error) {
    if (isMissingRpc(error, status)) return { unavailable: true, rows: [] };
    return { error: playerFacingError(error, emptyMessage), rows: [] };
  }
  return { rows: Array.isArray(data) ? data : [] };
};

export const loadFriends = () => rowsOf('list_friends', undefined, 'Could not load your pals.');
// The players this one has blocked, for the Blocked list. A server that has
// not got list_blocked_players yet answers { unavailable: true, rows: [] }.
export const loadBlockedPlayers = () => rowsOf('list_blocked_players', undefined, 'Could not load your blocked list.');
export const loadFriendRequests = () => rowsOf('list_friend_requests', undefined, 'Could not load requests.');
export const loadFriendGhosts = () => rowsOf('friend_ghosts', undefined, 'Could not load their decks.');
export const loadFriendsBoard = () => rowsOf('friends_board', undefined, 'Could not load the friends\' week.');

export const requestFriend = (userId) => call('request_friend', { p_user: userId });
export const respondFriend = (requestId, accept) => call('respond_friend', { p_request: requestId, p_accept: accept });
export const removeFriend = (userId) => call('remove_friend', { p_user: userId });
export const blockPlayer = (userId) => call('block_player', { p_user: userId });
export const unblockPlayer = (userId) => call('unblock_player', { p_user: userId });
export const reportPlayer = (userId, reason) => call('report_player', { p_user: userId, p_reason: reason });
export const createFriendInvite = () => call('create_friend_invite');
/**
 * Redeem an invite for the account it belongs to. The server befriends
 * whoever the request is signed as, and the session is looked up as it goes
 * out, by when someone else may have signed in here: then nothing is sent.
 */
export async function redeemFriendInvite(code, forUserId) {
  const { data } = await supabase.auth.getSession();
  if (data?.session?.user?.id !== forUserId) return { ok: false, reason: 'unsent' };
  return call('redeem_friend_invite', { p_code: code });
}
export const setAppearOffline = (off) => call('set_appear_offline', { p_off: off });

export async function findPlayers(query) {
  const result = await call('find_players', { p_query: query });
  if (result.ok === false) return { ...result, rows: [] };
  const rows = Array.isArray(result.rows) ? result.rows : [];
  return { ok: true, rows };
}

export async function loadSuggestions() {
  const result = await call('suggest_friends');
  if (result.ok === false) return { ...result, rows: [] };
  const rows = Array.isArray(result.rows) ? result.rows : [];
  return { ok: true, rows };
}

/**
 * The plug Live PvP should keep. Ghost deals a ladder ticket now. Live
 * records public.friend_challenges and does not deal a deck. See
 * docs/SOCIAL_SETUP.md.
 */
export async function challengeFriend(friendId, mode) {
  const plan = challengePlan(mode);
  if (!plan) return { ok: false, reason: 'missing' };
  const result = await call('challenge_friend', { p_friend: friendId, p_mode: plan.mode });
  if (!plan.playsNow) return result;
  return { ...result, ticket: ticketFrom(result) };
}

export async function loadFollows() {
  const { data, error, status } = await supabase.rpc('list_follows');
  if (error) {
    if (isMissingRpc(error, status)) return { unavailable: true, rows: [] };
    return { error: playerFacingError(error, 'Could not load who you follow.'), rows: [] };
  }
  return { rows: Array.isArray(data) ? data : [] };
}

export async function loadGangs() {
  const { data, error, status } = await supabase.rpc('gang_board');
  if (error) {
    if (isMissingRpc(error, status)) return { unavailable: true, rows: [] };
    return { error: playerFacingError(error, 'Could not load the gangs.'), rows: [] };
  }
  return { rows: Array.isArray(data) ? data : [] };
}

export async function loadCup() {
  const { data, error, status } = await supabase.rpc('cup_table');
  if (error) {
    if (isMissingRpc(error, status)) return { unavailable: true, rows: [] };
    return { error: playerFacingError(error, 'Could not load the cup.'), rows: [] };
  }
  return { rows: Array.isArray(data) ? data : [] };
}

/** Absolute slip, always the public site. */
export const slipUrl = (matchId) => {
  const id = String(matchId ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return '';
  return `${PUBLIC_ORIGIN}/slip/${id}`;
};

/** The shape the board deals from a ticket payload. */
export function ticketFrom(data) {
  if (!data || data.ok === false || !data.match_id || !Array.isArray(data.deck)) return null;
  return {
    matchId: data.match_id,
    rivalName: data.rival_name,
    label: data.label,
    deck: data.deck.map((id) => Number(id)),
    rivalRating: data.rival_rating,
    yourRating: data.your_rating,
    kind: data.kind,
    resume: data.reason === 'open',
  };
}

// What a reason code means, in the house's voice. Plain, and no claim about
// a cause the server did not name. `server` uses the message it sent. These
// are the lines for a caller that does not say where it asked, so each says
// only what every place the code can come from bears out: the server answers
// one code in several unrelated places (`capped` alone is a follow limit, a
// full gang, the cup, two ladder windows and an invite's uses). A caller that
// knows where it asked says so (SOCIAL_CONTEXT_REASONS below).
export const SOCIAL_REASONS = Object.freeze({
  empty: 'Nobody has left a deck out.',
  self: 'That one is your deck.',
  capped: 'That is as many as the bar allows.',
  slow: 'The bar needs a minute.',
  early: 'The bar is still counting that one.',
  closed: 'That brawl is already on the books.',
  missing: 'That challenge is not on the bar.',
  open: 'Finish the brawl you already started.',
  in: 'You are already in a gang. Leave it first.',
  taken: 'That tag is already on the door.',
  deck: 'Leave a deck on the bar first.',
  play: 'Fight once before you cash that.',
  no: 'Not available.',
  friends: 'You already sit together.',
  discord: 'Link Discord before the bar can match servers.',
  last: 'That login is how you get in. Add another before you drop it.',
  link: 'The bar could not open that login.',
  used: 'You already cashed one.',
  unavailable: 'The ladder is not open on this server yet.',
  unreachable: 'Couldn’t reach the server. Nothing was changed.',
});

// The numbers the server's caps stand at, which the lines below are written
// from. Each is the figure in the SQL named beside it, and
// src/lib/social/refusalCopy.test.js fails when a migration moves one, so the
// copy is retuned with the cap rather than left promising the old number.
export const SOCIAL_LIMITS = Object.freeze({
  follows: 40, // follow_player: refuses once the player holds 40 follows, pals included
  gangMembers: 12, // join_gang: refuses a gang that already holds 12
  cupDances: 3, // draw_cup: 3 finished cup fights in the ISO week
  queueFights: 3, // ladder_issue('queue'): 3 finished fights in the ISO week, a pair
  dailyDares: 8, // ladder_issue('challenge'): 8 dares in a rolling day, a pair
  inviteUses: 40, // redeem_friend_invite: an invite stops at 40 uses
  inviteTries: 10, // social_rate_limit('social_invite_take'): 10 tries in 24 hours
});

const LIMITS = SOCIAL_LIMITS;

// What a code means where the caller says where it asked: context, then
// reason, then the line. Only a code that means something else (or something
// narrower) in that place has an entry; any other code in that place is still
// SOCIAL_REASONS' line. Every figure is a SOCIAL_LIMITS one.
//   follow            follow_player; its line says "or more" because
//                     respond_friend and social_befriend follow without
//                     looking at the cap, so a player can hold more than the
//                     cap and still be refused at it
//   gang              join_gang
//   cup               draw_cup
//   forfeit           forfeit_open_match
//   ladder-queue      draw_ghost (through ladder_issue 'queue')
//   ladder-challenge  open_challenge and challenge_friend (ladder_issue 'challenge')
//   referral          redeem_referral
//   invite            redeem_friend_invite; every line fits a toast's two
//                     lines over a dialog, 48 characters (inviteNotice.js)
export const SOCIAL_CONTEXT_REASONS = Object.freeze({
  follow: Object.freeze({
    capped: `You follow ${LIMITS.follows} players or more, the most the bar allows. Drop some first.`,
  }),
  gang: Object.freeze({
    capped: `That gang is full. It holds ${LIMITS.gangMembers}.`,
    missing: 'No gang wears that tag.',
  }),
  cup: Object.freeze({
    capped: `That is all ${LIMITS.cupDances} dances for this week.`,
    missing: 'You are not in this week’s cup.',
    empty: 'Nobody in the cup is left for you to dance with.',
  }),
  forfeit: Object.freeze({
    missing: 'Nothing is open to walk away from.',
  }),
  'ladder-queue': Object.freeze({
    capped: `You two have fought ${LIMITS.queueFights} times this week. That is as many as the bar allows.`,
  }),
  'ladder-challenge': Object.freeze({
    capped: `You two have had ${LIMITS.dailyDares} dares in a day, which is all the bar allows. Try again later.`,
  }),
  referral: Object.freeze({
    self: 'That is your own code.',
    missing: 'The bar has no referral by that code.',
  }),
  invite: Object.freeze({
    capped: `Used ${LIMITS.inviteUses} times. Ask them for a new one.`,
    used: 'You already took that invite.',
    self: 'That is your own invite.',
    missing: 'The bar has no invite by that code.',
    no: 'That invite is not open to you.',
    slow: `Only ${LIMITS.inviteTries} tries a day. Open the link again later.`,
  }),
});

// A table's own entry only: a bare lookup answers a reason of "constructor"
// or "toString" with the function every object inherits.
const own = (table, key) => (
  table && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined
);

/**
 * The words for a refusal. `context` names where the player asked (the keys of
 * SOCIAL_CONTEXT_REASONS); with none, or for a code nothing there says
 * anything narrower about, the line is the one that is true of every place the
 * code can come from. A server's own message wins, and a reason nobody knows
 * is the unreachable line, as it was.
 */
export const reasonText = (result, context) => {
  if (!result) return SOCIAL_REASONS.unreachable;
  if (result.message) return result.message;
  return own(own(SOCIAL_CONTEXT_REASONS, context), result.reason)
    || own(SOCIAL_REASONS, result.reason)
    || SOCIAL_REASONS.unreachable;
};
