import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { cardsFor } from '@/lib/pvp/decks';
import { applyIntent, createMatch, projectFor } from '@/lib/combat/engine';
import { SLOW_LINE } from '@/lib/pvp/lines';
import { ACCEPT_REFUSED, TABLE } from './pubLines';
import { fanSpot, fanZoom } from './PubFan';
import { mulliganFit } from './PubMulligan';
import {
  acceptNotice, bestBear, CARD_H, CARD_W, changes, clockSkew, clockTone, clockWords, codeFrom, createNotice, deckSummary,
  deckWords, dress, faceOf, fitHand, HAND_STRIP, handState, handZoom, isYours, moveNotice, newLines, openMoves, ROW_GAP,
  rowZoom, secondsLeft, softBreaks, waitingOnThem,
} from './pubTable';

const DECK = [6, 16, 24, 31, 52, 54, 62, 66, 69, 75];
const RULES = { id: 'standard', hp: 0, energy: 0, damage: 0 };
const start = () => createMatch({ seed: 21, deckA: cardsFor(DECK), deckB: cardsFor(DECK), nameA: 'One', nameB: 'Two', rules: RULES, first: 'a' });
const play = (state, seat, intent) => {
  const next = applyIntent(state, { seat, intent });
  expect(next.ok, next.error).toBe(true);
  return next.state;
};

describe('the cards', () => {
  it('puts the picture back on a combat card and leaves the server its figures', () => {
    const raised = { id: 6, instanceId: 'a-1', name: 'Raised', attack: 99, currentHp: 3 };
    const shown = dress(raised);
    const own = ALL_CARDS.find((card) => card.id === 6);
    expect(shown).toMatchObject({ attack: 99, currentHp: 3, instanceId: 'a-1', rarity: own.rarity, description: own.description });
    expect(dress({ id: 'not-a-card', name: 'Nobody' })).toEqual({ id: 'not-a-card', name: 'Nobody' });
  });

  it('dresses every card the server can deal', () => {
    for (const card of cardsFor(ALL_CARDS.map((row) => row.id)) || []) expect(dress(card).rarity, card.name).toBeTruthy();
  });

  it('knows a deck by its rarest bear, never by a trap', () => {
    const face = faceOf([
      { type: 'trap', rarity: 'legendary', attack: 0 }, { type: 'action', rarity: 'common', attack: 9 },
      { type: 'action', rarity: 'rare', attack: 3, name: 'soft' }, { type: 'action', rarity: 'rare', attack: 5, name: 'hard' },
    ]);
    expect(face.name).toBe('hard');
    expect(faceOf([])).toBe(null);
    expect(faceOf(undefined)).toBe(null);
  });

  it('finds the best bear by name, or says it cannot', () => {
    expect(bestBear({ name: ALL_CARDS[3].name })).toBe(ALL_CARDS[3]);
    expect(bestBear({ name: 'Nobody at all' })).toBe(null);
    expect(bestBear(null)).toBe(null);
  });

  it('adds a deck up', () => {
    const summary = deckSummary([{ cost: 3, type: 'action', name: 'b' }, { cost: 1, type: 'trap', name: 'z' }, { cost: 3, type: 'action', name: 'a' }]);
    expect(summary).toMatchObject({ size: 3, average: '2.3', bears: 2, specials: 0, traps: 1 });
    expect(summary.sorted.map((card) => card.name)).toEqual(['z', 'a', 'b']);
    expect(deckWords(summary)).toBe('2 bears, 1 trap');
    expect(deckSummary([]).average).toBe(null);
  });
});

