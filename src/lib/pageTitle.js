// The tab title for each screen. The game chunk must not read
// document.title when it loads: DoorGate preloads this chunk while the age
// gate is up, and the gate has already set the tab to "ID, please". A
// snapshot taken then stays on the sign-in screen and every screen after it.
//
// Signed out, the tab keeps the same title as index.html (publicCopy). A
// practice hand is a battle. The menu is the game's own name.

import { PUBLIC_TITLE } from './publicCopy';

export const SCREEN_TITLES = {
  menu: 'Terrible Teddies',
  game: 'Battle · Terrible Teddies',
  collection: 'Card Collection · Terrible Teddies',
  deck: 'Deck Builder · Terrible Teddies',
  pub: 'Pub Brawl · Terrible Teddies',
};

export const pageTitle = ({ signedIn, screen, practicing }) => {
  if (practicing) return SCREEN_TITLES.game;
  if (signedIn) return SCREEN_TITLES[screen] ?? SCREEN_TITLES.menu;
  return PUBLIC_TITLE;
};

export const applyPageTitle = (state) => {
  if (typeof document === 'undefined') return;
  document.title = pageTitle(state);
};
