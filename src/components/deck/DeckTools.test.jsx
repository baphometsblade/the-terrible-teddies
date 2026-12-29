import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, createRef, act } from 'react';
import { createRoot } from 'react-dom/client';
import DeckBuilder from '../DeckBuilder';
import { useGameStore, ALL_CARDS, FRESH_START } from '@/stores/gameStore';
import { sameDeck } from '@/lib/deck';
import { deckCode } from '@/lib/deckCode';
import { DECK_STYLES, dealDeck, dealablePool, sortCards } from '@/lib/deckTools';
import { DOUBLE_PRESS_MS } from '@/lib/keyRepeat';
import { applySeasonSnapshot, resetSeasonSnapshot } from '@/lib/seasons';
import { CODE_COPY, CODE_REFUSALS, DEAL_COPY, NOTES, POOL_COPY, STYLE_COPY, TOOL_LABELS, WARNINGS } from './deckCopy';
import { SORT_KEY } from './deckSort';

const toasts = vi.hoisted(() => []);
vi.mock('@/components/ui/use-toast', async (importOriginal) => ({
  ...(await importOriginal()),
  useToast: () => ({ toast: (t) => { toasts.push(t); }, dismiss: () => { toasts.length = 0; } }),
}));

// The whole screen, because what matters is what the tools do to the deck in
// the builder: that nothing is lost, that nothing is set, and that every change
// has a way back.
const OWNED = [...FRESH_START.cardIds, 7, 8, 9, 10, 16, 20, 24, 50, 51];
const DECK = [1, 2, 3, 4, 5, 6, 30, 40, 41, 42];
const card = (id) => ALL_CARDS.find((c) => c.id === id);
const POOL = dealablePool(ALL_CARDS, OWNED);

// Most of these wait out a row's exit more than once.
vi.setConfig({ testTimeout: 20000 });

let host;
let root;
let ref;
let left;
const render = (state = {}) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  useGameStore.setState({ ownedCards: OWNED, currentDeck: DECK, savedDecks: [], animationsEnabled: false, ...state });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  ref = createRef();
  left = vi.fn();
  act(() => root.render(createElement(DeckBuilder, { ref, onBackToMenu: left })));
};
const panel = () => host.querySelector('[data-deck-panel]');
const bar = () => host.querySelector('[data-deck-bar]');
const dialog = () => host.querySelector('[role="dialog"]');
const button = (name, within = host) => [...within.querySelectorAll('button, [role="button"]')]
  .find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
const press = (el) => act(() => el.click());
// Rows on their way out are still drawn until their exit is over, so the deck
// is read from its live count and, once settled, from its rows.
const settle = (ms = 700) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const deckRows = () => [...panel().querySelectorAll('[data-flavor-toggle]')].map((el) => el.textContent);
const names = (ids) => ids.map((id) => card(id).name);
const count = () => Number(panel().querySelector('h2').textContent.match(/\((\d+)\/10\)/)[1]);
const note = () => panel().querySelector('[data-deck-note]')?.textContent ?? null;
const battleDeck = () => useGameStore.getState().currentDeck;
const later = (ms) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const type = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});

// Whether the keydown of an auto-repeat is stopped before it can click, and the
// first press of it is not.
const heldEnterIsDropped = (el) => {
  const pressed = (repeat) => {
    const e = new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true });
    act(() => { el.dispatchEvent(e); });
    return e.defaultPrevented;
  };
  return pressed(true) && !pressed(false);
};

