import { describe, it, expect, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import CollectionBook from './CollectionBook';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';
import { evergreenCards } from '@/data/seasonsCatalog';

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
});
