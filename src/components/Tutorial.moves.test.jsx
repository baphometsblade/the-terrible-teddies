// The tutorial's page on moves against the moves themselves (src/lib/moves.js).
// Every sentence on it is a rule somebody will act on, so each one is tried
// here on real bears, and its examples have to be what those bears' cards say.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Tutorial, { MOVE_EXAMPLES, TUTORIAL_STEPS, parseLine } from './Tutorial';
import MoveButton from './GameBoard/MoveButton';
import { ALL_CARDS, FRESH_START } from '@/stores/gameStore';
import { OPPONENT_GOONS } from '@/data/opponentRoster';
import { BOSS_CARD } from '@/lib/houseRules';
import {
  describeCantMove, doMove, KIND_LABELS, moveFor, moveKind, readyMoves, stampMove,
} from '@/lib/moves';
import { freshMarks } from '@/lib/moveStats';
import { moveRules } from '@/lib/moveWords';
import { canAttack } from '@/utils/battleUtils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const at = TUTORIAL_STEPS.findIndex((step) => step.moves);
const [intro, kinds, press, read, aside, ...rest] = TUTORIAL_STEPS[at].content.split('\n\n');
const line = (kind) => kinds.split('\n').map(parseLine).find(({ term }) => term === KIND_LABELS[kind]).text;

const bears = ALL_CARDS.filter((card) => card.type === 'action');
const crew = [...OPPONENT_GOONS, BOSS_CARD];
const ofKind = (kind) => [...bears, ...crew].map(moveFor).filter((move) => moveKind(move) === kind);
const pressers = bears.filter((card) => moveKind(moveFor(card)) === 'activated');

const seat = (card, id, more) => stampMove({
  ...card, instanceId: id, currentHp: card.defense, summoningSick: false, hasAttacked: false, ...more,
});
const plain = (id, more) => ({
  id, instanceId: id, name: id, type: 'action', ability: 'none', attack: 3, defense: 6, currentHp: 3, summoningSick: false, hasAttacked: false, ...more,
});
// A table on which every press in the book has something to do.
const table = (bear) => ({
  me: { hp: 12, maxHp: 30, energy: 10, field: [bear, plain('friend')], hand: [], deck: [plain('next'), plain('after')] },
  foe: { hp: 30, maxHp: 30, energy: 0, field: [plain('foe', { currentHp: 6 })], hand: [], deck: [] },
});