beforeEach(() => {
  toasts.length = 0;
  localStorage.clear();
  resetSeasonSnapshot();
  useGameStore.setState(useGameStore.getInitialState(), true);
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const openDeal = async () => {
  press(button(TOOL_LABELS.deal));
  await later(DOUBLE_PRESS_MS + 20);
};

describe('Deal me a deck', () => {
  it('deals the ten its tile showed, sets nothing, and Undo puts the old deck back', async () => {
    render();
    await openDeal();
    expect(dialog().querySelectorAll('[data-style]')).toHaveLength(DECK_STYLES.length);
    press(dialog().querySelector('[data-style="stubborn"]'));
    await settle();
    expect(dialog()).toBeNull();
    const dealt = dealDeck({ pool: POOL, style: 'stubborn' }).map((c) => c.name);
    expect(deckRows()).toEqual(dealt);
    expect(note()).toBe(NOTES.dealt(STYLE_COPY.stubborn.name));
    expect(battleDeck()).toEqual(DECK);
    // It is an unsaved edit like any other, so leaving asks.
    expect(panel().querySelector('[data-unsaved]')).not.toBeNull();
    act(() => ref.current.requestLeave());
    expect(left).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain('Leave without saving?');
    press(button('Keep editing'));
    await settle();

    press(button(TOOL_LABELS.undo, panel()));
    await settle();
    expect(deckRows()).toEqual(names(DECK));
    expect(note()).toBe(NOTES.undone);
    expect(panel().querySelector('[data-unsaved]')).toBeNull();
    expect(button(TOOL_LABELS.undo, panel()).getAttribute('aria-disabled')).toBe('true');
  });

  it('does not take the second tap of the double tap that opened it', () => {
    render();
    press(button(TOOL_LABELS.deal));
    press(dialog().querySelector('[data-style="fast"]'));
    expect(dialog()).not.toBeNull();
    expect(count()).toBe(10);
    expect(note()).toBeNull();
  });

  it('deals round a part-built deck unless it is told to start fresh', async () => {
    render({ currentDeck: DECK.slice(0, 4) });
    await openDeal();
    expect(button(DEAL_COPY.keep(4)).getAttribute('aria-pressed')).toBe('true');
    press(dialog().querySelector('[data-style="fast"]'));
    await settle();
    expect(deckRows().slice(0, 4)).toEqual(names(DECK.slice(0, 4)));
    expect(count()).toBe(10);
    expect(note()).toBe(NOTES.dealtRound(4, 6));

    press(button(TOOL_LABELS.undo, panel()));
    await openDeal();
    press(button(DEAL_COPY.fresh));
    press(dialog().querySelector('[data-style="fast"]'));
    await settle();
    expect(deckRows()).toEqual(dealDeck({ pool: POOL, style: 'fast' }).map((c) => c.name));
  });

  it('says so when it is the deck already out, and adds no step to go back over', async () => {
    render({ currentDeck: dealDeck({ pool: POOL, style: 'steady' }).map((c) => c.id) });
    await openDeal();
    const tile = dialog().querySelector('[data-style="steady"]');
    expect(tile.textContent).toContain(DEAL_COPY.same);
    press(tile);
    expect(note()).toBe(NOTES.same);
    expect(button(TOOL_LABELS.undo, panel()).getAttribute('aria-disabled')).toBe('true');
  });

  it('says how many it could deal when the cards run out', async () => {
    render({ ownedCards: [1, 2, 30], currentDeck: [] });
    await openDeal();
    press(dialog().querySelector('[data-style="fast"]'));
    expect(count()).toBe(6);
    expect(note()).toBe(NOTES.dealtShort(6));
  });
});

describe('Fill the gaps', () => {
  it('completes the deck round what is in it, and a double tap on the bar sets nothing', async () => {
    render();
    const removed = names(DECK).slice(0, 3);
    for (const name of removed) press(button(`Remove ${name} from deck`, panel()));
    await settle();
    expect(count()).toBe(7);
    const fill = button(TOOL_LABELS.fill, bar());
    press(fill);
    expect(count()).toBe(10);
    expect(note()).toBe(NOTES.filled(3));
    // The same element is Set as Current Deck now, or says it is the battle
    // deck, if what went out is what the dealer put back.
    expect(bar().contains(fill)).toBe(true);
    press(fill);
    expect(battleDeck()).toEqual(DECK);
    await settle();
    expect(deckRows().slice(0, 7)).toEqual(names(DECK).slice(3));
    press(button(TOOL_LABELS.undo, bar()));
    expect(count()).toBe(7);
  });

  // Chrome clicks a focused button on every auto-repeat of a held Enter, and
  // the button that filled the deck (or opened the dealer, on an empty one) is
  // the one that sets it a moment later.
  it('a held Enter on the bar goes no further than the fill', () => {
    render();
    press(button(`Remove ${names(DECK)[0]} from deck`, panel()));
    press(button(`Remove ${names(DECK)[1]} from deck`, panel()));
    press(button(`Add ${card(7).name} to deck`));
    const fill = button(TOOL_LABELS.fill, bar());
    press(fill);
    expect(fill.isConnected && fill.textContent).toBe('Set as Current Deck');
    expect(heldEnterIsDropped(fill)).toBe(true);
    expect(heldEnterIsDropped(panel().querySelector('[data-deck-primary]'))).toBe(true);
  });

  it('is off once the deck is full, and says so when nothing is left to deal', () => {
    render();
    const fill = button(TOOL_LABELS.fill, panel());
    expect(fill.getAttribute('aria-disabled')).toBe('true');
    press(fill);
    expect(note()).toBeNull();
    act(() => useGameStore.setState({ ownedCards: [1], currentDeck: [1, 1] }));
    press(button(TOOL_LABELS.fill, panel()));
    expect(note()).toBe(NOTES.noneLeft);
    expect(count()).toBe(2);
  });

  it('gives way on the bar to the deal, while the deck is empty', () => {
    render({ currentDeck: [] });
    press(button(TOOL_LABELS.deal, bar()));
    expect(dialog().querySelector('[data-style]')).not.toBeNull();
  });
});

describe('Undo', () => {
  it('walks back through every kind of change, one at a time', async () => {
    const shelf = [7, 7, 8, 8, 9, 9, 10, 10, 1, 1];
    render({ savedDecks: [{ name: 'Shelf', cards: shelf }] });
    const undo = () => button(TOOL_LABELS.undo, panel());
    press(button(`Remove ${card(42).name} from deck`, panel()));
    press(button(`Add ${card(7).name} to deck`));
    press(button('Shelf', panel()));
    press(button(TOOL_LABELS.clear, panel()));
    // Clearing nothing is not a step.
    press(button(TOOL_LABELS.clear, panel()));
    expect(count()).toBe(0);
    expect(note()).toBe(NOTES.cleared);
    const steps = [shelf, [...DECK.slice(0, 9), 7], DECK.slice(0, 9), DECK];
    for (const step of steps) {
      press(undo());
      await settle();
      expect(deckRows()).toEqual(names(step));
    }
    press(undo());
    expect(count()).toBe(10);
  });

  // The second click of a double click on a tile lands on the dialog on its way
  // out, drawn from the render before the first.
  it('is one step back from a double click on a tile, or on a saved deck', async () => {
    const shelf = [7, 7, 8, 8, 9, 9, 10, 10, 1, 1];
    render({ savedDecks: [{ name: 'Shelf', cards: shelf }] });
    await openDeal();
    const tile = dialog().querySelector('[data-style="stubborn"]');
    press(tile);
    expect(tile.isConnected, 'the dialog is still on its way out').toBe(true);
    press(tile);
    await settle();
    press(button('Shelf', panel()));
    press(button('Shelf', panel()));
    await settle();
    expect(deckRows()).toEqual(names(shelf));
    press(button(TOOL_LABELS.undo, panel()));
    await settle();
    expect(deckRows()).toEqual(dealDeck({ pool: POOL, style: 'stubborn' }).map((c) => c.name));
    press(button(TOOL_LABELS.undo, panel()));
    await settle();
    expect(deckRows()).toEqual(names(DECK));
    expect(button(TOOL_LABELS.undo, panel()).getAttribute('aria-disabled')).toBe('true');
  });

  it('takes one press for one step, however long Enter is held', () => {
    render();
    press(button(`Remove ${card(42).name} from deck`, panel()));
    for (const undo of host.querySelectorAll('[data-undo]')) expect(heldEnterIsDropped(undo)).toBe(true);
  });

  it('a row pressed again on its way out changes nothing', () => {
    render();
    const leaving = button(`Remove ${card(42).name} from deck`, panel());
    press(leaving);
    press(button(`Remove ${card(41).name} from deck`, panel()));
    expect(leaving.isConnected, 'the row is still playing itself out').toBe(true);
    press(leaving);
    expect(count()).toBe(8);
    press(button(TOOL_LABELS.undo, panel()));
    expect(count()).toBe(9);
    press(button(TOOL_LABELS.undo, panel()));
    expect(count()).toBe(10);
    expect(button(TOOL_LABELS.undo, panel()).getAttribute('aria-disabled')).toBe('true');
  });

  it('forgets the way back when the battle deck is changed in another tab', () => {
    render();
    press(button(`Remove ${card(42).name} from deck`, panel()));
    press(button(TOOL_LABELS.undo, panel()));
    act(() => useGameStore.setState({ currentDeck: [7, 7, 8, 8, 9, 9, 10, 10, 1, 1] }));
    expect(button(TOOL_LABELS.undo, panel()).getAttribute('aria-disabled')).toBe('true');
    expect(note()).toBeNull();
  });
});

// Every new player's deck is full, so the first card out of the first pack is
// turned away. What they get told is how to have it.
describe('a card for a full deck', () => {
  const refused = () => toasts.at(-1);
  const waiting = () => panel().querySelector('[data-deck-waiting]')?.textContent ?? null;
  const swapFor = (out, inn) => button(`Take ${card(out).name} out for ${card(inn).name}`, panel());

  it('is told to take one out first', () => {
    render();
    press(button(`Add ${card(7).name} to deck`));
    expect(count()).toBe(10);
    expect(refused().description).toBe('10 is the limit. Take one out first.');
    // Beside the deck, and on the bar below lg with the way to the deck in it.
    expect(waiting()).toBe(NOTES.waiting(card(7).name));
    expect(bar().querySelector('[data-deck-strip]').textContent).toBe(`${NOTES.waiting(card(7).name)}${TOOL_LABELS.open} ${TOOL_LABELS.deck}`);
  });

  it('goes in for the one taken out, in one press and one step of Undo', async () => {
    render();
    press(button(`Add ${card(7).name} to deck`));
    press(swapFor(2, 7));
    await settle();
    expect(deckRows()).toEqual(names([1, 7, 3, 4, 5, 6, 30, 40, 41, 42]));
    expect(note()).toBe(NOTES.swapped(card(7).name));
    expect(waiting()).toBeNull();
    expect(battleDeck()).toEqual(DECK);
    expect(button('Set as Current Deck', panel())).toBeDefined();
    press(button(TOOL_LABELS.undo, panel()));
    await settle();
    expect(deckRows()).toEqual(names(DECK));
    expect(waiting()).toBeNull();
  });

  it('is sent home by a word, or by any other change to the deck', () => {
    render();
    press(button(`Add ${card(7).name} to deck`));
    press(button(TOOL_LABELS.never, panel()));
    expect(waiting()).toBeNull();
    expect(document.activeElement).toBe(panel().querySelector('h2'));
    press(button(`Remove ${card(42).name} from deck`, panel()));
    expect(count()).toBe(9);

    press(button(`Add ${card(8).name} to deck`));
    press(button(`Add ${card(7).name} to deck`));
    expect(waiting()).toBe(NOTES.waiting(card(7).name));
    press(button(TOOL_LABELS.undo, panel()));
    expect(waiting()).toBeNull();
    expect(count()).toBe(9);
  });
});

describe('the focus, once a card is taken out', () => {
  const remove = (id) => button(`Remove ${card(id).name} from deck`, panel());
  const take = (id) => { act(() => remove(id).focus()); press(remove(id)); };

  it('goes to the row that is in its place now, then up, then to the heading', async () => {
    render({ currentDeck: [1, 2, 3] });
    take(2);
    expect(document.activeElement).toBe(remove(3));
    await settle();
    expect(document.activeElement).toBe(remove(3));
    take(3);
    expect(document.activeElement).toBe(remove(1));
    take(1);
    expect(document.activeElement).toBe(panel().querySelector('h2'));
  });

  it('stays where the player has put it', () => {
    render();
    const search = host.querySelector('input[type="search"]');
    act(() => search.focus());
    press(remove(2));
    expect(document.activeElement).toBe(search);
  });

  // The focus lands on another X, so a held Enter would empty the deck.
  it('takes one card for one press, however long Enter is held', () => {
    render();
    expect(heldEnterIsDropped(remove(2))).toBe(true);
  });
});

describe('the question before leaving', () => {
  const ask = async (state) => {
    render(state);
    press(button(`Remove ${card(42).name} from deck`, panel()));
  };

  it('offers to set a deck that is ready, and leaves with it set', async () => {
    await ask();
    press(button(`Add ${card(7).name} to deck`));
    act(() => ref.current.requestLeave());
    press(button('Set as battle deck', dialog()));
    expect(battleDeck()).toEqual([...DECK.slice(0, 9), 7]);
    expect(left).toHaveBeenCalledTimes(1);
  });

  it('offers no such thing for nine cards', async () => {
    await ask();
    act(() => ref.current.requestLeave());
    expect(dialog().textContent).toContain('Leave without saving?');
    expect(button('Set as battle deck', dialog())).toBeUndefined();
  });
});

describe('Deck codes', () => {
  const FRIEND = [1, 1, 2, 7, 8, 9, 10, 'xm-elf', 'xm-elf', 'lg-duke'];
  const openCodes = () => press(button(TOOL_LABELS.code));
  const box = () => dialog().querySelector('textarea');

  it('shows the code of the deck in the builder and copies it', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    render();
    openCodes();
    expect(dialog().querySelector('[data-deck-code]').textContent).toBe(deckCode(DECK));
    await act(async () => button(CODE_COPY.copy).click());
    expect(writeText).toHaveBeenCalledWith(deckCode(DECK));
    expect(button(CODE_COPY.copied)).toBeDefined();
    vi.unstubAllGlobals();
  });

  it('says to copy it by hand when the browser will not', async () => {
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: undefined }));
    document.execCommand = () => false;
    render();
    openCodes();
    await act(async () => button(CODE_COPY.copy).click());
    expect(dialog().textContent).toContain(CODE_COPY.copyFailed);
    vi.unstubAllGlobals();
    delete document.execCommand;
  });

  it('names what is missing, and fills round it only when told to', async () => {
    render();
    openCodes();
    type(box(), `found this in a chat: ${deckCode(FRIEND).toLowerCase()} enjoy`);
    const answer = dialog().querySelector('[data-code-answer]').textContent;
    expect(answer).toContain(CODE_COPY.missing(3, 10));
    expect(answer).toContain(`${card('xm-elf').name} x2`);
    expect(answer).toContain(card('lg-duke').name);
    expect(count()).toBe(10);
    press(button(CODE_COPY.loadHave(7)));
    await settle();
    expect(dialog()).toBeNull();
    expect(sameDeck(deckRows(), names([1, 1, 2, 7, 8, 9, 10]))).toBe(true);
    expect(note()).toBe(NOTES.pasted(7));
    expect(battleDeck()).toEqual(DECK);

    press(button(TOOL_LABELS.undo, panel()));
    openCodes();
    type(box(), deckCode(FRIEND));
    press(button(CODE_COPY.loadFill(7)));
    await settle();
    expect(count()).toBe(10);
    expect(sameDeck(deckRows().slice(0, 7), names([1, 1, 2, 7, 8, 9, 10]))).toBe(true);
    expect(note()).toBe(NOTES.pastedFilled(7, 3));
    expect(battleDeck()).toEqual(DECK);
  });

  it('loads a deck that is all owned in one press', async () => {
    const theirs = [7, 7, 8, 8, 9, 9, 10, 10, 1, 1];
    render();
    openCodes();
    type(box(), deckCode(theirs));
    expect(dialog().textContent).toContain(CODE_COPY.owned(10));
    press(button(CODE_COPY.load));
    await settle();
    expect(sameDeck(deckRows(), names(theirs))).toBe(true);
  });

  it('offers nothing to load when none are owned, or when it is the deck already out', () => {
    render();
    openCodes();
    type(box(), deckCode(['lg-duke']));
    expect(dialog().textContent).toContain(CODE_COPY.noneOwned);
    expect(dialog().textContent).not.toContain(CODE_COPY.load);
    type(box(), deckCode(DECK));
    expect(dialog().textContent).toContain(CODE_COPY.same);
    expect(button(CODE_COPY.load)).toBeUndefined();
  });

  it('refuses rubbish plainly on a press, not while it is being typed', () => {
    render();
    openCodes();
    type(box(), 'TT1-ABC');
    expect(box().getAttribute('aria-invalid')).toBeNull();
    press(button(CODE_COPY.read));
    expect(dialog().textContent).toContain(CODE_REFUSALS.short);
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(box());
    type(box(), 'nothing of the sort');
    expect(dialog().textContent).not.toContain(CODE_REFUSALS.short);
    act(() => { box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(dialog().textContent).toContain(CODE_REFUSALS.none);
    expect(count()).toBe(10);
  });

  it('has no code to give for an empty deck, and still reads theirs', () => {
    render({ currentDeck: [] });
    openCodes();
    expect(dialog().textContent).toContain(CODE_COPY.yoursEmpty);
    expect(button(CODE_COPY.copy)).toBeUndefined();
    type(box(), deckCode([7, 8]));
    press(button(CODE_COPY.load));
    expect(count()).toBe(2);
  });
});

