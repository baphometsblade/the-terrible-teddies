// Rules for pals: who gets suggested, who can see presence, how a request
// moves, and how a challenge is routed. Pure. The SQL in
// supabase/migrations/20261110140000_social_links.sql is the authority at
// runtime; these copies are what the screen and the unit tests share.
//
// Live PvP exists (Pub Brawl: the queue and invites, migration
// 20261110130000_pvp_matches), but nothing fulfils public.friend_challenges.
// challengePlan('live') does not deal a fight. It names the row
// challenge_friend inserts: public.friend_challenges, seam 'friend_challenges',
// and the friend is pinged (push_on_friend_challenge) when they have pings on.
// No room opens from the row: LIVE_DARE_NOTICE says that a dare is only a
// message and sends the player to Pub Brawl, where a live fight does happen.
// It must not say live play is closed, because Pub Brawl is on the menu. When
// something fulfils those rows, or the live branch of challenge_friend is
// replaced, the notice goes with it. Ghost mode deals a ladder ticket now.

import { PUBLIC_ORIGIN } from './ladder.js';

export const DISCORD_PROVIDER = 'discord';
export const X_PROVIDER = 'twitter';
export const DISCORD_SCOPES = 'identify guilds';
// Display only. No follows scope, and the client never calls the X API.
export const X_SCOPES = 'users.read tweet.read';
export const LIVE_SEAM = 'friend_challenges';
// The feature_flags row 20261212150200_handles_for_pals.sql seeds (enabled)
// in the same migration that changes find_players. It is how the client knows
// the server it is talking to keeps a handle from a stranger: see
// handleVisibility.
export const HANDLES_FLAG = 'handles_for_pals';
// What the pals list says after a live dare is recorded. It promised a booked
// room ("The room opens when the other bartender gets here") that nothing
// could open, so it now says only what happened: the dare is a message, nothing
// starts by itself, a live fight is Pub Brawl's, and the friend hears of the
// dare only if their pings are on. An earlier rewrite said "Live rooms are not
// open yet", which read as live play being closed while Pub Brawl is a live
// room on the menu.
export const LIVE_DARE_NOTICE = 'Dare sent. A dare is only a message, so nothing starts by itself. Pub Brawl is where a live one happens. If their pings are on, they will hear about it.';
export const GHOST_SEAM = 'ladder_matches';

export const FRIEND_INVITE_KEY = 'terrible-teddies-friend-invite';
export const PENDING_LINK_KEY = 'terrible-teddies-pending-link';
export const PRESENCE_EVENT = 'teddies-presence';

export const PRESENCE_LABELS = Object.freeze({
  online: 'Around',
  match: 'In a fight',
  bar: 'At the bar',
  away: 'Out',
});

const INVITE = /^[0-9a-f]{12}$/;
const GUILD = /^[0-9]{17,20}$/;

let hidden = false;

/** The appear-offline choice, so presence can stop publishing without a round trip. */
export const setPresenceHidden = (value) => {
  hidden = Boolean(value);
};

export const presenceHidden = () => hidden;

/** A Discord snowflake, capped, de-duplicated. Anything else is dropped. */
export const cleanGuildIds = (ids) => {
  const out = [];
  const seen = new Set();
  const list = Array.isArray(ids) ? ids : [];
  for (let i = 0; i < list.length; i += 1) {
    const id = String(list[i] ?? '').trim();
    if (!GUILD.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 100) break;
  }
  return out;
};

/** Guild ids from a Discord `/users/@me/guilds` payload. Names are discarded. */
export const guildIdsFromPayload = (body) => {
  if (!Array.isArray(body)) return [];
  return cleanGuildIds(body.map((row) => (row && typeof row === 'object' ? row.id : '')));
};

export const cleanInvite = (value) => {
  const code = String(value ?? '').trim().toLowerCase();
  return INVITE.test(code) ? code : '';
};

export const friendInvitePath = (code) => {
  const clean = cleanInvite(code);
  return clean ? `/?friend=${clean}` : '';
};

export const friendInviteUrl = (code) => {
  const path = friendInvitePath(code);
  return path ? `${PUBLIC_ORIGIN}${path}` : '';
};

/** Share intent. A link, not an API call. */
export const xIntentUrl = (inviteUrl) => {
  const url = String(inviteUrl ?? '');
  if (!url) return '';
  const text = `Slide into their DMs. Well, their deck. ${url}`;
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
};

