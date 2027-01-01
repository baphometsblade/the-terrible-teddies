import { beforeEach, describe, expect, it } from 'vitest';
import {
  ASIDE_MAX, COACH_AWAY, COACH_FIGHTS, COACH_KEY, COACH_LAST_CALL, COACH_LINES, SAY_MAX, SHOUT_MAX,
  askForCoach, coachDue, coachLine, coachName, coachPress, coachStep, noteCoachedFight, readCoach, sendCoachAway,
} from './coach';
import { applyHouseIntent, createHouseFight } from './houseBattle';
import { QUIPS } from '../utils/teddyTalk';
import { canAttack, canSwingFace, getValidTargets } from '../utils/battleUtils';
import { canRally, hasMoveLeft, isUsefulPlay, MAX_FIELD_SIZE } from '../components/GameBoard/turn';
import { readyMoves } from './moves';
import { BEAR_MOVES } from '../data/bearMoves';
import { ALL_CARDS, FRESH_START, LAST_CALL_HP } from '../stores/gameStore';

const card = (name, over = {}) => ({
  id: name, instanceId: `i-${name}`, name, type: 'action', cost: 2, attack: 2, defense: 2, currentHp: 2, ...over,
});
const table = (over = {}) => ({
  mulligan: false, picked: 0, playerTurn: true, ready: true, turn: 3,
  hand: [], field: [], foes: [], energy: 3, health: 30, maxHealth: 30, foeHealth: 25,
  momentum: 0, deckSize: 5, bonus: 0, attacker: null, raisedId: null, ...over,
});
const id = (t) => coachStep(t)?.id ?? null;
const say = (t) => coachLine(coachStep(t))?.say ?? null;

const memory = () => {
  const kept = new Map();
  return {
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => kept.set(k, String(v)),
    kept,
  };
};

