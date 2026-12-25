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
const bar = vi.hoisted(() => ({ onJoin: null, onAccept: null, onForfeit: null, onStatus: null, onSync: null, push: null }));
vi.mock('@/lib/pvp/client', async (importOriginal) => ({
  ...(await importOriginal()),
  watchViews: (_id, onView) => { bar.push = onView; return () => {}; },
  pvpPost: async (_fn, { op, intent }) => {
    if (op === 'join') return bar.onJoin();
    if (op === 'create') return { ok: true, code: 'ab12cd34ef' };
    if (op === 'accept') return bar.onAccept();
    if (op === 'sync') return bar.onSync();
    if (op === 'status') return bar.onStatus();
    if (intent?.type === 'forfeit') return bar.onForfeit();
    return { ok: true };
  },
}));

vi.mock('@/lib/celebrate', () => ({ celebrate: () => {} }));
vi.mock('@/lib/social/client', async (importOriginal) => ({
  ...(await importOriginal()),
  loadSocial: async () => ({ ok: false, reason: 'auth' }),
}));

import PubBrawl from './PubBrawl';
import { DOUBLE_PRESS_MS } from '@/lib/keyRepeat';
import { FORFEIT, INVITE } from './pub/pubLines';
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
// "← Menu" asks first, and the way out is dead for its first moment.
const walkOut = async () => {
  await act(async () => { ref.current.requestLeave(); });
  await act(async () => { await new Promise((done) => { setTimeout(done, DOUBLE_PRESS_MS + 20); }); });
  await press(FORFEIT.go);
};

