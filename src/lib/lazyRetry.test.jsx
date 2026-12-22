import fs from 'node:fs';
import path from 'node:path';
import { Component, Suspense, act, createRef, forwardRef, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ANSWER_WAIT_MS, lazyRetry } from './lazyRetry';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;
let caught;
class Catcher extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { caught = error; }
  render() { return this.state.failed ? <p>caught</p> : this.props.children; }
}
const show = async (ui) => {
  await act(async () => root.render(<Catcher><Suspense fallback={<p>Loading</p>}>{ui}</Suspense></Catcher>));
};
const swallow = (e) => e.preventDefault();

beforeEach(() => {
  caught = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.addEventListener('error', swallow);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.head.querySelectorAll('link').forEach((el) => el.remove());
  window.removeEventListener('error', swallow);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const screen = { default: () => <p>Open</p> };
const dropped = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
const never = () => new Promise(() => {});
const preload = (name) => {
  const el = document.head.appendChild(document.createElement('link'));
  el.rel = 'modulepreload';
  el.href = `/assets/${name}.js`;
  return el;
};

describe('lazyRetry', () => {
  it('asks once, and never for the site, when the chunk arrives', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const load = vi.fn(() => Promise.resolve(screen));
    const Screen = lazyRetry(load);
    await show(<Screen />);
    expect(host.textContent).toBe('Open');
    expect(load).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('passes props and the ref through, as the board and the Deck Builder need', async () => {
    const Guarded = forwardRef(function Guarded({ name }, ref) {
      useImperativeHandle(ref, () => ({ requestLeave: () => name }));
      return <p>{name}</p>;
    });
    const Screen = lazyRetry(() => Promise.resolve({ default: Guarded }));
    const ref = createRef();
    await show(<Screen ref={ref} name="Deck" />);
    expect(ref.current.requestLeave()).toBe('Deck');
  });

  // A request dropped on the way: nothing is wrong by the time anyone asks.
  it('heals a dropped request by itself while the site answers', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true })));
    const load = vi.fn(() => Promise.resolve(screen)).mockImplementationOnce(dropped);
    const Screen = lazyRetry(load);
    await show(<Screen />);
    expect(host.textContent).toBe('Open');
    expect(load).toHaveBeenCalledTimes(2);
    expect(caught).toBeNull();
  });

  it('does not ask twice while nobody answers, and says another try can work', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    const load = vi.fn(dropped);
    const Screen = lazyRetry(load);
    await show(<Screen />);
    expect(load).toHaveBeenCalledTimes(1);
    expect(caught.message).toMatch(/dynamically imported/);
    expect(caught.reload).toBe(false);
  });

  it.each([
    ['answers', { ok: true }, true],
    // A site that is down answers a reload with its error page.
    ['is down', { ok: false }, false],
  ])('marks a file that will not come for a reload only if the site is well: %s', async (_, answer, reload) => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(answer)));
    const Screen = lazyRetry(vi.fn(dropped));
    await show(<Screen />);
    expect(caught.reload).toBe(reload);
  });

  // Safari keeps a preload that failed, and any browser may keep a 404, across
  // the reload the notice offers (see refetchPreloads).
  it('fetches the preloaded files again before it asks for another try or a reload', async () => {
    const links = [preload('Shop-1'), preload('kept-404')];
    const fetch = vi.fn((url) => Promise.resolve({ ok: !url.includes('kept-404') }));
    vi.stubGlobal('fetch', fetch);
    const load = vi.fn(() => {
      if (load.mock.calls.length === 2) expect(fetch).toHaveBeenCalledTimes(4);
      return dropped();
    });
    const Screen = lazyRetry(load);
    await show(<Screen />);
    expect(load).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.slice(1).map(([url, init]) => [url, init?.cache])).toEqual([
      [links[0].href, undefined], [links[1].href, undefined], [links[1].href, 'reload'],
    ]);
    expect(caught.reload).toBe(true);
  });

  it('stops waiting for a site that never answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(never));
    const Screen = lazyRetry(vi.fn(dropped));
    await show(<Screen />);
    expect(caught).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS); });
    expect(caught.reload).toBe(false);
  });

  // The connection that dropped one file is the likeliest to stall another,
  // and behind the board's spinner there is nothing to press meanwhile.
  it('stops waiting for a preloaded file that never answers, and lets go of it', async () => {
    vi.useFakeTimers();
    const [here, stalled] = [preload('Shop-1'), preload('react-1')];
    let signal;
    vi.stubGlobal('fetch', vi.fn((url, init) => {
      if (url !== stalled.href) return Promise.resolve({ ok: true });
      signal = init.signal;
      return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });
    }));
    const load = vi.fn(() => Promise.resolve(screen)).mockImplementationOnce(dropped);
    const Screen = lazyRetry(load);
    await show(<Screen />);
    expect(fetch.mock.calls.map(([url]) => url)).toContain(here.href);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS); });
    // Left in flight it would hold up the screen's own request for it.
    expect(signal.aborted).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe('Open');
  });

  // It may still be on its way, so this is no case for a reload.
  it('stops waiting for the second request too, and says another try can work', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true })));
    const load = vi.fn(never).mockImplementationOnce(dropped);
    const Screen = lazyRetry(load);
    await show(<Screen />);
    expect(load).toHaveBeenCalledTimes(2);
    expect(caught).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS); });
    expect(caught.message).toMatch(/dynamically imported/);
    expect(caught.reload).toBe(false);
  });

  // BootScreen says it is slow at 6 s and offers Reload at 20 s. Given up on
  // at 5 s, a slow start became the crash screen instead.
  it('goes on waiting for the second request behind a loader with its own way out', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true })));
    const slow = () => new Promise((resolve) => { setTimeout(resolve, 12000, screen); });
    const Screen = lazyRetry(vi.fn(slow).mockImplementationOnce(dropped), { patient: true });
    await show(<Screen />);
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS * 2); });
    expect(host.textContent).toBe('Loading');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(host.textContent).toBe('Open');
    expect(caught).toBeNull();
  });
});

// React.lazy keeps a rejected import for the life of the page, so a bare one
// is a screen that one dropped request shuts until a reload.
describe('every lazy screen goes through it', () => {
  const src = path.resolve(__dirname, '..');
  const files = fs.readdirSync(src, { recursive: true })
    .filter((f) => /\.jsx?$/.test(f) && !/\.test\./.test(f) && !/(^|[\\/])__/.test(f));
  const code = (f) => fs.readFileSync(path.join(src, f), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');

  it('leaves React.lazy to lazyRetry.js', () => {
    const bare = files.filter((f) => /\blazy\s*\(/.test(code(f)));
    expect(bare).toEqual([path.join('lib', 'lazyRetry.js')]);
    expect(files.filter((f) => /\blazyRetry\s*\(/.test(code(f))).length).toBeGreaterThan(5);
  });

  it('is patient with every file that BootScreen covers', () => {
    const behindBoot = ['main.jsx', 'components/GameShell.jsx', 'components/DoorGate.jsx']
      .flatMap((f) => [...code(f).matchAll(/const (\w+) = lazyRetry\((.*)\)/g)])
      // The house rules pages draw over nothing: no BootScreen, no Reload.
      .filter(([, name]) => name !== 'LegalPage');
    expect(behindBoot.map(([, name]) => name)).toEqual(['GameShell', 'App', 'AdminDashboard', 'TheDoor']);
    expect(behindBoot.filter(([, , args]) => !/patient: true/.test(args))).toEqual([]);
  });
});