describe('coachStep: what is really on the board', () => {
  it('reads the opening hand', () => {
    const barry = card('Barry', { cost: 1 });
    const whale = card('Whale', { cost: 6 });
    const heal = card('Heal', { type: 'special', effect: 'heal', amount: 5 });
    const opening = (hand, over) => table({ mulligan: true, turn: 1, hand, ...over });
    expect(id(opening([barry, heal]))).toBe('keep');
    expect(say(opening([barry, heal]))).toContain('Barry');
    expect(coachStep(opening([barry, whale]))).toMatchObject({ id: 'tossDear', target: { kind: 'hand', id: 'i-Whale' } });
    expect(coachStep(opening([heal]))).toMatchObject({ id: 'tossIdle', target: { kind: 'hand', id: 'i-Heal' } });
    expect(say(opening([barry, whale], { picked: 2 }))).toContain('Press Swap 2');
    expect(id(opening([card('Four', { cost: 4 })]))).toBe('keepAny');
    expect(id(opening([]))).toBeNull();
  });

  it('names a card the player can pay for, and what it costs', () => {
    const t = table({ hand: [card('Barry', { cost: 1 }), card('Ted', { cost: 3 }), card('Whale', { cost: 6 })] });
    expect(coachStep(t)).toMatchObject({ id: 'play', target: { kind: 'hand', id: 'i-Ted' } });
    expect(say(t)).toBe('Play Ted. It costs 3, you have 3.');
  });

  it("charges Swarm's discount, not the printed cost", () => {
    const tim = card('Tim', { ability: 'swarm', cost: 2 });
    const t = table({ hand: [tim], field: [card('Ted', { summoningSick: true })], energy: 1 });
    expect(say(t)).toBe('Play Tim. It costs 1, you have 1.');
  });

  it('asks for the second tap once a finger has lifted a card', () => {
    const barry = card('Barry');
    expect(id(table({ hand: [barry, card('Ted')], raisedId: 'i-Barry' }))).toBe('again');
    // Lifted and out of reach: the hint on the card says so, the coach goes on.
    const t = table({ hand: [card('Whale', { cost: 6 }), barry], raisedId: 'i-Whale' });
    expect(coachStep(t)).toMatchObject({ id: 'play', target: { id: 'i-Barry' } });
  });

  it('says why a bear that just sat down does nothing, and points at End Turn', () => {
    const t = table({ field: [card('Ted', { summoningSick: true })], energy: 0 });
    expect(coachStep(t)).toMatchObject({
      id: 'sat', target: { kind: 'button', id: 'end' }, about: { kind: 'field', id: 'i-Ted' },
    });
    expect(id(table({ field: [card('May', { hungover: true })] }))).toBe('sore');
    expect(id(table())).toBe('end');
  });

  it('walks a swing: pick your bear, then the victim', () => {
    const ted = card('Ted');
    const field = [ted];
    const foes = [card('Larry')];
    expect(coachStep(table({ field, foes }))).toMatchObject({ id: 'pick', target: { kind: 'field', id: 'i-Ted' } });
    expect(coachStep(table({ field, foes, attacker: ted }))).toMatchObject({ id: 'victim', target: { id: 'i-Larry' } });
    expect(coachStep(table({ field, attacker: ted }))).toMatchObject({ id: 'face', target: { kind: 'face' } });
  });

  it('sends the swing at a bouncer when the rest are behind one, and only then', () => {
    const ted = card('Ted');
    const bruno = card('Bruno', { ability: 'taunt', currentHp: 9 });
    const larry = card('Larry', { currentHp: 1 });
    expect(coachStep(table({ field: [ted], foes: [larry, bruno], attacker: ted })))
      .toMatchObject({ id: 'bouncer', target: { id: 'i-Bruno' } });
    expect(id(table({ field: [ted], foes: [bruno], attacker: ted }))).toBe('victim');
    const randy = card('Randy', { ability: 'protect' });
    expect(coachStep(table({ field: [ted], foes: [larry, randy], attacker: ted })))
      .toMatchObject({ id: 'bouncer', target: { id: 'i-Randy' } });
  });

  it('does not send a Quickie at Chuck, or anyone into a trap that ends them', () => {
    const quinn = card('Quinn', { ability: 'rush', summoningSick: true });
    const trap = card('Honey Trap', { type: 'trap', amount: 3 });
    const ted = card('Ted');
    expect(id(table({ field: [quinn] }))).not.toBe('pick');
    expect(coachStep(table({ field: [quinn], attacker: quinn }))).toMatchObject({ id: 'cancelQuick', target: { id: 'cancel' } });
    expect(say(table({ field: [ted], foes: [trap], attacker: ted }))).toContain('costs you 3');
    expect(id(table({ field: [ted], foes: [trap], health: 3 }))).not.toBe('pick');
    expect(coachStep(table({ field: [ted], foes: [trap], health: 3, attacker: ted }))).toMatchObject({ id: 'cancelTrap', target: { id: 'cancel' } });
  });

  it('calls the Rally when the button is really there', () => {
    const field = [card('Ted', { hasAttacked: true })];
    expect(coachStep(table({ field, momentum: 10 }))).toMatchObject({ id: 'rally', target: { id: 'rally' } });
    expect(id(table({ field, momentum: 9 }))).not.toBe('rally');
    expect(id(table({ momentum: 10 }))).not.toBe('rally');
  });

  it('walks a press: the bear, then the button, then the swing it was for', () => {
    const ted = card('Ted');
    const foes = [card('Larry')];
    const press = { instanceId: 'i-Ted', name: 'Ted', move: 'The Thing', cost: 1 };
    const up = table({ field: [ted], foes, moves: 1, press });
    expect(coachStep(up)).toMatchObject({ id: 'move', target: { kind: 'field', id: 'i-Ted' } });
    expect(say(up)).toBe('Tap Ted, then press The Thing.');
    const held = { ...up, heldId: 'i-Ted', attacker: ted };
    expect(coachStep(held)).toMatchObject({ id: 'press', target: { kind: 'button', id: 'move' } });
    expect(say(held)).toBe('Press The Thing. It costs 1, you have 3.');
    // Pressed, and there is nothing else worth pressing.
    expect(id({ ...held, moves: 0, press: null })).toBe('victim');
    // Somebody else in hand is somebody else's turn, and a win is a win.
    expect(id({ ...held, heldId: 'i-Bea', attacker: card('Bea') })).toBe('victim');
    expect(id({ ...held, foes: [], foeHealth: 1 })).toBe('face');
    // A bear to play comes first: the energy is worth more there.
    expect(id({ ...up, hand: [card('Barry')] })).toBe('play');
  });

  it('changes its tune at last call', () => {
    const heal = card('Fluff Job', { type: 'special', effect: 'heal', amount: 5 });
    const ted = card('Ted');
    expect(id(table({ health: 4, hand: [ted, heal] }))).toBe('lastHeal');
    expect(id(table({ health: 4, hand: [ted] }))).toBe('lastWall');
    expect(id(table({ health: 4, hand: [card('Pete', { ability: 'stealth' })] }))).toBe('play');
    expect(id(table({ foeHealth: 2, field: [ted], hand: [card('Barry')] }))).toBe('lastWin');
    expect(id(table({ foeHealth: 2, field: [ted], foes: [card('Larry')] }))).toBe('pick');
    expect(COACH_LAST_CALL).toBe(LAST_CALL_HP);
  });

  it('keeps a heal for later instead of spilling it', () => {
    const heal = card('Fluff Job', { type: 'special', effect: 'heal', amount: 5 });
    const t = table({ health: 29, hand: [heal] });
    expect(isUsefulPlay(heal, t)).toBe(true);
    expect(coachStep(t)).toMatchObject({ id: 'saving', target: { id: 'end' } });
    expect(id(table({ health: 20, hand: [heal] }))).toBe('heal');
  });

  it("has a line for Chuck's turn and nothing new while a card is dealt", () => {
    expect(id(table({ playerTurn: false, ready: false }))).toBe('chuck');
    expect(coachStep(table({ ready: false }))).toBeNull();
  });
});

