// What a failed request means for the player. Pure: no React, no supabase.
// The banner and the shops both ask it, so a "Failed to fetch" from the
// browser and a sentence the server wrote do not get the same treatment.

// Browser fetch failures, and the database call that ran out of time
// (restDeadline.js), which postgrest-js hands over as a message with no name.
// AbortError is a timeout we already explain, and a TypeError from our own code
// ("x is not a function") is not a dead radio.
const TRANSPORT_MESSAGE = /failed to fetch|networkerror|load failed|network request failed|internet disconnected|the network connection was lost|the request timed out/i;

/**
 * True when the request never got an answer worth showing.
 * @param {unknown} error
 */
export function isTransportFailure(error) {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error && typeof error.name === 'string' ? error.name : '';
  const message = 'message' in error && typeof error.message === 'string' ? error.message : '';
  if (name === 'AbortError') return false;
  if (name === 'AuthRetryableFetchError') return true;
  return TRANSPORT_MESSAGE.test(message);
}

// A read that got no answer changed nothing. A write may have landed all the
// same, and its answer been lost on the way back.
const NOT_REACHED = 'Couldn’t reach the server. Nothing was changed.';
const NOT_HEARD = 'No answer from the server. Check before you try again.';
const SESSION_ENDED = 'Your session ended. Sign in again.';
export const SLOW_DOWN_ANY = 'Too many tries. Wait a while, then try again.';

// The codes our own SQL raises for the client. Its message is a sentence for a
// player ("That name is spoken for") or a word for the client ("bad nonce"),
// and only a sentence starts with a capital. The two left out are said to a
// caller that did something no player can ("Unauthorized: cannot modify another
// user", "Unknown rate limit action").
const OUR_CODE = /^(?:PT\d{3}|P0001|22023)$/;
const OUR_SENTENCE = /^(?!Unknown |Unauthorized)[A-Z]/;
const NO_SESSION = /^(?:PGRST30[123]|PT401)$/;

/**
 * The sentence to show. A transport failure becomes one plain line (the House
 * does not joke in errors), and a sentence our own SQL or code wrote is kept as
 * it was written. Whatever else the database or the gateway says of itself
 * ("canceling statement due to statement timeout") is not for a player, who
 * gets `fallback`. `writes` says the call changes something, so that no answer
 * is not taken for a change that was not made.
 * @param {unknown} error
 * @param {string} fallback
 * @param {{ writes?: boolean }} [options]
 */
export function playerFacingError(error, fallback, { writes = false } = {}) {
  if (!error || typeof error !== 'object') return fallback;
  if (isTransportFailure(error)) return writes ? NOT_HEARD : NOT_REACHED;
  const message = 'message' in error && typeof error.message === 'string' ? error.message.trim() : '';
  // Thrown by the game itself, a refused checkout with its status and code among them.
  if ('name' in error && error.name === 'Error') return message || fallback;
  const code = 'code' in error && error.code ? String(error.code) : '';
  if (NO_SESSION.test(code) || /^Unauthorized: must be signed in/.test(message)) return SESSION_ENDED;
  if (code === 'PT429') return SLOW_DOWN_ANY;
  if (OUR_CODE.test(code) && OUR_SENTENCE.test(message)) return message;
  // Postgres and PostgREST give a code with every refusal. Without one this is
  // a gateway talking, which cannot say what became of the call behind it.
  return writes && !code && message ? NOT_HEARD : fallback;
}

/** True unless the browser has said the device is offline. */
export function readOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

export const OFFLINE_NOTICE = Object.freeze({
  text: 'You’re offline. Progress stays on this device.',
  lingerMs: 0,
});

export const ONLINE_NOTICE = Object.freeze({
  text: 'Back online.',
  lingerMs: 4000,
});

/**
 * The notice for a connectivity change. Boot announces offline only — a
 * page that loaded online does not need "Back online." `lingerMs` 0 stays
 * until the connection returns.
 * @param {boolean} previousOnline
 * @param {boolean} nextOnline
 * @param {{ boot?: boolean }} [options]
 */
export function noticeForTransition(previousOnline, nextOnline, { boot = false } = {}) {
  if (boot) return nextOnline ? null : OFFLINE_NOTICE;
  if (previousOnline === nextOnline) return null;
  return nextOnline ? ONLINE_NOTICE : OFFLINE_NOTICE;
}
