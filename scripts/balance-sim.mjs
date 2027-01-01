// Headless card-balance report. Real combat engine, AI vs AI, plus house
// fights across difficulties and deck styles.
//   npm run balance:sim
//   npm run balance:sim -- 4000 20270101 200

import { BALANCE_GAMES, BALANCE_SEED, formatBalanceSim, runBalanceSim } from '../src/lib/balanceSim.js';

const games = Number(process.argv[2] || BALANCE_GAMES);
const seed = Number(process.argv[3] || BALANCE_SEED);
const houseFights = Number(process.argv[4] || 200);
const report = runBalanceSim({ games, seed, houseFights });
console.log(formatBalanceSim(report));
