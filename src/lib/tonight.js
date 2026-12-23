// What the main menu has to say about right now.
//
// menuFacts works out, once, everything in the game that is waiting for this
// player: the gift, tonight's Nightly, the claims in Challenges, the Battle
// Pass, the album and the Back Room, the packs that can be opened. The menu's
// tiles badge from it and tonightList picks its three from it, so the strip
// and the badges cannot tell the player two different things. Each fact comes
// from the helper the screen behind it uses, so neither can promise what that
// screen then refuses.
//
// Pure: the state, the clock, the seasons and the catalog are handed in. No
// store import, because the store is what pays.

import { challengeProgress, challengesReady, allClearReady, ALL_CLEAR_BONUS } from '../stores/challenges';
import { getCurrentSeason } from '../utils/season';
import { listOf, passOf, readyRewards } from './battlePass';
import { albumAttention, bookOf } from './collectionBook';
import { starSetReady, starringUnlocked } from './cardStars';
import { liveNightlyStreak, localDateKey, nightlyReturn } from './dailyFight';
import { morningAfterDue, MORNING_AFTER } from './morningAfter';
import { EARNED_OPENS_PER_DAY, openAllowed } from './packEconomy';
import { visibleChallenges } from './questReroll';
import { backRoomReady, openNight } from './backRoomReady';

/** A finished tier of stars pays this (the store's claimStarSet; tonight.test.js holds the two together). */
export const STAR_SET_PAYS = Object.freeze({ coins: 300, packs: 1 });

// ---------------------------------------------------------------- what it pays

const NOTHING = Object.freeze({ coins: 0, gems: 0, xp: 0, packs: 0, legendary: 0, cards: 0, cosmetics: 0 });

const add = (sum, more) => {
  const out = { ...sum };
  for (const key of Object.keys(NOTHING)) out[key] += Math.max(0, Math.floor(Number(more?.[key]) || 0));
  return out;
};

// Challenges and the pass name a reward by type. A card or a cosmetic already
// owned is not counted: the claim pays something else for it, and the strip
// does not say what it cannot be sure of.
const REWARD_KEY = Object.freeze({
  coins: 'coins', gems: 'gems', xp: 'xp', pack: 'packs', legendaryPack: 'legendary', card: 'cards', exclusive: 'cosmetics',
});
const ofReward = (reward) => {
  const key = REWARD_KEY[reward?.type];
  return key ? { [key]: key === 'cards' || key === 'cosmetics' ? 1 : reward.amount } : null;
};

const n = (value, one, many = `${one}s`) => `${value.toLocaleString()} ${value === 1 ? one : many}`;

/** "460 coins, 20 gems and 1 pack". Empty when there is nothing certain to name. */
export const payWords = (pays) => {
  const p = { ...NOTHING, ...pays };
  const parts = [];
  if (p.coins) parts.push(n(p.coins, 'coin'));
  if (p.gems) parts.push(n(p.gems, 'gem'));
  if (p.packs) parts.push(n(p.packs, 'pack'));
  if (p.legendary) parts.push(n(p.legendary, 'Legendary Pack'));
  if (p.cards) parts.push(n(p.cards, 'card'));
  if (p.cosmetics) parts.push(n(p.cosmetics, 'cosmetic'));
  if (p.xp) parts.push(`${p.xp.toLocaleString()} XP`);
  return listOf(parts);
};

// Only for putting the bigger claim first, never shown to anyone. A pack and
// a gem are worth what the Shop charges for them (200 coins a pack, 10 gems a
// 500-coin bag); a card is a pack's worth; a cosmetic cannot be bought at all.
export const COIN_WORTH = Object.freeze({
  coins: 1, gems: 50, packs: 200, legendary: 400, cards: 200, cosmetics: 500, xp: 1,
});
export const worthOf = (pays) => Object.entries(COIN_WORTH)
  .reduce((sum, [key, rate]) => sum + rate * (pays?.[key] || 0), 0);

// ---------------------------------------------------------------- the facts

const CHALLENGE_STATS = [
  'todayWins', 'todayBattles', 'todayDamageDealt', 'todayCardsPlayed',
  'weekWins', 'weekBestStreak', 'weekNewCards', 'weekCoinsEarned', 'weekPvpWins',
];

