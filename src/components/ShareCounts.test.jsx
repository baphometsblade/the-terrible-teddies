// Every share control counts its use as one 'share' product event: which
// control, and what became of it. Never the words, the cards or the link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { trackProduct } from '@/lib/productEvents';
import { shareReplay } from '@/lib/replay/client';
import { copyText, SHARE_NOTES } from '@/lib/social/victoryCard';
import PullShare from './PullShare';
import NightlyShare from './NightlyShare';
import ReplayPlayer from './ReplayPlayer';

vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
vi.mock('@/lib/replay/client', () => ({
  loadReplay: vi.fn(() => Promise.resolve({ id: 'r1', starred: false, log: { v: 1 } })),
  shareReplay: vi.fn(),
  starReplay: vi.fn(() => Promise.resolve({ ok: true })),
}));
// A log that does not walk: the player still shows its share controls.
vi.mock('@/lib/replay/codec', () => ({ playLog: () => ({ ok: false, error: 'walk' }) }));
vi.mock('@/lib/social/victoryCard', async (importOriginal) => ({
  ...(await importOriginal()),
  copyText: vi.fn(() => Promise.resolve(true)),
}));

let host;
let root;

const render = async (element) => {
  await act(async () => { root.render(element); });
};

const press = async (name) => {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
  expect(button, name).toBeTruthy();
  await act(async () => { button.click(); });
};

beforeEach(() => {
  vi.mocked(trackProduct).mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete navigator.share;
});

describe('a pull share', () => {
  it('counts the sheet going out, and nothing about the cards', async () => {
    navigator.share = vi.fn(() => Promise.resolve());
    await render(<PullShare cards={[{ rarity: 'legendary', name: 'Secret Name' }]} />);
    await press('Share');
    expect(trackProduct).toHaveBeenCalledTimes(1);
    expect(trackProduct).toHaveBeenCalledWith('share', { surface: 'pull', outcome: 'shared-text' });
  });

  it('counts a dismissed sheet as dismissed', async () => {
    navigator.share = vi.fn(() => Promise.reject(Object.assign(new Error('no'), { name: 'AbortError' })));
    await render(<PullShare cards={[{ rarity: 'rare' }]} />);
    await press('Share');
    expect(trackProduct).toHaveBeenCalledWith('share', { surface: 'pull', outcome: 'dismissed' });
  });
});

describe('a Nightly share', () => {
  const sat = {
    nightKey: '2026-12-08', dailyKey: '2026-12-08', dailyResult: 'win', dailyStreak: 3, dailyBest: 3, turn: 6, health: 9,
  };

  it('counts the sheet going out, and says so under the button', async () => {
    navigator.share = vi.fn(() => Promise.resolve());
    await render(<NightlyShare {...sat} />);
    await press('Share');
    expect(trackProduct).toHaveBeenCalledTimes(1);
    expect(trackProduct).toHaveBeenCalledWith('share', { surface: 'nightly', outcome: 'shared-text' });
    expect(host.querySelector('[data-share-note]').textContent).toBe(SHARE_NOTES['shared-text']);
  });

  it('counts a dismissed sheet, and hands the note to a caller that prints its own', async () => {
    navigator.share = vi.fn(() => Promise.reject(Object.assign(new Error('no'), { name: 'AbortError' })));
    const onNote = vi.fn();
    await render(<NightlyShare {...sat} onNote={onNote} />);
    expect(host.querySelector('[data-share-note]')).toBeNull();
    await press('Share');
    expect(trackProduct).toHaveBeenCalledWith('share', { surface: 'nightly', outcome: 'dismissed' });
    expect(onNote).toHaveBeenCalledWith('');
  });

  it('is not there for a night with no result', async () => {
    await render(<NightlyShare {...sat} dailyResult={null} />);
    expect(host.querySelector('button')).toBeNull();
  });
});

describe('a replay share', () => {
  const open = async () => {
    await render(<ReplayPlayer target={{ id: 'r1' }} onClose={() => {}} />);
    await act(async () => {});
  };

  it('counts a copied public link, and a link left on screen when the copy fails', async () => {
    vi.mocked(shareReplay).mockResolvedValue({ ok: true, code: 'abc12345' });
    await open();
    await press('Share the night');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'copied' });
    vi.mocked(copyText).mockResolvedValueOnce(false);
    await press('Share the night');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'shown' });
  });

  it('counts the friends feed, and a refusal as failed', async () => {
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: true });
    await open();
    await press('Friends can watch');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'friends' });
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'server' });
    await press('Friends can watch');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'failed' });
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false });
    await press('Share the night');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'failed' });
  });
});
