// What is waiting to be taken in the Back Room, in one list, so the room can
// put it first and a badge can count it.
//
// Nothing here decides anything. Every row asks the same check its own section
// asks, and takeClaim presses the store's own action, which checks again and
// pays once: a row that is stale by the time it is pressed gets null.

import { crawlBoard } from './convenience';
import { crawlFacing } from './barCrawl';
import { catchUpFor } from './catchUp';
import { LEVEL_TRACK, rowClaimed } from './levelTrack';
import { PLAQUES, PLAQUE_DAILY_COINS, nailedUp } from './plaques';
import { weekKeyOf } from './questReroll';
import { questReady, questState, questsFor } from './seasonQuests';
import { chapterInPlay, storyChapters } from './storyCampaign';

/** The season whose party is on or coming, from the visible seasons. */
export const partyOf = (seasons = []) => (
  (seasons || []).find((season) => season.status === 'active' || season.status === 'preview') || null
);

/**
 * Every claim but the story's, what expires first at the top: this week's
 * rounds, then the season's, then the ones that will wait for ever.
 */
export const roomClaims = (state = {}, { now = new Date(), party = null } = {}) => {
  const rows = [];

  const offer = catchUpFor(state, now, weekKeyOf(now));
  if (offer) {
    rows.push({
      key: 'catchup', kind: 'catchup', id: 'catchup', name: 'The stool you left',
      line: offer.line, coins: offer.coins, packs: offer.packs, button: 'Take the round',
    });
  }

  const crawl = crawlFacing(crawlBoard(state, now), party);
  if (crawl.unlocked && crawl.done && !crawl.claimed) {
    rows.push({
      key: 'crawl', kind: 'crawl', id: 'crawl', name: crawl.title,
      line: 'Every stop, in order, on your own two legs. Mostly.',
      coins: crawl.reward.coins, packs: crawl.reward.packs, button: 'Take the last stool',
    });
  }

  if (party?.status === 'active') {
    const progress = questState(state.seasonQuest, party);
    for (const quest of questsFor(party.id)) {
      if (!questReady(quest, progress)) continue;
      rows.push({
        key: `quest-${quest.id}`, kind: 'quest', id: quest.id, name: quest.name,
        line: quest.line, coins: quest.reward.coins, packs: quest.reward.packs, button: `Take ${quest.name}`,
      });
    }
  }

  const level = Number(state.level) || 1;
  for (const row of LEVEL_TRACK) {
    if (level < row.level || rowClaimed(state.claimedLevelRewards, row)) continue;
    rows.push({
      key: `level-${row.level}`, kind: 'level', id: row.level, name: `Level ${row.level}`,
      line: row.line, coins: row.coins, packs: row.packs, button: `Take level ${row.level}`,
    });
  }

  const nailed = nailedUp(state.claimedPlaques, state.nailedPlaques);
  for (const plaque of PLAQUES) {
    if (level < plaque.level || nailed.includes(plaque.id)) continue;
    rows.push({
      key: `plaque-${plaque.id}`, kind: 'plaque', id: plaque.id, name: plaque.name,
      line: plaque.line, coins: plaque.coins, packs: 0, daily: PLAQUE_DAILY_COINS, button: `Nail up ${plaque.name}`,
    });
  }

  return rows;
};

const TAKE = {
  catchup: (store) => store.claimCatchUp(),
  crawl: (store) => store.claimBarCrawl(),
  quest: (store, id) => store.claimSeasonQuest(id),
  level: (store, id) => store.claimLevelReward(id),
  plaque: (store, id) => store.claimPlaque(id),
};

/** Press a row's own store action. Returns what it paid, or null. */
export const takeClaim = (store, row) => {
  const paid = TAKE[row?.kind]?.(store, row.id);
  return paid ? { coins: paid.coins || 0, packs: paid.packs || 0 } : null;
};

/** The chapter that can be closed now, or null. */
export const chapterToClose = (state = {}) => {
  const chapter = chapterInPlay(storyChapters(state));
  return chapter.ready && !chapter.claimed ? chapter : null;
};

/** How many things are waiting in the room, for a badge on the way in. */
export const roomClaimCount = (state = {}, context = {}) => (
  roomClaims(state, context).length + (chapterToClose(state) ? 1 : 0)
);

/** "150 coins and 1 card pack": a payout in words. */
export const payoutWords = ({ coins = 0, packs = 0 } = {}) => {
  const parts = [];
  if (coins) parts.push(`${coins.toLocaleString('en-US')} ${coins === 1 ? 'coin' : 'coins'}`);
  if (packs) parts.push(`${packs.toLocaleString('en-US')} ${packs === 1 ? 'card pack' : 'card packs'}`);
  return parts.join(' and ');
};

const TAKEN = {
  catchup: () => 'Catch-up round.',
  crawl: () => 'Crawl finished.',
  quest: (row) => `${row.name}, paid.`,
  level: (row) => `Level ${row.id} taken.`,
  plaque: (row) => `${row.name} is on the wall.`,
};

/** What the room says once a row has paid: what it was, then what it paid. */
export const takenLine = (row, paid) => `${TAKEN[row.kind](row)} ${payoutWords(paid)}.`;
