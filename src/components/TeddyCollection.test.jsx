import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import TeddyCollection, { CardDetailDialog } from './TeddyCollection';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';
import { abilityLabel } from '@/lib/abilities';
import { moveFor, moveKind } from '@/lib/moves';
import { moveRules, moveTag } from '@/lib/moveWords';

// The Collection is where a card is read outside a fight, so a bear's own move
// is written out there. Expectations come from the book of moves.
const bears = ALL_CARDS.filter((card) => moveFor(card));
const others = ALL_CARDS.filter((card) => !moveFor(card));
// One of each kind of move, the first of them a bear with an ability as well.
const KINDS = ['passive', 'conditional', 'activated'];
const oneOfEach = KINDS.map((kind) => bears.find((card) => moveKind(moveFor(card)) === kind && abilityLabel(card.ability)));

let host;
let root;
const render = (element) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(element));
};
const detail = (cards, index = 0) => {
  const props = { cards, index, onIndex() {}, onClose() {} };
  if (root) act(() => root.render(createElement(CardDetailDialog, props)));
  else render(createElement(CardDetailDialog, props));
};
const fact = (label) => [...host.querySelectorAll('dt')].find((dt) => dt.textContent === label)?.parentElement ?? null;
const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ animationsEnabled: false });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
});

describe("a card's detail", () => {
  it('has a bear of every kind of move to show', () => {
    expect(oneOfEach.every(Boolean)).toBe(true);
    expect(others.length).toBeGreaterThan(0);
  });

  it("writes out the bear's move: its name, its kind and price, what it does and its line", () => {
    for (const card of oneOfEach) {
      detail([{ ...card, owned: true }]);
      const move = moveFor(card);
      const note = fact('Move').querySelector('[data-move-note]');
      expect(note.dataset.moveNote).toBe(moveKind(move));
      expect([...note.querySelectorAll('p')].map((p) => p.textContent), card.name)
        .toEqual([`${move.name}${moveTag(move)}`, moveRules(move), move.line]);
    }
  });

  it('puts it after the ability and above the flavor line', () => {
    for (const card of oneOfEach) {
      detail([{ ...card, owned: true }]);
      const flavor = [...host.querySelectorAll('p')].find((p) => p.textContent === card.description);
      expect(follows(fact('Ability'), fact('Move')), card.name).toBe(true);
      expect(follows(fact('Move'), flavor), card.name).toBe(true);
    }
  });

  it('shows it for a card that is not owned yet, as it does the ability', () => {
    const [card] = oneOfEach;
    detail([{ ...card, owned: false }]);
    expect(host.textContent).toContain('Not yet collected');
    expect(fact('Ability')).not.toBeNull();
    expect(fact('Move').textContent).toContain(moveFor(card).name);
  });

  it('names it on the big card, and has none for a trap or a special', () => {
    const [card] = oneOfEach;
    detail([{ ...card, owned: true }]);
    expect(host.querySelector('[data-move-line]').textContent).toBe(moveFor(card).name);

    for (const type of ['trap', 'special']) {
      const other = others.find((c) => c.type === type);
      detail([{ ...other, owned: true }]);
      expect(fact('Move'), other.name).toBeNull();
      expect(host.querySelector('[data-move-line], [data-move-note]'), other.name).toBeNull();
    }
  });
});

describe('the album', () => {
  const tile = (card) => host.querySelector(`[aria-label="View ${card.name}"]`);
  // Every tile stays mounted, and one that does not match is hidden.
  const shown = () => [...host.querySelectorAll('[aria-label^="View "]:not(.hidden)')];

  it('prints the move on the face of a bear, owned or not', () => {
    const [card] = oneOfEach;
    const [wanted] = bears.filter((c) => !useGameStore.getState().ownedCards.includes(c.id));
    useGameStore.setState({ ownedCards: [card.id] });
    render(createElement(TeddyCollection));
    for (const one of [card, wanted]) {
      expect(tile(one).querySelector('[data-move-line]').textContent, one.name).toBe(moveFor(one).name);
    }
    expect(tile(others[0]).querySelector('[data-move-line]')).toBeNull();
  });

  it("finds a bear by its move's name in the search box", () => {
    useGameStore.setState({ ownedCards: ALL_CARDS.map((c) => c.id) });
    render(createElement(TeddyCollection));
    expect(shown()).toHaveLength(ALL_CARDS.length);
    const [card] = oneOfEach;
    const box = host.querySelector('input[type="search"]');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, moveFor(card).name);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(shown()).toEqual([tile(card)]);
  });
});
