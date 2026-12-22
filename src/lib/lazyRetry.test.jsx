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
  window.removeEventListener('error', swallow);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const screen = { default: () => <p>Open</p> };
const dropped = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));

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
    const link = (name) => {
      const el = document.head.appendChild(document.createElement('link'));
      el.rel = 'modulepreload';
      el.href = `/assets/${name}.js`;
      return el;
    };
    const links = [link('Shop-1'), link('kept-404')];
    const fetch = vi.fn((url) => Promise.resolve({ ok: !url.includes('kept-404') }));
    vi.stubGlobal('fetch', fetch);
    const load = vi.fn(() => {
      if (load.mock.calls.length === 2) expect(fetch).toHaveBeenCalledTimes(4);
      return dropped();
    });
    const Screen = lazyRetry(load);
    await show(<Screen />);
    links.forEach((el) => el.remove());
    expect(load).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.slice(1)).toEqual([
      [links[0].href], [links[1].href], [links[1].href, { cache: 'reload' }],
    ]);
    expect(caught.reload).toBe(true);
  });

  it('stops waiting for a site that never answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const Screen = lazyRetry(vi.fn(dropped));
    await show(<Screen />);
    expect(caught).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS); });
    expect(caught.reload).toBe(false);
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
});