const challengeFacts = (state) => {
  const stats = Object.fromEntries(CHALLENGE_STATS.map((key) => [key, state[key]]));
  const claimed = state.claimedChallenges ?? [];
  const board = visibleChallenges({ questRerolls: state.questRerolls, ...stats });
  let pays = NOTHING;
  for (const period of ['daily', 'weekly']) {
    for (const c of board[period]) {
      if (challengeProgress(c, stats) >= c.target && !claimed.includes(c.id)) pays = add(pays, ofReward(c.reward));
    }
    if (allClearReady(board[period], stats, claimed, ALL_CLEAR_BONUS[period])) pays = add(pays, ALL_CLEAR_BONUS[period]);
  }
  return { ready: challengesReady(board, stats, claimed), pays };
};

const passFacts = (state) => {
  const ready = readyRewards(passOf(state));
  let pays = NOTHING;
  for (const { reward } of ready) {
    if (reward.type === 'card' && (state.ownedCards ?? []).includes(reward.cardId)) continue;
    if (reward.type === 'exclusive' && (state.unlockedCosmetics ?? []).includes(reward.name)) continue;
    pays = add(pays, ofReward(reward));
  }
  return { ready: ready.length, pays };
};

const albumFacts = (state, cards) => {
  const rows = bookOf(cards, state.ownedCards);
  const sets = rows.filter((row) => row.complete && !(state.claimedSets ?? []).includes(row.id));
  // The book pays twice for a tier: once for owning it, once for a star on
  // every card in it. Both are a Claim behind the same tile.
  const starred = starringUnlocked(state.ownedCards)
    ? rows.filter((row) => row.complete
      && !(state.claimedStarSets ?? []).includes(row.id)
      && starSetReady(cards, state.ownedCards, state.cardStars, row.id))
    : [];
  const ready = sets.length + starred.length;
  let pays = NOTHING;
  for (const row of sets) pays = add(pays, row.reward);
  for (let i = 0; i < starred.length; i += 1) pays = add(pays, STAR_SET_PAYS);
  const near = ready === 0 ? albumAttention(rows, state.claimedSets) : null;
  return { ready, pays, short: near?.kind === 'one' ? { set: near.name, card: near.card, badge: near.badge } : null };
};

// How many of the packs held the day will still open. Card Packs asks
// openAllowed before each one, so this asks it for each one too: with nine
// opened and three on the shelf, one of them opens and two wait.
const opensToday = (state, held, today) => {
  if (state.instantOpen === true) return held;
  const used = state.earnedOpensDay === today ? state.earnedOpensToday || 0 : 0;
  let open = 0;
  while (open < held && openAllowed({ earnedOpensToday: used + open, earnedOpensDay: today, today })) open += 1;
  return open;
};

/**
 * Everything waiting for this player, from the store's own state.
 *
 * @param {object} state the store's state
 * @param {{ now?: Date, seasons?: object[], cards?: object[] }} [around] the
 *   clock, the seasons the server last named (visibleSeasons), and the cards
 *   the album counts (the evergreen catalog)
 */
export const menuFacts = (state = {}, { now = new Date(), seasons = [], cards = [] } = {}) => {
  const today = now.toDateString();
  const tonight = localDateKey(now);
  const booked = state.dailyKey === tonight && Boolean(state.dailyResult);
  const held = (state.cardPacks ?? 0) + (state.premiumPacks ?? 0) + (state.legendaryPacks ?? 0);
  return {
    gift: state.lastLoginDate !== today,
    // The other thing Daily Rewards pays: a round for the morning after a fight.
    nightstand: morningAfterDue(state, now),
    nightly: {
      open: !booked,
      badge: nightlyReturn(state, tonight).badge,
      streak: booked ? 0 : liveNightlyStreak(state, tonight),
    },
    challenges: challengeFacts(state),
    pass: passFacts(state),
    packs: { held, open: opensToday(state, held, today) },
    album: albumFacts(state, cards),
    backRoom: { ready: backRoomReady(state, now, seasons), night: openNight(state, now, seasons) },
  };
};

// ---------------------------------------------------------------- the badges

