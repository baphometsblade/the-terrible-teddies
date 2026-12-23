import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import CollectionBook from './CollectionBook';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';
import { evergreenCards } from '@/data/seasonsCatalog';
import { menuFacts } from '@/lib/tonight';

// A claimed star tier is noted on the account: no test asks the real one.
vi.mock('@/utils/supabaseClient', async (importOriginal) => ({
  ...(await importOriginal()),
  claimRetentionMark: vi.fn(),
}));

let host;
let root;
const render = () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(CollectionBook)));
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  useGameStore.setState(useGameStore.getInitialState(), true);
});

const commons = () => evergreenCards(ALL_CARDS).filter((card) => card.rarity === 'common');

describe('the album chase', () => {
  it('names the one missing card', () => {
    const owned = commons();
    const missing = owned[owned.length - 1];
    useGameStore.setState({ ownedCards: owned.slice(0, -1).map((card) => card.id), claimedSets: [] });
    render();
    expect(host.querySelector('[data-album-chase]').textContent).toBe(`One card from The Easy Yes: ${missing.name}.`);
  });

  it('says when a finished set has not been claimed', () => {
    useGameStore.setState({ ownedCards: commons().map((card) => card.id), claimedSets: [] });
    render();
    expect(host.querySelector('[data-album-chase]').textContent).toBe('The Easy Yes is full. The house owes you a round.');
    expect(host.querySelector('button[aria-label="Claim The Easy Yes"]')).toBeTruthy();
  });

  // Every rarity has a Naughty List card, and the store pays the starred tier
  // without it. The book asked for all of them, so the menu said a set was
  // ready and there was no button behind it.
  it('hands over a starred tier the menu says is ready, with no party card in hand', () => {
    const ownedCards = commons().map((card) => card.id);
    const cardStars = Object.fromEntries(ownedCards.map((id) => [String(id), 1]));
    useGameStore.setState({ ownedCards, cardStars, claimedSets: ['common'], claimedStarSets: [], coins: 0 });
    const ready = () => menuFacts(useGameStore.getState(), {
      now: new Date(2026, 11, 23, 12), seasons: [], cards: evergreenCards(ALL_CARDS),
    }).album.ready;
    expect(ready()).toBe(1);
    render();
    const button = host.querySelector('button[aria-label="The Easy Yes. They all stayed"]');
    expect(button).toBeTruthy();
    act(() => button.click());
    expect(useGameStore.getState().claimedStarSets).toEqual(['common']);
    expect(useGameStore.getState().coins).toBe(300);
    expect(ready()).toBe(0);
  });
});
