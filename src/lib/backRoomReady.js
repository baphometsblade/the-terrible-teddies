// What the Back Room will pay for if you walk in now: the count on its tile
// and the one line the menu's Tonight strip gives it. Every rule here is the
// room's own, read from the module the room and the store read it from, and
// backRoomReady.test.js holds the list to the store: each thing listed is
// paid by its claim, and nothing else in the room is.
//
// Pure, with no store import. The menu passes its state, its clock and the
// seasons the server last named.

import { crawlBoard } from './convenience';
import { catchUpFor } from './catchUp';
import { displayEvent, eventSpentKey } from './houseEvents';
import { LEVEL_TRACK } from './levelTrack';
import { PLAQUES } from './plaques';
import { questReady, questState, questsFor } from './seasonQuests';
import { storyChapters } from './storyCampaign';
import { weekKeyOf } from './questReroll';

const thing = (kind, id, coins = 0, packs = 0) => ({ kind, id, coins, packs });

/**
 * Everything in the Back Room that can be claimed this minute, in the order
 * the room is laid out. Each row says what it is, the id its claim takes, and
 * what it pays.
 *
 * @returns {{ kind: string, id: string | number, coins: number, packs: number }[]}
 */
export const backRoomReady = (state = {}, now = new Date(), seasons = []) => {
  const out = [];

  // The room lists the first party the server names, and its quests are paid
  // only while that party is active (a preview is dressed, and pays nothing).
  const party = seasons.find((season) => season.status === 'active' || season.status === 'preview') || null;
  if (party?.status === 'active') {
    const progress = questState(state.seasonQuest, party);
    for (const quest of questsFor(party.id)) {
      if (questReady(quest, progress)) out.push(thing('quest', quest.id, quest.reward.coins, quest.reward.packs));
    }
  }

  const crawl = crawlBoard(state, now);
  if (crawl.unlocked && crawl.done && !crawl.claimed && !crawl.waiting) {
    out.push(thing('crawl', 'crawl', crawl.reward.coins, crawl.reward.packs));
  }

  const level = state.level || 1;
  for (const row of LEVEL_TRACK) {
    if (level >= row.level && !(state.claimedLevelRewards || []).includes(row.level)) {
      out.push(thing('level', row.level, row.coins, row.packs));
    }
  }
  for (const plaque of PLAQUES) {
    if (level >= plaque.level && !(state.claimedPlaques || []).includes(plaque.id)) {
      out.push(thing('plaque', plaque.id, plaque.coins, 0));
    }
  }

  for (const chapter of storyChapters(state)) {
    if (chapter.ready && !chapter.claimed) out.push(thing('chapter', chapter.id, chapter.coins, chapter.packs));
  }

  const round = catchUpFor(state, now, weekKeyOf(now));
  if (round) out.push(thing('round', 'round', round.coins, round.packs));

  return out;
};

/**
 * The night that is on and still open to this player: they have not said they
 * are in, and have not had their one fight out of it. Null otherwise, and for
 * a preview, whose button the room does not draw.
 */
export const openNight = (state = {}, now = new Date(), seasons = []) => {
  const live = displayEvent(now, seasons);
  if (!live || live.preview) return null;
  if (state.eventSpent === eventSpentKey(now, live.id) || state.eventArmed === live.id) return null;
  return live;
};