describe('the clock', () => {
  it('rounds up, stops at nothing and says nothing without a deadline', () => {
    const now = Date.parse('2026-12-23T00:00:00Z');
    expect(secondsLeft('2026-12-23T00:00:09.100Z', now)).toBe(10);
    expect(secondsLeft('2026-12-22T00:00:00Z', now)).toBe(0);
    expect(secondsLeft(null, now)).toBe(null);
    expect(secondsLeft('soon', now)).toBe(null);
  });

  // A phone set a minute fast used to read a fresh turn as run out.
  it('reads the deadline by the server\'s clock and not the phone\'s', () => {
    const server = Date.parse('2026-12-23T00:00:00Z');
    const phone = server + 60_000;
    const skew = clockSkew(server, phone + 120, clockSkew(server, phone + 900));
    expect(skew).toBe(-60_120);
    expect(secondsLeft(new Date(server + 30_000).toISOString(), phone, skew)).toBe(31);
    expect(clockSkew(undefined, phone, -5)).toBe(-5);
  });

  it('hurries only the player whose turn it is, and speaks twice', () => {
    expect([40, 30, 11, 10, 0].map((s) => clockTone(s, true))).toEqual(['calm', 'low', 'low', 'last', 'last']);
    expect(clockTone(5, false)).toBe('calm');
    expect(clockTone(null, true)).toBe('calm');
    const heard = new Set(Array.from({ length: 91 }, (_, s) => clockWords(s, true)).filter(Boolean));
    expect([...heard]).toEqual(['10 seconds left on your turn.', '30 seconds left on your turn.']);
    // Before the first turn there is no turn to run out of.
    expect(clockWords(9, true, true)).toBe('10 seconds left on your opening hand.');
    expect(clockWords(9, false, true)).toBe('');
  });
});

describe('whose move it is', () => {
  it('follows the phase', () => {
    expect(isYours(null)).toBe(false);
    expect(isYours({ phase: 'mulligan', mulliganDone: false, you: 'a', turn: 'b' })).toBe(true);
    expect(isYours({ phase: 'mulligan', mulliganDone: true })).toBe(false);
    expect(waitingOnThem({ phase: 'mulligan', mulliganDone: true })).toBe(true);
    expect(waitingOnThem({ phase: 'main', mulliganDone: true })).toBe(false);
    expect(isYours({ phase: 'main', you: 'a', turn: 'a' })).toBe(true);
    expect(isYours({ phase: 'over', you: 'a', turn: 'a' })).toBe(false);
  });

  it('offers what the server listed and nothing it did not', () => {
    const moves = openMoves({ legal: { play: ['x'], attackers: [{ id: 'y', targets: ['face', 'z'] }], end: true } });
    expect([...moves.play]).toEqual(['x']);
    expect([...moves.attackers.get('y')]).toEqual(['face', 'z']);
    expect(moves).toMatchObject({ end: true, rally: false });
    expect(openMoves({}).attackers.size).toBe(0);
  });

  it('says why a card stays in the hand, from a real table', () => {
    let state = start();
    for (const seat of ['a', 'b']) state = play(state, seat, { type: 'mulligan', toss: [] });
    const view = projectFor(state, 'a');
    const moves = openMoves(view);
    expect(view.self.hand.length).toBeGreaterThan(0);
    for (const card of view.self.hand) {
      const row = handState(card, view, moves);
      expect(row.open).toBe(view.legal.play.includes(card.instanceId));
      if (row.open) expect(row.why).toBe('');
      else expect(row.why).toBe(row.cost > view.self.energy ? `Needs ${row.cost} energy.` : 'Your side is full.');
    }
    const theirs = projectFor(state, 'b');
    for (const card of theirs.self.hand) expect(handState(card, theirs, openMoves(theirs)).why).toBe('');
  });
});

describe('what a move changed', () => {
  it('finds the new lines in a log that only keeps the last few', () => {
    expect(newLines(['a', 'b', 'c'], ['b', 'c', 'd'])).toEqual(['d']);
    expect(newLines(['a', 'a'], ['a', 'a', 'a'])).toEqual(['a']);
    expect(newLines(['a', 'b'], ['x', 'y'])).toEqual(['x', 'y']);
    expect(newLines([], ['x'])).toEqual(['x']);
    expect(newLines(['a'], ['a'])).toEqual([]);
  });

  it('floats a number off what was touched and nothing off what is gone', () => {
    const bear = (instanceId, currentHp) => ({ instanceId, currentHp, type: 'action' });
    const prev = { matchId: 'm', version: 4, self: { health: 20, field: [bear('mine', 5)] }, opponent: { health: 30, field: [bear('hit', 6), bear('dead', 1)] } };
    const next = { matchId: 'm', version: 5, self: { health: 22, field: [bear('mine', 5), bear('new', 3)] }, opponent: { health: 26, field: [bear('hit', 2)] } };
    expect(changes(prev, next).map(({ on, amount }) => [on, amount])).toEqual([['foe', -4], ['self', 2], ['hit', -4]]);
    expect(changes(prev, prev)).toEqual([]);
    expect(changes(prev, { ...next, matchId: 'other' })).toEqual([]);
    expect(changes(null, next)).toEqual([]);
  });
});

