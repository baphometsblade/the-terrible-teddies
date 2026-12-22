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
//   4. the names, cut down to ones the bar can print and the log walked again
//      under them (only when they changed),
//   5. the save.

import { cleanName, logProblem, playLog } from '../../../src/lib/replay/codec.js';

export const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The privacy a client asked for, as the string it sent. A missing one is
 * not 'public': replay_share refuses a value it does not know, and an empty
 * string is one.
 */
export const privacyArg = (value) => (typeof value === 'string' ? value : '');

// What PostgREST answers (404) when its schema cache has no such function, and
// what Postgres itself says (42883, undefined_function). Either means a
// database the migration has not reached: an order of deploys, not a fault in
// the request.
const MISSING_FUNCTION = new Set(['PGRST202', '42883']);

/**
 * Whether `err` says the function it called is not in the database. The code
 * is what PostgREST's error carries; `status` is read too, for an error that
 * arrives with its HTTP answer attached (404 is how a function that is not
 * there is refused), the way the pvp clock reads it for pvp_close_orphans.
 */
export const isMissingFunction = (err) => {
  if (!err || typeof err !== 'object') return false;
  return err.status === 404 || MISSING_FUNCTION.has(String(err.code ?? ''));
};

// What a save logs when the pace cannot be asked because replay_throttle is not
// there. Every save then answers 'server' to the player, who can do nothing
// about it, so the line names the cause and the migration that cures it.
export const THROTTLE_MISSING_LINE = 'replay_throttle missing: apply 20261212140100 before deploying replay';

/**
 * An Error to hand the reporter for whatever `report` was given. The
 * database's errors come back as plain objects ({ code, message, details,
 * hint }), which a reporter prints as "[object Object]" and cannot group.
 */
export const asError = (err) => (err instanceof Error ? err : new Error(String(err?.message ?? err)));

/**
 * One walk of the engine. Answers `{ walked }` for a log that plays, and
 * `{ answer }` (what to send back) for one that does not, whether the engine
 * said so or threw.
 */
function walkLog(walk, log, report) {
  try {
    const walked = walk(log);
    if (walked && walked.ok) return { walked };
    return { answer: { ok: false, error: (walked && walked.error) || 'bad' } };
  } catch (err) {
    report(err);
    return { answer: { ok: false, error: 'bad' } };
  }
}

/**
 * The answer to a save. `throttle()` resolves true when the player may save
 * now (and counts it) and throws when it cannot be asked; `put(log)` resolves
 * the answer to send for the log it is handed, which is the one to write, not
 * necessarily the one that came in; `walk` is the engine, passed in so a test
 * can see when it is and is not asked; `report` hears the errors this turns
 * into answers.
 *
 * The names are the one thing the save changes. A bundle cached from before
 * the check sends the nickname as it was typed, and the engine hashes the seat
 * names into the state, so the client's hash is only true of the names it
 * sent. That hash is checked first, over those names, which is what proves the
 * night was played; then the names are cut down to ones the bar can print and
 * the log is walked again under them, and the hash that walk reaches is the
 * one that is kept.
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

  const first = walkLog(walk, log, report);
  if (first.answer) return first.answer;

  const names = [cleanName(log.names[0], 'You'), cleanName(log.names[1], 'Them')];
  if (names[0] === log.names[0] && names[1] === log.names[1]) return put(log);

  // Not asked to agree with the hash the client sent: it belongs to other names.
  const second = walkLog(walk, { ...log, names, hash: null }, report);
  if (second.answer) return second.answer;
  const { hash } = second.walked;
  if (typeof hash !== 'string' || !hash) return { ok: false, error: 'bad' };

  // Cleaning can lengthen a name (a ligature is two or three letters), so what
  // is written is held to the same check as what came in.
  const kept = { ...log, names, hash };
  const grown = logProblem(kept);
  if (grown) return { ok: false, error: grown };
  return put(kept);
}
