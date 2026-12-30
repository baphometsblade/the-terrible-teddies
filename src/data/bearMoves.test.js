import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { ABILITY_LABELS } from '@/lib/abilities';
import { BOSS_CARD } from '@/lib/houseRules';
import { EFFECT_NAMES, GROWTH_MAX, moveFor, moveKind } from '@/lib/moves';
import { describeMove, moveRules, moveTag } from '@/lib/moveWords';
import { OWN_CONDITIONS } from '@/lib/moveStats';
import { BEAR_MOVES } from './bearMoves';
import { OPPONENT_GOONS } from './opponentRoster';

const bears = ALL_CARDS.filter((card) => card.type === 'action');
const crew = [...OPPONENT_GOONS, BOSS_CARD];
const rows = Object.entries(BEAR_MOVES);

const MOMENTS = ['arrive', 'dawn', 'dusk', 'swing', 'hit', 'face', 'kill', 'fall', 'friendIn', 'friendOut'];
const TABLE_CONDITIONS = ['outnumbered', 'quiet', 'idle'];
// These can come on the other side's turn, when "this turn" and "misses its
// next swing" would be over before they were worth anything.
const THEIR_TURN = ['hit', 'fall', 'friendOut'];

describe("every bear's move", () => {
  it('is there for every bear a player can hold and everyone in the crew, and for nobody else', () => {
    const ids = [...bears, ...crew].map((card) => String(card.id));
    expect(ids.filter((id) => !BEAR_MOVES[id])).toEqual([]);
    expect(rows.map(([id]) => id).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('leaves traps and specials alone', () => {
    for (const card of ALL_CARDS) if (card.type !== 'action') expect(moveFor(card)).toBeNull();
  });

  it('is not the same as anybody else\'s name, a card, or a word a card already prints', () => {
    const names = rows.map(([, move]) => move.name.toLowerCase());
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    const taken = new Set([...ALL_CARDS, ...crew].map((card) => card.name.toLowerCase()));
    for (const label of Object.values(ABILITY_LABELS)) taken.add(label.toLowerCase());
    expect(names.filter((name) => taken.has(name))).toEqual([]);
    const lines = rows.map(([, move]) => move.line);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it.each(rows)('%s fits its slots and says one plain sentence of rules', (_id, move) => {
    expect(move.name.length).toBeGreaterThan(2);
    expect(move.name.length).toBeLessThanOrEqual(24);
    expect(move.line.length).toBeGreaterThan(10);
    expect(move.line.length).toBeLessThanOrEqual(90);
    // The House does not shout, and house copy carries no long dash.
    expect(move.line).not.toMatch(/[!—–]/);
    const rules = moveRules(move);
    expect(rules).toMatch(/^[A-Z+].*\.$/);
    expect(rules).not.toMatch(/undefined|NaN|\s{2}|: \.|\.\./);
    expect(rules.length).toBeLessThanOrEqual(120);
    expect(moveTag(move)).toMatch(/^(Passive|Conditional|Activated, [1-4] energy)$/);
  });

  it.each(rows)('%s is a row the engine can play', (_id, move) => {
    const known = ['name', 'line', 'on', 'if', 'do', 'cost', 'once', 'max', 'might', 'pack', 'tough', 'versus', 'vs'];
    expect(Object.keys(move).filter((key) => !known.includes(key))).toEqual([]);
    const number = ['might', 'pack', 'tough', 'versus'].filter((key) => move[key] !== undefined);

    // One shape each: a number, a trigger or a press.
    expect([number.length > 0, !!move.on, !!move.cost].filter(Boolean)).toHaveLength(1);
    if (number.length) {
      expect(number).toHaveLength(1);
      expect(move[number[0]]).toBeGreaterThan(0);
      expect(move.do).toBeUndefined();
      expect(!!move.vs).toBe(number[0] === 'versus');
      if (move.vs) expect(['hurt', 'bigger']).toContain(move.vs);
      if (move.if) expect(Object.keys(OWN_CONDITIONS)).toContain(move.if);
      // A hit knows the bear it lands on, not the table round it.
      if (move.tough && move.if) expect(['hurt', 'whole']).toContain(move.if);
      return;
    }
    if (move.on) expect(MOMENTS).toContain(move.on);
    if (move.cost) {
      expect(move.if).toBeUndefined();
      expect(move.cost).toBeGreaterThanOrEqual(1);
      expect(move.cost).toBeLessThanOrEqual(4);
    }
    if (move.if) expect([...Object.keys(OWN_CONDITIONS), ...TABLE_CONDITIONS]).toContain(move.if);
    if (move.once) expect(move.cost).toBeTruthy();

    expect(move.do.length).toBeGreaterThanOrEqual(1);
    expect(move.do.length).toBeLessThanOrEqual(2);
    for (const [op, a, b] of move.do) {
      expect(EFFECT_NAMES).toContain(op);
      if (!['sit', 'hide', 'again', 'rouse'].includes(op)) expect(a).toBeGreaterThan(0);
      if (op === 'dmg') expect(['weakest', 'strongest', 'all', 'face', 'them']).toContain(b);
      if (op === 'sap') expect(['weakest', 'strongest', 'all', 'them']).toContain(b);
      if (op === 'sit') expect(['weakest', 'strongest', 'them']).toContain(a);
      if (['sit', 'surge', 'rouse', 'again', 'hide'].includes(op)) expect(THEIR_TURN).not.toContain(move.on);
      if (op === 'again') expect(move.on).toBe('kill');
      if (['mend', 'pad', 'pump', 'surge'].includes(op)) expect(['self', 'friends', 'all', 'best', 'worst', 'them']).toContain(b);
      const about = b === 'them' || a === 'them';
      if (about && ['mend', 'pad', 'pump', 'surge', 'rouse'].includes(op)) expect(move.on).toBe('friendIn');
      if (about && ['dmg', 'sap', 'sit'].includes(op)) expect(['swing', 'hit']).toContain(move.on);
    }
    // A bear that grows by itself stops somewhere.
    const grows = move.do.some(([op, , who]) => op === 'pump' && who === 'self');
    expect(!!move.max).toBe(grows);
    if (grows) expect(move.max).toBeLessThanOrEqual(GROWTH_MAX);
  });

  it('comes in all three kinds, a good number of each', () => {
    const count = { passive: 0, conditional: 0, activated: 0 };
    for (const bear of bears) count[moveKind(moveFor(bear))] += 1;
    for (const kind of Object.keys(count)) expect(count[kind], kind).toBeGreaterThanOrEqual(30);
  });

  it('is said whole for a screen reader', () => {
    expect(describeMove({ id: 84, type: 'action' })).toBe(
      'The Full Song (Activated, 2 energy): Their strongest bear misses its next swing.',
    );
    expect(describeMove({ id: 4, type: 'action' })).toBe(
      'One for the Window (Conditional): When it puts a bear down: this bear can swing again (once a turn).',
    );
    expect(describeMove({ id: 56, type: 'action' })).toBe(
      'Arms Folded (Passive): Takes 1 less from every swing, never less than 1.',
    );
    expect(describeMove({ id: 78, type: 'special' })).toBe('');
  });
});