describe('everything fits', () => {
  it('a row of cards in its half of the felt, at any size', () => {
    for (const [w, h] of [[270, 110], [340, 170], [720, 260], [1000, 420]]) {
      for (const slots of [3, 4]) {
        const zoom = rowZoom(w, h, slots);
        if (zoom === 0.5) continue;
        expect((slots * CARD_W + (slots - 1) * ROW_GAP) * zoom, `${w} ${slots}`).toBeLessThanOrEqual(w);
        expect(CARD_H * zoom).toBeLessThanOrEqual(h);
      }
    }
    expect(rowZoom(0, 0, 3)).toBe(1);
  });

  it('a hand that keeps 44 pixels of every card for a finger', () => {
    for (const width of [304, 344, 374, 750]) {
      for (let count = 1; count <= 10; count += 1) {
        const zoom = handZoom(568);
        const { step, scroll } = fitHand(width, count, zoom);
        expect(step, `${width} ${count}`).toBeGreaterThanOrEqual(HAND_STRIP);
        if (!scroll && count > 1) expect(step * (count - 1) + CARD_W * zoom).toBeLessThanOrEqual(width + 0.01);
      }
    }
  });

  it('an opening hand of five, whatever is left of the felt', () => {
    for (const [w, h] of [[270, 250], [340, 380], [900, 300], [700, 600]]) {
      const { zoom, across } = mulliganFit(w, h, 5);
      const down = Math.ceil(5 / across);
      if (zoom <= 0.5) continue;
      expect(across * CARD_W * zoom + (across - 1) * 8, `${w}x${h}`).toBeLessThanOrEqual(w + 1);
      expect(down * CARD_H * zoom + (down - 1) * 8, `${w}x${h}`).toBeLessThanOrEqual(h + 1);
    }
  });

  it('and lays them in rows that look like a hand, not a leftover', () => {
    expect(mulliganFit(1000, 500, 5).across).toBe(5);
    for (const [w, h] of [[340, 532], [270, 250]]) expect(mulliganFit(w, h, 5).across, `${w}x${h}`).toBe(3);
  });

  it('a long name on a narrow strip, broken by the syllable', () => {
    const seen = (name) => softBreaks(name).replaceAll('\u00AD', '-');
    expect(seen('Hug With Consequences')).toBe('Hug With Con-se-quen-ces');
    expect(seen('Chainsmoke Chad')).toBe('Chains-moke Chad');
    expect(seen('Mama Mauls')).toBe('Mama Mauls');
    for (const card of ALL_CARDS) expect(softBreaks(card.name).replaceAll('\u00AD', '')).toBe(card.name);
  });

  it('a fan whose first and last cards are the furthest out', () => {
    const spots = Array.from({ length: 10 }, (_, i) => fanSpot(i, 10, 300, 90));
    expect(spots[0].x).toBeLessThan(spots[9].x);
    expect(fanZoom(260)).toBeLessThan(fanZoom(400));
    expect(fanZoom(100)).toBeGreaterThan(0.5);
  });
});

describe('what a player is told when the bar says no', () => {
  it('tells a refusal from a call that never arrived', () => {
    expect(moveNotice({ ok: false, error: 'unreachable' })).toBe(TABLE.unsent);
    expect(moveNotice({ ok: false, error: 'auth' })).toBe(TABLE.signedOut);
    expect(moveNotice({ ok: false, error: 'slow' })).toBe(SLOW_LINE);
    expect(moveNotice({ ok: false, error: 'illegal', message: 'Not that one.' })).toBe('Not that one.');
  });

  it('words an invite\'s refusal by its own code', () => {
    expect(acceptNotice({ error: 'taken' })).toBe(ACCEPT_REFUSED.taken);
    expect(acceptNotice({ error: 'unreachable' })).toBe(TABLE.unsent);
    expect(acceptNotice({ error: 'something' })).toBeTruthy();
    expect(createNotice({ error: 'deck', message: 'That deck has a card you do not own.' })).toBe('That deck has a card you do not own.');
    expect(createNotice({})).toBeTruthy();
  });

  it('takes a code out of the link it came in', () => {
    expect(codeFrom('  0a1b2c3d4e ')).toBe('0a1b2c3d4e');
    expect(codeFrom('https://example.test/?utm_source=x&pub=0a1b2c3d4e#top')).toBe('0a1b2c3d4e');
    expect(codeFrom(null)).toBe('');
  });
});
