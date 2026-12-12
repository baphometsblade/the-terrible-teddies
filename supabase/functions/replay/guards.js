// What the replay function decides before it spends anything on a request, as
// pure JS for the reason eventRouting.js is: there is no Deno in CI, and every
// branch here is a wrong answer to a question with no side effects.
//
// A saved log is a stranger's JSON, and the engine walks whatever it is
// handed: a deck of twenty thousand ids was twenty thousand stamped cards
// before the byte budget was ever looked at, and an `intents` that was not a
// list threw out of the handler as a 500. So the order below is the point:
//   1. the log's shape and size (nothing is read past its text until it fits),
//   2. the player's pace for saving (a refused request costs a counter, not an
//      engine run),
//   3. the walk, which may still throw on a log that is the right shape and
//      the wrong game, and answers 'bad' when it does,
//   4. the save.

import { logProblem, playLog } from '../../../src/lib/replay/codec.js';

export const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The privacy a client asked for, as the string it sent. A missing one is
 * not 'public': replay_share refuses a value it does not know, and an empty
 * string is one.
 */
export const privacyArg = (value) => (typeof value === 'string' ? value : '');

/**
 * The answer to a save. `throttle()` resolves true when the player may save
 * now (and counts it) and throws when it cannot be asked; `put()` resolves the
 * answer to send; `walk` is the engine, passed in so a test can see when it
 * is and is not asked; `report` hears the errors this turns into answers.
 */
export async function answerSave(log, { throttle, put, walk = playLog, report = () => {} }) {
  const problem = logProblem(log);
  if (problem) return { ok: false, error: problem };

  let allowed;
  try {
    allowed = await throttle();
  } catch (err) {
    report(err);
    return { ok: false, error: 'server' };
  }
  if (!allowed) return { ok: false, error: 'slow' };

  let walked;
  try {
    walked = walk(log);
  } catch (err) {
    report(err);
    return { ok: false, error: 'bad' };
  }
  if (!walked || !walked.ok) return { ok: false, error: (walked && walked.error) || 'bad' };

  return put();
}
