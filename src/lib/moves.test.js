import { describe, expect, it, vi } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { MAX_HAND_SIZE } from '@/components/GameBoard/turn';
import { BEAR_MOVES } from '@/data/bearMoves';
import { OPPONENT_GOONS } from '@/data/opponentRoster';
import { applyIntent, createMatch, legalIntents, matchRules } from '@/lib/combat/engine';
import { applyHouseIntent, createHouseFight } from '@/lib/houseBattle';
import { BOSS_CARD } from '@/lib/houseRules';
import {
  bestPress, describeCantMove, doMove, EFFECT_NAMES, moveFor, moveKind, onArrive, onDawn, onDusk, onFace, onSwing,
  pressMoves, readyMoves, stampMove, tallyMoves,
} from '@/lib/moves';
import { LOW_HP, moveOn, OWN_CONDITIONS } from '@/lib/moveStats';
import { moveRules } from '@/lib/moveWords';
import { canAttack, damageToCreatureHp, effectiveAttack, readyCreatures } from '@/utils/battleUtils';

// What a bear's own move does to a table, on tables small enough to work out by
// hand. The expected figures come from what the words on the card promise. The
// last part reads those words back, row by row, and holds the table to them.

// A copy of the book that takes rows of the test's own, so an effect no bear
// has today (or has only beside another) can be tried by itself.
vi.mock('@/data/bearMoves', async (importOriginal) => ({ BEAR_MOVES: { ...(await importOriginal()).BEAR_MOVES } }));

const REAL = Object.keys(BEAR_MOVES);
let rows = 0;
const book = (row) => {
  rows += 1;
  const id = `test-${rows}`;
  BEAR_MOVES[id] = { name: `Trick ${rows}`, line: 'Not in the game.', ...row };
  return id;
};

