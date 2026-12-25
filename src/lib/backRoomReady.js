// What the Back Room will pay for if you walk in now: the count on its tile
// and the one line the menu's Tonight strip gives it. The list is the room's
// own (backRoomClaims.js) with the chapter that can be closed on the end, so
// the badge and the room cannot count differently, and backRoomReady.test.js
// holds it to the store: each thing listed is paid by its claim, and nothing
// else in the room is.
//
// Pure, with no store import. The menu passes its state, its clock and the
// seasons the server last named.

import { chapterToClose, partyOf, roomClaims } from './backRoomClaims';
import { displayEvent, eventSpentKey } from './houseEvents';

/**
 * Everything in the Back Room that can be claimed this minute. Each row says
 * what it is, the id its claim takes, and what it pays.
 *
 * @returns {{ kind: string, id: string | number, coins: number, packs: number }[]}
 */
export const backRoomReady = (state = {}, now = new Date(), seasons = []) => {
  const chapter = chapterToClose(state);
  return [
    ...roomClaims(state, { now, party: partyOf(seasons) }),
    ...(chapter ? [{ kind: 'chapter', id: chapter.id, coins: chapter.coins, packs: chapter.packs }] : []),
  ];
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
