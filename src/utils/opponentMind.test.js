import { describe, expect, it } from 'vitest';
import { planAttackTarget, planOpponentPlays, orderAttackers, mindLine, holdLine } from './opponentMind';
import { chooseOpponentPlays } from './opponentAI';

const card = (id, cost, attack = 1, defense = 1, extra = {}) => ({
  id, cost, attack, defense, name: `c${id}`, type: 'action', ability: 'none', ...extra,
});

describe('planOpponentPlays', () => {
  const deck = [card(1, 1, 1, 1), card(2, 1, 2, 2), card(3, 4, 5, 5)];

  it('on normal matches the greedy deck-order pass on engines 1-4', () => {
    const mind = planOpponentPlays({ difficulty: 'normal', deck, field: [], energy: 2, engine: 4 });
    const greedy = chooseOpponentPlays(deck, 0, 2);
    expect(mind.plays.map((c) => c.id)).toEqual(greedy.plays.map((c) => c.id));
    expect(mind.remainingDeck.map((c) => c.id)).toEqual(greedy.remainingDeck.map((c) => c.id));
  });

  it('on normal scores the turn from engine 5, and spends more than the top card', () => {
    const mind = planOpponentPlays({ difficulty: 'normal', deck, field: [], energy: 2, engine: 5 });
    expect(mind.plays.map((c) => c.id)).toEqual([2, 1]);
  });

  it('on easy spends the turn on one cheap card', () => {
    const mind = planOpponentPlays({ difficulty: 'easy', deck, field: [], energy: 3 });
    expect(mind.plays.map((c) => c.id)).toEqual([1]);
    expect(mind.remainingDeck.map((c) => c.id)).toEqual([2, 3]);
    expect(mind.energyLeft).toBe(2);
  });

  it('on hard answers a crowded table with the taunt, not the top card', () => {
    const taunt = card(6, 3, 2, 4, { ability: 'taunt', name: 'Sally' });
    const runt = card(4, 1, 2, 1);
    const enemy = [card(9, 1, 4, 3, { instanceId: 'e' })];
    const mind = planOpponentPlays({
      difficulty: 'hard', deck: [runt, taunt], field: [], energy: 3, enemyField: enemy,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([6]);
    expect(mind.remainingDeck.map((c) => c.id)).toEqual([4]);
  });

  it('on hard holds a heal when already full, and plays the body', () => {
    const heal = { id: 75, name: 'Hair', type: 'special', cost: 2, effect: 'heal', amount: 5, attack: 0, defense: 0 };
    const body = card(5, 2, 2, 2);
    const mind = planOpponentPlays({
      difficulty: 'hard', deck: [heal, body], field: [], energy: 4, ownHp: 30,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([5]);
  });

  it('on hard plays a Quickie that can kill something on the table', () => {
    const rush = card(96, 2, 2, 1, { ability: 'rush' });
    const vanilla = card(3, 2, 2, 2);
    const enemy = [card(8, 1, 1, 2, { currentHp: 2, instanceId: 'e' })];
    const mind = planOpponentPlays({
      difficulty: 'hard', deck: [vanilla, rush], field: [], energy: 2, enemyField: enemy,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([96]);
  });

  it('on hard drops a full-bar heal even when a body the score disliked is also affordable', () => {
    const heal = { id: 75, name: 'Hair', type: 'special', cost: 1, effect: 'heal', amount: 5, attack: 0, defense: 0 };
    const body = card(5, 3, 1, 1);
    const mind = planOpponentPlays({
      difficulty: 'hard', deck: [heal, body], field: [], energy: 4, ownHp: 30, maxHp: 30,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([5]);
    expect(mind.remainingDeck.map((c) => c.id)).toEqual([75]);
    expect(mind.energyLeft).toBe(1);
  });

  it('on hard leaves a full-bar heal in the deck', () => {
    const heal = { id: 75, name: 'Hair', type: 'special', cost: 2, effect: 'heal', amount: 5, attack: 0, defense: 0 };
    const mind = planOpponentPlays({
      difficulty: 'hard', deck: [heal], field: [], energy: 4, ownHp: 30, maxHp: 30,
    });
    expect(mind.plays).toEqual([]);
    expect(mind.remainingDeck.map((c) => c.id)).toEqual([75]);
    expect(mind.energyLeft).toBe(4);
  });

  it('on easy skips a wasted heal when a body fits in the same energy', () => {
    const heal = { id: 75, name: 'Hair', type: 'special', cost: 1, effect: 'heal', amount: 5, attack: 0, defense: 0 };
    const body = card(5, 2, 2, 2);
    const mind = planOpponentPlays({
      difficulty: 'easy', deck: [heal, body], field: [], energy: 3, ownHp: 30, maxHp: 30,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([5]);
    expect(mind.remainingDeck.map((c) => c.id)).toEqual([75]);
  });

  it('on easy skips a dearer full-bar heal when a cheaper body fits the same energy', () => {
    const heal = { id: 75, name: 'Hair', type: 'special', cost: 3, effect: 'heal', amount: 5, attack: 0, defense: 0 };
    const body = card(5, 2, 2, 2);
    const mind = planOpponentPlays({
      difficulty: 'easy', deck: [heal, body], field: [], energy: 3, ownHp: 30, maxHp: 30,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([5]);
    expect(mind.remainingDeck.map((c) => c.id)).toEqual([75]);
    expect(mind.energyLeft).toBe(1);
  });

  it('on easy still drinks when the heal is the only card it can afford', () => {
    const heal = { id: 75, name: 'Hair', type: 'special', cost: 1, effect: 'heal', amount: 5, attack: 0, defense: 0 };
    const body = card(5, 3, 2, 2);
    const mind = planOpponentPlays({
      difficulty: 'easy', deck: [heal, body], field: [], energy: 1, ownHp: 30, maxHp: 30,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([75]);
  });

  it('on easy takes a cheap heal once the bar is actually down', () => {
    const heal = { id: 75, name: 'Hair', type: 'special', cost: 1, effect: 'heal', amount: 5, attack: 0, defense: 0 };
    const body = card(5, 2, 2, 2);
    const mind = planOpponentPlays({
      difficulty: 'easy', deck: [heal, body], field: [], energy: 3, ownHp: 10, maxHp: 30,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([75]);
  });

  it('on easy does not pump an empty table when a body is sitting there', () => {
    const buff = { id: 80, name: 'Pump', type: 'special', cost: 1, effect: 'buff', amount: 2, attack: 0, defense: 0 };
    const body = card(5, 2, 2, 2);
    const mind = planOpponentPlays({
      difficulty: 'easy', deck: [buff, body], field: [], energy: 3, ownHp: 30,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([5]);
  });

  // A bar special is settled before this turn's bodies land, so what it can do
  // is what the table holds now. Hard scored a heal for "below 20 HP" without
  // asking whether the bar could fill, and a buff against the creatures it had
  // itself just chosen to play, which sit down only after the buff has gone.
  describe('on hard, a special that cannot land is not planned around', () => {
    const heal = { id: 75, name: 'Hair', type: 'special', cost: 1, effect: 'heal', amount: 5, attack: 0, defense: 0 };
    const buff = { id: 80, name: 'Pump', type: 'special', cost: 1, effect: 'buff', amount: 2, attack: 0, defense: 0 };
    const draw = { id: 41, name: 'Honey', type: 'special', cost: 1, effect: 'draw', amount: 2, attack: 0, defense: 0 };
    const onTab = { id: 179, name: 'On the Tab', type: 'special', cost: 1, effect: 'onTab', amount: 2, attack: 0, defense: 0 };
    const plan = (over) => planOpponentPlays({ difficulty: 'hard', field: [], energy: 4, ownHp: 30, maxHp: 30, ...over });

    it('does not heal a face that is already as full as it gets, however low a ghost deck sets it', () => {
      const body = card(5, 3, 1, 1);
      const mind = plan({ deck: [heal, body], ownHp: 15, maxHp: 15 });
      expect(mind.plays.map((c) => c.id)).toEqual([5]);
      expect(mind.remainingDeck.map((c) => c.id)).toEqual([75]);
    });

    it('does not buff creatures it has only just chosen to play', () => {
      const body = card(5, 2, 3, 3);
      const mind = plan({ deck: [buff, body] });
      expect(mind.plays.map((c) => c.id)).toEqual([5]);
      expect(mind.remainingDeck.map((c) => c.id)).toEqual([80]);
    });

    it('never plays a draw, or On the Tab, because Chuck holds no hand to draw into', () => {
      const body = card(5, 2, 2, 2);
      const mind = plan({ deck: [draw, onTab, body] });
      expect(mind.plays.map((c) => c.id)).toEqual([5]);
      expect(mind.remainingDeck.map((c) => c.id)).toEqual([41, 179]);
      expect(plan({ deck: [draw, onTab] }).plays).toEqual([]);
    });

    it('still heals a bar that is down, and still buffs a creature that is already on the table', () => {
      expect(plan({ deck: [heal], ownHp: 10 }).plays.map((c) => c.id)).toEqual([75]);
      expect(plan({ deck: [buff], field: [card(9, 1, 2, 2, { instanceId: 'm' })] }).plays.map((c) => c.id)).toEqual([80]);
    });
  });

  it('on easy takes a body over On the Tab, which gives a handless Chuck nothing', () => {
    const onTab = { id: 179, name: 'On the Tab', type: 'special', cost: 1, effect: 'onTab', amount: 2, attack: 0, defense: 0 };
    const body = card(5, 2, 2, 2);
    const mind = planOpponentPlays({
      difficulty: 'easy', deck: [onTab, body], field: [], energy: 3, ownHp: 30, maxHp: 30,
    });
    expect(mind.plays.map((c) => c.id)).toEqual([5]);
  });
});

describe('planAttackTarget', () => {
  const threat = card(2, 1, 6, 5);
  const runt = card(3, 1, 1, 4);

  it('on easy hits the smallest threat', () => {
    const pick = planAttackTarget({
      difficulty: 'easy', attacker: card(9, 1, 3, 1), targets: [threat, runt],
    });
    expect(pick.id).toBe(3);
  });

  it('on hard still takes the kill', () => {
    const attacker = card(9, 1, 3, 1);
    const killable = card(4, 1, 4, 3);
    const pick = planAttackTarget({
      difficulty: 'hard', attacker, targets: [threat, killable], attackerField: [attacker],
    });
    expect(pick.id).toBe(4);
  });

  it('on hard chips a bear that will not grow, not the fury it cannot finish', () => {
    const fury = card(2, 1, 5, 6, { ability: 'fury', currentHp: 6, instanceId: 'f' });
    const safe = card(3, 1, 4, 6, { currentHp: 6, instanceId: 's' });
    const attacker = card(9, 1, 2, 2, { instanceId: 'a' });
    const pick = planAttackTarget({
      difficulty: 'hard', attacker, targets: [fury, safe], attackerField: [attacker],
    });
    expect(pick.id).toBe(3);
  });

  it('on hard counts a house-rule point, so a 1-attack swing can finish a 2 HP fury', () => {
    const fury = card(2, 1, 4, 2, { ability: 'fury', currentHp: 2, instanceId: 'f' });
    const attacker = card(9, 1, 1, 2, { instanceId: 'a' });
    expect(planAttackTarget({
      difficulty: 'hard', attacker, targets: [fury], attackerField: [attacker],
    })).toBeNull();
    expect(planAttackTarget({
      difficulty: 'hard', attacker, targets: [fury], attackerField: [attacker], bonus: 1,
    }).id).toBe(2);
  });

  it('on hard holds when the only swing would wake a fury it cannot finish', () => {
    const fury = card(2, 1, 4, 6, { ability: 'fury', currentHp: 6, instanceId: 'f' });
    const attacker = card(9, 1, 2, 2, { instanceId: 'a' });
    expect(planAttackTarget({
      difficulty: 'hard', attacker, targets: [fury], attackerField: [attacker], company: [],
    })).toBeNull();
    expect(holdLine(attacker.name)).toBe('c9 holds. Hitting that one only makes it meaner.');
    expect(holdLine(attacker.name)).not.toMatch(/!/);
  });

  it('on hard chips a fury the rest of the wave can finish, even if a louder bear is standing there', () => {
    const fury = card(2, 1, 2, 5, { ability: 'fury', currentHp: 5, instanceId: 'f' });
    const brute = card(3, 1, 6, 8, { currentHp: 8, instanceId: 'b' });
    const small = card(1, 1, 2, 1, { instanceId: 's' });
    const big = card(4, 1, 3, 1, { instanceId: 'g' });
    const pick = planAttackTarget({
      difficulty: 'hard',
      attacker: small,
      targets: [fury, brute],
      attackerField: [small, big],
      company: [big],
    });
    expect(pick.id).toBe(2);
  });

  it('on normal still pokes the loudest bear, fury included', () => {
    const fury = card(2, 1, 5, 6, { ability: 'fury', currentHp: 6, instanceId: 'f' });
    const safe = card(3, 1, 4, 6, { currentHp: 6, instanceId: 's' });
    const attacker = card(9, 1, 2, 2, { instanceId: 'a' });
    const pick = planAttackTarget({
      difficulty: 'normal', attacker, targets: [fury, safe], attackerField: [attacker],
    });
    expect(pick.id).toBe(2);
  });

  it('on hard still chips a fury that is already as mean as it gets', () => {
    const fury = card(2, 1, 5, 6, { ability: 'fury', furyStacks: 3, currentHp: 6, instanceId: 'f' });
    const runt = card(3, 1, 1, 4, { currentHp: 4, instanceId: 'r' });
    const attacker = card(9, 1, 2, 2, { instanceId: 'a' });
    const pick = planAttackTarget({
      difficulty: 'hard', attacker, targets: [fury, runt], attackerField: [attacker],
    });
    expect(pick.id).toBe(2);
  });
});

describe('orderAttackers', () => {
  it('on hard sends the bear who can drop the Catcall first', () => {
    const small = card(1, 1, 1, 1, { instanceId: 's' });
    const big = card(2, 1, 5, 1, { instanceId: 'b' });
    const taunt = card(6, 1, 2, 4, { ability: 'taunt', currentHp: 4, instanceId: 't' });
    const ordered = orderAttackers({
      difficulty: 'hard',
      attackers: [small, big],
      attackerField: [small, big],
      enemyField: [taunt],
    });
    expect(ordered.map((c) => c.id)).toEqual([2, 1]);
  });

  it('on normal leaves the field order alone', () => {
    const a = card(1, 1, 5, 1);
    const b = card(2, 1, 1, 1);
    expect(orderAttackers({ difficulty: 'normal', attackers: [a, b] })).toEqual([a, b]);
  });

  it('on hard sends the smallest bear that can drop the Catcall, and keeps the big swing', () => {
    const small = card(1, 1, 4, 1, { instanceId: 's' });
    const big = card(2, 1, 6, 1, { instanceId: 'b' });
    const taunt = card(6, 1, 2, 4, { ability: 'taunt', currentHp: 4, instanceId: 't' });
    const ordered = orderAttackers({
      difficulty: 'hard',
      attackers: [big, small],
      attackerField: [big, small],
      enemyField: [taunt],
    });
    expect(ordered.map((c) => c.id)).toEqual([1, 2]);
  });
});

describe('mindLine', () => {
  it('names the three stools, and falls back to the middle', () => {
    expect(mindLine('easy')).toMatch(/swinging wild/);
    expect(mindLine('normal')).toMatch(/picking his cards/);
    expect(mindLine('hard')).toMatch(/reading the table/);
    expect(mindLine('nope')).toBe(mindLine('normal'));
  });
});