export const friendCodeFromHref = (href) => {
  try {
    const url = new URL(String(href || '/'), PUBLIC_ORIGIN);
    return cleanInvite(url.searchParams.get('friend'));
  } catch {
    return '';
  }
};

const storageOp = (storage, fn) => {
  if (!storage) return '';
  try {
    return fn(storage) || '';
  } catch {
    return '';
  }
};

// An invite belongs to the first account that signs in after arriving with
// it. It is kept as the bare code while it is nobody's, and as `code:account`
// from then on, so that a reload before the server has answered asks again for
// that account and for no other.
const keepFriendInvite = ({ code, uid }, storage) => {
  storageOp(storage, (store) => { store.setItem(FRIEND_INVITE_KEY, uid ? `${code}:${uid}` : code); });
};

/** The invite this tab holds, `{ code, uid }`, or null. `uid` is '' until it is claimed. */
export const readFriendInvite = (storage) => {
  const [kept, uid = ''] = storageOp(storage, (store) => store.getItem(FRIEND_INVITE_KEY)).split(':');
  const code = cleanInvite(kept);
  return code ? { code, uid } : null;
};

/** The invite in this address, which is a new arrival and nobody's yet, or else the one the tab holds. */
export const captureFriendInvite = (href, storage) => {
  const code = friendCodeFromHref(href);
  if (!code) return readFriendInvite(storage);
  const invite = { code, uid: '' };
  keepFriendInvite(invite, storage);
  return invite;
};

/** The invite as `uid`'s own, or null when it is another account's. */
export const claimFriendInvite = (invite, uid, storage) => {
  if (!invite || !uid || (invite.uid && invite.uid !== uid)) return null;
  const mine = { code: invite.code, uid };
  keepFriendInvite(mine, storage);
  return mine;
};

export const clearFriendInvite = (storage) => {
  storageOp(storage, (store) => { store.removeItem(FRIEND_INVITE_KEY); });
};

// Answers that say nothing about the invite itself: the request did not get
// through or the server failed ('server'), the session had changed before it
// was sent ('unsent'), or this account has asked too often today ('slow').
const NO_ANSWER = new Set(['server', 'unsent', 'slow']);

/** Whether an invite is still owed a try after this answer from redeem_friend_invite. */
export const inviteUnanswered = (answer) => !answer || (!answer.ok && NO_ANSWER.has(answer.reason));

/**
 * Which link buttons to show. Missing or failed settings hide both.
 * X is GoTrue's `twitter` provider, sometimes exposed as `x`.
 */
export const enabledPlatforms = (settings) => {
  const external = settings && typeof settings === 'object' ? settings.external : null;
  const row = external && typeof external === 'object' ? external : {};
  return {
    discord: row.discord === true,
    x: row.twitter === true || row.x === true,
  };
};

export const presenceForScreen = (screen, atSocial) => {
  if (presenceHidden()) return null;
  if (screen === 'game') return 'match';
  if (atSocial || screen === 'menu') return 'bar';
  return 'online';
};

export const presenceLabel = (status) => PRESENCE_LABELS[status] || PRESENCE_LABELS.away;

/**
 * @param {object} args
 * @param {string} args.selfId
 * @param {string[]} args.mine guild hashes (or any opaque ids) the viewer is in
 * @param {{ id: string, name?: string, linkedDiscord?: boolean, guilds?: string[] }[]} args.people
 * @param {string[]} args.friendIds
 * @param {string[]} args.blockedIds ids blocked in either direction
 */
export const suggestFriends = ({ selfId, mine, people, friendIds, blockedIds }) => {
  const friends = new Set(friendIds || []);
  const blocked = new Set(blockedIds || []);
  const mineSet = new Set(mine || []);
  return (people || [])
    .filter((person) => person && person.id && person.id !== selfId)
    .filter((person) => person.linkedDiscord && !friends.has(person.id) && !blocked.has(person.id))
    .map((person) => {
      const seen = new Set();
      let shared = 0;
      for (const id of person.guilds || []) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (mineSet.has(id)) shared += 1;
      }
      return { ...person, shared };
    })
    .filter((person) => person.shared > 0)
    .sort((a, b) => b.shared - a.shared || String(a.name || '').localeCompare(String(b.name || '')))
    .slice(0, 20);
};

const score = (query, row) => {
  const name = String(row.username || '').toLowerCase();
  const discord = String(row.discord_name || '').toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (discord === query) return 2;
  return 4;
};

