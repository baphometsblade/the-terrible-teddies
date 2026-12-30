import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardsFor } from '@/lib/pvp/decks';
import { intentForStore } from '@/lib/pvp/authority';
import { applyIntent, createMatch, matchRules, projectFor } from '@/lib/combat/engine';
import { moveOn } from '@/lib/moveStats';
import { describeMove, moveRules } from '@/lib/moveWords';
import { DOUBLE_PRESS_MS } from '@/lib/keyRepeat';
import PubTable from './PubTable';
import { promptFor } from './pubLines';

// The live table with every bear's own move on it, drawn from real engine views.
// Walt (82) and Gus (10) sit down on the first turn and both have a move that is
// pressed; Grandpa (18), opposite, has six health for them to work on.

const DECK_A = [82, 10, 12, 5, 61, 1, 2, 4, 6, 9];
const DECK_B = [18, 62, 18, 62, 69, 1, 2, 4, 6, 9];
const OLD_RULES = { id: 'standard', hp: 0, energy: 6, damage: 0 };

const match = ({ rules = matchRules(OLD_RULES), started = true } = {}) => {
  let state = createMatch({
    seed: 9, deckA: cardsFor(DECK_A), deckB: cardsFor(DECK_B), nameA: 'Fresh Meat', nameB: 'DreadBear',
    rules, first: 'a', preserveOrder: true,
  });
  const go = (seat, intent) => {
    const next = applyIntent(state, { seat, intent });
    expect(next.ok, `${JSON.stringify(intent)}: ${next.error}`).toBe(true);
    state = next.state;
  };
  const deal = (seat) => go(seat, { type: 'play', instanceId: state.seats[seat].hand[0].instanceId });
  const view = () => ({ ...projectFor(state, 'a'), matchId: 'm-1', deadline: null, opponentAway: false });
  if (started) {
    for (const seat of ['a', 'b']) go(seat, { type: 'mulligan', toss: [] });
    deal('a');
    deal('a');
    go('a', { type: 'end' });
    deal('b');
    go('b', { type: 'end' });
  }
  return { go, view };
};