const freeze = (value) => {
  if (value && typeof value === 'object') Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

/** A bear as `[attack, HP]` or `[attack, HP left, of]`. `row` is the move it plays with. */
const bear = (name, [attack, hp, of = hp], row, extra = {}) => ({
  instanceId: name, name, type: 'action', ability: 'none', attack, currentHp: hp, defense: of, ...(row ? { move: book(row) } : {}), ...extra,
});
const TRAP = { instanceId: 'trap', name: 'trap', type: 'trap', ability: 'none', attack: 0, defense: 0, amount: 3 };

/** Two sides, frozen all the way down: a rule that writes on what it was handed throws. */
const table = (mine, theirs = [], me = {}, foe = {}) => freeze({
  me: { hp: 20, maxHp: 30, energy: 10, hand: [], deck: [], field: mine, ...me },
  foe: { hp: 20, maxHp: 30, field: theirs, ...foe },
});

const find = (after, name) => [...after.me.field, ...after.foe.field].find((card) => card.instanceId === name);
/** "attack/HP left/HP it can have", or "gone". */
const at = (after, ...names) => names.map((name) => {
  const card = find(after, name);
  return card ? `${card.attack}/${card.currentHp}/${card.defense}` : 'gone';
});
const who = (after) => after.fired.map((one) => one.id);

/** One press of a bear in the first seat that does `effects`, for 1 energy. */
const press = (effects, mine = [], theirs = [], me = {}, foe = {}, extra = {}) => (
  doMove(table([bear('actor', [2, 4], { cost: 1, do: effects }, extra), ...mine], theirs, me, foe), 'actor')
);

describe('who has a move', () => {
  it('is a bear with a row of its own, and nobody a word of the language happens to name', () => {
    expect(moveFor({ id: 4, type: 'action' })).toBe(BEAR_MOVES[4]);
    expect(moveFor({ id: '4' })).toBe(BEAR_MOVES[4]);
    for (const card of [null, undefined, {}, { id: 4, type: 'trap' }, { id: 4, type: 'special' }, { id: 'constructor', type: 'action' }]) {
      expect(moveFor(card)).toBeNull();
    }
  });

  it('is a bear the fight stamped, and only while it is stamped', () => {
    const card = freeze({ id: 4, type: 'action', name: 'Barry' });
    const stamped = stampMove(card);
    expect(stamped).toEqual({ ...card, move: '4' });
    expect(moveOn(stamped)).toBe(BEAR_MOVES[4]);
    expect(moveOn(card)).toBeNull();
    expect(moveOn({ ...card, move: 'nobody' })).toBeNull();
    expect(moveOn(undefined)).toBeNull();
    const trap = freeze({ id: 4, type: 'trap' });
    expect(stampMove(trap)).toBe(trap);
  });

  it('is one of three kinds, from the shape of the row', () => {
    const kinds = {
      passive: [{ might: 1 }, { pack: 1 }, { tough: 1 }, ...['dawn', 'dusk', 'swing', 'hit'].map((on) => ({ on, do: [] }))],
      conditional: [
        { might: 1, if: 'low' }, { versus: 1, vs: 'hurt' }, { on: 'dusk', if: 'idle', do: [] },
        ...['arrive', 'face', 'kill', 'fall', 'friendIn', 'friendOut'].map((on) => ({ on, do: [] })),
      ],
      activated: [{ cost: 1, do: [] }, { cost: 2, once: true, do: [] }],
    };
    for (const [kind, shapes] of Object.entries(kinds)) for (const row of shapes) expect(moveKind(row), JSON.stringify(row)).toBe(kind);
    expect(moveKind(null)).toBeNull();
  });
});

describe('the numbers', () => {
  const pal = bear('pal', [2, 2]);
  const might = (row, field = [], health = 20, extra = {}) => {
    const card = bear('actor', [3, 4], row, extra);
    return effectiveAttack(card, [card, ...field, TRAP], { health }) - 3;
  };
  const taken = (attack, row, hp = [2, 4]) => damageToCreatureHp(bear('foe', [attack, 9]), bear('actor', hp, row), []);
  const dealt = (row, hp, ability) => damageToCreatureHp(bear('actor', [3, 4], row), bear('foe', hp, null, { ability }), []);

  it('add attack while they are on, one for each other bear and none for a trap', () => {
    expect(might({ might: 2 })).toBe(2);
    expect(might({ might: 2, if: 'low' }, [], LOW_HP)).toBe(2);
    expect(might({ might: 2, if: 'low' }, [], LOW_HP + 1)).toBe(0);
    expect(might({ pack: 1 })).toBe(0);
    expect(might({ pack: 1 }, [pal, bear('mate', [1, 1])])).toBe(2);
    expect(might(null, [], 20, { surge: 2 })).toBe(2);
    expect(might({ might: 2 }, [], 20, { surge: 2 })).toBe(4);
  });

  it('take a point off a swing, and never make one of nothing', () => {
    expect([3, 2, 1, 0].map((attack) => taken(attack, { tough: 1 }))).toEqual([2, 1, 1, 0]);
    expect(taken(3, { tough: 1, if: 'whole' }, [2, 4, 4])).toBe(2);
    expect(taken(3, { tough: 1, if: 'whole' }, [2, 3, 4])).toBe(3);
    expect(taken(3, { tough: 1, if: 'hurt' }, [2, 3, 4])).toBe(2);
    expect(taken(3, { tough: 1, if: 'hurt' }, [2, 4, 4])).toBe(3);
  });

  it('hit some bears harder, after the Shield has had its half', () => {
    const wounded = { versus: 2, vs: 'hurt' };
    expect(dealt(wounded, [1, 4, 4])).toBe(3);
    expect(dealt(wounded, [1, 3, 4])).toBe(5);
    expect(dealt(wounded, [1, 3, 4], 'shield')).toBe(3);
    const bigger = { versus: 2, vs: 'bigger' };
    expect(dealt(bigger, [3, 4])).toBe(3);
    expect(dealt(bigger, [4, 4])).toBe(5);
  });
});

// Every effect by itself, each on a table where it is plain what it should do.
const EFFECT_TESTS = {
  dmg() {
    const theirs = [bear('big', [5, 6]), bear('small', [1, 3]), TRAP];
    expect(at(press([['dmg', 2, 'weakest']], [], theirs), 'big', 'small')).toEqual(['5/6/6', '1/1/3']);
    expect(at(press([['dmg', 2, 'strongest']], [], theirs), 'big', 'small')).toEqual(['5/4/6', '1/3/3']);
    expect(at(press([['dmg', 2, 'all']], [], theirs), 'big', 'small')).toEqual(['5/4/6', '1/1/3']);
    // It counts what was there to lose, and the rest does not spill on the face.
    const over = press([['dmg', 9, 'weakest']], [], theirs);
    expect(over.fired[0].did).toEqual([{ op: 'dmg', to: [{ id: 'small', name: 'small', n: 3 }] }]);
    expect(over.fired[0].down).toEqual([{ id: 'small', name: 'small' }]);
    expect([at(over, 'small'), over.foe.hp]).toEqual([['gone'], 20]);
    expect(press([['dmg', 2, 'face']], [], theirs).foe.hp).toBe(18);
    const last = press([['dmg', 5, 'face']], [], [], {}, { hp: 3 });
    expect([last.foe.hp, last.fired[0].did]).toEqual([0, [{ op: 'face', n: 3 }]]);
  },
  heal() {
    expect(press([['heal', 3]]).me.hp).toBe(23);
    const topped = press([['heal', 3]], [], [], { hp: 29 });
    expect([topped.me.hp, topped.fired[0].did]).toEqual([30, [{ op: 'heal', n: 1 }]]);
    expect(press([['heal', 3]], [], [], { hp: 30 })).toBeNull();
  },
  mend() {
    const mine = [bear('worst', [1, 1, 5]), bear('scratched', [1, 4, 5]), bear('unhurt', [1, 5])];
    expect(at(press([['mend', 2, 'worst']], mine), 'worst', 'scratched')).toEqual(['1/3/5', '1/4/5']);
    const all = press([['mend', 2, 'all']], mine);
    expect(at(all, 'worst', 'scratched', 'unhurt')).toEqual(['1/3/5', '1/5/5', '1/5/5']);
    expect(all.fired[0].did[0].to.map(({ id, n }) => [id, n])).toEqual([['worst', 2], ['scratched', 1]]);
    expect(press([['mend', 2, 'all']], [bear('unhurt', [1, 5])])).toBeNull();
  },
  pad() {
    expect(at(press([['pad', 2, 'friends']], [bear('pal', [1, 1, 3])]), 'actor', 'pal')).toEqual(['2/4/4', '1/3/5']);
    expect(at(press([['pad', 1, 'self']]), 'actor')).toEqual(['2/5/5']);
    expect(press([['pad', 2, 'friends']])).toBeNull();
  },
  pump() {
    const mine = [bear('pal', [1, 3]), bear('champ', [4, 3])];
    expect(at(press([['pump', 1, 'best']], mine), 'actor', 'pal', 'champ')).toEqual(['2/4/4', '1/3/3', '5/3/3']);
    expect(at(press([['pump', 1, 'friends']], mine), 'actor', 'pal', 'champ')).toEqual(['2/4/4', '2/3/3', '5/3/3']);
    expect(at(press([['pump', 1, 'all']], mine), 'actor', 'pal', 'champ')).toEqual(['3/4/4', '2/3/3', '5/3/3']);
    // It is for good.
    expect(readyCreatures(press([['pump', 1, 'self']]).me.field)[0].attack).toBe(3);
  },
  surge() {
    const mine = [bear('pal', [1, 3]), bear('spent', [6, 3], null, { hasAttacked: true })];
    const after = press([['surge', 2, 'friends']], mine);
    expect([find(after, 'pal').surge, find(after, 'spent').surge]).toEqual([2, undefined]);
    // The strongest of the ones that can still use it.
    const best = press([['surge', 2, 'best']], mine);
    expect(best.fired[0].did[0].to.map((to) => to.id)).toEqual(['pal']);
    expect(effectiveAttack(find(best, 'pal'), best.me.field)).toBe(3);
    // A second one goes on top of the first.
    const more = press([['surge', 1, 'best']], [bear('pal', [1, 3], null, { surge: 2 })]);
    expect(effectiveAttack(find(more, 'pal'), more.me.field)).toBe(4);
    // It is for this turn.
    const next = readyCreatures(best.me.field).find((card) => card.instanceId === 'pal');
    expect(effectiveAttack(next, best.me.field)).toBe(1);
    expect(press([['surge', 2, 'self']], [], [], {}, {}, { hasAttacked: true })).toBeNull();
  },
  sap() {
    const theirs = [bear('big', [5, 6]), bear('small', [1, 3]), bear('harmless', [0, 2]), TRAP];
    expect(at(press([['sap', 2, 'strongest']], [], theirs), 'big', 'small')).toEqual(['3/6/6', '1/3/3']);
    const all = press([['sap', 2, 'all']], [], theirs);
    expect(at(all, 'big', 'small', 'harmless')).toEqual(['3/6/6', '0/3/3', '0/2/2']);
    expect(all.fired[0].did[0].to.map(({ id, n }) => [id, n])).toEqual([['big', 2], ['small', 1]]);
    expect(press([['sap', 2, 'all']], [], [bear('harmless', [0, 2])])).toBeNull();
  },
  sit() {
    const theirs = [bear('big', [5, 6]), bear('small', [1, 3]), TRAP];
    const after = press([['sit', 'strongest']], [], theirs);
    expect(canAttack(find(after, 'big'))).toBe(false);
    expect(canAttack(find(after, 'small'))).toBe(true);
    expect(canAttack(find(press([['sit', 'weakest']], [], theirs), 'small'))).toBe(false);
    // One that is missing its next swing already is passed over for the next.
    const out = [{ hungover: true }, { kissed: true }];
    for (const flags of out) {
      const second = press([['sit', 'strongest']], [], [bear('big', [5, 6], null, flags), bear('small', [1, 3])]);
      expect(second.fired[0].did).toEqual([{ op: 'sit', to: [{ id: 'small', name: 'small' }] }]);
      expect(press([['sit', 'strongest']], [], [bear('big', [5, 6], null, flags)])).toBeNull();
    }
  },
  hide() {
    expect(find(press([['hide']]), 'actor').stealthActive).toBe(true);
    expect(press([['hide']], [], [], {}, {}, { stealthActive: true })).toBeNull();
  },
  again() {
    const swung = { hasAttacked: true };
    const after = press([['again']], [], [], {}, {}, swung);
    expect(canAttack(find(after, 'actor'))).toBe(true);
    expect(press([['again']])).toBeNull();
    // Once a turn, and there again on the next.
    const second = { ...find(after, 'actor'), hasAttacked: true, moveUsed: undefined };
    expect(doMove(table([second]), 'actor')).toBeNull();
    const [rested] = readyCreatures([second]);
    expect(doMove(table([{ ...rested, hasAttacked: true }]), 'actor')).not.toBeNull();
  },
  rouse() {
    const mine = [
      bear('fresh', [1, 3], null, { summoningSick: true }), bear('hungover', [1, 3], null, { hungover: true }),
      bear('kissed', [1, 3], null, { kissed: true }), bear('spent', [1, 3], null, { hasAttacked: true, hungover: true }),
    ];
    const after = press([['rouse', 'friends']], mine);
    expect(mine.map((card) => canAttack(find(after, card.instanceId)))).toEqual([true, true, true, false]);
    // One that has had its swing is left to sleep.
    expect(find(after, 'spent').hungover).toBe(true);
    expect(after.fired[0].did[0].to.map((to) => to.id)).toEqual(['fresh', 'hungover', 'kissed']);
    expect(press([['rouse', 'friends']], [bear('ready', [1, 3])])).toBeNull();
  },
  draw() {
    const cards = (n) => Array.from({ length: n }, (_, i) => ({ instanceId: `c${i}` }));
    const deck = cards(4);
    const two = press([['draw', 2]], [], [], { deck });
    expect([two.me.hand, two.me.deck, two.fired[0].did]).toEqual([deck.slice(0, 2), deck.slice(2), [{ op: 'draw', n: 2 }]]);
    const nearly = press([['draw', 2]], [], [], { deck, hand: cards(MAX_HAND_SIZE - 1) });
    expect([nearly.me.hand.length, nearly.me.deck.length]).toEqual([MAX_HAND_SIZE, 3]);
    expect(press([['draw', 2]], [], [], { deck, hand: cards(MAX_HAND_SIZE) })).toBeNull();
    expect(press([['draw', 1]])).toBeNull();
    // Chuck has a deck and no hand to draw it into.
    expect(press([['draw', 1]], [], [], { deck, hand: undefined })).toBeNull();
  },
  cut() {
    expect(press([['cut', 1]]).foe.cut).toBe(1);
    expect(press([['cut', 2]], [], [], {}, { cut: 1 }).foe.cut).toBe(3);
  },
};

describe('what each effect does', () => {
  it('is tried here for every effect there is', () => {
    expect(Object.keys(EFFECT_TESTS).sort()).toEqual([...EFFECT_NAMES].sort());
  });

  it.each(Object.entries(EFFECT_TESTS))('%s', (_op, run) => run());

  it('grows a bear up to its limit and then has nothing left to do', () => {
    const card = bear('actor', [2, 4], { on: 'dusk', do: [['pump', 2, 'self']], max: 3 });
    let now = table([card]);
    const attack = [];
    for (let turn = 0; turn < 4; turn += 1) {
      const after = onDusk(now);
      attack.push(find(after, 'actor').attack);
      now = table(readyCreatures(after.me.field));
    }
    expect(attack).toEqual([4, 5, 5, 5]);
    expect(onDusk(now).fired).toEqual([]);
    // A press past the limit is refused, and keeps its energy.
    const pressed = bear('actor', [2, 4], { cost: 1, do: [['pump', 1, 'self']], max: 1 }, { moveGrowth: 1 });
    expect(doMove(table([pressed]), 'actor')).toBeNull();
  });
});

describe('whom it lands on', () => {
  it('breaks a tie by the other figure, then by the seat', () => {
    const theirs = [bear('meek', [1, 3]), bear('mean', [4, 3]), bear('thick', [4, 6])];
    const first = (effect, field) => press([effect], [], field).fired[0].did[0].to[0].id;
    expect(first(['dmg', 1, 'weakest'], theirs)).toBe('mean');
    expect(first(['dmg', 1, 'strongest'], theirs)).toBe('mean');
    expect(first(['dmg', 1, 'weakest'], [bear('left', [2, 2]), bear('right', [2, 2])])).toBe('left');
  });

  it('never picks a bear in hiding or a trap', () => {
    const hidden = bear('hidden', [9, 1], null, { stealthActive: true });
    for (const target of ['weakest', 'strongest', 'all']) {
      for (const effect of [['dmg', 1, target], ['sap', 1, target], ['sit', target]]) {
        expect(press([effect], [], [hidden, TRAP]), effect.join()).toBeNull();
        const after = press([effect], [], [hidden, TRAP, bear('seen', [2, 5])]);
        expect(after.fired[0].did[0].to.map((to) => to.id), effect.join()).toEqual(['seen']);
      }
    }
  });

  it('finds the bear that swung even when it swung from hiding', () => {
    const swinger = bear('swinger', [3, 5], null, { stealthActive: true, hasAttacked: true });
    const sore = bear('sore', [1, 4], { on: 'hit', do: [['dmg', 2, 'them']] });
    expect(at(onSwing(table([swinger], [sore]), swinger, sore), 'swinger')).toEqual(['3/3/5']);
  });

  it('counts the most wounded by what is missing, itself included, and the best among the others', () => {
    const mine = [bear('low', [1, 1, 2]), bear('dented', [1, 5, 9])];
    expect(press([['mend', 1, 'worst']], mine).fired[0].did[0].to[0].id).toBe('dented');
    const self = doMove(table([bear('actor', [9, 1, 9], { cost: 1, do: [['mend', 1, 'worst'], ['pump', 1, 'best']] }), ...mine]), 'actor');
    expect(self.fired[0].did.map((row) => row.to[0].id)).toEqual(['actor', 'low']);
  });
});

describe('when it goes off', () => {
  const HEAL = [['heal', 1]];
  // Everybody on both sides waits for the same moment, so each test says who
  // the moment was for and who only watched.
  const all = (on, extra = {}) => ({
    mine: [bear('actor', [2, 5], { on, do: HEAL }, extra), bear('pal', [2, 5], { on, do: HEAL })],
    theirs: [bear('foe', [2, 5], { on, do: HEAL }), bear('other', [2, 5], { on, do: HEAL })],
  });
  const without = (field, name) => field.filter((card) => card.instanceId !== name);
  const swing = (on, { down = false } = {}) => {
    const { mine, theirs } = all(on, { hasAttacked: true });
    return who(onSwing(table(mine, down ? without(theirs, 'foe') : theirs), mine[0], theirs[0]));
  };

  it('for the bear that sits down, and for the friends who see it', () => {
    const { mine, theirs } = all('arrive');
    expect(who(onArrive(table(mine, theirs), 'actor'))).toEqual(['actor']);
    const seen = all('friendIn');
    expect(who(onArrive(table(seen.mine, seen.theirs), 'actor'))).toEqual(['pal']);
  });

  it('for a swing at a bear: the one that swung, and the one it hit', () => {
    expect(swing('swing')).toEqual(['actor']);
    expect(swing('hit')).toEqual(['foe']);
    for (const on of ['kill', 'fall', 'friendOut', 'face', 'arrive', 'dawn', 'dusk']) expect(swing(on), on).toEqual([]);
  });

  it('for a swing that puts it down: who did it, who went and who is left there', () => {
    expect(swing('kill', { down: true })).toEqual(['actor']);
    expect(swing('fall', { down: true })).toEqual(['foe']);
    expect(swing('friendOut', { down: true })).toEqual(['other']);
    // It still answers the swing that did it.
    expect(swing('hit', { down: true })).toEqual(['foe']);
  });

  it('for a swing at the face', () => {
    for (const on of ['swing', 'face']) {
      const { mine } = all(on, { hasAttacked: true });
      expect(who(onFace(table(mine), mine[0])), on).toEqual(['actor']);
    }
    const { mine } = all('kill');
    expect(onFace(table(mine), mine[0]).fired).toEqual([]);
  });

  it('for a whole side as its turn starts and ends, in the order they sit', () => {
    for (const [on, hook] of [['dawn', onDawn], ['dusk', onDusk]]) {
      const { mine, theirs } = all(on);
      expect(who(hook(table([...mine, TRAP], theirs))), on).toEqual(['actor', 'pal']);
    }
    const { mine } = all('dawn');
    expect(onDusk(table(mine)).fired).toEqual([]);
  });

  it('not for a bear that waits to be pressed, nor for a press on one that does not', () => {
    const waits = bear('actor', [2, 4], { cost: 1, do: HEAL });
    for (const hook of [onDawn, onDusk, (now) => onArrive(now, 'actor'), (now) => onFace(now, waits)]) {
      expect(hook(table([waits])).fired).toEqual([]);
    }
    expect(doMove(table([bear('actor', [2, 4], { on: 'dawn', do: HEAL })]), 'actor')).toBeNull();
  });

  it('for nobody in a fight dealt before there were moves', () => {
    const [a, b] = [bear('a', [2, 4]), bear('b', [2, 4])].map((card) => ({ ...card, id: 4 }));
    const now = table([a], [b]);
    for (const after of [onDawn(now), onDusk(now), onArrive(now, 'a'), onFace(now, a), onSwing(now, a, b)]) {
      expect(after.fired).toEqual([]);
      expect([after.me, after.foe]).toEqual([now.me, now.foe]);
    }
    expect([readyMoves(now), doMove(now, 'a'), bestPress(now)]).toEqual([[], null, null]);
  });

  it('for the last bear standing when its own swing had the only move on the table', () => {
    const gone = bear('gone', [1, 1], { on: 'fall', do: [['dmg', 1, 'weakest']] });
    const swinger = bear('swinger', [3, 5]);
    expect(at(onSwing(table([swinger], []), swinger, gone), 'swinger')).toEqual(['3/4/5']);
  });
});

describe('what it waits for', () => {
  const others = (n) => Array.from({ length: n }, (_, i) => bear(`pal${i}`, [1, 1]));
  // Each condition as [a table it holds on, the nearest one it does not].
  const HOLDS = {
    hurt: [{ hp: [2, 3, 4] }, { hp: [2, 4, 4] }],
    whole: [{ hp: [2, 4, 4] }, { hp: [2, 3, 4] }],
    alone: [{ mine: [TRAP] }, { mine: others(1) }],
    company: [{ mine: others(1) }, { mine: [TRAP] }],
    crowd: [{ mine: others(2) }, { mine: [...others(1), TRAP] }],
    low: [{ health: LOW_HP }, { health: LOW_HP + 1 }],
    outnumbered: [{ theirs: others(2) }, { theirs: [...others(1), TRAP] }],
    quiet: [{ theirs: [TRAP] }, { theirs: [bear('hidden', [1, 1], null, { stealthActive: true })] }],
    idle: [{}, { extra: { hasAttacked: true } }],
  };
  const goes = (name, { hp = [2, 4], mine = [], theirs = [], health = 20, extra = {} }) => (
    onDusk(table([bear('actor', hp, { on: 'dusk', if: name, do: [['heal', 1]] }, extra), ...mine], theirs, { hp: health })).fired.length > 0
  );

  it('is tried here for every condition there is', () => {
    const used = REAL.map((id) => BEAR_MOVES[id].if).filter(Boolean);
    expect([...Object.keys(OWN_CONDITIONS), ...used].filter((name) => !HOLDS[name])).toEqual([]);
  });

  it.each(Object.entries(HOLDS))('%s', (name, [on, off]) => {
    expect([goes(name, on), goes(name, off)]).toEqual([true, false]);
  });

  it('is asked again as each move goes off, not once for them all', () => {
    // The first heal takes the owner over the line the second one waits under.
    const row = { on: 'dusk', if: 'low', do: [['heal', 2]] };
    const after = onDusk(table([bear('first', [1, 1], row), bear('second', [1, 1], row)], [], { hp: LOW_HP }));
    expect([who(after), after.me.hp]).toEqual([['first'], LOW_HP + 2]);
  });
});

describe('the order things happen in', () => {
  it('is the swing, the kill, the answer, the going down, and the ones left to see it', () => {
    const does = (on) => ({ on, do: [['heal', 1]] });
    // One bear has one move, so the same swing is played once for each.
    const mine = (on) => bear('actor', [3, 5], does(on), { hasAttacked: true });
    const gone = (on) => bear('gone', [1, 1], does(on));
    const left = bear('left', [1, 5], does('friendOut'));
    for (const own of ['swing', 'kill']) {
      for (const theirs of ['hit', 'fall']) {
        expect(who(onSwing(table([mine(own)], [left]), mine(own), gone(theirs))), `${own} ${theirs}`).toEqual(['actor', 'gone', 'left']);
      }
    }
  });

  it('takes the fallen off the table before the next move, and lets each do what it goes down with', () => {
    const swinger = bear('swinger', [3, 1], { on: 'fall', do: [['dmg', 1, 'weakest']] }, { hasAttacked: true });
    const gone = bear('gone', [1, 1], { on: 'fall', do: [['dmg', 1, 'weakest']] });
    const frail = bear('frail', [1, 1], { on: 'fall', do: [['dmg', 2, 'face']] });
    const after = onSwing(table([swinger], [frail]), swinger, gone);
    expect(after.fired.map((one) => [one.id, one.down.map((card) => card.id)])).toEqual([['gone', ['swinger']], ['swinger', ['frail']], ['frail', []]]);
    expect([after.me.field, after.foe.field, after.me.hp]).toEqual([[], [], 18]);
    // Whose each one was, told from the side that swung, and the table as it stood after each.
    expect(after.fired.map((one) => one.mine)).toEqual([false, true, false]);
    expect(after.fired.map(({ table: { me, foe } }) => [me.field.length, foe.field.length, me.hp])).toEqual([[0, 1, 20], [0, 0, 20], [0, 0, 18]]);
  });

  it('gives a bear one go for each friend that goes down, so nothing can go round for ever', () => {
    const thorn = (name) => bear(name, [1, 9], { on: 'friendOut', do: [['dmg', 1, 'all']] });
    const crumbs = (side) => [1, 2, 3].map((n) => bear(`${side}${n}`, [1, n]));
    const swinger = bear('swinger', [1, 9]);
    const after = onSwing(table([swinger, thorn('a'), ...crumbs('m')], [thorn('b'), ...crumbs('t')]), swinger, bear('gone', [1, 1]));
    // One lost to the swing, then one a side each time either of them hits everybody.
    expect(who(after)).toEqual(['b', 'a', 'b', 'a', 'b', 'a', 'b']);
    expect([after.me.field, after.foe.field].map((field) => field.map((card) => card.instanceId))).toEqual([['swinger', 'a'], ['b']]);
    // Two that go down together are two friends down.
    const both = onDawn(table([bear('slam', [1, 1], { on: 'dawn', do: [['dmg', 1, 'all']] })], [bear('x', [1, 1]), bear('y', [1, 1]), bear('left', [1, 5], { on: 'friendOut', do: [['heal', 1]] })]));
    expect(who(both)).toEqual(['slam', 'left', 'left']);
    expect(both.foe.hp).toBe(22);
  });

  it('counts the badge, with what the rest of the side adds, when it looks for the strongest', () => {
    // The Royal one prints 3 and shows 3. The one beside it prints 3 and shows 4.
    const court = [bear('queen', [3, 9], null, { ability: 'royal' }), bear('page', [3, 9])];
    expect(press([['dmg', 1, 'strongest']], [], court).fired[0].did[0].to[0].id).toBe('page');
    expect(press([['dmg', 1, 'strongest']], [], court.slice(0, 1)).fired[0].did[0].to[0].id).toBe('queen');
    // Its own standing move counts too, and so does the health that sets it off.
    const drunk = [bear('dull', [3, 2]), bear('late', [2, 9], { might: 3, if: 'low' })];
    const at = (hp) => press([['sit', 'strongest']], [], drunk, {}, { hp })?.fired[0].did[0].to[0].id;
    expect([at(20), at(3)]).toEqual(['dull', 'late']);
  });

  it('stops the moment a side has no health left', () => {
    const slap = (name, on) => bear(name, [1, 1], { on, do: [['dmg', 1, 'face']] });
    const nurse = (name, on) => bear(name, [1, 1], { on, do: [['heal', 1]] });
    const won = onDawn(table([slap('first', 'dawn'), nurse('second', 'dawn')], [], {}, { hp: 1 }));
    expect([won.foe.hp, won.me.hp, who(won)]).toEqual([0, 20, ['first']]);
    // Whoever's turn it is: the bear that was hit can end it for the one that swung.
    const swinger = bear('swinger', [1, 1]);
    const lost = onSwing(table([swinger], [nurse('nurse', 'friendOut')], { hp: 1 }), swinger, slap('gone', 'fall'));
    expect([lost.me.hp, lost.foe.hp, who(lost)]).toEqual([0, 20, ['gone']]);
  });

  it('does two effects in the order they are written, and counts the ones that came to something', () => {
    const after = press([['dmg', 1, 'weakest'], ['dmg', 1, 'weakest']], [], [bear('a', [1, 2]), bear('b', [1, 3])]);
    expect(at(after, 'a', 'b')).toEqual(['gone', '1/3/3']);
    const half = press([['heal', 2], ['dmg', 1, 'weakest']]);
    expect(half.fired[0].did).toEqual([{ op: 'heal', n: 2 }]);
  });
});

describe('a press', () => {
  const row = { cost: 2, do: [['heal', 1]] };

  it('costs its price, marks the bear, and is there again next turn', () => {
    const after = doMove(table([bear('actor', [2, 4], row)]), 'actor');
    expect([after.me.energy, after.me.hp, find(after, 'actor').moveUsed]).toEqual([8, 21, 'turn']);
    expect(doMove(after, 'actor')).toBeNull();
    expect(doMove(table(readyCreatures(after.me.field)), 'actor')).not.toBeNull();
  });

  it('is gone for the night when the card says once a fight', () => {
    const after = doMove(table([bear('actor', [2, 4], { ...row, once: true })]), 'actor');
    const [later] = readyCreatures(readyCreatures(after.me.field));
    expect(later.moveUsed).toBe('fight');
    expect(doMove(table([later]), 'actor')).toBeNull();
  });

  // The first reason that holds is the one that is given.
  it.each([
    ['nothing to press', { does: null }, 'Nothing to press'],
    ['a move that comes round by itself', { does: { on: 'dawn', do: [['heal', 1]] } }, 'Nothing to press'],
    ['spent for the fight', { moveUsed: 'fight', summoningSick: true }, 'Once was enough'],
    ['spent this turn', { moveUsed: 'turn', kissed: true }, 'Give it a minute'],
    ['only just sat down', { summoningSick: true, hungover: true }, 'Still finding the floor'],
    ['only just sat down, and in a hurry', { summoningSick: true, ability: 'rush' }, 'Still finding the floor'],
    ['kissed', { kissed: true, hungover: true }, 'Still blushing'],
    ['hungover', { hungover: true, energy: 0 }, 'Sleeping it off'],
    ['short of energy', { energy: 1 }, 'Not enough energy!'],
  ])('is refused in words: %s', (_why, { does = row, energy = 10, ...flags }, title) => {
    const card = bear('actor', [2, 4], does, { name: 'Actor', ...flags });
    const refused = describeCantMove(card, { energy });
    expect(refused.title).toBe(title);
    expect(refused.description).toMatch(/^[A-Z].*\.$/);
    expect(refused.description).not.toMatch(/undefined|null|\s{2}/);
    if (title === 'Not enough energy!') expect(refused.description).toContain('costs 2. You have 1.');
    const now = table([card], [], { energy });
    expect(doMove(now, 'actor')).toBeNull();
    expect(readyMoves(now)).toEqual([]);
  });

  it('is allowed from a bear that has swung, or one in hiding, with exactly the energy', () => {
    const card = bear('actor', [2, 4], row, { hasAttacked: true, stealthActive: true });
    expect(describeCantMove(card, { energy: 2 })).toBeNull();
    expect(doMove(table([card], [], { energy: 2 }), 'actor').me.energy).toBe(0);
  });

  it('that would change nothing is refused and costs nothing, and one that is not there is too', () => {
    const now = table([bear('actor', [2, 4], row)], [], { hp: 30 });
    expect(describeCantMove(now.me.field[0], now.me)).toBeNull();
    expect(doMove(now, 'actor')).toBeNull();
    expect(readyMoves(now)).toEqual([]);
    expect(doMove(now, 'nobody')).toBeNull();
    expect(doMove(table([TRAP]), 'trap')).toBeNull();
  });

  it('sets off what it brings about', () => {
    const gone = bear('gone', [1, 1], { on: 'fall', do: [['dmg', 2, 'face']] });
    const after = press([['dmg', 1, 'weakest']], [], [gone]);
    expect([who(after), after.me.hp]).toEqual([['actor', 'gone'], 18]);
  });
});

describe('Chuck, choosing what to press', () => {
  const slap = (name, n, cost = 1) => bear(name, [1, 3], { cost, do: [['dmg', n, 'face']] });
  const heal = bear('heal', [1, 3], { cost: 1, do: [['heal', 9]] });

  it('takes the win when there is one, whatever else is on offer', () => {
    const best = bestPress(table([heal, slap('winner', 2)], [bear('foe', [9, 9])], { hp: 5 }, { hp: 2 }));
    expect([best.fired[0].id, best.foe.hp]).toEqual(['winner', 0]);
  });

  it('takes the better of two, and nothing when nothing helps', () => {
    expect(bestPress(table([slap('small', 1), slap('large', 3)])).fired[0].id).toBe('large');
    const idle = bear('idle', [1, 3], { cost: 1, do: [['draw', 1]] });
    expect(readyMoves(table([idle], [], { deck: [TRAP] }))).toHaveLength(1);
    expect(bestPress(table([idle], [], { deck: [TRAP] }))).toBeNull();
  });

  it('presses nothing on Easy, goes down the line on Normal and picks on Hard, while the energy lasts', () => {
    const now = table([slap('small', 1), slap('large', 3)], [], { energy: 1 });
    expect(pressMoves(now, 'easy')).toEqual({ me: now.me, foe: now.foe, fired: [] });
    expect(who(pressMoves(now, 'normal'))).toEqual(['small']);
    expect(who(pressMoves(now, 'hard'))).toEqual(['large']);
    const rich = pressMoves(table(now.me.field), 'hard');
    expect([who(rich), rich.me.energy, rich.foe.hp]).toEqual([['large', 'small'], 8, 16]);
  });

  it('never presses its own side out of the fight, on Normal or on Hard', () => {
    // It would drop the friend of a bear that takes it out on whoever did it.
    const list = bear('list', [1, 5], { on: 'friendOut', do: [['dmg', 2, 'face']] });
    const now = (hp) => table([bear('hand', [1, 1], { cost: 1, do: [['dmg', 1, 'weakest']] })], [bear('gone', [1, 1]), list], { hp });
    expect(who(doMove(now(2), 'hand'))).toEqual(['hand', 'list']);
    for (const how of ['normal', 'hard']) {
      expect(pressMoves(now(2), how).fired, how).toEqual([]);
      expect(who(pressMoves(now(5), how)), how).toEqual(['hand', 'list']);
    }
  });

  it('stops once it is won', () => {
    expect(who(pressMoves(table([slap('a', 2), slap('b', 2)], [], {}, { hp: 2 }), 'normal'))).toEqual(['a']);
  });
});

describe('what it adds to the count of the fight', () => {
  it('is damage to bears and faces, health got back, and what a face lost, each to the side whose bear did it', () => {
    const swinger = bear('swinger', [3, 5], { on: 'swing', do: [['dmg', 2, 'face'], ['heal', 1]] }, { hasAttacked: true });
    const sore = bear('sore', [1, 9], { on: 'hit', do: [['dmg', 3, 'them'], ['heal', 2]] });
    const { fired } = onSwing(table([swinger], [sore]), swinger, sore);
    expect(tallyMoves(fired)).toEqual({ me: { dealt: 2, healed: 1, face: 2 }, foe: { dealt: 3, healed: 2, face: 0 } });
  });

  it('is only what really landed, and never health a bear got back', () => {
    const after = press([['dmg', 5, 'all'], ['mend', 2, 'all']], [bear('pal', [1, 1, 3])], [bear('a', [1, 2]), bear('b', [1, 1])]);
    expect(tallyMoves(after.fired)).toEqual({ me: { dealt: 3, healed: 0, face: 0 }, foe: { dealt: 0, healed: 0, face: 0 } });
    expect(tallyMoves([])).toEqual({ me: { dealt: 0, healed: 0, face: 0 }, foe: { dealt: 0, healed: 0, face: 0 } });
  });
});

// "This turn", "its next swing", "until your next turn", "their next turn" are
// promises about later, so they are asked of the two engines that count turns.
describe('how long it lasts', () => {
  const quiet = (name) => ({ ...bear(name, [1, 1]), id: name, cost: 9 });
  const deck = Array.from({ length: 10 }, (_, i) => quiet(`card${i}`));

  describe('in Pub Brawl', () => {
    const seated = (mine, theirs) => {
      let state = createMatch({ seed: 3, deckA: deck, deckB: deck, nameA: 'Ann', nameB: 'Bob', rules: matchRules(null), first: 'a' });
      for (const seat of ['a', 'b']) state = applyIntent(state, { seat, intent: { type: 'mulligan', toss: [] } }).state;
      state.seats.a.field = mine;
      state.seats.b.field = theirs;
      return state;
    };
    const go = (state, type, instanceId) => {
      const next = applyIntent(state, { seat: state.turn, intent: { type, instanceId } });
      expect(next.ok, `${type} ${next.error}`).toBe(true);
      return next.state;
    };
    const swingers = (state) => legalIntents(state, state.turn).attackers.map((one) => one.id);
    const pressed = (effects, theirs = [bear('foe', [2, 9])]) => (
      go(seated([bear('actor', [2, 9], { cost: 1, do: effects })], theirs), 'move', 'actor')
    );

    it('misses its next swing, and has the one after', () => {
      const theirs = go(pressed([['sit', 'strongest']]), 'end');
      expect(swingers(theirs)).toEqual([]);
      expect(swingers(go(go(theirs, 'end'), 'end'))).toEqual(['foe']);
    });

    it('cannot be targeted until your next turn', () => {
      const theirs = go(pressed([['hide']]), 'end');
      expect(legalIntents(theirs, 'b').attackers).toEqual([{ id: 'foe', targets: ['face'] }]);
      const back = go(go(go(theirs, 'end'), 'end'), 'end');
      expect(back.turn).toBe('a');
      expect(legalIntents(go(back, 'end'), 'b').attackers).toEqual([{ id: 'foe', targets: ['actor'] }]);
    });

    it('has the attack this turn and not the next', () => {
      const now = pressed([['surge', 2, 'self']]);
      const [mine] = now.seats.a.field;
      expect(effectiveAttack(mine, now.seats.a.field)).toBe(4);
      const [later] = go(go(now, 'end'), 'end').seats.a.field;
      expect(effectiveAttack(later, [later])).toBe(2);
    });

    it('has less energy next turn, once', () => {
      const energy = (state) => { const next = go(state, 'end'); return [next.seats.b.energy, go(go(next, 'end'), 'end').seats.b.energy]; };
      const [usual, after] = energy(seated([bear('actor', [2, 9])], []));
      expect(energy(pressed([['cut', 2]], []))).toEqual([usual - 2, after]);
    });
  });

  describe('in a house fight', () => {
    const seated = (mine, theirs) => {
      const state = applyHouseIntent(createHouseFight({ seed: 3, playerCards: deck, opponentCards: deck }), { t: 'mulligan', toss: [] }).state;
      return {
        ...state,
        fatigueFromTurn: 99,
        player: { ...state.player, field: mine },
        // Nothing left to play, so what he does is swing.
        opponent: { ...state.opponent, field: theirs, deck: [] },
      };
    };
    const go = (state, intent) => {
      const next = applyHouseIntent(state, intent);
      expect(next.ok, `${intent.t} ${next.reason}`).toBe(true);
      return next.state;
    };
    const end = (state) => go(state, { t: 'end' });
    const pressed = (effects) => go(seated([bear('actor', [2, 9], { cost: 1, do: effects })], [bear('foe', [2, 9])]), { t: 'move', i: 'actor' });
    const hp = (state) => state.player.field[0].currentHp;

    it('Chuck\'s bear misses its next swing, and has the one after', () => {
      const once = end(pressed([['sit', 'strongest']]));
      expect(hp(once)).toBe(9);
      expect(hp(end(once))).toBe(7);
    });

    it('yours misses its next swing, and has the one after', () => {
      const lover = bear('foe', [2, 9], { on: 'swing', do: [['sit', 'them']] });
      const once = end(seated([bear('actor', [2, 9])], [lover]));
      expect([hp(once), canAttack(once.player.field[0])]).toEqual([7, false]);
      const alone = end({ ...once, opponent: { ...once.opponent, field: [] } });
      expect(canAttack(alone.player.field[0])).toBe(true);
    });

    it('cannot be targeted until your next turn, on either side of the table', () => {
      const once = end(pressed([['hide']]));
      expect([hp(once), once.player.hp]).toEqual([9, 28]);
      expect(hp(end(once))).toBe(7);
      const shy = bear('foe', [2, 9], { on: 'dusk', do: [['hide']] });
      const his = end(seated([bear('actor', [2, 9])], [shy]));
      expect(applyHouseIntent(his, { t: 'attack', a: 'actor', g: 'foe' }).reason).toBe('blocked');
      expect(applyHouseIntent(his, { t: 'attack', a: 'actor', g: 'face' }).ok).toBe(true);
    });

    it('has the attack this turn and not the next, and yours is short of energy once', () => {
      const now = pressed([['surge', 2, 'self']]);
      expect(now.player.field[0].surge).toBe(2);
      expect(end(now).player.field[0].surge).toBeUndefined();
      const short = bear('foe', [2, 9], { on: 'swing', do: [['cut', 2]] });
      const usual = end(seated([], [bear('foe', [2, 9])]));
      const cut = end(seated([], [short]));
      expect(cut.player.energy).toBe(usual.player.energy - 2);
      const spared = end({ ...cut, opponent: { ...cut.opponent, field: [] } });
      expect(spared.player.energy).toBe(end(usual).player.energy);
    });
  });
});

// ---------------------------------------------------------------------------
// Every row, held to the sentence on its card. The sentence is read as a player
// would read it, on a table where it ought to come true: it has to do what it
// says, to whom it says, and nothing it does not say. A phrase nobody here has
// been taught fails, so a new kind of sentence is taught to this reader with it.

const CARDS = [...ALL_CARDS, ...OPPONENT_GOONS, BOSS_CARD];
const cardOf = (id) => CARDS.find((card) => String(card.id) === id);

const picture = ({ mine, theirs }) => {
  const side = (seat) => ({
    hp: seat.hp,
    hand: seat.hand?.length ?? 0,
    deck: seat.deck?.length ?? 0,
    short: seat.cut || 0,
    bears: Object.fromEntries(seat.field.filter((card) => card.type === 'action').map((card) => [card.instanceId, {
      attack: card.attack,
      thisTurn: card.surge || 0,
      hp: card.currentHp,
      max: card.defense,
      out: !!(card.hungover || card.kissed),
      hidden: !!card.stealthActive,
      swung: !!card.hasAttacked,
    }])),
  });
  return { mine: side(mine), theirs: side(theirs) };
};

// The table every sentence is tried on. Nobody ties with anybody: `runt` is
// their weakest, `brute` their strongest, `lurker` would be both and is hiding.
// Of the actor's friends `pal` is the most wounded and `mate` the strongest.
const scene = (id) => {
  const card = cardOf(id);
  return {
    mine: {
      hp: 8, maxHp: 30, energy: 10, hand: [{ instanceId: 'held' }], deck: [{ instanceId: 'next' }, { instanceId: 'then' }, { instanceId: 'last' }],
      field: [
        { ...stampMove(card), instanceId: 'actor', name: card.name, currentHp: Math.max(1, card.defense - 1) },
        bear('pal', [3, 2, 7]), bear('mate', [10, 4, 5]),
      ],
    },
    theirs: { hp: 20, maxHp: 30, field: [bear('lurker', [15, 1], null, { stealthActive: true }), bear('brute', [12, 9, 9]), bear('runt', [2, 3, 5]), TRAP] },
  };
};
const edit = (seat, name, change) => ({ ...seat, field: seat.field.map((card) => (card.instanceId === name ? { ...card, ...change } : card)) });
const drop = (seat, name) => ({ ...seat, field: seat.field.filter((card) => card.instanceId !== name) });
const get = (seat, name) => seat.field.find((card) => card.instanceId === name);

// A hook speaks of whoever is acting as `me`. These say it from the bear's own side.
const asMe = ({ mine, theirs }, hook) => {
  const after = hook(freeze({ me: mine, foe: theirs }));
  return after && { mine: after.me, theirs: after.foe, fired: after.fired };
};
const asFoe = ({ mine, theirs }, hook) => {
  const after = hook(freeze({ me: theirs, foe: mine }));
  return { mine: after.foe, theirs: after.me, fired: after.fired };
};
const swungAt = (now, name) => ({ ...now, mine: edit(now.mine, name, { hasAttacked: true }) });

// Each moment a sentence can open with: how the table comes to it, and what is called.
const MOMENTS = {
  'When it sits down': [
    (now) => ({ ...now, mine: edit(now.mine, 'actor', { summoningSick: true }) }),
    (now) => asMe(now, (t) => onArrive(t, 'actor')),
  ],
  'When another of your bears sits down': [
    (now) => ({ ...now, mine: edit(now.mine, 'mate', { summoningSick: true }) }),
    (now) => asMe(now, (t) => onArrive(t, 'mate')),
  ],
  'At the start of your turn': [(now) => now, (now) => asMe(now, onDawn)],
  'At the end of your turn': [(now) => now, (now) => asMe(now, onDusk)],
  'Each time it lands a swing': [
    (now) => swungAt(now, 'actor'),
    (now) => asMe(now, (t) => onSwing(t, get(t.me, 'actor'), get(t.foe, 'runt'))),
  ],
  'When it puts a bear down': [
    (now) => swungAt(now, 'actor'),
    (now) => asMe(now, (t) => onSwing(t, get(t.me, 'actor'), bear('gone', [1, 1]))),
  ],
  'When it lands a swing at the face': [
    (now) => ({ ...swungAt(now, 'actor'), theirs: { ...now.theirs, field: [] } }),
    (now) => asMe(now, (t) => onFace(t, get(t.me, 'actor'))),
  ],
  'Each time it is hit': [(now) => now, (now) => asFoe(now, (t) => onSwing(t, get(t.me, 'brute'), get(t.foe, 'actor')))],
  'When it goes down': [
    (now) => ({ ...now, gone: get(now.mine, 'actor'), mine: drop(now.mine, 'actor') }),
    (now) => asFoe(now, (t) => onSwing(t, get(t.me, 'brute'), now.gone)),
  ],
  'When another of your bears goes down': [
    (now) => ({ ...now, gone: get(now.mine, 'pal'), mine: drop(now.mine, 'pal') }),
    (now) => asFoe(now, (t) => onSwing(t, get(t.me, 'brute'), now.gone)),
  ],
};

// Each thing a sentence can wait for: the table it holds on, and one it does not.
const hurtBy = (n) => (now) => ({ ...now, mine: edit(now.mine, 'actor', { currentHp: Math.max(1, get(now.mine, 'actor').defense - n) }) });
const same = (now) => now;
const WAITS = {
  'it is wounded': [hurtBy(1), hurtBy(0)],
  'it is unhurt': [hurtBy(0), hurtBy(1)],
  'you have another bear out': [same, (now) => ({ ...now, mine: drop(drop(now.mine, 'pal'), 'mate') })],
  'you are at 10 HP or less': [(now) => ({ ...now, mine: { ...now.mine, hp: 10 } }), (now) => ({ ...now, mine: { ...now.mine, hp: 11 } })],
  'they have no bears out': [(now) => ({ ...now, theirs: { ...now.theirs, field: [TRAP] } }), same],
  'it has not swung': [same, (now) => swungAt(now, 'actor')],
};

const THEIRS = {
  'their weakest bear': ['runt'],
  'their strongest bear': ['brute'],
  'every bear they have out': ['runt', 'brute'],
  'the bear it hit': ['runt'],
  'the bear that hit it': ['brute'],
};
const MINE = {
  it: ['actor'],
  'this bear': ['actor'],
  'that bear': ['mate'],
  'your other bears': ['pal', 'mate'],
  'all your bears': ['actor', 'pal', 'mate'],
  'your strongest other bear': ['mate'],
  'your most wounded bear': ['pal'],
};
const the = (names, words, side) => {
  expect(names[words], `whom "${words}" means`).toBeDefined();
  return names[words].map((name) => side.bears[name]).filter(Boolean);
};

// Each thing a sentence can say happens, done to a picture of the table.
const SAYS = [
  [/^the enemy face takes (\d)$/, ({ theirs }, n) => { theirs.hp -= Number(n); }],
  [/^(.+) takes (\d)$/, ({ theirs }, whom, n) => { for (const card of the(THEIRS, whom, theirs)) card.hp -= Number(n); }],
  [/^(.+) loses (\d) attack$/, ({ theirs }, whom, n) => { for (const card of the(THEIRS, whom, theirs)) card.attack = Math.max(0, card.attack - Number(n)); }],
  [/^(.+) misses its next swing$/, ({ theirs }, whom) => { for (const card of the(THEIRS, whom, theirs)) card.out = true; }],
  [/^their next turn has (\d) less energy$/, ({ theirs }, n) => { theirs.short += Number(n); }],
  [/^you get (\d) HP back$/, ({ mine }, n) => { mine.hp += Number(n); }],
  [/^you draw a card$/, ({ mine }) => { mine.hand += 1; mine.deck -= 1; }],
  [/^(.+) gets? (\d) HP back$/, ({ mine }, whom, n) => { for (const card of the(MINE, whom, mine)) card.hp = Math.min(card.max, card.hp + Number(n)); }],
  [/^(.+) gets? \+(\d) max HP$/, ({ mine }, whom, n) => { for (const card of the(MINE, whom, mine)) { card.max += Number(n); card.hp += Number(n); } }],
  [/^(.+) gets? \+(\d) attack this turn$/, ({ mine }, whom, n) => { for (const card of the(MINE, whom, mine)) card.thisTurn += Number(n); }],
  [/^(.+) gets? \+(\d) attack(?:, up to \+\d)?$/, ({ mine }, whom, n) => { for (const card of the(MINE, whom, mine)) card.attack += Number(n); }],
  [/^(.+) cannot be targeted until your next turn$/, ({ mine }, whom) => { for (const card of the(MINE, whom, mine)) card.hidden = true; }],
  [/^(.+) can swing again(?: \(once a turn\)|, once a turn)$/, ({ mine }, whom) => { for (const card of the(MINE, whom, mine)) card.swung = false; }],
];

/** The table as the sentence says it should be. */
const cameTrue = (now, text) => {
  const want = structuredClone(picture(now));
  let subject = '';
  for (const part of text.split(/ and (?=\+|[a-z])/)) {
    // "that bear gets +1 attack and +1 max HP": one bear, said once.
    const clause = part.startsWith('+') ? `${subject}${part}` : part;
    subject = /^.*? gets? /.exec(clause)?.[0] ?? '';
    const [pattern, happen] = SAYS.find(([words]) => words.test(clause)) ?? [];
    expect(pattern, `what "${clause}" means`).toBeDefined();
    happen(want, ...pattern.exec(clause).slice(1));
  }
  return want;
};

const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);
const sentences = REAL.map((id) => [id, cardOf(id)?.name, moveRules(BEAR_MOVES[id])]);
const triggers = sentences.filter(([id]) => BEAR_MOVES[id].on);
const presses = sentences.filter(([id]) => BEAR_MOVES[id].cost);
const numbers = sentences.filter(([id]) => !BEAR_MOVES[id].on && !BEAR_MOVES[id].cost);

