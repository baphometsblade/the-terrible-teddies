import { describe, expect, it } from 'vitest';
import { canAttack, damageToCreatureHp, readyCreatures, resolveCreatureHit } from '@/utils/battleUtils';
import {
  flipCoin, mistletoeKiss, regiftAttack, resolveArrival, spillEggnog,
} from '@/lib/arrivals';
import { NAUGHTY_LIST_CARDS } from '@/data/naughtyList';
import { replay, stateHash } from '@/lib/combat/engine';
import { packLog, playLog } from '@/lib/replay/codec';
import { cardsFor } from '@/lib/pvp/decks';

const byId = (id) => NAUGHTY_LIST_CARDS.find((card) => card.id === id);
const bear = (over) => ({
  id: over.id || 'x',
  name: over.name || 'Bear',
  type: 'action',
  ability: 'none',
  attack: 2,
  defense: 3,
  currentHp: 3,
  instanceId: over.instanceId,
  ...over,
});

describe('Naughty or Nice', () => {
  it('flips Nice below a half and Naughty from there up', () => {
    expect(flipCoin(() => 0)).toBe('nice');
    expect(flipCoin(() => 0.49)).toBe('nice');
    expect(flipCoin(() => 0.5)).toBe('naughty');
    expect(flipCoin(() => 0.99)).toBe('naughty');
  });

  it('gives The Naughty List +2 attack on Nice and 2 face damage on Naughty', () => {
    const card = { ...byId('xm-list'), instanceId: 'list', currentHp: 4 };
    const nice = resolveArrival({
      card, ownField: [card], enemyField: [], ownHp: 20, enemyHp: 30, random: () => 0,
    });
    expect(nice.ownField[0].attack).toBe(5);
    expect(nice.enemyHp).toBe(30);
    expect(nice.logs.join(' ')).toMatch(/Nice/);

    const naughty = resolveArrival({
      card, ownField: [card], enemyField: [], ownHp: 20, enemyHp: 30, random: () => 0.9,
    });
    expect(naughty.ownField[0].attack).toBe(3);
    expect(naughty.enemyHp).toBe(28);
    expect(naughty.damageToEnemy).toBe(2);
    expect(naughty.logs.join(' ')).toMatch(/Naughty/);
  });

  it('heals 3 on a Nice sack and deals 3 on a Naughty one, and stops at full', () => {
    const card = { ...byId('xm-santa'), instanceId: 'santa', currentHp: 4 };
    const nice = resolveArrival({
      card, ownField: [card], enemyField: [], ownHp: 28, enemyHp: 10, maxHp: 30, random: () => 0,
    });
    expect(nice.ownHp).toBe(30);
    expect(nice.healing).toBe(2);
    const naughty = resolveArrival({
      card, ownField: [card], enemyField: [], ownHp: 30, enemyHp: 2, random: () => 0.8,
    });
    expect(naughty.enemyHp).toBe(0);
    expect(naughty.damageToEnemy).toBe(3);
  });
});

describe('Mistletoe', () => {
  it('kisses the bear opposite and swaps their seats', () => {
    const mandy = { ...byId('xm-mistletoe'), instanceId: 'mandy', currentHp: 4 };
    const left = bear({ instanceId: 'left', name: 'Left', attack: 6 });
    const right = bear({ instanceId: 'right', name: 'Right', attack: 1 });
    const swapped = mistletoeKiss([mandy, bear({ instanceId: 'pal', name: 'Pal' })], [left, right], 'mandy');
    expect(swapped.ownField[0].instanceId).toBe('left');
    expect(swapped.enemyField[0].instanceId).toBe('mandy');
    expect(swapped.ownField[0].kissed).toBe(true);
    expect(swapped.enemyField[0].kissed).toBe(true);
    expect(canAttack(swapped.ownField[0])).toBe(false);
    expect(canAttack(swapped.enemyField[0])).toBe(false);
    const [woke] = readyCreatures([swapped.ownField[0]]);
    expect(woke.kissed).toBe(false);
    expect(canAttack({ ...woke, summoningSick: false, hungover: false })).toBe(true);
    expect(swapped.ownField[1].instanceId).toBe('pal');
  });

  it('does nothing to the seats when the other side is empty', () => {
    const mandy = { ...byId('xm-mistletoe'), instanceId: 'mandy' };
    const stayed = resolveArrival({
      card: mandy, ownField: [mandy], enemyField: [], ownHp: 30, enemyHp: 30,
    });
    expect(stayed.ownField.map((card) => card.instanceId)).toEqual(['mandy']);
    expect(stayed.logs.join(' ')).toMatch(/Nobody is opposite/);
  });
});

