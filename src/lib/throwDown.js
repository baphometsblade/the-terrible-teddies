// A deck throw-down: one posted ten, a short code, and a link a mate can
// open. The fight itself is a ghost sitting on the board. The coins are
// for sitting and for having the dare taken, never for a win the client
// reports: sit_throw_down pays from the server clock, once per pair.
//
// Pure. The SQL is the authority at runtime.

import { PUBLIC_SITE_ORIGIN } from './publicCopy.js';
import { deckProblem } from './social/ladder.js';
import { toGhostId } from './social/ghostDeck.js';

export const THROW_CODE = /^[0-9a-f]{10}$/;
export const THROW_POSTS_PER_WEEK = 3;
export const THROW_SITS_PER_WEEK = 5;
export const THROW_SIT_COINS = 40;
export const THROW_HOST_COINS = 25;
export const THROW_PARAM = 'throw';

export const cleanThrowCode = (value) => {
  const code = String(value ?? '').trim().toLowerCase();
  return THROW_CODE.test(code) ? code : '';
};

export const throwLink = (code, origin = PUBLIC_SITE_ORIGIN) => {
  const clean = cleanThrowCode(code);
  return clean ? `${origin}/?${THROW_PARAM}=${clean}` : '';
};

/** Filed ids the server stores, or a sentence the player can read. */
export function throwDeckOf(ids, known) {
  const problem = deckProblem(ids, known);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, ids: ids.map((id) => toGhostId(id)) };
}

export function parseThrowPost(raw) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true) return null;
  const code = cleanThrowCode(raw.code);
  if (!code) return null;
  if (!Array.isArray(raw.deck) || raw.deck.length !== 10) return null;
  return Object.freeze({
    code,
    deck: raw.deck.map((n) => Number(n)),
    replay: raw.replay === true,
    url: throwLink(code),
  });
}

export function parseThrowRead(raw) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true) return null;
  const code = cleanThrowCode(raw.code);
  if (!code) return null;
  if (!Array.isArray(raw.deck) || raw.deck.length !== 10) return null;
  const deck = raw.deck.map((n) => Number(n));
  if (deck.some((n) => !Number.isInteger(n) || n < 1 || n > 225)) return null;
  return Object.freeze({
    code,
    deck,
    mine: raw.mine === true,
    host: typeof raw.host === 'string' ? raw.host : 'A rival',
  });
}

export function parseThrowSit(raw) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true) return null;
  const read = parseThrowRead(raw);
  if (!read) return null;
  if (!Number.isInteger(raw.coins) || raw.coins < 0 || raw.coins > THROW_SIT_COINS) return null;
  const sitCoins = Number.isInteger(raw.sit_coins) ? raw.sit_coins : raw.coins;
  if (sitCoins < 0 || sitCoins > THROW_SIT_COINS) return null;
  return Object.freeze({
    ...read,
    coins: raw.coins,
    sit_coins: sitCoins,
    replay: raw.replay === true,
  });
}

export const THROW_COPY = Object.freeze({
  post: 'Throw it down',
  posted: 'Posted. Send them the link.',
  sit: 'Sit this deck',
  title: 'Throw-down',
  kicker: 'Their ten. Your problem.',
  missing: 'That dare has left the bar.',
  own: 'You cannot sit your own dare.',
  signIn: 'Sign in and the house will keep the dare.',
  fight: 'The house does not pay this sitting. It pays for sitting down.',
  loading: 'Reading the dare.',
  unread: 'The house could not read that dare. Try again.',
  unknown: 'That deck has a card this copy of the game has not got.',
  hostPaid: (n) => `Someone sat your dare. ${n} coins.`,
});
