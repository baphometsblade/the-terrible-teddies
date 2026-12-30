import { afterEach, describe, it, expect } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { BEAR_MOVES } from '@/data/bearMoves';
import { simulateGame, mulberry32 } from './battleSim';

const byName = (name) => ALL_CARDS.find((c) => c.name === name);
const times = (n, card) => Array.from({ length: n }, () => card);
const bear = (over) => ({ id: 'bear', name: 'Bear', type: 'action', ability: 'none', cost: 1, attack: 0, defense: 40, ...over });
const play = (a, b, seed = 1) => simulateGame(a, b, mulberry32(seed));

describe('battle sim', () => {
  it('ends, and a stack of legends beats a stack of runts', () => {
    const legend = byName('Big Spoon, Last Warning');
    const runt = byName('Bar-Fight Barry');
    const random = mulberry32(7);
    let wins = 0;
    for (let i = 0; i < 20; i += 1) {
      const result = simulateGame(times(8, legend), times(8, runt), random);
      expect(['a', 'b', 'draw']).toContain(result);
      if (result === 'a') wins += 1;
    }
    expect(wins).toBeGreaterThanOrEqual(14);
  });

  it('a trap takes the swing that springs it', () => {
    // The one swing of the fight would finish either side. It goes into the
    // trap, so the swinger is down and the face behind the trap is not touched.
    const trap = { id: 'trap', name: 'Trap', type: 'trap', effect: 'damage', cost: 1, amount: 30 };
    expect(play([bear({ attack: 30 })], [trap])).toBe('b');
  });

  it('opens on the first card that can sit on a table, never on a special', () => {
    // Nothing here can ever be paid for, so what is on the table was dealt there.
    const heal = { id: 'heal', name: 'Heal', type: 'special', effect: 'heal', cost: 99, amount: 1 };
    const biter = bear({ attack: 10, cost: 99 });
    for (let seed = 1; seed <= 20; seed += 1) {
      expect(play(times(10, heal), [...times(9, heal), biter], seed), String(seed)).toBe('b');
    }
  });
});

// A made-up row for a made-up bear, so retuning the real ones changes nothing
// here. Side a goes first, so it is the first to be worn down by an empty deck:
// left alone, every one of these fights is b's.
describe('the sim plays the moves', () => {
  const probe = (row, over) => {
    BEAR_MOVES.probe = { name: 'Probe', line: 'Probe.', ...row };
    return bear({ id: 'probe', ...over });
  };
  afterEach(() => { delete BEAR_MOVES.probe; });

  const biter = bear({ attack: 5 });
  // Wins the fight the moment it goes off.
  const ends = { do: [['dmg', 99, 'face']] };
  it.each([
    ['as it arrives', { on: 'arrive', ...ends }, (p) => [[p, p], [bear(), bear()]]],
    ['as somebody joins it', { on: 'friendIn', ...ends }, (p) => [[p, p], [bear(), bear()]]],
    ['as its turn starts', { on: 'dawn', ...ends }, (p) => [[p], [bear()]]],
    ['as its turn ends', { on: 'dusk', ...ends }, (p) => [[p], [bear()]]],
    ['as it swings at a bear', { on: 'swing', ...ends }, (p) => [[p], [bear()]]],
    ['as it hits the face', { on: 'face', ...ends }, (p) => [[p], []]],
    ['when it puts a bear down', { on: 'kill', ...ends }, (p) => [[{ ...p, attack: 1, defense: 1 }], times(2, bear({ attack: 5, defense: 1 }))]],
    ['when it is hit', { on: 'hit', ...ends }, (p) => [[p], [biter]]],
    ['when it goes down', { on: 'fall', ...ends }, (p) => [[{ ...p, defense: 1 }], [biter]]],
    ['when it is pressed', { cost: 1, ...ends }, (p) => [[p], [bear()]]],
    ['a number it swings with', { might: 99 }, (p) => [[p], [bear()]]],
  ])('%s', (_, row, decks) => {
    const [a, b] = decks(probe(row));
    expect(play(a, b)).toBe('a');
    delete BEAR_MOVES.probe;
    expect(play(a, b)).toBe('b');
  });

  // Two hard hitters across the table: whoever is left with one of them loses.
  it.each([
    ['a second go is taken the same turn', { on: 'kill', do: [['again']] }],
    ['a cut round is a round short', { on: 'dawn', do: [['cut', 99]] }],
  ])('%s', (_, row) => {
    const mine = [probe(row, { attack: 30, defense: 1 })];
    const theirs = times(2, bear({ attack: 30, defense: 30 }));
    expect(play(mine, theirs)).toBe('a');
    delete BEAR_MOVES.probe;
    expect(play(mine, theirs)).toBe('b');
  });

  it('a press costs what the cards left over', () => {
    // The card in hand always leaves less than the press asks for until it is down.
    const p = probe({ cost: 3, ...ends }, { cost: 1 });
    expect(play([p], [bear()])).toBe('a');
    BEAR_MOVES.probe.cost = 99;
    expect(play([p], [bear()])).toBe('b');
  });
});
