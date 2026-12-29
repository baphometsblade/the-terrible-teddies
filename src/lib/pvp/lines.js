// What the bar says when a Pub Brawl move comes back without a view. The
// House voice, deadpan and without a raised one; a refusal is still a plain
// statement of what happened and what to do.

/** A move refused for coming too fast: an emote past its budget, or the action budget itself. */
export const SLOW_LINE = 'Easy. Give the bar a moment, then try that again.';

export const REFUSED_LINE = 'The bar refused that.';

/**
 * A call that failed on the bar's side. The database's own words (a
 * constraint, a function, a cast) go to the error reporter and nowhere else;
 * this is all a player is told, by the edge functions and by this screen when
 * an answer says 'server' and nothing more.
 */
export const SERVER_LINE = 'The bar hit a problem. Try again in a moment.';

/**
 * The notice for an answer to a move that carried no view, or '' when the
 * answer says nothing to show. A message the server wrote itself wins over the
 * generic line; the budget does not carry one, so it has its own.
 */
export function refusalNotice(result) {
  if (result?.error === 'slow') return SLOW_LINE;
  if (result?.message) return result.message;
  if (result?.error === 'server') return SERVER_LINE;
  if (result?.error) return REFUSED_LINE;
  return '';
}

/** Longest name a seat can hold (safeName in src/lib/social/ladder.js). */
const SEAT_NAME_MAX = 24;

/**
 * The two names a match is opened under. Names are not unique: every account
 * is called the same thing until it picks something else, and between two of
 * those the log read "Fresh Meat hits Fresh Meat." from the first move to the
 * last. The second to sit is told apart, before the engine is handed the names,
 * because they are in the match's log and in the hash its replay is checked by.
 */
export function seatNames(first, second) {
  const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  if (!same(first, second)) return [first, second];
  const other = `The Other ${second}`;
  if (other.length <= SEAT_NAME_MAX) return [first, other];
  return [first, `${String(second).trim().slice(0, SEAT_NAME_MAX - 2).trim()} 2`];
}
