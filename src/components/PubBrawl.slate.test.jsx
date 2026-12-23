import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMatch, projectFor } from '@/lib/combat/engine';
import { cardsFor } from '@/lib/pvp/decks';
import { deckKey } from '@/lib/fightLog';

// A live brawl's row in the fight log (src/lib/fightLog.js): one for each match
// that ended, whichever door the player left by, under the deck they fought
// with and not the one they happen to hold.

vi.mock('@/lib/seasons', async (importOriginal) => ({
  ...(await importOriginal()),
  isCardAvailable: () => true,
  refreshPackSeasons: () => Promise.resolve(),
}));
vi.mock('@/utils/supabaseClient', () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: 'me' } } } }) } },
}));
const bar = vi.hoisted(() => ({ onJoin: null, onForfeit: null, push: null }));
vi.mock('@/lib/pvp/client', async (importOriginal) => ({
  ...(await importOriginal()),
  watchViews: (_id, onView) => { bar.push = onView; return () => {}; },
  pvpPost: async (_fn, { op, intent }) => {
    if (op === 'join') return bar.onJoin();
    if (intent?.type === 'forfeit') return bar.onForfeit();
    return { ok: true };
  },
}));

import PubBrawl from './PubBrawl';
import { useGameStore } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MINE = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const SAVED = [10, 9, 8, 7, 6, 5, 4, 3, 2, 2];
const live = (more = {}) => ({
  ...projectFor(createMatch({
    seed: 9, deckA: cardsFor(MINE), deckB: cardsFor(MINE), nameA: 'QA Bear', nameB: 'Rival Bear',
    rules: { id: 'standard', hp: 0, energy: 0, damage: 0 }, first: 'a',
  }), 'a'),
  matchId: 'm-1', kind: 'ladder', night: null, yourDelta: null, deadline: new Date(Date.now() + 60_000).toISOString(), ...more,
});
const over = (more = {}) => live({ phase: 'over', youWon: false, reason: 'forfeit', turnNumber: 7, yourDelta: -12, ...more });

let host;
let root;
let ref;
const render = async (props = {}) => {
  ref = createRef();
  await act(async () => { root.render(<PubBrawl ref={ref} onGhost={() => {}} onLeave={() => root.render(null)} {...props} />); });
};
const press = (label) => act(async () => {
  [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label).click();
});
const log = () => useGameStore.getState().fightLog;

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ ownedCards: MINE, currentDeck: MINE, savedDecks: [{ name: 'The other one', cards: SAVED }] });
  bar.onJoin = () => ({ ok: true, view: live() });
  bar.onForfeit = () => ({ ok: true, view: over() });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("a live brawl's row", () => {
  it('is filed under the deck that was put on the bar, with the health and the turn it ended on', async () => {
    bar.onJoin = () => ({ ok: true, view: over({ youWon: true, reason: 'hp' }) });
    await render();
    await act(async () => {
      const pick = host.querySelector('#pub-deck');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(pick, '1');
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await press('Take a stool');
    expect(log()).toEqual([{ t: expect.any(Number), w: 1, m: 'pub', n: 4, h: live().self.health, k: deckKey(SAVED) }]);
    expect(deckKey(SAVED)).not.toBe(deckKey(MINE));
  });

  it('names no deck for a match this page did not open', async () => {
    await render();
    await act(async () => { bar.push(over({ reason: 'hp' })); });
    expect(log()).toHaveLength(1);
    expect(log()[0]).toMatchObject({ w: 0, m: 'pub' });
    expect(log()[0]).not.toHaveProperty('k');
    expect(log()[0]).not.toHaveProperty('q');
  });

  it('is written for a match walked out on, once, as the Forfeit button writes it', async () => {
    const onLeave = vi.fn(() => root.render(null));
    await render({ onLeave });
    await press('Take a stool');
    expect(log()).toEqual([]);
    await act(async () => { await ref.current.requestLeave(); });
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe('');
    expect(log()).toEqual([{ t: expect.any(Number), w: 0, m: 'pub', n: 4, h: live().self.health, k: deckKey(MINE), q: 1 }]);
    expect(useGameStore.getState()).toMatchObject({ totalBattles: 1, totalLosses: 1 });
  });

  it('is not written twice when the news of the forfeit comes both ways', async () => {
    bar.onForfeit = () => { bar.push(over()); return { ok: true, view: over() }; };
    await render();
    await press('Take a stool');
    await act(async () => { await ref.current.requestLeave(); });
    expect(log()).toHaveLength(1);
  });

  it('is not made up when the forfeit never got there', async () => {
    bar.onForfeit = () => ({ ok: false, error: 'unreachable' });
    await render();
    await press('Take a stool');
    await act(async () => { await ref.current.requestLeave(); });
    expect(host.textContent).toBe('');
    expect(log()).toEqual([]);
  });
});
