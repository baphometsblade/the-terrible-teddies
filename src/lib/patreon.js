// The developer's Patreon: the one place a player can pay the people behind
// the game while the gem till is closed (VITE_PAYMENT_PROVIDER unset). Linked
// from the closed Buy Gems tab (Shop.jsx's GemShopClosed, only while no
// provider is set) and from Settings, both through PatreonLink.jsx.
//
// Pure, like arrival.js: no imports, no store, no React, so productEvents,
// the unit tests and the e2e specs read the same table.
//
// The link carries a campaign tag naming the screen it was followed from, so
// Patreon's own numbers can tell this game's visitors apart. The game's own
// count is productEvents' patreon_open, with the player's consent.
//
// The copy is the House's (the deadpan bartender): no exclamation marks, no
// capitals for shouting, no Chuck. The wink lives in the Shop's heading and
// never in the facts, which stay plain: whose page it is, what it offers, and
// that backing it unlocks nothing in this game and buys no gems. Prices, tiers
// and what each tier includes live on Patreon and change there, so none of
// them is written here. It says nothing of charity or donations, and it
// avoids the word supportCopy.test.js reads as a customer-service promise.

/** The page itself, untagged. */
export const PATREON_URL = 'https://www.patreon.com/matrixmonster';

/** The utm_source and utm_medium every link from the game carries. */
export const PATREON_SOURCE = 'terribleteddies';
export const PATREON_MEDIUM = 'game';

/** Where the link is shown, each named as its utm_campaign and its count's surface. */
export const PATREON_SURFACES = Object.freeze(['shop', 'settings']);

/**
 * The link for one surface. An unknown surface gets the untagged page rather
 * than a campaign nothing reads, and never a throw: the link still works.
 */
export function patreonHref(surface) {
  if (!PATREON_SURFACES.includes(surface)) return PATREON_URL;
  return `${PATREON_URL}?utm_source=${PATREON_SOURCE}&utm_medium=${PATREON_MEDIUM}&utm_campaign=${surface}`;
}

// Every visible line, in one table. Budgets are measured against the slots at
// 320px: patreon.test.js holds each line to its character budget, and
// e2e/responsive.spec.js draws each line, and a line as long as its budget
// allows, in a copy of its slot and counts the lines it takes.
//
//   shopHeading      the closed Buy Gems tab's label-caps heading, after the poll
//   settingsHeading  the Settings section's label-caps heading
//   facts            the line under either heading
//   link             the link's words; its name adds `newTab` after them
//                    (", opens in a new tab"), and an aria-hidden arrow says
//                    the same to the eye
export const PATREON_COPY = Object.freeze({
  shopHeading: 'Still want to pay someone',
  settingsHeading: 'Behind the bar',
  facts: 'The developer has a Patreon, for devlogs and early builds. Backing it unlocks nothing in this game and buys no gems.',
  link: 'The developer’s Patreon',
  newTab: 'opens in a new tab',
});

// The Shop's slots are the narrower at 320px (220px of label-caps for the
// heading, 220px of 14px text on a 20px line for the facts, 164px beside the
// arrow for the link's words, measured in Linux Chromium). There a heading of
// the table's words held 26 characters on one line, the facts 122 characters
// in four lines and the link 24 characters on one; Settings' slots hold more.
// The budgets sit at or under those, with today's lines at 25, 116 and 23.
/** A heading, on one line of its slot. */
export const PATREON_HEADING_MAX = 25;
export const PATREON_HEADING_LINES = 1;
/** The facts, in at most PATREON_FACTS_LINES lines of the Shop's slot. */
export const PATREON_FACTS_MAX = 120;
export const PATREON_FACTS_LINES = 4;
/** The link's words, on one line of the button. */
export const PATREON_LINK_MAX = 24;
