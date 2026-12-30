import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import DeckBuilder from './DeckBuilder';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';
import { abilityLabel } from '@/lib/abilities';
import { moveFor, moveKind } from '@/lib/moves';
import { describeMove, moveRules, moveTag } from '@/lib/moveWords';

// The Deck Builder has no card page, so a card in the deck opens its flavor
// line under its row: the card's joke, drawn as the Collection and the pack
// reveal draw it (FlavorLine). Expectations are read from ALL_CARDS by id.
const card = (id) => ALL_CARDS.find((c) => c.id === id);
const DECK = [1, 2, 6, 30, 40];

let host;
let root;
const render = () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(DeckBuilder, { onBackToMenu() {} })));
};
const panel = () => host.querySelector('[data-deck-panel]');
const toggles = () => [...panel().querySelectorAll('[data-flavor-toggle]')];
const toggleFor = (id) => panel().querySelector(`[data-flavor-toggle][aria-label$="lavor line for ${card(id).name}"]`);
const panels = () => [...panel().querySelectorAll('[data-flavor-panel]')];
// What a toggle opens: the move, then the flavor line.
const opened = (id) => document.getElementById(toggleFor(id).getAttribute('aria-controls'));
const described = (el) => (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
  .map((id) => document.getElementById(id).textContent);

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ ownedCards: ALL_CARDS.map((c) => c.id), currentDeck: DECK, animationsEnabled: false });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe("a deck card's flavor line", () => {
  it('is closed, behind its name, until it is asked for', () => {
    render();
    expect(toggles()).toHaveLength(DECK.length);
    for (const toggle of toggles()) expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panels()).toHaveLength(0);
    for (const id of DECK) expect(panel().textContent).not.toContain(card(id).description);
  });

  it('opens under its row as the data has it, and closes again', () => {
    render();
    act(() => toggleFor(2).click());
    expect(toggleFor(2).getAttribute('aria-expanded')).toBe('true');
    expect(panels()).toHaveLength(1);
    const line = panels()[0].querySelector('p');
    expect(line.textContent).toBe(card(2).description);
    // The toggle says what it controls.
    expect(opened(2).contains(panels()[0])).toBe(true);
    // The row it opened under is card 2's: its name is in that row.
    expect(opened(2).parentElement.querySelector('[data-row-name]').textContent).toBe(card(2).name);

    act(() => toggleFor(2).click());
    expect(toggleFor(2).getAttribute('aria-expanded')).toBe('false');
    expect(toggleFor(2).hasAttribute('aria-controls')).toBe(false);
    expect(panels()).toHaveLength(0);
  });

  it('opens each row on its own', () => {
    render();
    act(() => toggleFor(1).click());
    act(() => toggleFor(30).click());
    expect(panels().map((p) => p.querySelector('p').textContent)).toEqual([card(1).description, card(30).description]);
    act(() => toggleFor(1).click());
    expect(panels().map((p) => p.querySelector('p').textContent)).toEqual([card(30).description]);
  });

  it('goes with its card: a removed card takes its open line with it', async () => {
    render();
    act(() => toggleFor(6).click());
    expect(panels()).toHaveLength(1);
    const remove = panel().querySelector(`button[aria-label="Remove ${card(6).name} from deck"]`);
    act(() => remove.click());
    // The row slides out first (AnimatePresence), then it is gone.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
    expect(toggleFor(6)).toBeNull();
    expect(panels()).toHaveLength(0);
    expect(panel().textContent).not.toContain(card(6).description);
  });

  // Loaded decks name their rows by card and place, so a flag left behind by a
  // removed row would open the same card in the same place when it came back.
  it('does not come back open when the removed card is loaded again', async () => {
    useGameStore.setState({ savedDecks: [{ name: 'Back again', cards: DECK }] });
    render();
    act(() => toggleFor(6).click());
    const remove = panel().querySelector(`button[aria-label="Remove ${card(6).name} from deck"]`);
    act(() => remove.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
    const load = [...panel().querySelectorAll('button')].find((b) => b.textContent === 'Back again');
    act(() => load.click());
    expect(toggleFor(6)).not.toBeNull();
    expect(toggleFor(6).getAttribute('aria-expanded')).toBe('false');
    expect(panels()).toHaveLength(0);
  });

  it('is named for the card, and the name the screen shows is in it', () => {
    render();
    for (const id of DECK) {
      const toggle = toggleFor(id);
      expect(toggle.getAttribute('aria-label')).toBe(`${card(id).type === 'action' ? 'Move and flavor line' : 'Flavor line'} for ${card(id).name}`);
      expect(toggle.querySelector('[data-row-name]').textContent).toBe(card(id).name);
    }
  });

  it('adds one tab stop a row, a button, and no other control', () => {
    render();
    const list = panel().querySelector('[data-deck-list]');
    const stops = list.querySelectorAll('button, a, [tabindex]');
    // The flavor toggle and Remove, for each of the five cards.
    expect(stops).toHaveLength(DECK.length * 2);
    act(() => toggleFor(1).click());
    // An open line is print.
    expect(list.querySelectorAll('button, a, [tabindex]')).toHaveLength(DECK.length * 2);
    expect(panels()[0].querySelector('button, a, [tabindex]')).toBeNull();
  });

  it('does not touch the deck: opening a line changes nothing that is saved or unsaved', () => {
    render();
    act(() => toggleFor(1).click());
    expect(panel().querySelector('[data-unsaved], [data-unset]')).toBeNull();
    expect(useGameStore.getState().currentDeck).toEqual(DECK);
  });
});

