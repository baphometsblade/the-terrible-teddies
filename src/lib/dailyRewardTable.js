// The seven-day login table, on its own so the server can read it.
//
// The daily claim (checkDailyLogin in gameStore.js) pays from this, and Pub
// Brawl's ownership check (supabase/functions/_shared/pvpOwnership.js) asks
// how many cards a run of daily claims can have paid an account of a given
// age. An edge function cannot import the store, so the table lives where
// both can: pure data, no imports.
//
// gameStore.js still declares its own copy until it imports this one
// (`export { DAILY_REWARDS } from '@/lib/dailyRewardTable'`);
// pvpOwnership.test.js fails if the two ever differ.

export const DAILY_REWARDS = [
  { day: 1, coins: 50, gems: 0, cards: 0, packs: 0 },
  { day: 2, coins: 75, gems: 0, cards: 1, packs: 0 },
  { day: 3, coins: 100, gems: 5, cards: 0, packs: 0 },
  { day: 4, coins: 100, gems: 0, cards: 2, packs: 0 },
  { day: 5, coins: 150, gems: 0, cards: 0, packs: 1 },
  { day: 6, coins: 200, gems: 10, cards: 3, packs: 0 },
  { day: 7, coins: 300, gems: 25, cards: 0, packs: 2 },
];
