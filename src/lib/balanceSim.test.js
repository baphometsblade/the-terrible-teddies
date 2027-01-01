import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { chooseBalanceIntent } from './balancePolicy.js';
import { playBalanceFight, runBalanceSim, sampleLegalDeck } from './balanceSim.js';
import { mulberry32 } from '@/utils/battleSim';
import { createMatch, matchRules } from './combat/engine.js';

const pool = ALL_CARDS.filter((card) => card.rarity);
const deckOf = (seed) => sampleLegalDeck(pool, mulberry32(seed));

describe('balance harness', () => {
  it('samples a legal ten with at most two copies', () => {
    const deck = deckOf(3);
    expect(deck).toHaveLength(10);
    const copies = new Map();
    for (const card of deck) copies.set(card.id, (copies.get(card.id) || 0) + 1);
    expect([...copies.values()].every((n) => n <= 2)).toBe(true);
  });

  it('plays a seeded fight to an end on the combat engine', () => {
    const fight = playBalanceFight({
      seed: 11, deckA: deckOf(1), deckB: deckOf(2), first: 'a', mind: 'hard',
    });
    expect(fight.ok).toBe(true);
    expect(['a', 'b', null]).toContain(fight.winner);
    expect(fight.turns).toBeGreaterThan(0);
    expect(fight.played.length).toBeGreaterThan(0);
  });

  it('repeats a seeded fight exactly', () => {
    const args = { seed: 19, deckA: deckOf(4), deckB: deckOf(5), first: 'b', mind: 'hard' };
    expect(playBalanceFight(args)).toEqual(playBalanceFight(args));
  });

  it('lets hard go face when the swing ends the fight', () => {
    const bear = {
      id: 'x', name: 'Closer', type: 'action', ability: 'none', cost: 1, attack: 30, defense: 4,
    };
    const state = createMatch({
      seed: 2, deckA: [bear, bear, bear, bear, bear, bear], deckB: [bear, bear, bear, bear, bear, bear],
      nameA: 'A', nameB: 'B', rules: matchRules(null), first: 'a',
    });
    state.phase = 'main';
    state.turn = 'a';
    state.mulligan = { a: true, b: true };
    state.seats.a.field = [{
      ...bear, instanceId: 'a-1', currentHp: 4, summoningSick: false, hasAttacked: false,
    }];
    state.seats.a.hand = [];
    state.seats.b.field = [];
    state.seats.b.health = 10;
    const intent = chooseBalanceIntent(state, 'a', 'hard');
    expect(intent).toEqual({ type: 'attack', attackerId: 'a-1', targetId: 'face' });
  });

  it('reports card rows, first-player rate and house rows', () => {
    const report = runBalanceSim({ games: 12, seed: 7, houseFights: 2, mind: 'hard' });
    expect(report.cards.length).toBe(ALL_CARDS.length);
    expect(report.firstGames).toBeGreaterThan(0);
    expect(report.house.length).toBe(4 * 3 * 2);
    expect(report.avgTurns).toBeGreaterThan(0);
  });
});
