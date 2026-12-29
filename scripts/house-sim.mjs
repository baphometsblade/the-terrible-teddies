// Seeded house-fight report. Same engine as the board and the reward replay.
//   node scripts/house-sim.mjs [fights] [seed0]
// Prints win rate, average turns, fatigue taken, the share of his turns Chuck
// passes with cards still in his deck, and why the losses happened, for the
// new-player policy and the competent policy, on easy, normal, hard.

import { formatHouseSim, simulateHouseFights } from '../src/lib/houseSim.js';

const fights = Number(process.argv[2] || 60);
const seed0 = Number(process.argv[3] || 1);
const rows = simulateHouseFights({ fights, seed0 });
console.log(formatHouseSim(rows));
