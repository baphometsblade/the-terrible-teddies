// Copy and the public address for the pages a crawler, or a device that has
// not passed the age door, is allowed to see. Suggestive, and still fit to
// sit in a search result. The game behind the door is not this voice.
//
// index.html repeats the title and the two descriptions verbatim. publicCopy
// is the source the React landing renders; src/lib/platform.test.js and
// src/components/landing/landing.test.js fail if the document drifts from it.

export const PUBLIC_SITE_ORIGIN = 'https://terribleteddies.vercel.app';

export const PUBLIC_TITLE = 'Terrible Teddies — 18+ Card Battler';

export const PUBLIC_DESCRIPTION =
  'A cheeky 18+ card battler about grown bears who close the bar. Build a deck, settle up with Chuck, and leave the rest of the night behind the door.';

export const PUBLIC_OG_DESCRIPTION =
  'Late nights, a tab nobody settles, and one smug bear. A card game with a crooked smile. 18+ only.';

// The front page's own words: what is there before the drawn half of the page
// (src/components/landing) has arrived, and what is left if it never does.
export const LANDING = Object.freeze({
  eyebrow: 'Adults only · 18+ card battler',
  title: 'Terrible Teddies',
  hook: 'Get your bears on the table. See who goes down first.',
  enter: "I'm old enough. Check the door.",
  facts: 'Free to play · No download · In your browser',
  lede: 'Stuffed animals with late-night habits.',
  body: 'Build a deck of grown bears, pick a fight with Chuck, and keep the jokes where they belong: on the other side of the door.',
  detail: 'The next screen asks your age. The date is checked on this device and then thrown away. The game itself stays shut until that screen lets you in.',
});
