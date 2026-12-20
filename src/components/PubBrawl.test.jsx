import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/seasons', () => ({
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
vi.mock('@/stores/gameStore', () => ({
  useGameStore: (sel) => sel({
    playerName: 'Fresh Meat',
    ownedCards: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    currentDeck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    savedDecks: [],
    recordLiveBrawl: vi.fn(),
  }),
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
});
