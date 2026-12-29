import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import CollectionBook from './CollectionBook';
import { useGameStore, ALL_CARDS, ACHIEVEMENTS } from '@/stores/gameStore';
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

// A round took the coins and starred a card, and the only words that said which
// were for a screen reader: on the screen "2 starred" turned into "3 starred".
describe('another round', () => {
  const first = () => commons()[0];
  const second = () => commons()[1];
  const row = () => host.querySelector('button[aria-label^="The Easy Yes. Another round"]').closest('section');
  const seen = (node) => node.textContent && !node.closest('.sr-only');
  // Each press past the double tap of the last one, unless a test says less.
  let now = 0;
  const press = (after = 1000) => act(() => {
    now += after;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    host.querySelector('button[aria-label^="The Easy Yes. Another round"]').click();
    clock.mockRestore();
  });

  it('says what it buys before it is pressed, and names the card that is next', () => {
    useGameStore.setState({
      ownedCards: commons().map((card) => card.id), cardStars: { [String(first().id)]: 1 }, claimedSets: ['common'], coins: 500,
    });
    render();
    const line = row().querySelector('[data-star-next]');
    expect(seen(line)).toBe(true);
    expect(line.textContent).toBe(`A round stars one card you own here, the least starred first. Next is ${second().name}, star 1 of 3.`);
  });

  it('shows the card that got the star, in the row it was pressed in', () => {
    useGameStore.setState({ ownedCards: commons().map((card) => card.id), cardStars: {}, claimedSets: ['common'], coins: 500 });
    render();
    expect(row().querySelector('[role="status"]').textContent).toBe('');
    press();
    const told = row().querySelector('[role="status"]');
    expect(seen(told)).toBe(true);
    expect(told.querySelector('p').textContent).toBe(`${first().name} came home again. Star 1 of 3.`);
    expect(told.querySelector(`[data-star-card="${first().id}"]`)).toBeTruthy();
    press();
    expect(row().querySelector('[role="status"] p').textContent).toBe(`${second().name} came home again. Star 1 of 3.`);
    expect(useGameStore.getState().cardStars).toEqual({ [String(first().id)]: 1, [String(second().id)]: 1 });
  });

  it('does not spend on a held key', () => {
    useGameStore.setState({ ownedCards: commons().map((card) => card.id), cardStars: {}, claimedSets: ['common'], coins: 500 });
    render();
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    act(() => { host.querySelector('button[aria-label^="The Easy Yes. Another round"]').dispatchEvent(held); });
    expect(held.defaultPrevented).toBe(true);
  });

  it('takes the second tap of a double tap for no round at all', () => {
    useGameStore.setState({ ownedCards: commons().map((card) => card.id), cardStars: {}, claimedSets: ['common'], coins: 500 });
    render();
    press();
    const { coins } = useGameStore.getState();
    press(200);
    expect(useGameStore.getState().coins).toBe(coins);
    expect(useGameStore.getState().cardStars).toEqual({ [String(first().id)]: 1 });
    press();
    expect(useGameStore.getState().cardStars).toEqual({ [String(first().id)]: 1, [String(second().id)]: 1 });
  });

  // The last round the coins stretch to takes its own button away, as Claim
  // does, and the focus used to go to the top of the page with it.
  it('keeps the focus in the row when the press takes its button away', () => {
    useGameStore.setState({
      ownedCards: commons().map((card) => card.id), cardStars: {}, claimedSets: [], coins: 0,
      // Nothing an achievement pays may cover the next round.
      completedAchievements: ACHIEVEMENTS.map((achievement) => achievement.id),
    });
    render();
    const heading = [...host.querySelectorAll('h2')].find((h) => h.textContent === 'The Easy Yes');
    const claim = host.querySelector('button[aria-label="Claim The Easy Yes"]');
    claim.focus();
    act(() => claim.click());
    expect(document.activeElement).toBe(heading);

    act(() => useGameStore.setState({ coins: 10 }));
    host.querySelector('button[aria-label^="The Easy Yes. Another round"]').focus();
    press();
    expect(host.querySelector('button[aria-label^="The Easy Yes. Another round"]')).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it('leaves the focus on the button while there is another round to buy', () => {
    useGameStore.setState({ ownedCards: commons().map((card) => card.id), cardStars: {}, claimedSets: ['common'], coins: 500 });
    render();
    const button = host.querySelector('button[aria-label^="The Easy Yes. Another round"]');
    button.focus();
    press();
    expect(document.activeElement).toBe(button);
  });
});