describe('the live table and a bear\'s own move', () => {
  let host;
  let root;
  let game;
  let sent;
  let said;
  let clock;

  const draw = (view = game.view(), props = {}) => act(async () => {
    root.render(
      <PubTable
        view={view}
        onSend={(intent) => sent.push(intent)}
        onSay={(line) => said.push(line)}
        onForfeit={() => {}}
        {...props}
      />,
    );
  });
  /** What the server does with the last thing sent, and the table after it. */
  const answer = async () => {
    game.go('a', intentForStore(sent.at(-1)));
    clock += 1000;
    await draw();
  };
  const all = (selector) => [...host.querySelectorAll(selector)];
  const card = (id) => host.querySelector(`[data-pub-card="${id}"]`);
  const bear = (id) => card(id).querySelector('[role="button"]');
  const mark = (id) => card(id).querySelector('[data-move-mark]');
  const button = () => host.querySelector('[data-move-button]');
  const end = () => all('button').find((node) => node.textContent.trim() === 'End turn');
  const prompt = () => host.querySelector('[data-pub-prompt]').textContent;
  const click = (node) => act(async () => { node.click(); });
  const key = (node, name, more = {}) => act(async () => {
    node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }));
  });
  /** Gus swings, so that his move is the one thing he has left. */
  const gusHasSwung = async () => {
    const { self, opponent } = game.view();
    game.go('a', { type: 'attack', attackerId: self.field[1].instanceId, targetId: opponent.field[0].instanceId });
    await draw();
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    clock = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    sent = [];
    said = [];
    game = match();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('marks the bears whose move can be pressed, and says every move in words', async () => {
    const view = game.view();
    expect(view.legal.moves).toEqual(['a-1', 'a-2']);
    await draw();
    expect(all('[data-move-mark]')).toHaveLength(3);
    expect(mark('a-1').dataset.moveState).toBe('ready');
    expect(mark('a-2').dataset.moveState).toBe('ready');
    expect(mark('b-1').dataset.moveState).toBeUndefined();
    for (const one of [...view.self.field, ...view.opponent.field]) {
      expect(host.querySelector(`#pub-${one.instanceId}`).textContent).toContain(describeMove(one, { playing: true }));
    }
    for (const one of view.self.hand) {
      expect(host.querySelector(`[data-hand-card="${one.instanceId}"] [data-move-line]`).textContent).toContain(moveOn(one).name);
      expect(host.querySelector(`#pub-hand-${one.instanceId}`).textContent).toContain(describeMove(one, { playing: true }));
    }
    // Nobody is picked up, so there is nothing to press yet.
    expect(button()).toBe(null);
  });

  it('gives a bear that can swing its move beside the swing, and keeps it up after', async () => {
    await draw();
    await click(bear('a-1'));
    expect(prompt()).toBe(promptFor({ aiming: 'Whiskey-Sour Walt' }));
    expect(all('[data-lit="target"]')).toHaveLength(1);
    expect(button().getAttribute('aria-label')).toBe('Three Strong Seconds: Whiskey-Sour Walt\'s move, 1 energy');
    // The swing is what it is up for, so the move is not the brass one.
    expect(button().className).toContain('btn-glass');

    await click(button());
    expect(sent).toEqual([{ type: 'move', instanceId: 'a-1' }]);
    await answer();
    expect(game.view().self.field[0].moveUsed).toBe('fight');
    expect(mark('a-1').dataset.moveState).toBe('spent');
    expect(bear('a-1').getAttribute('aria-pressed')).toBe('true');
    expect(all('[data-lit="target"]')).toHaveLength(1);

    // Pressed again, it says why not and asks nobody.
    await click(button());
    expect(button().dataset.ready).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(said).toEqual(['Spent for this fight.']);
  });

  it('picks a bear that cannot swing for its move alone', async () => {
    await gusHasSwung();
    expect(game.view().legal.attackers.map((row) => row.id)).toEqual(['a-1']);
    expect(bear('a-2').dataset.lit).toBe('move');
    expect(bear('a-2').getAttribute('aria-label')).toBe('Pick Anger-Management Gus for its move, Lets It Out');
    await click(bear('a-2'));
    expect(prompt()).toBe(moveRules(moveOn(game.view().self.field[1])));
    expect(host.querySelector('[data-move-prompt]')).not.toBe(null);
    expect(all('[data-lit="target"]')).toHaveLength(0);
    expect(all('button').some((node) => node.getAttribute('aria-label') === 'Put Anger-Management Gus back down')).toBe(true);
    expect(button().className).toContain('btn-brass');

    await click(button());
    expect(sent).toEqual([{ type: 'move', instanceId: 'a-2' }]);
    await answer();
    expect(button()).toBe(null);
    expect(host.querySelector('[data-move-prompt]')).toBe(null);
    expect(bear('a-2')).toBe(null);
  });

  it('puts the bear back down on a second press, and on Escape', async () => {
    await gusHasSwung();
    await click(bear('a-2'));
    await click(bear('a-2'));
    expect(button()).toBe(null);
    await click(bear('a-2'));
    await key(bear('a-2'), 'Escape');
    expect(button()).toBe(null);
    expect(sent).toEqual([]);
  });

  it('sends one at a time', async () => {
    await draw();
    await click(bear('a-1'));
    await draw(game.view(), { busy: true });
    await click(button());
    await key(bear('a-1'), 'm');
    expect(sent).toEqual([]);
    // Nor does a press that went nowhere hold up the next thing asked for.
    await draw();
    await click(end());
    expect(sent).toEqual([{ type: 'end' }]);
  });

  it('answers to M: the bear under the keyboard, or the one picked up', async () => {
    await draw();
    await key(bear('a-2'), 'm', { ctrlKey: true });
    await key(bear('a-2'), 'm', { repeat: true });
    expect(sent).toEqual([]);
    await key(bear('a-2'), 'm');
    expect(sent).toEqual([{ type: 'move', instanceId: 'a-2' }]);
    await answer();
    await click(bear('a-1'));
    await key(end(), 'M');
    expect(sent.at(-1)).toEqual({ type: 'move', instanceId: 'a-1' });
  });

  // The button goes with the answer and End turn slides in under the finger.
  it('does not end the turn on the second tap of a double tap', async () => {
    await gusHasSwung();
    await click(bear('a-2'));
    await click(button());
    clock += DOUBLE_PRESS_MS - 1;
    await click(end());
    expect(sent.map((intent) => intent.type)).toEqual(['move']);
    clock += 1;
    await click(end());
    expect(sent.map((intent) => intent.type)).toEqual(['move', 'end']);
  });

  it('has a move left while one can be pressed, so End turn is not brass', async () => {
    const view = game.view();
    const legal = { ...view.legal, play: [], attackers: [] };
    await draw({ ...view, legal });
    expect(prompt()).toBe('Pick a bear for its move.');
    expect(end().className).toContain('btn-glass');
    await draw({ ...view, version: view.version + 1, legal: { ...legal, moves: [] } });
    expect(end().className).toContain('btn-brass');
  });

  it('hands the keyboard on when the button goes', async () => {
    await gusHasSwung();
    await click(bear('a-2'));
    button().focus();
    await click(button());
    await answer();
    expect(document.activeElement).toBe(bear('a-1'));
  });

  it('hands it to a bear with only its move left, before End turn', async () => {
    // Somebody else has to be sitting there, or Gus has nobody to take one off.
    game.go('a', { type: 'end' });
    game.go('b', { type: 'play', instanceId: 'b-2' });
    game.go('b', { type: 'end' });
    await gusHasSwung();
    await click(bear('a-1'));
    const target = bear('b-1');
    target.focus();
    await click(target);
    await answer();
    expect(document.activeElement).toBe(bear('a-2'));
    expect(bear('a-2').dataset.lit).toBe('move');
  });

  it('tells a move in the log, in the engine\'s words', async () => {
    await draw();
    await click(bear('a-2'));
    await click(button());
    await answer();
    const line = game.view().log.at(-1);
    expect(line).toMatch(/^Anger-Management Gus: Lets It Out\. 1 off Grandpa Warcrimes\./);
    expect(host.querySelector('[role="log"]').textContent).toContain(line);
    // And as a number off the bear it landed on.
    expect(card('b-1').querySelector('.fx-float').textContent).toBe('−1');
  });

  it('writes the move out once on the card held up', async () => {
    await draw();
    await key(bear('a-1'), 'i');
    const look = host.querySelector('[data-pub-look]');
    const shown = game.view().opponent.field[0];
    expect(look.textContent).toContain(shown.name);
    expect(look.querySelector('[data-move-note]').textContent).toContain(moveRules(moveOn(shown)));
    expect(look.textContent.split(moveRules(moveOn(shown)))).toHaveLength(2);
  });

  // The strip has 75px at 320 beside the clock and the X, which no rules line fits.
  it('holds the bear up on a phone too narrow to say what its move does', async () => {
    vi.stubGlobal('ResizeObserver', class {
      constructor(told) { this.told = told; }

      observe() { this.told([{ contentRect: { width: 304, height: 540 } }]); }

      disconnect() {}
    });
    await gusHasSwung();
    await click(bear('a-2'));
    expect(prompt()).toBe('Its move is below.');
    const rules = moveRules(moveOn(game.view().self.field[1]));
    expect(host.querySelector('[data-pub-look]').textContent).toContain(rules);
    await click(button());
    expect(host.querySelector('[data-pub-look]')).toBe(null);
    // One that can swing is aimed, and nothing may lie over what it is aimed at.
    await answer();
    await click(bear('a-1'));
    expect(host.querySelector('[data-pub-look]')).toBe(null);
  });

  it('reads each move in the opening hand', async () => {
    game = match({ started: false });
    await draw();
    const { hand } = game.view().self;
    expect(hand).toHaveLength(5);
    for (const one of hand) {
      expect(host.querySelector(`#pub-toss-${one.instanceId}`).textContent).toContain(describeMove(one, { playing: true }));
    }
    expect(all('[data-pub-mulligan] [data-move-line]')).toHaveLength(5);
  });

  // A match dealt before the bears had moves, from a server that sends no list.
  it('shows no move where the match was dealt without any', async () => {
    game = match({ rules: OLD_RULES });
    const view = game.view();
    delete view.legal.moves;
    await draw(view);
    expect(all('[data-move-mark], [data-move-line], [data-move-button]')).toHaveLength(0);
    await click(bear('a-1'));
    expect(all('[data-lit="target"]')).toHaveLength(1);
    expect(button()).toBe(null);
    await key(bear('a-1'), 'm');
    await key(bear('a-1'), 'i');
    expect(host.querySelector('[data-pub-look]')).not.toBe(null);
    expect(host.querySelector('[data-move-note]')).toBe(null);
    expect(sent).toEqual([]);
    expect(said).toEqual([]);
  });
});
