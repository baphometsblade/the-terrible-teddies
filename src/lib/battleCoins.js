// What a fight against the House pays in coins before the Coin Doubler and an
// armed night: a win pays a base plus a bonus for every win in the streak it
// makes, a loss pays a consolation. recordBattleResult pays from this, and the
// result panel's streak line quotes it, so the two cannot disagree. Pure, no
// imports, so Node and the store can both read it.

export const BATTLE_COINS = Object.freeze({ win: 25, perStreak: 5, loss: 5 });

/** Coins a fight pays, where `streakAfter` is the win streak the win makes. */
export const battleCoins = (won, streakAfter) => (won
  ? BATTLE_COINS.win + BATTLE_COINS.perStreak * Math.max(0, Math.floor(Number(streakAfter) || 0))
  : BATTLE_COINS.loss);
