// A deck as a code two friends can swap in a chat: "TT1-2G80-M4X1-...".
// Pure, and it says nothing about who owns what: the screen asks that.
//
// The code is a version ("TT1"), then Crockford's base 32: digits and capitals
// without I, L, O and U, so nothing in it can be misread for something else or
// spell anything (the house has other places for that). In it, most significant
// bit first: how many cards (4 bits), each card's filed number (10 bits,
// smallest first, so one deck has one code whatever order it was built in), and
// a checksum of the version and all of that (16 bits). Four bits, ten a card
// and sixteen always come to whole letters of five, so there is no padding to
// get wrong.
//
// A card's number is the one the ladder files it under (social/ghostDeck.js),
// which is what a deck is already stored as on the server: it never changes
// once a card has shipped, and deckCode.test.js holds that every card has one,
// that no two share one and that all of them fit.

import { fromGhostId, toGhostId } from './social/ghostDeck.js';
import { DECK_SIZE, MAX_COPIES } from './deckTools.js';

export const CODE_VERSION = 1;
const PREFIX = 'TT';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const COUNT_BITS = 4;
const CARD_BITS = 10;
const CHECK_BITS = 16;
const LETTER_BITS = 5;
const GROUP = 4;

const lettersFor = (count) => (COUNT_BITS + CARD_BITS * count + CHECK_BITS) / LETTER_BITS;
// The longest a code can claim to be, by a count with every bit set.
const MAX_LETTERS = lettersFor(2 ** COUNT_BITS - 1);

const pushBits = (bits, value, width) => {
  for (let i = width - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
};
const readBits = (bits, from, width) => {
  let value = 0;
  for (let i = from; i < from + width; i += 1) value = value * 2 + bits[i];
  return value;
};

// CRC-16/CCITT over the bits, the version first: past the first letter (which
// holds the count, so says how much is read) any one wrong letter and any two
// neighbours swapped are caught for certain, and anything else gets through
// once in 65,536. A code of a later version cannot pass for one of this.
const checksum = (bits) => {
  let crc = 0xffff;
  const version = [];
  pushBits(version, CODE_VERSION, 8);
  for (const bit of [...version, ...bits]) {
    const top = ((crc >> 15) & 1) ^ bit;
    crc = (crc << 1) & 0xffff;
    if (top) crc ^= 0x1021;
  }
  return crc;
};

/** The code for a list of card ids, or null when it holds none or one that cannot be filed. */
export const deckCode = (ids) => {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > DECK_SIZE) return null;
  const filed = ids.map(toGhostId);
  if (filed.some((n) => !Number.isInteger(n) || n < 1 || n >= 2 ** CARD_BITS)) return null;
  const bits = [];
  pushBits(bits, filed.length, COUNT_BITS);
  for (const n of filed.sort((a, b) => a - b)) pushBits(bits, n, CARD_BITS);
  pushBits(bits, checksum(bits), CHECK_BITS);
  let letters = '';
  for (let i = 0; i < bits.length; i += LETTER_BITS) letters += ALPHABET[readBits(bits, i, LETTER_BITS)];
  return [`${PREFIX}${CODE_VERSION}`, ...letters.match(new RegExp(`.{1,${GROUP}}`, 'g'))].join('-');
};

// What people and chat apps do to a code: lower case, full-width letters, the
// invisible characters some of them put between letters, and the letters the
// alphabet leaves out for looking like digits.
const tidy = (text) => String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').toUpperCase();
const asLetter = (char) => ({ I: '1', L: '1', O: '0' }[char] ?? char);