/* ---------------------------------------------------------------- the promise */

// A seeded stream, so a failure names a fight that can be replayed.
const stream = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
};
const deal = (rnd, pool, n) => Array.from({ length: n }, () => pool[Math.floor(rnd() * pool.length)]);

const seats = ({ player, opponent }) => ({
  me: { field: player.field, hp: player.hp, maxHp: 30, cut: player.cut, energy: player.energy, hand: player.hand, deck: player.deck },
  foe: { field: opponent.field, hp: opponent.hp, maxHp: opponent.maxHp, cut: opponent.cut },
});

const view = (fight, ui) => ({
  mulligan: fight.phase === 'mulligan',
  picked: ui.toss.size,
  playerTurn: true,
  ready: fight.phase === 'main',
  turn: fight.turn,
  hand: fight.player.hand,
  field: fight.player.field,
  foes: fight.opponent.field,
  energy: fight.player.energy,
  health: fight.player.hp,
  maxHealth: 30,
  foeHealth: fight.opponent.hp,
  momentum: fight.player.momentum,
  deckSize: fight.player.deck.length,
  bonus: fight.rule.damage || 0,
  moves: readyMoves(seats(fight)).length,
  press: coachPress(seats(fight)),
  heldId: ui.held,
  attacker: ui.held ? fight.player.field.find((c) => c.instanceId === ui.held && canAttack(c)) : null,
  raisedId: null,
});

// Is the thing the coach points at on the board, as the board draws it?
const drawn = (target, t) => {
  if (!target) return false;
  if (target.kind === 'hand') return t.hand.some((c) => c.instanceId === target.id);
  if (target.kind === 'field') return [...t.field, ...t.foes].some((c) => c.instanceId === target.id);
  if (target.kind === 'face') {
    return Boolean(t.attacker) && getValidTargets(t.field, t.foes).length === 0 && canSwingFace(t.attacker);
  }
  return {
    keep: t.mulligan,
    swap: t.mulligan && t.picked > 0,
    cancel: Boolean(t.attacker),
    move: Boolean(t.heldId) && t.press?.instanceId === t.heldId,
    rally: canRally(t),
    end: t.ready,
  }[target.id];
};

