// Plaques on the wall. Reaching the level lets you nail one up, once.
// Each one the player wears adds a little to every daily claim after that.
//
// The number in an id is where the plaque first hung (10, 25 and 50: about a
// hundred and fifty wins, then never). The ids are the account's and stay; the
// level is where it hangs now, on the curve levelTrack.js describes.

export const PLAQUE_DAILY_COINS = 10;

export const PLAQUES = Object.freeze([
  { id: 'plaque_10', level: 7, name: 'Third Date', line: 'You came back. So did the rash.', coins: 200 },
  { id: 'plaque_25', level: 11, name: 'Regular Problem', line: 'They stopped asking if you are lost. They ask if you have finished.', coins: 500 },
  { id: 'plaque_50', level: 14, name: 'House Rules', line: 'A rule has your name. In lipstick.', coins: 1000 },
].map((row) => Object.freeze(row)));

export const plaqueById = (id) => PLAQUES.find((plaque) => plaque.id === id) || null;

export const plaqueBonus = (ids) => (Array.isArray(ids) ? ids.filter((id) => plaqueById(id)).length : 0) * PLAQUE_DAILY_COINS;

/**
 * The plaques a save has nailed up, from its two lists.
 *
 * The account's copy of a save drops a plaque held below the level in its id
 * (economy_take_upload in 20261222120000_save_allowance.sql), so one nailed up
 * at today's level is missing from `claimedPlaques` when that copy comes back,
 * and the player would be paid for it a second time. `nailedPlaques` is the
 * save's own list, which the server stores as sent. Either one is a claim.
 */
export const nailedUp = (...lists) => {
  const held = new Set(lists.flatMap((ids) => (Array.isArray(ids) ? ids : [])));
  return PLAQUES.filter((plaque) => held.has(plaque.id)).map((plaque) => plaque.id);
};
