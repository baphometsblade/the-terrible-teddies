// Every share control counts its use as one 'share' product event: which
// control, and what became of it. Never the words, the cards or the link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { trackProduct } from '@/lib/productEvents';
import { loadReplay, shareReplay, starReplay, unshareReplay } from '@/lib/replay/client';
import { copyText, paintedCard, SHARE_NOTES } from '@/lib/social/victoryCard';
import PullShare from './PullShare';
import NightlyShare from './NightlyShare';
import ReplayPlayer from './ReplayPlayer';

vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
vi.mock('@/lib/replay/client', () => ({
  loadReplay: vi.fn(() => Promise.resolve({ id: 'r1', starred: false, log: { v: 1 } })),
  shareReplay: vi.fn(),
  starReplay: vi.fn(() => Promise.resolve({ ok: true })),
  unshareReplay: vi.fn(),
}));
// A log that does not walk: the player still shows its share controls.
vi.mock('@/lib/replay/codec', () => ({ playLog: () => ({ ok: false, error: 'walk' }) }));
vi.mock('@/lib/social/victoryCard', async (importOriginal) => ({
  ...(await importOriginal()),
  copyText: vi.fn(() => Promise.resolve(true)),
  paintedCard: vi.fn(() => Promise.resolve(null)),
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

// The type and the bear are fetched for the picture, so a press can beat it by a
// moment. It waits that moment, and no longer: a browser counts the tap as the
// player's for only so long, and refuses the sheet after.
describe('a share pressed before its picture is drawn', () => {
  const sat = { nightKey: '2026-12-08', dailyKey: '2026-12-08', dailyResult: 'win', dailyStreak: 3, dailyBest: 3 };
  let arrive;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(paintedCard).mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
    navigator.canShare = () => true;
    navigator.share = vi.fn(() => Promise.resolve());
  });
  afterEach(() => {
    vi.useRealTimers();
    delete navigator.canShare;
  });

  it.each([
    ['a pull', <PullShare key="pull" cards={[{ rarity: 'rare' }]} />],
    ['a Nightly', <NightlyShare key="nightly" {...sat} />],
  ])('sends the picture of %s once it is there', async (_what, element) => {
    await render(element);
    await press('Share');
    expect(navigator.share).not.toHaveBeenCalled();
    await act(async () => { arrive(new Blob(['drawn'], { type: 'image/png' })); });
    expect(navigator.share).toHaveBeenCalledTimes(1);
    expect(navigator.share.mock.calls[0][0].files).toHaveLength(1);
  });

  it.each([
    ['a pull', <PullShare key="pull" cards={[{ rarity: 'rare' }]} />],
    ['a Nightly', <NightlyShare key="nightly" {...sat} />],
  ])('sends the words of %s when the picture does not come within the second', async (_what, element) => {
    await render(element);
    await press('Share');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(navigator.share).toHaveBeenCalledTimes(1);
    expect(navigator.share.mock.calls[0][0].files).toBeUndefined();
  });
});

// A full shelf used to say only that the bar would keep no more. A player whose
// fifty places are all shares had nothing to press to make one, so it says what
// a place is: a night counts while it is starred or shared, and stops when it
// is neither.
const FULL_SHELF = 'The bar will not keep any more nights for you. A night stops counting once it is neither starred nor shared.';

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

  it('tells the player when the bar will not keep another night, and what makes a place, and when it needs a minute', async () => {
    await open();
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'full' });
    await press('Followers can watch');
    expect(host.querySelector('[role="status"]').textContent).toBe(FULL_SHELF);
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'slow' });
    await press('Share the night');
    expect(host.querySelector('[role="status"]').textContent).toBe('The bar needs a minute.');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'failed' });
  });

  // A failure the bar has no line for (a server error, no network) still says
  // that it failed, in plain words: a share that does nothing in silence reads
  // as a button that is broken. It does not say why, because nothing knows.
  it('says plainly that a share failed when it has no reason to give', async () => {
    await open();
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'server' });
    await press('Followers can watch');
    expect(host.querySelector('[role="status"]').textContent).toBe('Could not share this night right now.');
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'unreachable' });
    await press('Share the night');
    expect(host.querySelector('[role="status"]').textContent).toBe('Could not create a share link right now.');
    vi.mocked(shareReplay).mockRejectedValueOnce(new Error('offline'));
    await press('Followers can watch');
    expect(host.querySelector('[role="status"]').textContent).toBe('Could not share this night right now.');
    expect(trackProduct).toHaveBeenLastCalledWith('share', { surface: 'replay', outcome: 'failed' });
  });

  // A gateway answers in its own words (an expired token has no ok field), and
  // a rejected call has no answer at all: neither is a star.
  it('does not draw the star for an answer that is not a plain yes', async () => {
    await open();
    for (const answer of [{ code: 401, message: 'Invalid JWT' }, undefined, { ok: false, error: 'server' }]) {
      vi.mocked(starReplay).mockResolvedValueOnce(answer);
      await press('Star it');
      expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Star it');
      expect(host.querySelector('[role="status"]').textContent).toBe('Could not update star right now.');
    }
    vi.mocked(starReplay).mockRejectedValueOnce(new Error('offline'));
    await press('Star it');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Star it');
  });

  it('draws the star only once the bar has it', async () => {
    await open();
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Star it');
    vi.mocked(starReplay).mockResolvedValueOnce({ ok: false, error: 'full' });
    await press('Star it');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Star it');
    expect(host.querySelector('[role="status"]').textContent).toBe(FULL_SHELF);
    vi.mocked(starReplay).mockResolvedValueOnce({ ok: false, error: 'unreachable' });
    await press('Star it');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Star it');
    await press('Star it');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Starred');
  });
});

