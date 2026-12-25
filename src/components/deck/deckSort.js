import { SORT_ORDERS } from '@/lib/deckTools';
import { browserLocalStorage } from '@/lib/safeStorage';

// How this device likes its cards laid out. A preference of the screen in
// front of the player and not part of the game, so it is a key of its own
// beside the save and never travels to the account.
export const SORT_KEY = 'terrible-teddies-deck-sort';

export const readSort = () => {
  const saved = browserLocalStorage().getItem(SORT_KEY);
  return SORT_ORDERS.includes(saved) ? saved : SORT_ORDERS[0];
};

export const writeSort = (order) => {
  if (SORT_ORDERS.includes(order)) browserLocalStorage().setItem(SORT_KEY, order);
};