// A trap and a special are in the deck too, and have no move.
describe("a deck card's move", () => {
  const bears = DECK.filter((id) => moveFor(card(id)));
  const others = DECK.filter((id) => !moveFor(card(id)));

  it('is named in its row, with its kind, and only for a bear', () => {
    expect(bears.length).toBeGreaterThan(0);
    expect(others.length).toBeGreaterThan(0);
    render();
    for (const id of bears) {
      const line = toggleFor(id).querySelector('[data-row-move]');
      expect(line.textContent).toBe(moveFor(card(id)).name);
      expect(line.dataset.rowMove).toBe(moveKind(moveFor(card(id))));
    }
    for (const id of others) expect(toggleFor(id).querySelector('[data-row-move]')).toBeNull();
  });

  it('is said in full to a screen reader on the row', () => {
    render();
    for (const id of bears) expect(described(toggleFor(id))).toEqual([describeMove(card(id))]);
    for (const id of others) expect(toggleFor(id).hasAttribute('aria-describedby')).toBe(false);
  });

  it('is written out above the flavor line when the row is opened', () => {
    render();
    const [bear] = bears;
    const [other] = others;
    act(() => toggleFor(bear).click());
    const note = opened(bear).querySelector('[data-move-note]');
    const move = moveFor(card(bear));
    for (const words of [move.name, moveTag(move), moveRules(move)]) expect(note.textContent).toContain(words);
    expect([...opened(bear).children]).toEqual([note, panels()[0]]);

    act(() => toggleFor(other).click());
    expect(opened(other).querySelector('[data-move-note]')).toBeNull();
    expect(opened(other).querySelector('[data-flavor-panel] p').textContent).toBe(card(other).description);
  });

  it('is on the face of a card in the pool, and in what the tile says of it', () => {
    render();
    const tile = (id) => host.querySelector(`[aria-label="Add ${card(id).name} to deck"]`);
    // One not in the deck, so nothing but the card's own words describes it.
    const spare = ALL_CARDS.find((c) => !DECK.includes(c.id) && moveFor(c) && abilityLabel(c.ability));
    expect(tile(spare.id).querySelector('[data-move-line]').textContent).toBe(moveFor(spare).name);
    const [words] = described(tile(spare.id));
    expect(words).toContain(describeMove(spare));
    expect(words).toContain(abilityLabel(spare.ability));

    // One already in the deck says how many first.
    const [bear] = bears;
    const [copies, itsWords] = described(tile(bear));
    expect(copies).toMatch(/^1 of 2 /);
    expect(itsWords).toContain(describeMove(card(bear)));
    for (const id of others) expect(tile(id).querySelector('[data-move-line]')).toBeNull();
  });
});

// The refusal says the battle deck is unchanged, and by then it had been changed.
describe('Save As with no slot left', () => {
  const named = (name) => [...host.querySelectorAll('button, [role="button"]')]
    .find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  const TEN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  it('saves nothing and leaves the battle deck as it was', () => {
    const shelf = Array.from({ length: 12 }, (_, i) => ({ name: `Deck ${i}`, cards: TEN }));
    useGameStore.setState({ currentDeck: TEN, savedDecks: shelf });
    render();
    act(() => named(`Remove ${card(1).name} from deck`).click());
    act(() => named(`Add ${card(12).name} to deck`).click());
    act(() => named('Save As...').click());
    const input = host.querySelector('[aria-label="Deck name"]');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'One too many');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => named('Save').click());
    expect(useGameStore.getState().savedDecks).toEqual(shelf);
    expect(useGameStore.getState().currentDeck).toEqual(TEN);
  });
});