/**
 * Same order find_players uses: exact name, name prefix, a whole Discord
 * handle, then a name that only contains the words. Part of a Discord handle
 * ranks nothing, because the server finds nobody by it.
 */
export const rankSearch = (query, rows) => {
  const q = String(query || '').trim().toLowerCase();
  return [...(rows || [])].sort((a, b) => (
    score(q, a) - score(q, b) || String(a.username || '').localeCompare(String(b.username || ''))
  ));
};

/**
 * Who can read a linked handle, in words. The authority is find_players
 * (supabase/migrations/20261212150200_handles_for_pals.sql): a pal sees both
 * handles, anyone else finds a Discord handle only by typing the whole of it
 * into the search, and an X handle is a pal's alone. `offered` says which
 * logins the link flow is showing, so the line never names one it does not
 * have a button for.
 *
 * `masked` says the server already works that way: the migration seeds the
 * `handles_for_pals` flag, and the caller passes what the flag says. The
 * client deploys the moment it is merged and the migration only when the
 * owner applies it, and until then the old find_players hands both handles to
 * anyone who searches a game name. So without a `true` (the flag missing, off,
 * or never loaded) the line says only what holds on both servers, that pals
 * can see the handle, and nothing about what a stranger can or cannot find.
 * @param {{ discord?: boolean, x?: boolean, masked?: boolean }} offered
 */
export const handleVisibility = ({ discord, x, masked } = {}) => {
  if (!discord && !x) return '';
  if (masked !== true) {
    return discord && x ? 'Pals can see the handles you link.' : 'Pals can see the handle you link.';
  }
  if (discord && x) {
    return 'Pals can see the handles you link. Anyone else finds your Discord handle only by typing all of it into the search. Your X handle is for pals only.';
  }
  if (discord) {
    return 'Pals can see the handle you link. Anyone else finds it only by typing all of it into the search.';
  }
  return 'Pals can see the handle you link. Nobody else can.';
};

/**
 * Local picture of a request. The server is the authority; this is the
 * allowed moves, so a screen cannot invent one.
 * status: none | out | in | friends | blocked
 */
export const applyFriendAction = (status, action) => {
  const now = status || 'none';
  if (action === 'block') return { status: 'blocked' };
  if (action === 'unblock') return now === 'blocked' ? { status: 'none' } : { status: now, refused: true };
  if (now === 'blocked') return { status: 'blocked', refused: true };
  if (action === 'request') {
    if (now === 'in') return { status: 'friends' };
    if (now === 'friends' || now === 'out') return { status: now };
    return { status: 'out' };
  }
  if (action === 'accept') {
    if (now !== 'in') return { status: now, refused: true };
    return { status: 'friends' };
  }
  if (action === 'decline') {
    if (now !== 'in') return { status: now, refused: true };
    return { status: 'none' };
  }
  if (action === 'remove') {
    if (now !== 'friends') return { status: now, refused: true };
    return { status: 'none' };
  }
  return { status: now, refused: true };
};

/**
 * Ghost deals a fight now. Live records a row and does not.
 * @returns {{ mode: 'ghost'|'live', playsNow: boolean, seam: string } | null}
 */
export const challengePlan = (mode) => {
  const clean = String(mode || '').toLowerCase();
  if (clean === 'ghost') return { mode: 'ghost', playsNow: true, seam: GHOST_SEAM };
  if (clean === 'live') return { mode: 'live', playsNow: false, seam: LIVE_SEAM };
  return null;
};

/**
 * Friends only, and not someone who stepped out or was blocked.
 * `blocks` is pairs [a, b]. The subject always sees their own slot.
 */
export const canSeePresence = ({ viewer, subject, friendIds, blocks, offlineIds }) => {
  if (!viewer || !subject) return false;
  const blocked = (blocks || []).some((pair) => (
    Array.isArray(pair) && pair.includes(viewer) && pair.includes(subject) && viewer !== subject
  ));
  if (blocked) return false;
  if (viewer === subject) return true;
  if (!(friendIds || []).includes(subject)) return false;
  if ((offlineIds || []).includes(subject)) return false;
  return true;
};

/** Latest presence meta per key. Unknown statuses are dropped. */
export const readPresence = (state) => {
  const out = {};
  const source = state && typeof state === 'object' ? state : {};
  for (const key of Object.keys(source)) {
    const metas = source[key];
    const last = Array.isArray(metas) && metas.length ? metas[metas.length - 1] : null;
    const status = last && last.status;
    if (status === 'online' || status === 'match' || status === 'bar') out[key] = status;
  }
  return out;
};
