import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const loadReplayMock = vi.hoisted(() => vi.fn());
const starReplayMock = vi.hoisted(() => vi.fn());
const shareReplayMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/replay/client', () => ({
  loadReplay: (...args) => loadReplayMock(...args),
  starReplay: (...args) => starReplayMock(...args),
  shareReplay: (...args) => shareReplayMock(...args),
}));
// A log that brings its own frames is drawn as it stands; any other is walked.
vi.mock('@/lib/replay/codec', async (importOriginal) => {
  const codec = await importOriginal();
  return { ...codec, playLog: (log) => (log?.frames ? { ok: true, frames: log.frames } : codec.playLog(log)) };
});
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
vi.mock('@/lib/social/victoryCard', () => ({ copyText: vi.fn(async () => true) }));
vi.mock('@/components/TeddyCard', () => ({ default: ({ teddy }) => <div>{teddy.name}</div> }));

import ReplayPlayer from './ReplayPlayer';

describe('ReplayPlayer modal accessibility and resilience', () => {
  let host;
  let root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    loadReplayMock.mockReset();
    starReplayMock.mockReset();
    shareReplayMock.mockReset();
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('sets aria-modal, marks data-dialog, closes on Escape, and exposes aria-pressed on speed buttons', async () => {
    const onClose = vi.fn();
    loadReplayMock.mockResolvedValue({ ok: false, error: 'missing' });

    await act(async () => {
      root.render(<ReplayPlayer target={{ id: 'r1' }} onClose={onClose} />);
    });

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.documentElement.hasAttribute('data-dialog')).toBe(true);

    const speed1 = [...host.querySelectorAll('button')].find((b) => b.textContent === '1x');
    const speed2 = [...host.querySelectorAll('button')].find((b) => b.textContent === '2x');
    expect(speed1.getAttribute('aria-pressed')).toBe('true');
    expect(speed2.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows a status notice when loadReplay rejects instead of leaving an unhandled rejection', async () => {
    loadReplayMock.mockRejectedValue(new Error('offline'));

    await act(async () => {
      root.render(<ReplayPlayer target={{ id: 'r-offline' }} onClose={() => {}} />);
    });
    await act(async () => { await Promise.resolve(); });

    expect(host.querySelector('[role="status"]')?.textContent).toContain('Could not reach the bar');
  });

  // The log is kept as the engine wrote it, to whoever poured. Watched back it
  // told the player that the other side's heal was for them.
  it('never says a pour was "for you", whichever seat it was', async () => {
    const seat = (name) => ({ name, health: 20, field: [], hand: [], taunt: null });
    const seats = { a: seat('Fresh Meat'), b: seat('DreadBear') };
    const log = { frames: [
      { log: ['The bar opens.'], seats },
      { log: ['The bar opens.', 'Top-Up tops the table. +2 for you, 2 across the glasses.'], seats },
    ] };
    await act(async () => { root.render(<ReplayPlayer target={{ log }} onClose={() => {}} />); });
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'On a beat').click(); });
    expect(host.querySelector('[role="status"]').textContent).toBe('Top-Up tops the table. +2 HP, 2 across the glasses.');
  });

  it('walks a house night onto the felt with both health totals', async () => {
    const { COMBAT_CATALOG } = await import('@/lib/combat/catalog');
    const { OPPONENT_GOONS } = await import('@/data/opponentRoster');
    const { packHouseLog } = await import('@/lib/replay/codec');
    const { HOUSE_ENGINE_VERSION } = await import('@/lib/houseEngine');
    const playerIds = COMBAT_CATALOG.slice(0, 8).map((card) => card.id);
    const opponentIds = OPPONENT_GOONS.slice(0, 4).map((card) => card.id);
    const log = packHouseLog({
      seed: 11,
      engine: HOUSE_ENGINE_VERSION,
      deal: {
        player_ids: playerIds, opponent_ids: opponentIds, difficulty: 'easy', rule: 'standard', modifier: null,
      },
      names: ['Ada', 'Chuck'],
      actions: [{ t: 'mulligan', toss: [] }, { t: 'concede' }],
    });
    expect(log?.walk).toBe('house');
    await act(async () => {
      root.render(<ReplayPlayer target={{ log }} onClose={() => {}} />);
    });
    expect(host.querySelector('[data-replay-root]')?.getAttribute('data-frame')).toBe('0');
    expect(host.textContent).toMatch(/Ada/);
    expect(host.textContent).toMatch(/Chuck/);
    expect(host.textContent).toMatch(/left in the deck/);
    expect(host.textContent).toMatch(/Beat 1 of /);
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'On a beat').click(); });
    expect(host.querySelector('[data-replay-root]')?.getAttribute('data-frame')).toBe('1');
  });

  it('does not flip Starred state when starReplay rejects', async () => {
    loadReplayMock.mockResolvedValue({ id: 'r2', starred: false, log: null });
    starReplayMock.mockRejectedValue(new Error('network'));

    await act(async () => {
      root.render(<ReplayPlayer target={{ id: 'r2' }} onClose={() => {}} />);
    });
    // Render with valid minimal meta via loadReplay returning log
    loadReplayMock.mockResolvedValue({ id: 'r2', starred: false, log: { v: 1 } });
    await act(async () => {
      root.render(<ReplayPlayer target={{ id: 'r2-retry' }} onClose={() => {}} />);
    });
    await act(async () => { await Promise.resolve(); });

    const starBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Star it');
    expect(starBtn).toBeDefined();
    expect(starBtn.getAttribute('aria-pressed')).toBe('false');

    await act(async () => { starBtn.click(); });
    await act(async () => { await Promise.resolve(); });

    expect(starBtn.textContent).toBe('Star it');
    expect(starBtn.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Could not update star');
  });
});
