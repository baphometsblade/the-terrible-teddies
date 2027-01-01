// Headless balance harness. AI-vs-AI on the Pub Brawl combat engine (hands,
// mulligan, traps, specials, moves) and house fights on the house engine.
// Seeded. No Math.random.

import { ALL_CARDS } from '../stores/gameStore.js';
import { applyIntent, createMatch, matchRules } from './combat/engine.js';
import { chooseBalanceIntent } from './balancePolicy.js';
import { dealDeck, dealablePool, DECK_STYLES } from './deckTools.js';
import { playHouseFight, STARTER_DECK_IDS } from './houseSim.js';
import { mulberry32 } from '../utils/battleSim.js';

export const BALANCE_SEED = 20270101;
export const BALANCE_GAMES = 4000;
const DECK_SIZE = 10;
const MAX_COPIES = 2;
const MAX_STEPS = 400;

const livePool = (cards = ALL_CARDS) => cards.filter((card) => card && card.id != null);

const shuffle = (list, random) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** A legal ten: at most two copies, from the live pool. */
export const sampleLegalDeck = (pool, random, size = DECK_SIZE) => {
  const bag = shuffle(pool, random);
  const deck = [];
  const copies = new Map();
  for (const card of bag) {
    if (deck.length >= size) break;
    const n = copies.get(card.id) || 0;
    if (n >= MAX_COPIES) continue;
    copies.set(card.id, n + 1);
    deck.push(card);
  }
  return deck;
};

/**
 * One combat-engine fight. Both seats use `mind`. Returns the winner, length,
 * who went first, and which catalog ids were played.
 */
export function playBalanceFight({
  seed,
  deckA,
  deckB,
  first = 'a',
  mind = 'hard',
} = {}) {
  let state = createMatch({
    seed: seed >>> 0,
    deckA,
    deckB,
    nameA: 'A',
    nameB: 'B',
    rules: matchRules(null),
    first,
  });
  const played = [];
  for (let step = 0; step < MAX_STEPS && state.phase !== 'over'; step += 1) {
    const seat = state.phase === 'mulligan'
      ? (!state.mulligan.a ? 'a' : 'b')
      : state.turn;
    const intent = chooseBalanceIntent(state, seat, mind);
    if (intent.type === 'play') {
      const card = state.seats[seat].hand.find((row) => row.instanceId === intent.instanceId);
      if (card) played.push(card.id);
    }
    const result = applyIntent(state, { seat, intent });
    if (!result.ok) {
      const fallback = applyIntent(state, { seat, intent: { type: state.phase === 'mulligan' ? 'mulligan' : 'end', toss: [] } });
      if (!fallback.ok) {
        return {
          ok: false, winner: null, turns: state.turnNumber, first, played, reason: result.error,
        };
      }
      state = fallback.state;
      continue;
    }
    state = result.state;
  }
  return {
    ok: state.phase === 'over',
    winner: state.winner,
    turns: state.turnNumber,
    first,
    played,
    reason: state.reason || (state.phase === 'over' ? 'hp' : 'unfinished'),
    hpA: state.seats.a.health,
    hpB: state.seats.b.health,
  };
}

const emptyCardRow = (card) => ({
  id: card.id,
  name: card.name,
  type: card.type,
  rarity: card.rarity,
  games: 0,
  wins: 0,
  plays: 0,
  drawn: 0,
});

/**
 * Thousands of AI-vs-AI fights on the combat engine, plus house fights
 * across difficulties and the three deck styles.
 */