describe('the shape and its warnings', () => {
  const shape = () => panel().querySelector('[data-deck-shape]');
  const shown = () => [...panel().querySelectorAll('[data-warning]')].map((el) => el.textContent);

  it('draws one brick a card and says the same in words, as cards go in and out', () => {
    render();
    expect(shape().querySelectorAll('[data-brick]')).toHaveLength(10);
    expect(shape().querySelector('.sr-only').textContent).toMatch(/^6 bears, 1 trap, 3 specials\./);
    expect(shown()).toEqual([]);
    press(button(`Remove ${card(30).name} from deck`, panel()));
    expect(shape().querySelectorAll('[data-brick]')).toHaveLength(9);
    expect(shape().querySelector('.sr-only').textContent).toMatch(/^6 bears, 0 traps, 3 specials\./);
  });

  it('warns of what is true and stops when it stops being', () => {
    render({ currentDeck: [30, 30, 31, 31, 40] });
    expect(shown()).toEqual([WARNINGS.noBears({})]);
    press(button(`Add ${card(1).name} to deck`));
    expect(shown()).toEqual([]);
  });

  it('speaks of the season only once the server has', () => {
    const deck = [...DECK.slice(0, 9), 'xm-elf'];
    render({ ownedCards: [...OWNED, 'xm-elf'], currentDeck: deck });
    expect(shown()).toEqual([]);
    act(() => applySeasonSnapshot({ seasons: [], serverNow: '2026-06-01T00:00:00Z', loaded: true }));
    expect(shown()).toEqual([WARNINGS.outOfSeason({ names: [card('xm-elf').name] })]);
  });
});