const readFrom = (rest, catalogById) => {
  // Anything that is not a letter or a digit is packaging: hyphens turned into
  // dashes, line breaks, quote marks. No further than a code can go: read to
  // the end for every "TT1" in it, a long enough paste froze the page.
  const chars = [];
  for (let i = 0; i < rest.length && chars.length < MAX_LETTERS; i += 1) {
    if (/[0-9A-Z]/.test(rest[i])) chars.push(asLetter(rest[i]));
  }
  if (chars.length === 0) return { ok: false, reason: 'short' };
  const value = (char) => ALPHABET.indexOf(char);
  if (value(chars[0]) < 0) return { ok: false, reason: 'broken' };
  // The first letter holds the count, so what comes after the code in the same
  // message ("...beat that") is never read as part of it.
  const need = lettersFor(value(chars[0]) >> 1);
  const letters = chars.slice(0, need);
  if (letters.length < need) return { ok: false, reason: 'short' };
  if (letters.some((char) => value(char) < 0)) return { ok: false, reason: 'broken' };
  const bits = [];
  for (const char of letters) pushBits(bits, value(char), LETTER_BITS);
  const body = bits.slice(0, bits.length - CHECK_BITS);
  if (checksum(body) !== readBits(bits, body.length, CHECK_BITS)) return { ok: false, reason: 'broken' };

  const count = readBits(bits, 0, COUNT_BITS);
  const filed = Array.from({ length: count }, (_, i) => readBits(bits, COUNT_BITS + i * CARD_BITS, CARD_BITS));
  const copies = new Map();
  for (const n of filed) copies.set(n, (copies.get(n) || 0) + 1);
  if (count < 1 || count > DECK_SIZE || [...copies.values()].some((n) => n > MAX_COPIES)) {
    return { ok: false, reason: 'illegal' };
  }
  const cards = filed.map((n) => catalogById.get(n) ?? catalogById.get(fromGhostId(n)));
  if (cards.some((card) => !card)) return { ok: false, reason: 'unknown' };
  return { ok: true, ids: cards.map((card) => card.id) };
};

// Which refusal is worth telling when a message holds more than one try.
const TELLING = ['unknown', 'illegal', 'newer', 'broken', 'short', 'none'];

/**
 * Reads the first good code out of whatever was pasted: the code alone, or a
 * whole message with it somewhere inside. Returns `{ ok: true, ids }`, the
 * cards cheapest-numbered first, or `{ ok: false, reason }`:
 *   empty    nothing was pasted
 *   none     no code in it
 *   short    a code with its end missing
 *   broken   a wrong, missing or extra letter
 *   newer    a code of a later version
 *   unknown  a card this copy of the game has not got
 *   illegal  a good code for a deck nobody may play
 */
export const readDeckCode = (text, catalog) => {
  const clean = tidy(text);
  if (!clean.trim()) return { ok: false, reason: 'empty' };
  const byId = new Map(catalog.map((card) => [card.id, card]));
  const refusals = [];
  for (const match of clean.matchAll(/TT[^0-9A-Z]*(\d)/g)) {
    const rest = clean.slice(match.index + match[0].length);
    // Glued to the end of another word it may still be a code, but if it is
    // not one it was only ever a word ("butt 1").
    const word = /[0-9A-Z]/.test(clean[match.index - 1] ?? ' ');
    if (Number(match[1]) === CODE_VERSION) {
      const result = readFrom(rest, byId);
      if (result.ok) return result;
      // "TT12-": two digits and then the hyphen is version twelve, not a code
      // of ours that starts with a two.
      if (!word) refusals.push(/^\d{1,2}[^0-9A-Z]/.test(rest) ? 'newer' : result.reason);
    } else if (!word && Number(match[1]) > CODE_VERSION && /^\d*[^0-9A-Z]*[0-9A-Z]{4}/.test(rest)) {
      refusals.push('newer');
    }
  }
  return { ok: false, reason: TELLING.find((reason) => refusals.includes(reason)) ?? 'none' };
};

/**
 * What a deck of ids asks for that a player has not got. A card is owned or it
 * is not (owning it is owning both copies), so `have` keeps every copy of an
 * owned one and `missing` names each of the rest once, with how many the deck
 * wanted.
 */
export const splitByOwned = (ids, ownedIds) => {
  const owned = new Set(ownedIds);
  const missing = new Map();
  for (const id of ids) if (!owned.has(id)) missing.set(id, (missing.get(id) || 0) + 1);
  return {
    have: ids.filter((id) => owned.has(id)),
    missing: [...missing].map(([id, count]) => ({ id, count })),
  };
};
