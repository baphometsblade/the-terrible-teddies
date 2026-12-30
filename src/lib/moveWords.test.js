import { describe, expect, it } from 'vitest';
import { BEAR_MOVES } from '@/data/bearMoves';
import { OPPONENT_GOONS } from '@/data/opponentRoster';
import { BOSS_CARD } from '@/lib/houseRules';
import { ALL_CARDS } from '@/stores/gameStore';
import { EFFECT_NAMES, KIND_LABELS, stampMove } from './moves';
import { OWN_CONDITIONS } from './moveStats';
import { describeMove, moveCaption, moveDid, moveFace, moveLine, moveRules, moveTag } from './moveWords';

// The words of a move: whole, short enough, and there only for a bear that has
// one. Whether they are true of what the engine does is moves.test.js.

const bears = [...ALL_CARDS, ...OPPONENT_GOONS, BOSS_CARD].filter((card) => card.type === 'action');

/** What is wrong with a line a player reads. */
const faults = (text) => Object.entries({
  'nothing said': !text.trim(),
  'a hole': /undefined|null|NaN|\[object/.test(text),
  'a double space': /\s{2}|^\s|\s$/.test(text),
  'words run together': /\.\.|,,|: ?[.:]|, ?[.:]| [.,]|\band (?:and|[.,])/.test(text),
  'no full stop': !text.endsWith('.'),
  'no capital': !/^[A-Z+\d]/.test(text),
  'no capital after a full stop': /\. [a-z]/.test(text),
  'the wrong voice': /[!—–]/.test(text),
}).filter(([, wrong]) => wrong).map(([fault]) => `${fault}: "${text}"`);

// Every way the engine lets a row be written, whether or not a bear uses it yet.
const MOMENTS = ['arrive', 'dawn', 'dusk', 'swing', 'hit', 'face', 'kill', 'fall', 'friendIn', 'friendOut'];
const CONDITIONS = [...Object.keys(OWN_CONDITIONS), 'outnumbered', 'quiet', 'idle'];
const FOES = ['weakest', 'strongest', 'all'];
const FRIENDS = ['self', 'friends', 'all', 'best', 'worst'];
const at = (op, whom) => whom.flatMap((who) => [[op, 1, who], [op, 2, who]]);
const FORMS = {
  dmg: at('dmg', [...FOES, 'face']),
  heal: [['heal', 1], ['heal', 2]],
  mend: at('mend', FRIENDS),
  pad: at('pad', FRIENDS),
  pump: at('pump', FRIENDS),
  surge: at('surge', FRIENDS),
  sap: at('sap', FOES),
  sit: FOES.map((who) => ['sit', who]),
  hide: [['hide']],
  again: [['again']],
  rouse: FRIENDS.map((who) => ['rouse', who]),
  draw: [['draw', 1], ['draw', 2]],
  cut: [['cut', 1], ['cut', 2]],
};
const forms = Object.values(FORMS).flat();

const twice = (list) => list.filter((one, i) => list.indexOf(one) !== i);

describe('the rules of a move', () => {
  it('are whole for every bear, wherever they are printed', () => {
    for (const card of bears) {
      const move = BEAR_MOVES[card.id];
      expect([describeMove(card), moveCaption(card).text, moveRules(move)].flatMap(faults), card.name).toEqual([]);
    }
  });

  it('have words for every effect, moment and condition the engine knows', () => {
    expect(Object.keys(FORMS).sort()).toEqual([...EFFECT_NAMES].sort());
    const pressed = forms.map((row) => moveRules({ cost: 1, do: [row] }));
    const moments = MOMENTS.map((on) => moveRules({ on, do: [['heal', 1]] }));
    const conditions = CONDITIONS.map((when) => moveRules({ on: 'dawn', if: when, do: [['heal', 1]] }));
    const standing = Object.keys(OWN_CONDITIONS).map((when) => moveRules({ might: 1, if: when }));
    const numbers = [
      { might: 1 }, { pack: 1 }, { tough: 1 }, { versus: 1, vs: 'hurt' }, { versus: 1, vs: 'bigger' },
    ].map(moveRules);
    for (const said of [pressed, moments, conditions, standing, numbers]) {
      expect(said.flatMap(faults)).toEqual([]);
      // Two rows that do different things never read the same.
      expect(twice(said)).toEqual([]);
    }
  });

  it('name the bear a moment was about', () => {
    const said = (on, row) => moveRules({ on, do: [row] });
    for (const row of [['dmg', 1, 'them'], ['sap', 1, 'them'], ['sit', 'them']]) {
      expect(said('swing', row)).toMatch(/: the bear it hit (takes|loses|misses) /);
      expect(said('hit', row)).toMatch(/: the bear that hit it (takes|loses|misses) /);
    }
    for (const op of ['mend', 'pad', 'pump', 'surge']) expect(said('friendIn', [op, 1, 'them'])).toMatch(/: that bear gets /);
    expect(said('friendIn', ['rouse', 'them'])).toMatch(/: that bear can swing /);
  });

  it('say every figure on the row, and count in good English', () => {
    for (const [id, move] of Object.entries(BEAR_MOVES)) {
      const said = moveCaption({ id, type: 'action' }).text;
      const figures = [move.cost, move.max, move.might, move.pack, move.tough, move.versus, ...(move.do || []).flat()]
        .filter((value) => typeof value === 'number');
      const card = (move.do || []).some(([op, n]) => op === 'draw' && n === 1);
      const left = figures.filter((n) => !new RegExp(`\\b${n}\\b`).test(card && n === 1 ? said.replace('a card', '1 card') : said));
      expect(left, `${move.name}: ${said}`).toEqual([]);
    }
    expect(moveRules({ cost: 1, do: [['draw', 1]] })).toBe('You draw a card.');
    expect(moveRules({ cost: 1, do: [['draw', 2]] })).toBe('You draw 2 cards.');
    for (const op of ['mend', 'pad', 'pump', 'surge']) {
      expect(moveRules({ cost: 1, do: [[op, 1, 'friends']] })).toMatch(/ bears get /);
      expect(moveRules({ cost: 1, do: [[op, 1, 'all']] })).toMatch(/ bears get /);
      expect(moveRules({ cost: 1, do: [[op, 1, 'best']] })).toMatch(/ bear gets /);
      expect(moveRules({ cost: 1, do: [[op, 1, 'worst']] })).toMatch(/ bear gets /);
    }
  });

  it('join two effects once, without naming the same bear twice', () => {
    expect(moveRules({ cost: 1, do: [['pump', 1, 'best'], ['pad', 2, 'best']] }))
      .toBe('Your strongest other bear gets +1 attack and +2 max HP.');
    expect(moveRules({ cost: 1, do: [['pad', 1, 'friends'], ['heal', 2]] }))
      .toBe('Your other bears get +1 max HP and you get 2 HP back.');
    // The rows are played in order, so they are told in it.
    expect(moveRules({ cost: 1, do: [['heal', 2], ['pad', 1, 'friends']] }))
      .toBe('You get 2 HP back and your other bears get +1 max HP.');
  });

  it('say so when a press is good for one fight, and only then', () => {
    for (const move of Object.values(BEAR_MOVES)) {
      expect(/Once a fight\.$/.test(moveRules(move)), move.name).toBe(!!move.once);
    }
  });

  it('are nothing at all for no move', () => {
    expect(moveRules(null)).toBe('');
    expect(moveTag(null)).toBe('');
  });
});

describe('the room a move has', () => {
  // A little over the longest there is. A longer one is not wrong, but look at
  // the board's preview and the hand at 320px (e2e/board.spec.js) before raising it.
  it.each([
    ['its name', 24, (card) => moveFace(card).name],
    ['its rules under a card', 92, (card) => moveCaption(card).text],
    ['all of it, read out', 126, (card) => describeMove(card)],
  ])('holds %s in %i characters', (_what, budget, words) => {
    const [longest] = bears.map(words).sort((a, b) => b.length - a.length);
    expect(longest.length, `${longest.length} characters: "${longest}"`).toBeLessThanOrEqual(budget);
  });
});

describe('the name of a move', () => {
  it('is no other bear\'s, however it is spelled', () => {
    const plain = Object.values(BEAR_MOVES).map((move) => move.name.toLowerCase().replace(/^(?:the|a|an) /, '').replace(/[^a-z\d]/g, ''));
    expect(plain.filter((name) => !name)).toEqual([]);
    expect(twice(plain)).toEqual([]);
  });

  it('is written as a title, with no stop and no loose space', () => {
    for (const { name } of Object.values(BEAR_MOVES)) expect(name).toMatch(/^[A-Z][^.!—–]*[^\s.,:]$/);
  });
});

describe('a card and the fight it is in', () => {
  const words = (card, options) => ({
    said: describeMove(card, options), face: moveFace(card, options), caption: moveCaption(card, options),
  });
  const NONE = { said: '', face: null, caption: null };

  it('says the move of any bear when nobody is fighting', () => {
    for (const card of bears) {
      const move = BEAR_MOVES[card.id];
      const { said, face, caption } = words(card);
      expect(face).toEqual({ name: move.name, kind: caption.kind });
      expect(KIND_LABELS[face.kind], card.name).toBeTruthy();
      expect(caption.name).toBe(move.name);
      expect(caption.text).toBe(move.cost ? `${move.cost} energy: ${moveRules(move)}` : moveRules(move));
      expect(said).toBe(`${move.name} (${moveTag(move)}): ${moveRules(move)}`);
    }
  });

  it('says nothing in a fight that was dealt without moves', () => {
    for (const card of bears) expect(words({ ...card, instanceId: 'c' }, { playing: true }), card.name).toEqual(NONE);
  });

  it('says the same in a fight that was dealt with them', () => {
    for (const card of bears) expect(words(stampMove(card), { playing: true }), card.name).toEqual(words(card));
  });

  it('goes by what the fight stamped, not by whose card it is', () => {
    const [one, other] = bears;
    expect(words({ ...one, move: String(other.id) }, { playing: true })).toEqual(words(other));
    expect(words({ ...one, move: 'nobody' }, { playing: true })).toEqual(NONE);
    // A name every object answers to is not a row of the book.
    expect(words({ ...one, move: 'constructor' }, { playing: true })).toEqual(NONE);
    expect(words({ ...one, id: 'constructor' })).toEqual(NONE);
  });

  it('says nothing of a trap, a special or no card', () => {
    for (const card of [...ALL_CARDS.filter((c) => c.type !== 'action'), null, undefined]) {
      expect(words(card)).toEqual(NONE);
      expect(words(card, { playing: true })).toEqual(NONE);
    }
  });
});

describe('what a move did, in the log', () => {
  const ann = (n) => ({ id: 'a', name: 'Ann', n });
  const bo = (n) => ({ id: 'b', name: 'Bo', n });
  // What came back from the table, and the line it makes. `face` is what a
  // `dmg` that lands on the face comes back as.
  const LOG = {
    face: [{ op: 'face', n: 3 }, '3 to the face.'],
    dmg: [{ op: 'dmg', to: [ann(1), bo(2)] }, '1 off Ann and 2 off Bo.'],
    heal: [{ op: 'heal', n: 2 }, '+2 HP.'],
    mend: [{ op: 'mend', to: [ann(1), bo(2)] }, 'Ann gets 1 HP back and Bo gets 2 HP back.'],
    pad: [{ op: 'pad', to: [ann(1)] }, 'Ann gets +1 max HP.'],
    pump: [{ op: 'pump', to: [ann(1)] }, 'Ann gets +1 attack.'],
    surge: [{ op: 'surge', to: [ann(2)] }, 'Ann gets +2 attack this turn.'],
    sap: [{ op: 'sap', to: [ann(1), bo(1)] }, 'Ann loses 1 attack and Bo loses 1 attack.'],
    sit: [{ op: 'sit', to: [ann()] }, 'Ann misses the next swing.'],
    hide: [{ op: 'hide', to: [ann()] }, 'Cy drops out of sight.'],
    again: [{ op: 'again', to: [ann()] }, 'Cy can swing again.'],
    rouse: [{ op: 'rouse', to: [ann(), bo()] }, 'Ann and Bo can swing now.'],
    draw: [{ op: 'draw', n: 2 }, '2 cards drawn.'],
    cut: [{ op: 'cut', n: 1 }, '1 less energy next turn.'],
  };
  const did = (rows, down = []) => moveDid({ did: rows, down, name: 'Cy' });

  it('has a line for everything that can happen', () => {
    expect(Object.keys(LOG).sort()).toEqual([...EFFECT_NAMES, 'face'].sort());
  });

  it.each(Object.entries(LOG))('tells %s in the figures that came back', (_op, [row, line]) => {
    expect(did([row])).toBe(line);
    expect(faults(line)).toEqual([]);
  });

  it('counts one card and three bears as a person would', () => {
    expect(did([{ op: 'draw', n: 1 }])).toBe('One card drawn.');
    expect(did([{ op: 'dmg', to: [ann(1), bo(1), { id: 'd', name: 'Di', n: 1 }] }])).toBe('1 off Ann, 1 off Bo and 1 off Di.');
  });

  it('tells two things in the order they happened, and one bear by name once', () => {
    expect(did([LOG.heal[0], LOG.face[0]])).toBe('+2 HP and 3 to the face.');
    expect(did([LOG.face[0], LOG.heal[0]])).toBe('3 to the face and +2 HP.');
    expect(did([LOG.pump[0], LOG.pad[0]])).toBe('Ann gets +1 attack and +1 max HP.');
  });

  it('says who went down of it', () => {
    expect(did([LOG.dmg[0]], [ann()])).toBe('1 off Ann and 2 off Bo. Ann goes down.');
    expect(did([LOG.dmg[0]], [ann(), bo()])).toBe('1 off Ann and 2 off Bo. Ann and Bo go down.');
  });

  it('opens with whose move it was and what it is called', () => {
    for (const card of bears) {
      const line = moveLine({ name: card.name, move: String(card.id), did: [LOG.heal[0]], down: [] });
      expect(line).toBe(`${card.name}: ${BEAR_MOVES[card.id].name}. +2 HP.`);
    }
  });
});