describe('what the moves page says', () => {
  it('is the page after the abilities, in five blocks', () => {
    expect(TUTORIAL_STEPS[at - 1].sheets).toBe(true);
    expect(aside).toBeTruthy();
    expect(rest).toEqual([]);
  });

  it('gives every bear one, and Chuck\'s, in as many kinds as there are', () => {
    expect(intro).toMatch(/^Every bear has one, Chuck's included\. Three kinds\.$/);
    expect([...bears, ...crew].filter((card) => !moveFor(card)).map((card) => card.name)).toEqual([]);
    expect(Object.keys(KIND_LABELS)).toHaveLength(3);
    expect(kinds.split('\n').map((row) => parseLine(row).term)).toEqual(Object.values(KIND_LABELS));
  });

  it('says what a passive one is', () => {
    expect(line('passive')).toMatch(/^Always on, or goes off by itself: each turn, each swing, each time it is hit\.$/);
    const passive = ofKind('passive');
    expect(new Set(passive.map((move) => move.on))).toEqual(new Set([undefined, 'dawn', 'dusk', 'swing', 'hit']));
    expect(passive.filter((move) => move.cost || move.if || move.vs)).toEqual([]);
  });

  it('gives three real moments for a conditional one', () => {
    expect(line('conditional')).toMatch(/sitting down, putting a bear down, or you running low on health\.$/);
    const conditional = ofKind('conditional');
    for (const key of ['arrive', 'kill']) expect(conditional.some((move) => move.on === key), key).toBe(true);
    expect(conditional.some((move) => move.if === 'low')).toBe(true);
    expect(conditional.filter((move) => move.cost)).toEqual([]);
  });

  it('says an activated one is pressed, and paid for', () => {
    expect(line('activated')).toMatch(/press it, and costs energy\.$/);
    expect(ofKind('activated').length).toBeGreaterThan(0);
    expect(ofKind('activated').filter((move) => !(move.cost > 0))).toEqual([]);
  });
});

describe('how to press one', () => {
  it.each(pressers.map((card) => [card.name, card]))('%s goes by the page', (_name, card) => {
    const { cost } = moveFor(card);
    const bear = seat(card, 'bear');
    const before = table(bear);

    // "It takes the same energy your cards do."
    const after = doMove(before, 'bear');
    expect(after, 'nothing happened').toBeTruthy();
    expect(after.me.energy).toBe(before.me.energy - cost);
    expect(describeCantMove(bear, { energy: cost - 1 }).description).toContain(`costs ${cost}`);

    // "Once a turn each": it has gone, and the turn after a new one may.
    const spent = after.me.field.find((row) => row.instanceId === 'bear');
    expect(describeCantMove(spent, { energy: 10 })).toBeTruthy();
    expect(doMove(after, 'bear')).toBeNull();
    const rested = describeCantMove(freshMarks(spent), { energy: 10 });
    if (moveFor(card).once) expect(rested).toBeTruthy();
    else expect(rested).toBeNull();

    // "Before or after it swings."
    expect(canAttack(spent)).toBe(true);
    expect(describeCantMove({ ...bear, hasAttacked: true }, { energy: 10 })).toBeNull();

    // "Not on the turn it sits down, and not while it is hungover or kissed."
    for (const mark of ['summoningSick', 'hungover', 'kissed']) {
      expect(describeCantMove({ ...bear, [mark]: true }, { energy: 10 }), mark).toBeTruthy();
      expect(doMove(table({ ...bear, [mark]: true }), 'bear'), mark).toBeNull();
    }
  });

  it('leaves the bear beside it its own press', () => {
    const [one, two] = pressers;
    const both = table(seat(one, 'one'));
    both.me.field = [both.me.field[0], seat(two, 'two')];
    expect(readyMoves(both).map((row) => row.instanceId)).toEqual(['one', 'two']);
    expect(readyMoves(doMove(both, 'one')).map((row) => row.instanceId)).toEqual(['two']);
  });

  it('is what the copy says', () => {
    expect(press).toMatch(/pick up your bear, then press the button with the price on it \{press\}\./);
    expect(press).toMatch(/same energy your cards do\. Once a turn each, before or after it swings \(a few are once a fight, and say so\)\./);
    // Who it finds: "lurker", the only one hiding, is on every table of moves.test.js.
    expect(press).toMatch(/It finds its own target, and never a bear in hiding\./);
    const once = [...bears, ...crew].map(moveFor).filter((move) => move.once);
    expect(once.length).toBeGreaterThan(1);
    expect(once.length).toBeLessThan(ofKind('activated').length / 4);
    for (const move of once) expect(moveRules(move)).toMatch(/Once a fight\.$/);
    expect(press).toMatch(/Not on the turn it sits down, and not while it is hungover or kissed\.$/);
  });

  it('sends a reader somewhere that has them', () => {
    expect(read).toMatch(/hold the card or hover over it\. The Collection has every one you can own\. Chuck's regulars keep theirs quiet until they are on you\.$/);
    expect(readFileSync('src/components/TeddyCollection.jsx', 'utf8')).toMatch(/<MoveNote card=/);
    expect(readFileSync('src/components/GameBoard/GameBoard.jsx', 'utf8')).toMatch(/moveCaption\(previewCard, \{ playing: true \}\)/);
  });

  // It is the House talking: no shouting, no long dash, and nothing to act on.
  it('leaves the rules out of the aside', () => {
    expect(aside).not.toMatch(/[!—–\d]/);
    expect(aside.length).toBeLessThanOrEqual(140);
  });
});

describe('the page itself', () => {
  let container;
  let root;
  const show = async (node) => { await act(async () => { root.render(node); }); };
  const page = () => container.querySelector('[role="region"]');

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
  });

  const openPage = async () => {
    await show(<Tutorial onClose={() => {}} onStartGame={() => {}} />);
    // A page at a time: one leaves before the next comes in.
    for (let i = 0; i < at; i += 1) {
      await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Next').click(); });
      await expect.poll(() => page().textContent).toContain(TUTORIAL_STEPS[i + 1].title);
    }
  };

  it('shows one starter bear of each kind, in its card\'s own words', async () => {
    await openPage();
    expect(Object.keys(MOVE_EXAMPLES)).toEqual(Object.keys(KIND_LABELS));
    for (const [kind, bear] of Object.entries(MOVE_EXAMPLES)) {
      expect(FRESH_START.cardIds, bear.name).toContain(bear.id);
      const move = moveFor(bear);
      expect(moveKind(move)).toBe(kind);
      const row = page().querySelector(`[data-move-example="${kind}"]`);
      expect(row.textContent).toBe(`${move.name} (${bear.name}). ${move.cost ? `${move.cost} energy: ` : ''}${moveRules(move)}`);
      expect(row.closest('li').querySelector('svg'), `${kind} has no picture`).toBeTruthy();
    }
    expect(page().textContent).not.toMatch(/undefined|[{}—]/);
  });

  it('draws the button\'s own marks beside "the button"', async () => {
    await openPage();
    const twin = page().querySelector('[data-twin]');
    expect(twin.getAttribute('aria-hidden')).toBe('true');
    const [price, picture] = [twin.textContent, twin.querySelector('svg').innerHTML];
    const bear = MOVE_EXAMPLES.activated;
    await show(<MoveButton bear={bear} move={moveFor(bear)} ready onPress={() => {}} />);
    const button = container.querySelector('[data-move-button]');
    expect(button.querySelector('svg').innerHTML).toBe(picture);
    expect(button.textContent).toBe(`${moveFor(bear).name}${price}`);
  });
});