/**
 * What each tile's badge says, and whether it is asking for attention (the
 * brass trim). A tile that is not here has nothing to say.
 */
export const tileBadges = (facts) => {
  const ready = (count) => (count > 0 ? { badge: `${count} ready`, accent: true } : null);
  const out = {
    nightly: { badge: facts.nightly.badge, accent: facts.nightly.open },
    challenges: ready(facts.challenges.ready),
    battlepass: ready(facts.pass.ready),
    // One card short is a chase, not a claim: a badge without the trim.
    collection: ready(facts.album.ready) ?? (facts.album.short ? { badge: facts.album.short.badge, accent: false } : null),
    backroom: ready(facts.backRoom.ready.length) ?? (facts.backRoom.night ? { badge: 'On tonight', accent: false } : null),
    packs: null,
  };
  if (facts.packs.open > 0) out.packs = { badge: `${facts.packs.open} to open`, accent: true };
  // Held, with the day's opens used up: Card Packs will not open one until
  // tomorrow, so the tile does not ask to be tapped for it, and says how many
  // of them tomorrow will open.
  else if (facts.packs.held > 0) out.packs = { badge: `${Math.min(facts.packs.held, EARNED_OPENS_PER_DAY)} tomorrow`, accent: false };
  return out;
};

// ---------------------------------------------------------------- the strip

// The words. The title is the plain fact and is what the control is called;
// the line under it is what it pays, when that is certain, and then the
// House's opinion. tonight.test.js holds every one to the slot it is drawn in.
export const TONIGHT_TITLE_MAX = 27;
export const TONIGHT_QUIP_MAX = 48;
export const TONIGHT_HEADING = 'Tonight';
export const TONIGHT_SUB = 'Worth getting it up for';
export const TONIGHT_COPY = Object.freeze({
  gift: { title: () => 'Today’s gift is unclaimed', quip: () => 'Lying there since midnight. Barely wrapped.' },
  nightstand: { title: () => 'Hair of the dog, on us', quip: () => 'You earned it lying down.' },
  streak: { title: () => 'Sit tonight’s Nightly', quip: ({ streak }) => `${streak} ${streak === 1 ? 'win' : 'wins'} deep. Do not pull out now.` },
  nightly: { title: () => 'Sit tonight’s Nightly', quip: () => 'One go, no warm-up. You have had worse dates.' },
  challenges: { title: ({ count }) => `${count} challenge ${count === 1 ? 'reward' : 'rewards'} due`, quip: () => 'Paid by the position.' },
  pass: { title: ({ count }) => `${count} Battle Pass ${count === 1 ? 'reward' : 'rewards'}`, quip: () => 'For services rendered.' },
  album: { title: ({ count }) => (count === 1 ? 'A full set to claim' : `${count} full sets to claim`), quip: () => 'You have had every one of them.' },
  backroom: { title: ({ count }) => (count === 1 ? 'One thing owed out back' : `${count} things owed out back`), quip: () => 'Nobody will see you go in.' },
  night: { title: ({ night }) => `${night} is on`, quip: ({ terms }) => `${terms} Say when.` },
  packs: { title: ({ count }) => (count === 1 ? '1 pack to open' : `${count} packs to open`), quip: () => 'Sealed, warm and full of strangers.' },
  short: { title: () => 'One card short of a set', quip: ({ card }) => `Only ${card} can finish you off.` },
});

// When there is one thing in the Back Room it is named, rather than counted.
export const BACK_ROOM_TITLES = Object.freeze({
  quest: () => 'A party quest to cash in',
  crawl: () => 'The bar crawl is done',
  level: ({ id }) => `Level ${id} pays out back`,
  plaque: () => 'A plaque to nail up',
  chapter: () => 'A chapter to finish off',
  catchup: () => 'A catch-up round for you',
});

// Said when there is nothing to do, in the strip's own place.
export const QUIET_MAX = 56;
export const QUIET_LINES = Object.freeze([
  'Nobody owes you anything. Go out and deserve something.',
  'All paid up, and nowhere to put it.',
  'Nothing left to grab in here. Keep your hands busy.',
  'You have had everything we are serving. Go again.',
  'Quiet. Everyone you wanted has gone home with someone.',
]);