describe('Eggnog and Regift', () => {
  it('makes a random enemy miss their next swing', () => {
    const eddie = { ...byId('xm-nog'), instanceId: 'eddie', currentHp: 3 };
    const a = bear({ instanceId: 'a', name: 'A' });
    const b = bear({ instanceId: 'b', name: 'B' });
    const spilled = spillEggnog([a, b], () => 0.9);
    expect(spilled.target.instanceId).toBe('b');
    expect(spilled.enemyField[1].hungover).toBe(true);
    expect(canAttack(spilled.enemyField[1])).toBe(false);
    expect(canAttack(spilled.enemyField[0])).toBe(true);
    const nice = resolveArrival({
      card: eddie, ownField: [eddie], enemyField: [a, b], ownHp: 30, enemyHp: 30, random: () => 0,
    });
    expect(nice.enemyField.some((card) => card.hungover)).toBe(false);
    expect(nice.ownField[0].attack).toBe(eddie.attack + 1);
    const naughty = resolveArrival({
      card: eddie, ownField: [eddie], enemyField: [a, b], ownHp: 30, enemyHp: 30, random: () => 0.9,
    });
    expect(naughty.enemyField.some((card) => card.hungover)).toBe(true);
    expect(naughty.ownField[0].attack).toBe(eddie.attack);
    const drank = resolveArrival({
      card: eddie, ownField: [eddie], enemyField: [], ownHp: 30, enemyHp: 30, random: () => 0,
    });
    expect(drank.ownField[0].attack).toBe(eddie.attack + 1);
  });

  it('swaps attack with a random enemy and leaves the bodies where they are', () => {
    const stan = { ...byId('xm-secret'), instanceId: 'stan', currentHp: 4, attack: 2 };
    const victim = bear({ instanceId: 'v', name: 'Victim', attack: 7 });
    const gifted = regiftAttack([stan], [victim], 'stan', () => 0);
    expect(gifted.ownField[0].attack).toBe(7);
    expect(gifted.enemyField[0].attack).toBe(2);
    expect(gifted.ownField[0].instanceId).toBe('stan');
    expect(gifted.enemyField[0].currentHp).toBe(3);
  });
});