// Do what the line says and nothing else. Returns the ids it went through.
const obey = (fight0, { max = 600, wander = null } = {}) => {
  let fight = fight0;
  const ui = { toss: new Set(), held: null };
  const seen = [];
  const send = (intent) => {
    const step = applyHouseIntent(fight, intent);
    if (!step.ok) throw new Error(`${seen[seen.length - 1]} -> ${JSON.stringify(intent)} refused: ${step.reason}`);
    fight = step.state;
    ui.held = null;
  };
  for (let i = 0; i < max && fight.phase !== 'over'; i += 1) {
    const t = view(fight, ui);
    const step = coachStep(t);
    if (!step) throw new Error(`nothing to say on turn ${fight.turn}`);
    const words = coachLine(step);
    if (!words || /[{}]|undefined|NaN/.test(words.say)) throw new Error(`bad words for ${step.id}: ${words?.say}`);
    if (!drawn(step.target, t)) throw new Error(`${step.id} points at something that is not there`);
    if (step.about && !drawn(step.about, t)) throw new Error(`${step.id} mentions something that is not there`);
    // Told to pick a bear, then told to put it down: that is a coach with no plan.
    if (!wander && seen[seen.length - 1] === 'pick' && step.id.startsWith('cancel')) throw new Error('picked, then cancelled');
    seen.push(step.id);

    const { target } = step;
    if (t.mulligan) {
      if (target.kind === 'hand') ui.toss.add(target.id);
      else send({ t: 'mulligan', toss: target.id === 'swap' ? [...ui.toss] : [] });
    } else if (target.kind === 'hand') send({ t: 'play', i: target.id });
    else if (target.kind === 'face') send({ t: 'attack', a: ui.held, g: 'face' });
    else if (target.kind === 'field' && t.attacker) {
      send({ t: 'attack', a: ui.held, g: t.attacker.ability === 'blackout' ? undefined : target.id });
    } else if (target.kind === 'field') {
      const bear = t.field.find((c) => c.instanceId === target.id) ?? {};
      if (!canAttack(bear) && t.press?.instanceId !== target.id) throw new Error(`${step.id}: not a bear that can do anything`);
      ui.held = target.id;
    } else if (target.id === 'cancel') ui.held = null;
    else if (target.id === 'move') {
      // As the board does it: a bear that can swing stays in hand.
      const pressed = ui.held;
      send({ t: 'move', i: pressed });
      ui.held = fight.player.field.some((c) => c.instanceId === pressed && canAttack(c)) ? pressed : null;
    } else if (target.id === 'rally') send({ t: 'rally' });
    else {
      // The coach may keep a heal back, and never leaves a swing or a bear unused.
      if (step.id !== 'saving' && hasMoveLeft(t) && t.field.length < MAX_FIELD_SIZE) {
        expect(t.hand.filter((c) => isUsefulPlay(c, t) && c.type === 'action')).toEqual([]);
      }
      send({ t: 'end' });
    }
    // Between lines a player does as they please, and the coach picks up from there.
    if (wander && fight.phase === 'main') {
      const ready = fight.player.field.filter(canAttack);
      const roll = wander();
      if (roll < 0.15 && ready.length) ui.held = ready[Math.floor(wander() * ready.length)].instanceId;
      else if (roll < 0.25 && fight.player.hand.length) {
        const odd = fight.player.hand[Math.floor(wander() * fight.player.hand.length)];
        const step2 = applyHouseIntent(fight, { t: 'play', i: odd.instanceId });
        if (step2.ok) { fight = step2.state; ui.held = null; }
      } else if (roll < 0.3) send({ t: 'end' });
    }
  }
  return { seen, fight };
};

const byId = (n) => ALL_CARDS.find((c) => String(c.id) === String(n));