describe('every bear does what its card says, and nothing else', () => {
  it('reads all of them', () => {
    expect(triggers.length + presses.length + numbers.length).toBe(REAL.length);
    expect(sentences.filter(([, name]) => !name)).toEqual([]);
  });

  const read = (text) => {
    const [, when, wait, does] = /^(.+?)(?:, if (.+?))?: (.+)\.$/.exec(text);
    expect(MOMENTS[when], `when "${when}" is`).toBeDefined();
    if (wait) expect(WAITS[wait], `what "${wait}" means`).toBeDefined();
    return { ready: MOMENTS[when][0], go: MOMENTS[when][1], waits: WAITS[wait], does };
  };

  it.each(triggers)('%s, %s: %s', (id, _name, text) => {
    const { ready, go, waits, does } = read(text);
    const now = ready((waits?.[0] ?? same)(scene(id)));
    const after = go(now);
    expect(picture(after)).toEqual(cameTrue(now, does));
    expect(after.fired.map((one) => one.move)).toEqual([id]);
    // And when what it waits for is not so, nothing happens.
    if (waits) {
      const not = waits[1](ready(scene(id)));
      expect(go(not).fired).toEqual([]);
    }
  });

  it.each(presses)('%s, %s: %s', (id, _name, text) => {
    const [, does, once] = /^(.+?)\.( Once a fight\.)?$/.exec(text);
    const now = scene(id);
    const after = asMe(now, (t) => doMove(t, 'actor'));
    expect(picture(after)).toEqual(cameTrue(now, lower(does)));
    expect(now.mine.energy - after.mine.energy).toBe(BEAR_MOVES[id].cost);
    // Once a turn; and next turn it is there again, or it never is.
    expect(asMe(after, (t) => doMove(t, 'actor'))).toBeNull();
    const rested = { ...now, mine: { ...now.mine, field: readyCreatures(after.mine.field) } };
    expect(describeCantMove(get(rested.mine, 'actor'), rested.mine) === null).toBe(!once);
  });

  it.each(sentences.filter(([,, text]) => text.includes('up to')))('%s, %s, stops growing: %s', (id, _name, text) => {
    const most = Number(/up to \+(\d)/.exec(text)[1]);
    const { ready, go } = BEAR_MOVES[id].cost ? { ready: same, go: (now) => asMe(now, (t) => doMove(t, 'actor')) } : read(text);
    const start = get(scene(id).mine, 'actor').attack;
    let now = scene(id);
    for (let turn = 0; turn < most + 2; turn += 1) {
      const after = go(ready(now));
      if (!after) break;
      const field = readyCreatures(after.mine.field);
      const back = field.some((card) => card.instanceId === 'pal') ? field : [...field, bear('pal', [3, 2, 7])];
      now = { ...now, mine: { ...now.mine, field: back } };
      expect(get(now.mine, 'actor').attack - start).toBe(Math.min(most, turn + 1));
    }
    expect(get(now.mine, 'actor').attack - start).toBe(most);
  });

  it.each(numbers)('%s, %s: %s', (id, _name, text) => {
    const [, wait, first, rest] = /^(?:While (.+?): )?(.)(.+)\.$/.exec(text);
    const says = first.toUpperCase() + rest;
    if (wait) expect(WAITS[wait], `what "${wait}" means`).toBeDefined();
    const [on, off] = WAITS[wait] ?? [same, null];
    // The same bear with the move taken off it is what the figure is added to.
    const bare = ({ move: _move, ...card }) => card;
    const swing = (now, take, target) => {
      const { field, hp } = now.mine;
      const actor = take(get(now.mine, 'actor'));
      return target
        ? damageToCreatureHp(actor, target, [actor, ...field.slice(1)], 0, { health: hp })
        : effectiveAttack(actor, [actor, ...field.slice(1)], { health: hp });
    };
    const more = (now, target) => swing(now, same, target) - swing(now, bare, target);
    const takes = (now, attack, take) => damageToCreatureHp(bear('foe', [attack, 9]), take(get(now.mine, 'actor')), []);
    const now = on(scene(id));

    const attack = /^\+(\d) attack$/.exec(says);
    const each = /^\+(\d) attack for each other bear you have out$/.exec(says);
    const less = /^Takes (\d) less from every swing, never less than 1$/.exec(says);
    const against = /^\+(\d) damage to a (wounded bear|bear with more attack than it \(bonuses aside\))$/.exec(says);
    if (attack) {
      expect(more(now)).toBe(Number(attack[1]));
      expect(more(off(scene(id)))).toBe(0);
    } else if (each) {
      expect(more(now)).toBe(2 * Number(each[1]));
      expect(more({ ...now, mine: drop(now.mine, 'pal') })).toBe(Number(each[1]));
    } else if (less) {
      expect(takes(now, 6, bare) - takes(now, 6, same)).toBe(Number(less[1]));
      expect(takes(now, 1, same)).toBe(1);
      if (off) expect(takes(off(scene(id)), 6, same)).toBe(6);
    } else if (against) {
      const wounded = against[2] === 'wounded bear';
      expect(more(now, bear('foe', wounded ? [1, 3, 9] : [9, 9]))).toBe(Number(against[1]));
      expect(more(now, bear('foe', wounded ? [9, 9] : [get(now.mine, 'actor').attack, 3, 9]))).toBe(0);
    } else {
      expect.fail(`nobody taught this test what "${says}" means`);
    }
  });
});
