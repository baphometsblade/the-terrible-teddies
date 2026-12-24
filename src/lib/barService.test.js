import { describe, expect, it } from 'vitest';
import { LAST_CALL_HP } from '@/stores/gameStore';
import {
  LAST_ORDERS_HP, POUR_EXTRA, applyCutoff, applyInterest, barFieldFx, commitBarSpecial, spokenBarLog,
  energyAfterCut, ordersBonus, payTab, playBarSpecial, playPlainSpecial, pourExtra, tabTip,
} from './barService';

const bear = (over = {}) => ({
  type: 'action', instanceId: over.instanceId || 'b', attack: 2, defense: 4, currentHp: 2, ability: 'none', ...over,
});

describe('Chuck pours, calls last orders, cuts someone off, and runs the tab', () => {
  it('uses the same last-call line the board already does', () => {
    expect(LAST_ORDERS_HP).toBe(LAST_CALL_HP);
  });

  it('tops a heal by 2 while Chuck is on the bar', () => {
    expect(pourExtra([])).toBe(0);
    expect(pourExtra([bear({ ability: 'pour' })])).toBe(POUR_EXTRA);
    const poured = playBarSpecial(
      { name: 'Hair of the Bear', type: 'special', effect: 'heal', amount: 3 },
      { health: 10, maxHealth: 30, field: [bear({ ability: 'pour' })] },
    );
    expect(poured).toBeNull();
  });

  it('tops you and every wounded glass when Top-Up is played', () => {
    const full = bear({ instanceId: 'full', currentHp: 4, defense: 4 });
    const hurt = bear({ instanceId: 'hurt', currentHp: 1, defense: 4 });
    const trap = { type: 'trap', instanceId: 't' };
    const done = commitBarSpecial({
      health: 28, maxHealth: 30, field: [full, hurt, trap], deck: [], hand: [],
    }, { name: 'Top-Up', type: 'special', effect: 'topUp', amount: 2 });
    expect(done.healed).toBe(2);
    expect(done.health).toBe(30);
    expect(done.topped).toBe(2);
    expect(done.field.find((c) => c.instanceId === 'hurt').currentHp).toBe(3);
    expect(done.field.find((c) => c.instanceId === 'full').currentHp).toBe(4);
    expect(done.field.find((c) => c.instanceId === 't')).toBe(trap);
    const stuffed = playBarSpecial(
      { name: 'Top-Up', type: 'special', effect: 'topUp', amount: 2 },
      { health: 30, maxHealth: 30, field: [full] },
    );
    expect(stuffed.healed).toBe(0);
    expect(stuffed.topped).toBe(0);
    expect(done.log).toBe('Top-Up tops the table. +2 for you, 2 across the glasses.');
    expect(spokenBarLog(done.log)).toBe('Top-Up tops the table. +2 HP, 2 across the glasses.');
    expect(barFieldFx([full, hurt, trap], done.field)).toEqual([
      { card: 'hurt', tone: 'heal', text: '+2' },
    ]);
  });

  it('does not tell Chuck a wasted last orders was yours', () => {
    const wasted = playBarSpecial(
      { name: 'Last Orders', type: 'special', effect: 'lastOrders', amount: 6 },
      { health: 30, maxHealth: 30, field: [] },
    );
    expect(wasted.log).toBe('Last Orders did nothing. You were already full, and the lights were not up.');
    expect(spokenBarLog(wasted.log)).toBe('Last Orders did nothing. Already full, and the lights were not up.');
  });

  it('makes last orders a real round only at last call, and waters it before', () => {
    const ally = bear({ instanceId: 'a', attack: 3 });
    const early = commitBarSpecial({
      health: 12, maxHealth: 30, field: [ally], deck: [], hand: [],
    }, { name: 'Last Orders', type: 'special', effect: 'lastOrders', amount: 6 });
    expect(early.desperate).toBe(false);
    expect(early.healed).toBe(3);
    expect(early.buff).toBe(0);
    expect(early.field[0].attack).toBe(3);

    const late = commitBarSpecial({
      health: 5, maxHealth: 30, field: [ally, { type: 'trap' }], deck: [], hand: [],
    }, { name: 'Last Orders', type: 'special', effect: 'lastOrders', amount: 6 });
    expect(late.desperate).toBe(true);
    expect(late.healed).toBe(6);
    expect(late.field[0].attack).toBe(4);
    expect(late.field[1].type).toBe('trap');
    expect(barFieldFx([ally, { type: 'trap' }], late.field)).toEqual([
      { card: 'a', tone: 'buff', text: '+1' },
    ]);

    const withChuck = playBarSpecial(
      { name: 'Last Orders', type: 'special', effect: 'lastOrders', amount: 6 },
      { health: 4, maxHealth: 30, field: [bear({ ability: 'pour' })] },
    );
    expect(withChuck.healed).toBe(8);
  });

  it('gives Closing-Time Chuck +2 attack only when the lights are up', () => {
    const him = { ability: 'orders', attack: 3 };
    expect(ordersBonus(him, 6)).toBe(0);
    expect(ordersBonus(him, 5)).toBe(2);
    expect(ordersBonus(him, 0)).toBe(2);
    expect(ordersBonus({ ability: 'none' }, 1)).toBe(0);
    expect(ordersBonus(him, undefined)).toBe(0);
  });

  it('cuts the next round short by the printed amount', () => {
    const cut = playBarSpecial(
      { name: "You're Cut Off", type: 'special', effect: 'cutOff', amount: 2 },
      { health: 30, maxHealth: 30 },
    );
    expect(cut.energyCut).toBe(2);
    expect(energyAfterCut(4, cut.energyCut)).toBe(2);
    expect(energyAfterCut(1, 4)).toBe(0);
  });

  it('puts cards on the tab and collects the bill next round', () => {
    const deck = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const open = commitBarSpecial({
      health: 20, maxHealth: 30, field: [], deck, hand: [{ id: 'played' }], handRoom: 8,
    }, { name: 'On the Tab', type: 'special', effect: 'onTab', amount: 2 });
    expect(open.drawn).toBe(2);
    expect(open.due).toBe(2);
    expect(open.hand.map((c) => c.id)).toEqual(['played', 'a', 'b']);
    expect(open.deck.map((c) => c.id)).toEqual(['c']);
    const dry = commitBarSpecial({
      health: 20, maxHealth: 30, field: [], deck: [], hand: [], handRoom: 0,
    }, { name: 'On the Tab', type: 'special', effect: 'onTab', amount: 2 });
    expect(dry.drawn).toBe(0);
    expect(dry.due).toBe(2);
    expect(payTab(20, dry.due)).toEqual({ health: 18, paid: 2 });
    expect(payTab(1, 2)).toEqual({ health: 0, paid: 1 });
  });

  it('sits a survivor out after Off-Duty Chuck connects, and leaves a kill alone', () => {
    const chuck = { ability: 'cutoff', name: 'Off-Duty Chuck' };
    const lived = applyCutoff(chuck, { instanceId: 'x', currentHp: 2 });
    expect(lived.hungover).toBe(true);
    expect(applyCutoff(chuck, null)).toBeNull();
    expect(applyCutoff({ ability: 'none' }, { currentHp: 2 }).hungover).toBeUndefined();
  });

  it('gives 1 HP back at the end of a turn Tabitha is still standing', () => {
    expect(tabTip([])).toBe(0);
    expect(tabTip([bear({ ability: 'tab' })])).toBe(1);
    expect(tabTip([{ type: 'trap', ability: 'tab' }])).toBe(0);
  });

  it('takes a point of attack when The Quiet Word collects interest', () => {
    const swung = { type: 'action', attack: 4, name: 'Rita' };
    const trap = { name: 'The Quiet Word', interest: 1, amount: 3 };
    expect(applyInterest(swung, trap).attack).toBe(3);
    expect(applyInterest({ type: 'action', attack: 0 }, trap).attack).toBe(0);
    expect(applyInterest(swung, { amount: 3 })).toBe(swung);
    expect(applyInterest({ type: 'trap', attack: 4 }, trap).attack).toBe(4);
  });
});