// The nog is a coin: Naughty sits the pick out, Nice hands Eddie +1 attack and
// takes the sitting back. "Takes it back" means the sitting the spill added.
// A Hungover bear that swung last turn is hungover through the whole of the
// other side's turn, and a table of nothing but those leaves the spill no one
// fresh to pick, so it falls back to a bear that is already sitting out. A Nice
// coin used to write `hungover: false` on that bear, waking a hangover it had
// earned and the other side had paid for. The board now keeps that hangover
// (`keepEarnedHangover`). The Pub Brawl engine does not ask for it, because a
// stored replay was hashed with the old result: see the replay tests below.
describe('Eggnog and a hangover the target already had', () => {
  const eddie = { ...byId('xm-nog'), instanceId: 'eddie', currentHp: 3 };
  // The PvP tapes replay these draws in this order: the pick, then the coin.
  const rolls = (...values) => {
    let used = 0;
    const random = () => values[used++];
    random.used = () => used;
    return random;
  };
  // `board` is the single-player board's rule: a Nice coin hands back only the
  // sitting its own pour added. The PvP engine, the edge functions that walk a
  // stored log and the headless sim call with no option, and there a Nice coin
  // clears whatever hangover the target had.
  const arrive = (enemyField, random, { board = true } = {}) => resolveArrival({
    card: eddie,
    ownField: [eddie],
    enemyField,
    ownHp: 30,
    enemyHp: 30,
    random,
    ...(board ? { keepEarnedHangover: true } : {}),
  });
  const sitting = (over) => bear({ hungover: true, ...over });

  it('leaves a bear that was already hungover hungover when the coin comes up Nice, on the board', () => {
    const hank = sitting({ instanceId: 'hank', name: 'Hank' });
    const nice = arrive([hank], rolls(0, 0.1));
    expect(nice.enemyField[0].hungover).toBe(true);
    expect(canAttack({ ...nice.enemyField[0], hasAttacked: false, summoningSick: false })).toBe(false);
    expect(nice.ownField[0].attack).toBe(eddie.attack + 1);
    expect(nice.logs.join(' ')).toMatch(/It agreed with him/);
  });

  it('leaves it hungover on Naughty too, and Eddie keeps his attack', () => {
    const hank = sitting({ instanceId: 'hank', name: 'Hank' });
    const naughty = arrive([hank], rolls(0, 0.9));
    expect(naughty.enemyField[0].hungover).toBe(true);
    expect(naughty.ownField[0].attack).toBe(eddie.attack);
    expect(naughty.logs.join(' ')).toMatch(/They miss their next swing/);
  });

  it('still hands back the sitting its own pour added, on Nice', () => {
    const fresh = bear({ instanceId: 'fresh', name: 'Fresh' });
    expect(arrive([fresh], rolls(0, 0.1)).enemyField[0].hungover).toBe(false);
    expect(arrive([fresh], rolls(0, 0.9)).enemyField[0].hungover).toBe(true);
  });

  it('wakes no one but the bear it poured for', () => {
    const a = sitting({ instanceId: 'a', name: 'A' });
    const b = bear({ instanceId: 'b', name: 'B' });
    // A fresh bear exists, so the pour goes to B and A is not in the pool.
    const mixed = arrive([a, b], rolls(0, 0.1));
    expect(mixed.enemyField.map((card) => !!card.hungover)).toEqual([true, false]);
    // Nobody is fresh: the pool is the whole table and the second bear is
    // picked. On Nice both are still sitting out, as they were.
    const c = sitting({ instanceId: 'c', name: 'C' });
    const all = arrive([a, c], rolls(0.9, 0.1));
    expect(all.enemyField.map((card) => !!card.hungover)).toEqual([true, true]);
  });

  // The default is the engine's: nothing the board asks for leaks into a caller
  // that does not ask. A Nice coin on a bear that was already sitting out wakes
  // it, as it always has in a match and in every replay stored from one.
  it('wakes a bear that was already hungover on a Nice coin when no one asks otherwise', () => {
    const hank = sitting({ instanceId: 'hank', name: 'Hank' });
    const nice = arrive([hank], rolls(0, 0.1), { board: false });
    expect(nice.enemyField[0].hungover).toBe(false);
    expect(canAttack({ ...nice.enemyField[0], hasAttacked: false, summoningSick: false })).toBe(true);
    expect(nice.ownField[0].attack).toBe(eddie.attack + 1);
    expect(nice.logs.join(' ')).toMatch(/It agreed with him/);
    // Naughty never changed: the sitting stays, asked or not.
    const naughty = arrive([hank], rolls(0, 0.9), { board: false });
    expect(naughty.enemyField[0].hungover).toBe(true);
    expect(naughty.ownField[0].attack).toBe(eddie.attack);
  });

  it.each([
    ['on the board', true],
    ['by default', false],
  ])('keeps the draws in order, the pick and then the coin, and flips no coin with nobody to pour for, %s', (_, board) => {
    const a = bear({ instanceId: 'a', name: 'A' });
    const b = bear({ instanceId: 'b', name: 'B' });
    // 0.9 picks the second of two. Were the coin drawn first it would read
    // Naughty, the pour would land, and B would still be sitting.
    const random = rolls(0.9, 0.1);
    const nice = arrive([a, b], random, { board });
    expect(random.used()).toBe(2);
    expect(nice.enemyField.map((card) => !!card.hungover)).toEqual([false, false]);
    expect(nice.logs.join(' ')).toMatch(/poured for B/);

    const none = rolls();
    arrive([], none, { board });
    expect(none.used()).toBe(0);
  });

  it('reports what the target was before the spill', () => {
    const fresh = bear({ instanceId: 'fresh' });
    const sat = sitting({ instanceId: 'sat' });
    expect(spillEggnog([fresh], () => 0).wasHungover).toBe(false);
    expect(spillEggnog([sat], () => 0).wasHungover).toBe(true);
    expect(spillEggnog([sat, fresh], () => 0).wasHungover).toBe(false);
    expect(spillEggnog([], () => 0)).toMatchObject({ target: null, wasHungover: false });
  });

  // The PvP engine (and the edge functions that run it) call resolveArrival
  // with no option, and a stored replay is walked again, its hash checked, for
  // as long as it is kept. A Nice coin on a bear that was already sitting out
  // has always cleared its hangover there, so a replay whose next move swings
  // that bear must still walk. A bear that stayed asleep would refuse the swing
  // and end the replay on 'spent'.
  describe('in a PvP replay', () => {
    const SEED = 1;
    const idsA = ['xm-nog', ...Array(9).fill('ck-rita')];
    const idsB = Array(10).fill(22);
    // b plays Hank and readies him, swings once (the morning after is booked),
    // then a's Eddie pours onto a table that is wholly sitting out. Seed 1
    // flips Nice. What b does with Hank next is the tail.
    const intro = [
      { seat: 'a', intent: { type: 'mulligan', toss: [] } },
      { seat: 'b', intent: { type: 'mulligan', toss: [] } },
      { seat: 'b', intent: { type: 'play', instanceId: 'b-1' } },
      { seat: 'b', intent: { type: 'end' } },
      { seat: 'a', intent: { type: 'end' } },
      { seat: 'b', intent: { type: 'attack', attackerId: 'b-1', targetId: 'face' } },
      { seat: 'b', intent: { type: 'end' } },
      { seat: 'a', intent: { type: 'play', instanceId: 'a-1' } },
      { seat: 'a', intent: { type: 'end' } },
    ];
    const swing = [{ seat: 'b', intent: { type: 'attack', attackerId: 'b-1', targetId: 'a-1' } }];
    const setup = {
      v: 1,
      seed: SEED,
      deckA: cardsFor(idsA),
      deckB: cardsFor(idsB),
      nameA: 'Ada',
      nameB: 'Bea',
      rules: { id: 'standard' },
      first: 'b',
      preserveOrder: true,
    };
    // The hash of the whole walk, taken from the engine as it stood when
    // replays were first stored. If this moves, every replay already stored
    // fails its hash: that is an ENGINE_VERSION decision, not a test to retune.
    const STORED_HASH = 'ce84f265';

    it('sits Hank down before the pour, and the Nice coin wakes him, as every stored replay has it', () => {
      const asleep = replay(setup, intro.slice(0, -2));
      expect(asleep.ok).toBe(true);
      expect(asleep.state.seats.b.field).toHaveLength(1);
      expect(asleep.state.seats.b.field[0]).toMatchObject({ instanceId: 'b-1', hungover: true });

      const poured = replay(setup, intro);
      expect(poured.ok).toBe(true);
      expect(poured.state.log.join(' ')).toMatch(/Eggnog Eddie poured for Hungover Hank\. It agreed with him/);
      expect(poured.state.seats.b.field[0].hungover).toBe(false);
    });

    it('lets him swing next, and the walk ends on the hash it was stored with', () => {
      const walked = replay(setup, [...intro, ...swing]);
      expect(walked.ok).toBe(true);
      expect(walked.state.seats.b.field[0].hasAttacked).toBe(true);
      expect(walked.hash).toBe(STORED_HASH);
      expect(stateHash(walked.state)).toBe(STORED_HASH);
    });

    it('walks a log stored by that engine through the codec, hash and all', () => {
      const stored = packLog({
        seed: SEED,
        deckA: setup.deckA,
        deckB: setup.deckB,
        rules: setup.rules,
        first: 'b',
        names: ['Ada', 'Bea'],
        kind: 'pvp',
        actions: [...intro, ...swing],
        preserveOrder: true,
      });
      expect(stored).not.toBeNull();
      expect(stored.hash).toBe(STORED_HASH);
      // As the replay table keeps it and the replay function reads it back.
      const again = playLog(JSON.parse(JSON.stringify(stored)));
      expect(again.ok).toBe(true);
      expect(again.hash).toBe(STORED_HASH);
    });
  });
});

describe('Encore', () => {
  it('ignores Shield and takes it off a bear that lives', () => {
    const elf = { ...byId('xm-elf'), instanceId: 'elf' };
    const wall = bear({ instanceId: 'wall', name: 'Wall', ability: 'shield', attack: 1, defense: 8, currentHp: 8 });
    expect(damageToCreatureHp(elf, wall)).toBe(3);
    expect(damageToCreatureHp({ attack: 3, ability: 'none' }, wall)).toBe(1);
    const lived = resolveCreatureHit(elf, wall);
    expect(lived.survivor.ability).toBe('none');
    expect(lived.survivor.currentHp).toBe(5);
    const frail = { ...wall, currentHp: 2 };
    const ruined = resolveCreatureHit(elf, frail);
    expect(ruined.survivor).toBeNull();
  });
});