// The code box, filled in and sent.
const sitAt = async (code) => {
  const box = host.querySelector('[aria-labelledby="pub-code-title"] input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, code);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { box.closest('form').querySelector('button[type="submit"]').click(); });
};

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ ownedCards: MINE, currentDeck: MINE, savedDecks: [{ name: 'The other one', cards: SAVED }] });
  bar.onJoin = () => ({ ok: true, view: live() });
  bar.onForfeit = () => ({ ok: true, view: over() });
  bar.onStatus = () => ({ ok: true, status: 'empty' });
  bar.onSync = () => ({ ok: true });
  bar.onAccept = () => ({ ok: false, error: 'missing' });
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
    await act(async () => { host.querySelector('[aria-labelledby="pub-deck-title"] input[value="1"]').click(); });
    await press('Take a stool');
    expect(log()).toEqual([{ t: expect.any(Number), w: 1, m: 'pub', n: 4, h: live().self.health, k: deckKey(SAVED) }]);
    expect(deckKey(SAVED)).not.toBe(deckKey(MINE));
  });

  it('names no deck for a match this page did not open', async () => {
    bar.onStatus = () => ({ ok: true, view: live() });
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
    await walkOut();
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe('');
    expect(log()).toEqual([{ t: expect.any(Number), w: 0, m: 'pub', n: 4, h: live().self.health, k: deckKey(MINE), q: 1 }]);
    expect(useGameStore.getState()).toMatchObject({ totalBattles: 1, totalLosses: 1 });
  });

  it('is not written twice when the news of the forfeit comes both ways', async () => {
    bar.onForfeit = () => { bar.push(over()); return { ok: true, view: over() }; };
    await render();
    await press('Take a stool');
    await walkOut();
    expect(log()).toHaveLength(1);
  });

  // The server turns a forfeit away from a match that is over, and sends no
  // view with that answer: how it ended comes with the look that follows.
  it('is what happened when the match ended while the forfeit was on its way', async () => {
    bar.onForfeit = () => ({ ok: false, error: 'closed' });
    bar.onSync = () => ({ ok: true, view: over({ youWon: true, reason: 'timeout' }) });
    await render();
    await press('Take a stool');
    await walkOut();
    expect(host.textContent).toBe('');
    expect(log()).toEqual([{ t: expect.any(Number), w: 1, m: 'pub', n: 4, h: live().self.health, k: deckKey(MINE) }]);
    expect(useGameStore.getState()).toMatchObject({ totalBattles: 1, totalWins: 1 });
  });

  it('is a loss and not a fight given up when their clock ran out', async () => {
    await render();
    await press('Take a stool');
    await act(async () => { bar.push(over({ reason: 'timeout' })); });
    expect(log()).toHaveLength(1);
    expect(log()[0]).toMatchObject({ w: 0, m: 'pub' });
    expect(log()[0]).not.toHaveProperty('q');
  });

  // An invite keeps the deck it was made with, and stays open while its host
  // does something else.
  it('is filed under the deck the invite was made with, whatever was put down since', async () => {
    await render();
    await press(INVITE.friend);
    await act(async () => { host.querySelector('[aria-labelledby="pub-deck-title"] input[value="1"]').click(); });
    bar.onJoin = () => ({ ok: true, status: 'waiting', waitMs: 0 });
    await press('Take a stool');
    await act(async () => { bar.push(live({ kind: 'friend' })); });
    await act(async () => { bar.push(over({ kind: 'friend', reason: 'hp', version: 99 })); });
    expect(log().map((row) => row.k)).toEqual([deckKey(MINE)]);
  });

  it('is not filed under a deck that was turned away at another table', async () => {
    await render();
    await press(INVITE.friend);
    await act(async () => { host.querySelector('[aria-labelledby="pub-deck-title"] input[value="1"]').click(); });
    await sitAt('0123456789');
    await act(async () => { bar.push(live({ kind: 'friend' })); });
    await act(async () => { bar.push(over({ kind: 'friend', reason: 'hp', version: 99 })); });
    expect(log().map((row) => row.k)).toEqual([deckKey(MINE)]);
  });

  it('is filed under the deck that was taken to somebody else\'s table', async () => {
    bar.onAccept = () => ({ ok: true, view: live({ kind: 'friend' }) });
    await render();
    await act(async () => { host.querySelector('[aria-labelledby="pub-deck-title"] input[value="1"]').click(); });
    await sitAt('0123456789');
    await act(async () => { bar.push(over({ kind: 'friend', reason: 'hp', version: 99 })); });
    expect(log().map((row) => row.k)).toEqual([deckKey(SAVED)]);
  });

  it('is not made up when the forfeit never got there', async () => {
    bar.onForfeit = () => ({ ok: false, error: 'unreachable' });
    await render();
    await press('Take a stool');
    await walkOut();
    expect(host.textContent).toBe('');
    expect(log()).toEqual([]);
  });

  // Two tabs of one account on one match each hear how it ended.
  it('is written once for a match two tabs are showing', async () => {
    bar.onStatus = () => ({ ok: true, view: live() });
    const pushes = [];
    const second = document.createElement('div');
    document.body.appendChild(second);
    const otherTab = createRoot(second);
    await render();
    pushes.push(bar.push);
    await act(async () => { otherTab.render(<PubBrawl onGhost={() => {}} onLeave={() => {}} />); });
    pushes.push(bar.push);
    for (const push of pushes) await act(async () => { push(over({ reason: 'hp' })); });
    expect(useGameStore.getState()).toMatchObject({ totalBattles: 1, totalLosses: 1 });
    expect(log()).toHaveLength(1);
    await act(async () => otherTab.unmount());
    second.remove();
  });

  it('is not written into the save of whoever another tab signed in meanwhile', async () => {
    useGameStore.setState({ ownerUserId: 'ana' });
    bar.onStatus = () => ({ ok: true, view: live() });
    await render();
    const saved = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
    saved.state.ownerUserId = 'bea';
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(saved));
    await act(async () => { bar.push(over({ reason: 'hp' })); });
    expect(useGameStore.getState()).toMatchObject({ ownerUserId: 'bea', totalBattles: 0 });
    expect(log()).toEqual([]);
  });
});
