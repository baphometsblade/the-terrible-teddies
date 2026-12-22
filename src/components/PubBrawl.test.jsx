import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/seasons', async (importOriginal) => ({
  ...(await importOriginal()),
  isCardAvailable: () => true,
  refreshPackSeasons: () => Promise.resolve(),
}));
vi.mock('@/utils/supabaseClient', () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), unsubscribe: () => {} }),
    removeChannel: () => {},
  },
}));
vi.mock('@/stores/gameStore', async (importOriginal) => ({
  ALL_CARDS: (await importOriginal()).ALL_CARDS,
  useGameStore: (sel) => sel({
    playerName: 'Fresh Meat',
    ownedCards: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    currentDeck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    savedDecks: [],
    recordLiveBrawl: vi.fn(),
  }),
}));

const net = vi.hoisted(() => ({ ghost: null }));
vi.mock('@/lib/pvp/client', async (importOriginal) => ({
  ...(await importOriginal()),
  pvpPost: async (fn, { op }) => (op === 'leave' ? { ok: true } : { ok: true, status: 'waiting', offerGhost: true, rating: 1000 }),
}));
vi.mock('@/lib/social/client', async (importOriginal) => ({
  ...(await importOriginal()),
  drawGhost: async () => net.ghost,
}));

import PubBrawl from './PubBrawl';

describe('PubBrawl layout', () => {
  let host;
  let root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('centres the lobby surface horizontally with max-w-xl on wide screens', async () => {
    await act(async () => {
      root.render(<PubBrawl onLeave={() => {}} onGhost={() => {}} />);
    });
    const screen = host.querySelector('[data-screen="pub"]');
    expect(screen).not.toBeNull();
    const classes = screen.className.split(/\s+/);
    expect(classes).toContain('mx-auto');
    expect(classes).toContain('w-full');
    expect(classes).toContain('max-w-xl');
    expect(host.querySelector('h1')?.textContent).toBe('Pub Brawl');
  });

  // The board plays these when the server will not lock the deal. Without them
  // the player fought a house crew under the rival's name.
  it('takes the ghost\'s own cards to the board with the ticket', async () => {
    const deck = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    net.ghost = {
      ok: true, match_id: 'm-1', rival_name: 'DreadBear', label: 'Saved deck', deck,
      rival_rating: 1050, your_rating: 1000, kind: 'ghost',
    };
    const onGhost = vi.fn();
    await act(async () => { root.render(<PubBrawl onLeave={() => {}} onGhost={onGhost} />); });
    const press = (label) => act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label).click();
    });
    await press('Take a stool');
    await press('Nobody human. Fight a ghost.');
    expect(onGhost).toHaveBeenCalledTimes(1);
    const [ticket] = onGhost.mock.calls[0];
    expect(ticket).toMatchObject({ matchId: 'm-1', rivalName: 'DreadBear' });
    expect(ticket.cards.map((card) => card.id)).toEqual(deck);
    for (const card of ticket.cards) expect(card.name, `card ${card.id}`).toBeTruthy();
  });
});
