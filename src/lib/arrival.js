// How this visit arrived: through a link a player shared, or the plain front
// door. Read once from the address at startup (main.jsx), before anything
// strips it: App drops ?duel= and ?action= once signed in. Held in memory for
// this page load only. Nothing is written to the device, and it leaves only
// as a prop on this visit's product events, which need the player's "Allow".
//
// Most shared links already say what they are (?replay=, ?slip=, ?pub=,
// ?duel=). A share that points at the plain front door (a pack pull, the
// Nightly, a ladder standing) carries a campaign tag instead, from
// shareLink(), and PostHog files the same tag under its own UTM properties.
// Pure apart from the one remembered value; no imports from the game.

import { PUBLIC_SITE_ORIGIN } from './publicCopy.js';

/** The utm_source every shared front-door link carries. */
export const SHARE_SOURCE = 'share';

/** Shares that link to the front door, each named by its utm_medium. */
export const LINKED_SHARES = Object.freeze(['pull', 'nightly', 'ladder', 'recap']);

// Links whose own parameter says where they came from, in the order they are
// read when an address somehow carries more than one.
const NAMED_LINKS = Object.freeze(['replay', 'slip', 'pub', 'duel', 'throw']);

/** Every value `via` can take. 'link' is a share tag with a medium not listed. */
export const ARRIVALS = Object.freeze([...NAMED_LINKS, ...LINKED_SHARES, 'link']);

/**
 * Where a page load came from, from its query string, or null for the plain
 * front door (or an address that cannot be read).
 */
export function arrivalFrom(search = '') {
  let params;
  try {
    params = new URLSearchParams(typeof search === 'string' ? search : '');
  } catch {
    return null;
  }
  for (const key of NAMED_LINKS) {
    if (params.get(key)) return key;
  }
  if (params.get('utm_source') === SHARE_SOURCE) {
    const medium = params.get('utm_medium');
    return LINKED_SHARES.includes(medium) ? medium : 'link';
  }
  return null;
}

/**
 * The front-door link a share carries. The age gate still stands in front of
 * everything; the tag only says which share it was. An unknown medium gets
 * the untagged door rather than a tag nothing reads.
 */
export function shareLink(medium, origin = PUBLIC_SITE_ORIGIN) {
  const door = `${origin}/`;
  if (!LINKED_SHARES.includes(medium)) return door;
  return `${door}?utm_source=${SHARE_SOURCE}&utm_medium=${medium}`;
}

/**
 * This address once the app has acted on its own words in it (?action=,
 * ?duel=, ?nightly, ...): those go, so a reload does not act on them again.
 * The campaign tags stay, because PostHog reads them off the address when it
 * starts, which can be after this (startPostHogAfterBoot).
 */
export function settledAddress({ pathname, search }) {
  const tags = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(search)) {
    if (key.startsWith('utm_')) tags.append(key, value);
  }
  const query = tags.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * The other way round, for a reload that has to come back to the screen it is
 * for: this address with the words that open it, `{ duel: code }`. Empty ones
 * are left out.
 */
export function addressBackTo(words, href) {
  const url = new URL(href);
  for (const [key, value] of Object.entries(words)) {
    if (value) url.searchParams.set(key, value);
  }
  return `${url.pathname}${url.search}`;
}

let arrived = null;

/** Called once by main.jsx with the address the page loaded with. */
export function noteArrival(search) {
  arrived = arrivalFrom(search);
  return arrived;
}

/** This visit's arrival, or null for the front door. */
export const arrivalVia = () => arrived;
