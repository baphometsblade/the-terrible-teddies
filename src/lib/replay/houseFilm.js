// A house night as the pictures ReplayPlayer shows: one for every thing the
// engine says happened, so Chuck's turn is watched a card and a swing at a time
// rather than as one jump from End Turn to the next round.
//
// The page's half of the walk. codec.js is bundled into the replay function,
// which wants the hash and nothing else, and the words come from the board's
// own presenter (fightStory.js), which is no business of the server's.
import { tableOf, tellBack } from '@/components/GameBoard/fightStory';
import { playHouseLog } from './codec';

const seatName = (name, fallback) => (typeof name === 'string' && name ? name : fallback);

/**
 * `{ ok, error, hash, winner, frames }`. A frame is `{ seats: { a, b }, caption }`:
 * the table as it stood right after the thing the caption says. The first is
 * the deal, with nothing to say.
 */
export function filmHouseLog(log) {
  const names = { player: seatName(log?.names?.[0], 'You'), opponent: seatName(log?.names?.[1], 'Them') };
  const frames = [];
  const shoot = (table, hand, caption) => frames.push({
    seats: {
      a: { name: names.player, health: Math.max(0, table.playerHp), field: table.playerField, hand },
      b: { name: names.opponent, health: Math.max(0, table.opponentHp), field: table.opponentField, hand: [] },
    },
    caption,
  });

  const walked = playHouseLog(log, {
    onDeal: (state) => shoot(tableOf(state), state.player.hand, ''),
    onStep: ({ intent, state, events }) => {
      const beats = [];
      if (intent.t === 'mulligan') {
        const tossed = intent.toss?.length || 0;
        beats.push({ table: tableOf(state), caption: tossed ? `${names.player} throws ${tossed} back.` : `${names.player} keeps the hand.` });
      }
      for (const event of events) {
        const caption = tellBack(event, names);
        if (caption) beats.push({ table: event.table, caption });
        // A blow that settles the night takes the rest of the wave with it, as
        // it does on the board (beatsOf in fightStory.js).
        if (state.phase === 'over' && (event.table.playerHp <= 0 || event.table.opponentHp <= 0)) break;
      }
      // The engine has no event for a concession: the player got up and left.
      if (intent.t === 'concede') beats.push({ caption: `${names.player} concedes. That is a loss.` });

      const hand = frames.at(-1).seats.a.hand;
      const last = beats.pop() || { caption: '' };
      for (const beat of beats) shoot(beat.table, hand, beat.caption);
      // Every move ends on the table the engine left. The hand only changes
      // there too: what is drawn is drawn last.
      shoot(tableOf(state), state.player.hand, last.caption);
    },
  });
  return { ...walked, frames };
}