describe('sorting the cards', () => {
  const shownNames = () => [...host.querySelectorAll('[data-pool-cell] [aria-label^="Add "], [data-pool-cell]')]
    .map((el) => el.getAttribute('aria-label')).filter(Boolean).map((label) => label.replace(/^Add (.*) to deck$/, '$1'));

  it('reorders the pool, and this device remembers it', () => {
    render({ currentDeck: [] });
    const owned = ALL_CARDS.filter((c) => OWNED.includes(c.id));
    expect(shownNames()).toEqual(owned.map((c) => c.name));
    const select = host.querySelector('select[aria-label="Sort cards"]');
    for (const order of ['attack', 'name', 'newest']) {
      type(select, order);
      expect(shownNames()).toEqual(sortCards(owned, order, OWNED).map((c) => c.name));
    }
    expect(localStorage.getItem(SORT_KEY)).toBe('newest');
    act(() => root.unmount());
    host.remove();
    render({ currentDeck: [] });
    expect(host.querySelector('select[aria-label="Sort cards"]').value).toBe('newest');
    // A preference of the device: nothing of it is in the save.
    expect(Object.keys(useGameStore.getState()).some((key) => /sort/i.test(key))).toBe(false);
  });

  it('shrugs off a stored order it does not know', () => {
    localStorage.setItem(SORT_KEY, 'sideways');
    render();
    expect(host.querySelector('select[aria-label="Sort cards"]').value).toBe('house');
  });

  it('tells a search nobody answers from having no cards', () => {
    render();
    type(host.querySelector('input[type="search"]'), 'zzzz');
    expect(host.textContent).toContain(POOL_COPY.nobody);
  });
});
