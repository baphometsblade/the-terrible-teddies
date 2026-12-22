import { Suspense, act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { lazyRetry } from '@/lib/lazyRetry';
import { resetHistoryGuard } from '@/lib/historyGuard';
import { DOUBLE_PRESS_MS } from '@/lib/keyRepeat';
import DialogErrorBoundary from './DialogErrorBoundary';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The menu, one tile, and the screen it opens, wired as App wires them: the
// boundary's resetKey follows what is open, and dismissing closes it.
const Menu = ({ Screen, onReload }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-tile="" onClick={() => setOpen(true)}>Shop</button>
      <DialogErrorBoundary resetKey={String(open)} onDismiss={() => setOpen(false)} onReload={onReload}>
        <Suspense fallback={<p>Loading</p>}>{open && <Screen />}</Suspense>
      </DialogErrorBoundary>
    </>
  );
};

let host;
let root;
let server; // what the site answers a HEAD with, or null for nobody there
const swallow = (e) => e.preventDefault();

beforeEach(() => {
  server = null;
  vi.stubGlobal('fetch', vi.fn(() => (server ? Promise.resolve(server) : Promise.reject(new TypeError('Failed to fetch')))));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // React reports a caught throw to the window as well; not under test.
  window.addEventListener('error', swallow);
  // jsdom lays nothing out, and useDialog skips a control with no box.
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  delete HTMLElement.prototype.offsetParent;
  window.removeEventListener('error', swallow);
  vi.useRealTimers();
  // The step off the guard's history entry lands a moment after the notice
  // goes, and on a busy machine the next test took it for its own Back.
  await vi.waitFor(() => expect(window.history.state).toBeNull());
  resetHistoryGuard();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = async (props) => { await act(async () => root.render(<Menu {...props} />)); };
const tap = async (el) => { await act(async () => { el.focus(); el.click(); }); await settle(); };
// The notice's own buttons, once they answer (useArmedAfterOpen).
const press = async (name) => {
  await act(async () => { await new Promise((r) => setTimeout(r, DOUBLE_PRESS_MS + 20)); });
  await tap(button(name));
};
const tile = () => host.querySelector('[data-tile]');
const notice = () => host.querySelector('[role="alertdialog"]');
const button = (name) => [...host.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent === name);
const key = (k, init) => act(async () => {
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
});

// A chunk behind a network that can be cut: `net.up` false is a dead
// connection, and `gone` is a file a deploy has replaced.
const chunk = () => {
  const net = { up: false, gone: false };
  const load = vi.fn(() => (net.up && !net.gone
    ? Promise.resolve({ default: () => <p data-screen="">Open</p> })
    : Promise.reject(new TypeError('Failed to fetch dynamically imported module'))));
  return { net, load, Screen: lazyRetry(load) };
};
const screen = () => host.querySelector('[data-screen]');

describe('a screen whose chunk did not arrive', () => {
  it('opens on Try again once the network is back, without a reload', async () => {
    const { net, load, Screen } = chunk();
    await render({ Screen });
    await tap(tile());
    expect(notice().textContent).toContain('give it another try');
    expect(button('Reload')).toBeUndefined();
    const asked = load.mock.calls.length;

    net.up = true;
    server = { ok: true };
    await press('Try again');
    expect(load.mock.calls.length).toBeGreaterThan(asked);
    expect(notice()).toBeNull();
    expect(screen()).not.toBeNull();
  });

  it('is asked for again the next time it is opened', async () => {
    const { net, Screen } = chunk();
    await render({ Screen });
    await tap(tile());
    await press('Not now');
    expect(notice()).toBeNull();
    net.up = true;
    await tap(tile());
    expect(notice()).toBeNull();
    expect(screen()).not.toBeNull();
  });

  it('is asked for again when it failed after the player had given up waiting', async () => {
    let refuse;
    const load = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }))
      .mockResolvedValue({ default: () => <p data-screen="">Open</p> });
    const Screen = lazyRetry(load);
    // A boundary that goes with its screen, as the board's does.
    const page = (open) => act(async () => root.render(open && (
      <DialogErrorBoundary resetKey="game" onDismiss={() => {}}><Suspense fallback={null}><Screen /></Suspense></DialogErrorBoundary>
    )));
    await page(true);
    await page(false);
    await act(async () => refuse(new TypeError('offline')));
    await settle();
    await page(true);
    await settle();
    expect(notice()).toBeNull();
    expect(screen()).not.toBeNull();
  });

  it('offers Reload, and only on a press, when the site answers and the file does not come', async () => {
    const { net, Screen } = chunk();
    net.gone = true;
    server = { ok: true };
    const onReload = vi.fn();
    await render({ Screen, onReload });
    await tap(tile());
    expect(button('Try again')).toBeUndefined();
    expect(notice().textContent).toContain('Reload to get it');
    expect(onReload).not.toHaveBeenCalled();
    // The second half of a double tap, or a key still held down, is not a press.
    await tap(button('Reload'));
    expect(onReload).not.toHaveBeenCalled();
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    button('Reload').dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    // jsdom cannot reload and says so on the (silenced) console.
    await press('Reload');
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});

describe('the notice as a dialog', () => {
  const open = async () => {
    const made = chunk();
    await render({ Screen: made.Screen });
    await tap(tile());
    return made;
  };

  it('takes the focus to its main control and keeps Tab inside', async () => {
    await open();
    expect(document.activeElement).toBe(button('Try again'));
    await key('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(button('Not now'));
    await key('Tab');
    expect(document.activeElement).toBe(button('Try again'));
  });

  it('closes on Escape and hands the focus back to the tile', async () => {
    await open();
    await key('Escape');
    expect(notice()).toBeNull();
    expect(document.activeElement).toBe(tile());
  });

  it('closes on the system Back', async () => {
    await open();
    await act(async () => {
      const gone = new Promise((r) => window.addEventListener('popstate', () => setTimeout(r, 0), { once: true }));
      window.history.back();
      await gone;
    });
    expect(notice()).toBeNull();
  });

  it('closes on a press beside the card, and not on the card', async () => {
    await open();
    await act(async () => notice().querySelector('h2').click());
    expect(notice()).not.toBeNull();
    await act(async () => notice().parentElement.click());
    expect(notice()).toBeNull();
  });
});

// Part of a screen, with something plainer of its own to show in its place.
describe('a part with a fallback', () => {
  it('shows it instead of the notice, and is asked for again the next time', async () => {
    const { net, Screen } = chunk();
    const page = (key) => act(async () => root.render(
      <DialogErrorBoundary key={key} fallback={<p data-plain="">Plain</p>}><Suspense fallback={null}><Screen /></Suspense></DialogErrorBoundary>,
    ));
    await page('today');
    await settle();
    expect(notice()).toBeNull();
    expect(host.querySelector('[data-plain]')).not.toBeNull();
    net.up = true;
    await page('tomorrow');
    await settle();
    expect(host.querySelector('[data-plain]')).toBeNull();
    expect(screen()).not.toBeNull();
  });
});

describe('an error that is not a chunk', () => {
  it('is caught too, and Try again draws the screen again', async () => {
    let broken = true;
    const Screen = () => { if (broken) throw new Error('boom'); return <p data-screen="">Open</p>; };
    await render({ Screen });
    await tap(tile());
    expect(button('Try again')).toBeDefined();
    broken = false;
    await press('Try again');
    expect(screen()).not.toBeNull();
  });
});