// Chuck holds no hand: the board gives his side `hand: []` and `handRoom: 0`
// and settles a special the moment it is played. The plain ones (a heal, a buff
// and a draw) and On the Tab were never settled for him at all, so they were
// laid on his table as creatures with no health.
describe('the plain specials, played by a side with no hand', () => {
  const heal = { name: 'Emergency Fluff Job', type: 'special', effect: 'heal', amount: 5 };
  const buff = { name: 'Profanity Pep Talk', type: 'special', effect: 'buff', amount: 2 };
  const draw = { name: 'Honey on the Rocks', type: 'special', effect: 'draw', amount: 2 };
  const tab = { name: 'On the Tab', type: 'special', effect: 'onTab', amount: 2 };
  const chuckSide = (over = {}) => ({
    health: 12, maxHealth: 30, field: [], deck: [{ id: 'next' }], hand: [], handRoom: 0, ...over,
  });

  it('heals up to the printed amount and no further than full', () => {
    const wounded = playPlainSpecial(chuckSide({ health: 12 }), heal);
    expect(wounded.health).toBe(17);
    expect(wounded.healed).toBe(5);
    expect(wounded.log).toBe('Emergency Fluff Job puts 5 back.');
    const nearly = playPlainSpecial(chuckSide({ health: 28 }), heal);
    expect(nearly.health).toBe(30);
    expect(nearly.healed).toBe(2);
  });

  it('adds a Pour to the heal, as the PvP engine does', () => {
    const poured = playPlainSpecial(chuckSide({ health: 10, field: [bear({ ability: 'pour' })] }), heal);
    expect(poured.healed).toBe(5 + POUR_EXTRA);
    expect(poured.health).toBe(10 + 5 + POUR_EXTRA);
  });

  it('says plainly that a heal into a full bar did nothing', () => {
    const full = playPlainSpecial(chuckSide({ health: 30 }), heal);
    expect(full.healed).toBe(0);
    expect(full.health).toBe(30);
    expect(full.log).toBe('Emergency Fluff Job did nothing. Already full.');
    const tiny = playPlainSpecial(chuckSide({ health: 15, maxHealth: 15 }), heal);
    expect(tiny.healed).toBe(0);
  });

  it('pumps the creatures on the table and leaves a trap alone', () => {
    const a = bear({ instanceId: 'a', attack: 2 });
    const trap = { type: 'trap', instanceId: 't', attack: 0, name: 'Read Receipt' };
    const pumped = playPlainSpecial(chuckSide({ field: [a, trap] }), buff);
    expect(pumped.field.find((c) => c.instanceId === 'a').attack).toBe(4);
    expect(pumped.field.find((c) => c.instanceId === 't')).toBe(trap);
    expect(pumped.buff).toBe(2);
    expect(pumped.log).toBe('Profanity Pep Talk pumps the table by 2.');
  });

  it('says plainly that a buff into an empty or trap-only table did nothing', () => {
    const empty = playPlainSpecial(chuckSide({ field: [] }), buff);
    expect(empty.buff).toBe(0);
    expect(empty.log).toBe('Profanity Pep Talk did nothing. Nobody on the table to pump.');
    const trapOnly = playPlainSpecial(chuckSide({ field: [{ type: 'trap', attack: 0 }] }), buff);
    expect(trapOnly.buff).toBe(0);
    expect(trapOnly.field[0].attack).toBe(0);
  });

  it('spends a draw with nothing dealt, because there is no hand to deal to', () => {
    const side = chuckSide({ deck: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
    const spent = playPlainSpecial(side, draw);
    expect(spent.drawn).toBe(0);
    expect(spent.hand).toEqual([]);
    expect(spent.deck).toBe(side.deck);
    expect(spent.due).toBe(0);
    expect(spent.log).toBe('Honey on the Rocks draws nothing. He plays off the top of the deck.');
  });

  it('runs up no bill for an On the Tab that dealt no cards', () => {
    // commitBarSpecial still bills it (the player's own tab comes due whether or
    // not a draw lands). Chuck draws 0, so billing him 2 HP for it was a pure
    // penalty on a card that had done nothing.
    const side = chuckSide({ deck: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
    const billed = commitBarSpecial(side, tab);
    expect(billed.drawn).toBe(0);
    expect(billed.due).toBe(2);
    const spent = playPlainSpecial(side, tab);
    expect(spent.drawn).toBe(0);
    expect(spent.due).toBe(0);
    expect(spent.deck).toBe(side.deck);
    expect(spent.log).toBe('On the Tab. He plays off the top of the deck, so no cards and no bill.');
  });

  it('answers null for everything it does not settle, so the bar path and the bodies are untouched', () => {
    const side = chuckSide();
    for (const card of [
      { name: 'Top-Up', type: 'special', effect: 'topUp', amount: 2 },
      { name: 'Last Orders', type: 'special', effect: 'lastOrders', amount: 6 },
      { name: 'Cut Off', type: 'special', effect: 'cutOff', amount: 2 },
      { name: 'Mystery', type: 'special', effect: 'zap', amount: 1 },
      { name: 'Read Receipt', type: 'trap', effect: 'damage', amount: 3 },
      { name: 'Wall', type: 'action', attack: 0, defense: 3 },
    ]) {
      expect(playPlainSpecial(side, card)).toBeNull();
    }
    expect(playPlainSpecial(side, undefined)).toBeNull();
    expect(playPlainSpecial(side, null)).toBeNull();
  });

  it('settles with the same shape the board reads off commitBarSpecial, and touches nothing it was given', () => {
    const field = Object.freeze([Object.freeze(bear({ instanceId: 'a' }))]);
    const deck = Object.freeze([{ id: 'x' }]);
    const side = Object.freeze({
      health: 9, maxHealth: 30, field, deck, hand: Object.freeze([]), handRoom: 0,
    });
    const keys = Object.keys(commitBarSpecial(chuckSide(), { name: 'Top-Up', type: 'special', effect: 'topUp', amount: 2 })).sort();
    for (const card of [heal, buff, draw, tab]) {
      const done = playPlainSpecial(side, card);
      expect(Object.keys(done).sort()).toEqual(keys);
      expect(done.hand).toEqual([]);
      expect(typeof done.log).toBe('string');
    }
  });
});