describe('the promise: nothing it says is refused', () => {
  const crew = ALL_CARDS.filter((c) => c.type === 'action' && c.cost <= 3);

  it('gets a new player through easy fights by being obeyed, and usually wins them', () => {
    const starter = FRESH_START.cardIds.map(byId);
    const ids = new Set();
    let won = 0;
    const FIGHTS = 120;
    for (let seed = 1; seed <= FIGHTS; seed += 1) {
      const rnd = stream(seed);
      const { seen, fight } = obey(createHouseFight({
        seed, playerCards: starter, opponentCards: deal(rnd, crew, 10), difficulty: 'easy',
      }));
      expect(fight.phase, `seed ${seed}`).toBe('over');
      seen.forEach((x) => ids.add(x));
      if (fight.winner === 'player') won += 1;
    }
    // Not a claim about the odds of the game: a coach whose advice loses is a bad one.
    expect(won / FIGHTS).toBeGreaterThan(0.6);
    ['keep', 'play', 'sat', 'pick', 'victim', 'bouncer', 'face', 'move', 'press', 'rally', 'end'].forEach((x) => expect(ids, x).toContain(x));
  });

  it('holds for any deck in the catalog, every difficulty, and a player who wanders off', () => {
    const ids = new Set();
    const of = (test) => ALL_CARDS.filter(test);
    // Whole catalog, then the decks that lead somewhere odd: Quickies and
    // Hungovers, nothing under five, nothing but tricks, bears that open at 4.
    const decks = [
      ALL_CARDS,
      of((c) => c.ability === 'rush' || c.ability === 'hungover'),
      of((c) => c.cost >= 5),
      of((c) => c.type !== 'action'),
      of((c) => c.cost === 4 && c.type === 'action'),
    ];
    // And at his table: anyone, cheap company with traps, the ones who pour.
    const crews = [
      ALL_CARDS,
      of((c) => c.type === 'trap' || c.cost < 3),
      of((c) => ['pour', 'eggnog', 'mistletoe'].includes(c.ability)),
    ];
    for (let seed = 1; seed <= 450; seed += 1) {
      const rnd = stream(seed * 7919);
      const { seen } = obey(createHouseFight({
        seed,
        playerCards: deal(rnd, decks[seed % decks.length], 10),
        opponentCards: deal(rnd, crews[seed % crews.length], 10),
        difficulty: ['easy', 'normal', 'hard'][seed % 3],
        ruleId: 'standard',
      }), { wander: seed % 3 ? rnd : null });
      seen.forEach((x) => ids.add(x));
    }
    // Every line in the table is one a real fight can reach. Three are not
    // looked for here and have a test of their own above: `again` needs a finger
    // and `chuck` his turn, which the engine's log has no room for, and
    // `cancelTrap` wants a trap, an empty table and 3 HP at once.
    const elsewhere = ['again', 'chuck', 'cancelTrap'];
    const unreached = Object.keys(COACH_LINES).filter((x) => !ids.has(x) && !elsewhere.includes(x));
    expect(unreached).toEqual([]);
  });
});

/* ------------------------------------------------------------------- the copy */