export function runBalanceSim({
  games = BALANCE_GAMES,
  seed = BALANCE_SEED,
  houseFights = 200,
  mind = 'hard',
  pool = livePool(),
} = {}) {
  const random = mulberry32(seed);
  const byId = new Map(ALL_CARDS.map((card) => [String(card.id), emptyCardRow(card)]));
  const archetypes = Object.fromEntries(DECK_STYLES.map((style) => [style.id, { games: 0, wins: 0, turns: 0 }]));
  let firstWins = 0;
  let firstGames = 0;
  let turns = 0;
  let draws = 0;
  let unfinished = 0;
  const fullPool = dealablePool(ALL_CARDS, ALL_CARDS.map((card) => card.id));
  const focus = pool.length ? pool : fullPool;

  for (let n = 0; n < games; n += 1) {
    const style = DECK_STYLES[n % DECK_STYLES.length].id;
    const useStyle = n % 5 === 0;
    // Most games pin one catalog card into seat A so every card is measured,
    // including the seasonal set the live pack pool may be holding back.
    const pinned = focus[n % focus.length];
    const deckA = useStyle
      ? dealDeck({ pool: fullPool, style })
      : sampleLegalDeck(pool.filter((card) => card.id !== pinned.id), random, DECK_SIZE - 1).concat(pinned);
    const other = DECK_STYLES[(n + 1) % DECK_STYLES.length].id;
    const deckB = useStyle
      ? dealDeck({ pool: fullPool, style: other })
      : sampleLegalDeck(pool, random);
    const first = n % 2 === 0 ? 'a' : 'b';
    const fight = playBalanceFight({ seed: seed + n + 1, deckA, deckB, first, mind });
    if (!fight.ok) unfinished += 1;
    turns += fight.turns || 0;
    if (!fight.winner) draws += 1;
    else {
      firstGames += 1;
      if (fight.winner === first) firstWins += 1;
    }
    const seen = new Set([...deckA, ...deckB].map((card) => String(card.id)));
    for (const id of seen) {
      const row = byId.get(id);
      if (row) row.drawn += 1;
    }
    for (const id of fight.played) {
      const row = byId.get(String(id));
      if (row) row.plays += 1;
    }
    const mark = (deck, won) => {
      for (const id of new Set(deck.map((card) => String(card.id)))) {
        const row = byId.get(id);
        if (!row) continue;
        row.games += 1;
        if (won) row.wins += 1;
      }
    };
    mark(deckA, fight.winner === 'a');
    mark(deckB, fight.winner === 'b');
    if (useStyle) {
      archetypes[style].games += 1;
      archetypes[style].turns += fight.turns || 0;
      if (fight.winner === 'a') archetypes[style].wins += 1;
    }
  }

  const cards = [...byId.values()].map((row) => ({
    ...row,
    rate: row.games ? row.wins / row.games : 0,
  })).sort((a, b) => b.rate - a.rate);

  const neverPlayed = cards.filter((row) => row.drawn > 0 && row.plays === 0);
  const neverDrawn = cards.filter((row) => row.drawn === 0);

  const house = [];
  const houseDecks = [
    { id: 'starter', ids: STARTER_DECK_IDS },
    ...DECK_STYLES.map((style) => ({
      id: style.id,
      ids: dealDeck({ pool: fullPool, style: style.id }).map((card) => card.id),
    })),
  ];
  for (const deck of houseDecks) {
    for (const difficulty of ['easy', 'normal', 'hard']) {
      for (const policy of ['new', 'competent']) {
        let wins = 0;
        let houseTurns = 0;
        for (let i = 0; i < houseFights; i += 1) {
          const fight = playHouseFight({
            seed: seed + i,
            difficulty,
            policy,
            playerIds: deck.ids,
          });
          if (fight.won) wins += 1;
          houseTurns += fight.turns || 0;
        }
        house.push({
          deck: deck.id,
          difficulty,
          policy,
          fights: houseFights,
          wins,
          winRate: wins / houseFights,
          avgTurns: houseTurns / houseFights,
        });
      }
    }
  }

  return {
    games,
    seed,
    mind,
    draws,
    unfinished,
    avgTurns: games ? turns / games : 0,
    firstWinRate: firstGames ? firstWins / firstGames : 0,
    firstGames,
    cards,
    neverPlayed,
    neverDrawn,
    archetypes: Object.fromEntries(Object.entries(archetypes).map(([id, row]) => [id, {
      ...row,
      winRate: row.games ? row.wins / row.games : 0,
      avgTurns: row.games ? row.turns / row.games : 0,
    }])),
    house,
  };
}

export function formatBalanceSim(report) {
  const pct = (n) => `${(n * 100).toFixed(1)}%`;
  const lines = [
    `Balance sim  games ${report.games}  seed ${report.seed}  mind ${report.mind}`,
    `avg turns ${report.avgTurns.toFixed(2)}  first-player ${pct(report.firstWinRate)} of ${report.firstGames}  draws ${report.draws}  unfinished ${report.unfinished}`,
    '',
    'Archetypes (style deck as seat A)',
  ];
  for (const [id, row] of Object.entries(report.archetypes)) {
    lines.push(`  ${id.padEnd(10)} ${pct(row.winRate).padStart(6)}  n=${row.games}  turns ${row.avgTurns.toFixed(1)}`);
  }
  lines.push('', 'House fights');
  for (const row of report.house) {
    lines.push(`  ${row.deck.padEnd(10)} ${row.policy.padEnd(10)} ${row.difficulty.padEnd(6)} ${pct(row.winRate).padStart(6)}  turns ${row.avgTurns.toFixed(1)}`);
  }
  lines.push('', 'Cards by win rate');
  for (const row of report.cards) {
    lines.push(`  ${pct(row.rate).padStart(6)}  ${String(row.wins).padStart(4)}/${String(row.games).padEnd(4)}  plays ${String(row.plays).padStart(4)}  ${row.name}`);
  }
  lines.push('', `Never played (${report.neverPlayed.length})`);
  for (const row of report.neverPlayed) lines.push(`  ${row.name}  drawn ${row.drawn}`);
  if (report.neverDrawn.length) {
    lines.push('', `Never drawn (${report.neverDrawn.length})`);
    for (const row of report.neverDrawn) lines.push(`  ${row.name}`);
  }
  return lines.join('\n');
}