// A night shared once used to be kept for good: nothing took the link back, and
// a player whose fifty places were all shares could not star or share another.
// Stop sharing is that way out, and is the owner's alone (the server tells only
// the owner a night's link).
describe('taking a share back', () => {
  const buttons = () => [...host.querySelectorAll('button')].map((b) => b.textContent.trim());
  const notice = () => host.querySelector('[role="status"]').textContent;
  const shared = (over = {}) => ({
    id: 'r1', starred: false, privacy: 'friends', share_code: 'abc12345', log: { v: 1 }, ...over,
  });
  const open = async (night = shared()) => {
    vi.mocked(loadReplay).mockResolvedValueOnce(night);
    await render(<ReplayPlayer target={{ id: 'r1' }} onClose={() => {}} />);
    await act(async () => {});
  };

  it('is offered on a night the player has a link for, and on no other', async () => {
    await open(shared());
    expect(buttons()).toContain('Stop sharing');
    act(() => root.unmount());
    root = createRoot(host);
    await open(shared({ share_code: null, privacy: 'participants' }));
    expect(buttons()).not.toContain('Stop sharing');
    expect(buttons()).toContain('Star it');
  });

  it('asks the bar to stop the share, says the link is dead, and takes the control away', async () => {
    vi.mocked(unshareReplay).mockResolvedValueOnce({ ok: true });
    await open(shared());
    await press('Stop sharing');
    expect(unshareReplay).toHaveBeenLastCalledWith('r1');
    expect(notice()).toBe('Not shared any more. The old link is dead. The bar will let the night go once newer ones push it out. Star it to keep it.');
    expect(buttons()).not.toContain('Stop sharing');
    // The night can be shared again, and a new link brings the control back.
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: true, code: 'fresh0000001', privacy: 'friends' });
    await press('Followers can watch');
    expect(buttons()).toContain('Stop sharing');
  });

  it('does not tell a starred night to be starred', async () => {
    vi.mocked(unshareReplay).mockResolvedValueOnce({ ok: true });
    await open(shared({ starred: true }));
    await press('Stop sharing');
    expect(notice()).toBe('Not shared any more. The old link is dead.');
    expect(buttons()).toContain('Starred');
  });

  it('says so when the share was not stopped, and keeps the control for another try', async () => {
    await open(shared());
    for (const [answer, line] of [
      [{ ok: false, error: 'slow' }, 'The bar needs a minute.'],
      // What a server that has not had the migration yet answers, and what a bad connection does.
      [{ ok: false, error: 'server' }, 'The bar could not stop that share.'],
      [{ ok: false, error: 'unreachable' }, 'The bar could not stop that share.'],
      [{ ok: false, error: 'missing' }, 'The bar could not stop that share.'],
      [undefined, 'The bar could not stop that share.'],
    ]) {
      vi.mocked(unshareReplay).mockResolvedValueOnce(answer);
      await press('Stop sharing');
      expect(notice(), JSON.stringify(answer)).toBe(line);
      expect(buttons(), JSON.stringify(answer)).toContain('Stop sharing');
    }
    expect(notice()).not.toContain('Not shared any more');
  });

  it('appears once a share has made a link, and not for a share the bar refused', async () => {
    await open(shared({ share_code: null, privacy: 'participants' }));
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: false, error: 'full' });
    await press('Share the night');
    expect(buttons()).not.toContain('Stop sharing');
    vi.mocked(shareReplay).mockResolvedValueOnce({ ok: true, code: 'abc12345', privacy: 'public' });
    await press('Share the night');
    expect(buttons()).toContain('Stop sharing');
  });

  it('puts an answer on the night it was asked about, not on one opened since', async () => {
    let answer;
    vi.mocked(starReplay).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await open(shared({ share_code: null, privacy: 'participants' }));
    await press('Star it');
    // The player is looking at another night by the time the bar answers.
    vi.mocked(loadReplay).mockResolvedValueOnce(shared({ id: 'r2', share_code: null, privacy: 'participants' }));
    await render(<ReplayPlayer target={{ id: 'r2' }} onClose={() => {}} />);
    await act(async () => {});
    await act(async () => { answer({ ok: true }); });
    expect(buttons()).toContain('Star it');
    expect(buttons()).not.toContain('Starred');
  });
});
