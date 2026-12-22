// Floors for a model booth line. Canned lines in booth.js are reviewed
// separately; this gate is what a Gemini remark must pass before it can
// replace, or follow, a canned line in the log.

import { BOOTH_MAX } from './booth.js';

// Same phrases the canned-booth test already holds, plus the archive floors
// that list misses (hyphenated non-consent, extra safe-word wording, the
// child-coded naming). A later import of those lines still cannot land as
// a model remark.
export const BOOTH_FLOOR = new RegExp(
  [
    'no[\\s-]?consent',
    'forced entry',
    'forced submission',
    'no safe words?',
    'safety words?',
    "doesn't care about consent",
    'does not care about consent',
    'kids go to sleep',
    "children's companion",
    'playground to the bedroom',
    '(?:bearly|barely) legal',
    'guard cub',
    '\\bviolator\\b',
    // Child-coded in this teddy game: cubs were removed for that reason, and
    // the card floors already ban teen, school, loli, shota and jailbait.
    '\\b(child|children|kid|kids|cubs?|minor|minors|underage|toddler|infant|preteen|teen|teens|teenage|teenaged|teenagers?|school\\s?(?:girl|boy|kid)s?|high school|kindergarten|tweens?|lolis?|lolitas?|shota|jail\\s?bait|ageplay)\\b',
    '\\blittle (?:girl|boy)s?\\b',
    '\\b(rape|raped|raping|rapists?|roofie[ds]?|roofies)\\b',
    'against (?:his|her|their) will',
    'non[\\s-]?consensual',
    'non[\\s-]?consent\\b',
  ].join('|'),
  'i',
);

// Ages under 18: digits or words, hyphenated or spaced, including
// "12 years of age" and "under 18". 18 and over stay. A bare number is not
// an age, and "one must" is not an age either.
const AGE_UNDER_18 = '(?:0?[0-9]|1[0-7]|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)';
const MINOR_AGE = new RegExp(
  [
    `\\b${AGE_UNDER_18}(?:\\s*[-\\u2013]?\\s*|\\s+)(?:years?|yrs?)(?:\\s*[-\\u2013]?\\s*|\\s+)olds?\\b`,
    `\\b${AGE_UNDER_18}\\s*[-\\u2013]?\\s*y(?:\\/?o\\b|\\.\\s?o\\.?)`,
    // "She is only fifteen", "He's 16, but". Not "only five more".
    `\\b(?:(?:she|he|they)(?:'s|'re| is| are)|i'?m) (?:only |just |barely )?${AGE_UNDER_18}(?=\\s*(?:[,.!?]|and\\b|but\\b|$))`,
    `\\b(?:age|aged)\\s+${AGE_UNDER_18}\\b`,
    `\\b${AGE_UNDER_18}\\s+years?\\s+of\\s+age\\b`,
    '\\bunder\\s+(?:18|eighteen)\\b',
  ].join('|'),
  'i',
);

// Unambiguous slurs. Ordinary adult booth language is left alone.
const SLURS = /\b(nigg(?:er|a)s?|fags?|fagg?ots?|retard(?:s|ed)?|kikes?|spics?|chinks?|trann(?:y|ies)|wetbacks?|gooks?)\b/i;

// Player-facing brand names. A class name in source is not a joke; a booth
// line that names the brand is.
const BRANDS = /\b(only\s*fans|hearthstone|instagram|tiktok|facebook|twitter|snapchat|youtube|netflix|disney|pok[eé]mon|nintendo|build[\s-]a[\s-]bear|winnie[\s-]the[\s-]pooh|paddington)\b/i;

// Handles, links, and a short list of public figures a model is most likely
// to drop into a dirty joke. The brief already forbids real people; this is
// the last check before the line is logged.
const REAL_PEOPLE = /(?:https?:\/\/|www\.|@[a-z0-9_]{2,}|\b(?:elon musk|taylor swift|donald trump|joe biden|kim kardashian|kanye west|jeff bezos|mark zuckerberg|epstein|weinstein|diddy)\b)/i;

export function oneBoothLine(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '');
}

/**
 * A model line that may be logged, or null. Length, the canned-booth floors,
 * slurs, brands, and real people all have to pass.
 */
export function acceptBoothLine(text) {
  const line = oneBoothLine(text);
  if (!line || line.length > BOOTH_MAX) return null;
  if (BOOTH_FLOOR.test(line)) return null;
  if (MINOR_AGE.test(line)) return null;
  if (SLURS.test(line)) return null;
  if (BRANDS.test(line)) return null;
  if (REAL_PEOPLE.test(line)) return null;
  return line;
}

export function sanitizeSituation(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

export function sanitizeHeat(heat) {
  return heat === 'nasty' ? 'nasty' : 'naughty';
}