/** What an event's one fight pays, in the words its own row uses. */
export const nightTerms = (night) => {
  const at = night?.blurb?.lastIndexOf('One fight pays') ?? -1;
  return at < 0 ? 'One fight pays more.' : night.blurb.slice(at);
};

// Four kinds, in order. What is lost at midnight if it is left, then what is
// already earned (the biggest first), then what there is to do, then the one
// that is only close. Inside a kind the order below is the tie.
const LOST = 0;
const OWED = 1;
const TODO = 2;
const CHASE = 3;

const TONIGHT_MAX = 3;

/** Every thing worth saying, best first. tonightList is the first three. */
export const tonightAll = (facts) => {
  const out = [];
  const push = (id, to, kind, { pays = null, title, ...values } = {}) => {
    const copy = TONIGHT_COPY[id];
    out.push({
      id,
      to,
      kind,
      worth: pays ? worthOf(pays) : 0,
      title: title ?? copy.title(values),
      pays: pays ? payWords(pays) : '',
      quip: copy.quip(values),
    });
  };

  // Leaving either of these costs the streak it keeps.
  if (facts.gift) push('gift', 'daily', LOST);
  if (facts.nightly.open && facts.nightly.streak > 0) push('streak', 'nightly', LOST, { streak: facts.nightly.streak });

  if (facts.album.ready) push('album', 'album', OWED, { count: facts.album.ready, pays: facts.album.pays });
  const owed = facts.backRoom.ready;
  if (owed.length) {
    push('backroom', 'backroom', OWED, {
      count: owed.length,
      pays: owed.reduce(add, NOTHING),
      title: owed.length === 1 ? BACK_ROOM_TITLES[owed[0].kind]?.(owed[0]) : undefined,
    });
  }
  if (facts.pass.ready) push('pass', 'battlepass', OWED, { count: facts.pass.ready, pays: facts.pass.pays });
  if (facts.challenges.ready) push('challenges', 'challenges', OWED, { count: facts.challenges.ready, pays: facts.challenges.pays });
  // The gift's own line stands for the whole of Daily Rewards while it is up.
  if (facts.nightstand && !facts.gift) push('nightstand', 'daily', OWED, { pays: { coins: MORNING_AFTER.coins } });

  if (facts.nightly.open && !facts.nightly.streak) push('nightly', 'nightly', TODO);
  // The room is one press either way, so it is offered once.
  if (facts.backRoom.night && !owed.length) {
    push('night', 'backroom', TODO, { night: facts.backRoom.night.name, terms: nightTerms(facts.backRoom.night) });
  }
  if (facts.packs.open) push('packs', 'packs', TODO, { count: facts.packs.open });

  if (facts.album.short) push('short', 'album', CHASE, { card: facts.album.short.card });

  return out
    .map((item, i) => ({ item, i }))
    .sort((a, b) => a.item.kind - b.item.kind || b.item.worth - a.item.worth || a.i - b.i)
    .map(({ item }) => item);
};

/** At most three things to do now, the most valuable first. Empty when there is nothing. */
export const tonightList = (facts) => tonightAll(facts).slice(0, TONIGHT_MAX);

// ---------------------------------------------------------------- the clock

/**
 * What the facts depend on the clock for: the day, the night that is on, and
 * the season the pass is in (which turns at midnight UTC, not the player's).
 * While this is the same, a later reading says nothing new.
 */
export const nightKey = (now = new Date()) => (
  `${now.toDateString()}|${openNight({}, now)?.id ?? ''}|${getCurrentSeason(now).key}`
);

/**
 * Milliseconds until nightKey next changes: midnight, the hour a night starts
 * or ends, or the end of the season. The nights are found by asking the events
 * table hour by hour, so its hours are written nowhere else.
 */
export const msToNextNight = (now = new Date()) => {
  const key = nightKey(now);
  const at = new Date(now);
  at.setMinutes(0, 0, 0);
  for (let hour = 0; hour < 25; hour += 1) {
    at.setHours(at.getHours() + 1);
    if (nightKey(at) !== key) break;
  }
  // The season can turn on the half hour, where the clock is set to one.
  const next = Math.min(at.getTime(), getCurrentSeason(now).endDate.getTime());
  return Math.max(1000, next - now.getTime());
};
