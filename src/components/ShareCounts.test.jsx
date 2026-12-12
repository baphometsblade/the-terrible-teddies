// Every share control counts its use as one 'share' product event: which
// control, and what became of it. Never the words, the cards or the link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { trackProduct } from '@/lib/productEvents';
import { shareReplay, starReplay } from '@/lib/replay/client';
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

  // The control used to read "Friends can watch", and the notice said the
  // same. Who a shared night reaches is whoever follows its owner (friends
  // follow each other, but a friend who dropped you does not), so both say so.
  it('counts the followers feed, and a refusal as failed', async () => {
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: true });
    await open();
    await press('Followers can watch');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'friends' });
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'server' });
    await press('Followers can watch');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'failed' });
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false });
    await press('Share the night');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'failed' });
  });

  it('says who can watch: whoever follows you, friends among them', async () => {
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: true });
    await open();
    expect([...host.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Friends can watch')).toBe(false);
    await press('Followers can watch');
    const notice = host.querySelector('[role="status"]').textContent;
    expect(notice).toContain('Anyone who follows you can watch');
    expect(notice).toContain('friends');
    expect(notice).toContain('dropped you');
  });

  it('tells the player when the bar will not keep another night, and when it needs a minute', async () => {
    await open();
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'full' });
    await press('Followers can watch');
    expect(host.querySelector('[role="status"]').textContent).toBe('The bar will not keep any more nights for you.');
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'slow' });
    await press('Share the night');
    expect(host.querySelector('[role="status"]').textContent).toBe('The bar needs a minute.');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'failed' });
  });

  it('stays quiet about a failure it cannot help with', async () => {
    await open();
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'server' });
    await press('Followers can watch');
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'unreachable' });
    await press('Share the night');
    // The only status on screen is the walk's own: no notice was set.
    expect(host.querySelector('[role="status"]').textContent).toBe('The log does not walk. Nothing was invented in its place.');
  });

  it('draws the star only once the bar has it', async () => {
    await open();
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Star it');
    vi.mocked(starReplay).mockResolvedValueOnce({ ok: false, error: 'full' });
    await press('Star it');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Star it');
    expect(host.querySelector('[role="status"]').textContent).toBe('The bar will not keep any more nights for you.');
    vi.mocked(starReplay).mockResolvedValueOnce({ ok: false, error: 'unreachable' });
    await press('Star it');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Star it');
    await press('Star it');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Starred');
  });
});