describe('the words', () => {
  const longest = [...ALL_CARDS].map(coachName).sort((a, b) => b.length - a.length)[0];
  const longestMove = Object.values(BEAR_MOVES).filter((move) => move.cost).map((move) => move.name)
    .sort((a, b) => b.length - a.length)[0];
  const filled = (key) => coachLine({ id: key, words: { n: longest, t: longest, m: longestMove, c: 10, e: 10, h: 30, k: 10 } });

  it('fits the bar with the longest name in the catalog', () => {
    const over = Object.keys(COACH_LINES).filter((key) => filled(key).say.length > SAY_MAX)
      .map((key) => `${filled(key).say.length}: ${filled(key).say}`);
    expect(over).toEqual([]);
    const asides = Object.values(COACH_LINES).flatMap((row) => row.aside);
    const room = { house: ASIDE_MAX, chuck: SHOUT_MAX };
    expect(asides.filter((a) => a.text.length > room[a.voice]).map((a) => a.text)).toEqual([]);
  });

  it('keeps the two voices apart, and the instruction in neither', () => {
    for (const [key, row] of Object.entries(COACH_LINES)) {
      expect(row.aside.length, key).toBeGreaterThan(0);
      expect(row.say, key).not.toMatch(/!|[A-Z]{3,}/);
      for (const { voice, text } of row.aside) {
        if (voice === 'chuck') expect(text, text).toBe(text.toUpperCase());
        else {
          expect(voice).toBe('house');
          expect(text, text).not.toMatch(/!|[A-Z]{3,}/);
        }
        expect(text).not.toMatch(/\u2014/);
      }
    }
  });

  it('says nothing twice, here or in what Chuck already says', () => {
    const asides = Object.values(COACH_LINES).flatMap((row) => row.aside.map((a) => a.text.toLowerCase()));
    expect(new Set(asides).size).toBe(asides.length);
    const talk = JSON.stringify(QUIPS).toLowerCase();
    expect(asides.filter((text) => talk.includes(text))).toEqual([]);
  });

  it('turns its asides over, and survives a step it has no words for', () => {
    const asides = [0, 1, 2, 3].map((beat) => coachLine({ id: 'play', words: {}, beat }).aside.text);
    expect(new Set(asides).size).toBe(4);
    expect(coachLine(null)).toBeNull();
    expect(coachLine({ id: 'nothing like this' })).toBeNull();
  });

  it('shortens a name at its title', () => {
    expect(coachName({ name: 'Sgt. Snuggles, Dishonorable' })).toBe('Sgt. Snuggles');
    expect(coachName(null)).toBe('that one');
  });

  it('tells a player who sends it away how to get it back', () => {
    expect(COACH_AWAY.description).toContain('Replay the lesson');
  });
});

/* -------------------------------------------------------------- the device key */

describe('who gets a coach', () => {
  let box;
  beforeEach(() => { box = memory(); });
  const rookie = { totalBattles: 0, firstFightSeen: false };

  it('covers two fights and then stops', () => {
    expect(coachDue({ save: rookie }, box)).toBe(true);
    noteCoachedFight(box);
    // The first swing marked the save; this device is still mid-lesson.
    expect(coachDue({ save: { totalBattles: 1, firstFightSeen: true } }, box)).toBe(true);
    noteCoachedFight(box);
    expect(readCoach(box).fights).toBe(COACH_FIGHTS);
    expect(coachDue({ save: rookie }, box)).toBe(false);
  });

  it('is sent away for good with one press', () => {
    sendCoachAway(box);
    expect(coachDue({ save: rookie }, box)).toBe(false);
    expect(JSON.parse(box.kept.get(COACH_KEY))).toEqual({ v: 1, fights: 0, off: true, next: false });
  });

  it('comes back for one fight when a player asks, whoever they are', () => {
    const regular = { totalBattles: 61, firstFightSeen: true };
    sendCoachAway(box);
    askForCoach(box);
    expect(coachDue({ save: regular }, box)).toBe(true);
    noteCoachedFight(box);
    expect(coachDue({ save: regular }, box)).toBe(false);
    // The store's own word for the same request.
    expect(coachDue({ save: { ...regular, coachNextFight: true } }, box)).toBe(true);
  });

  it('leaves regulars, a lesson had elsewhere and the ladder alone', () => {
    expect(coachDue({ save: { totalBattles: 2, firstFightSeen: false } }, box)).toBe(false);
    expect(coachDue({ save: { totalBattles: 1, firstFightSeen: true } }, box)).toBe(false);
    askForCoach(box);
    expect(coachDue({ save: rookie, ghost: true }, box)).toBe(false);
  });

  it('reads anything it does not know as a fresh device', () => {
    for (const junk of ['', 'null', '7', '{"v":2,"fights":2}', '{"v":1,"fights":"x"}', '{oops']) {
      box.setItem(COACH_KEY, junk);
      expect(readCoach(box), junk).toEqual({ fights: 0, off: false, next: false });
    }
    expect(readCoach({ getItem: () => { throw new Error('blocked'); } })).toEqual({ fights: 0, off: false, next: false });
  });
});
