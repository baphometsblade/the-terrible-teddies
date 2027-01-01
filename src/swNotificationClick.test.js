import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

// public/sw.js is not a module: it is a script a browser runs in a service
// worker's scope. So it is run here as one, in a vm with the scope stubbed,
// and a notification is tapped the way a browser taps it.
const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');

function worker() {
  const listeners = {};
  const calls = [];
  const self = {
    addEventListener: (name, fn) => { listeners[name] = fn; },
    skipWaiting() {},
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve(self.windows),
      openWindow: (url) => { calls.push(['openWindow', url]); return Promise.resolve({}); },
    },
    registration: {
      showNotification: (title, options) => {
        calls.push(['showNotification', title, options.data.url]);
        return Promise.resolve();
      },
    },
    windows: [],
    location: { origin: 'https://bar.example' },
  };
  vm.runInNewContext(source, {
    self,
    Response: class {}, fetch: () => Promise.reject(new Error('offline')), JSON, Promise, URL,
    caches: { keys: async () => [], open: async () => ({ match: async () => undefined, put: async () => {} }), delete: async () => true },
  });

  // A window of the game, as a service worker sees it.
  const windowClient = () => ({
    focus() { calls.push(['focus']); return Promise.resolve(this); },
    postMessage(message) { calls.push(['postMessage', message]); },
    navigate(url) { calls.push(['navigate', url]); return Promise.resolve(this); },
  });
  const settle = async (fire) => {
    calls.length = 0;
    let waited;
    fire((promise) => { waited = promise; });
    await waited;
    return [...calls];
  };
  return {
    windowClient,
    tap: (windows, data) => {
      self.windows = windows;
      let closed = 0;
      return settle((waitUntil) => listeners.notificationclick({
        notification: { close: () => { closed += 1; }, data },
        waitUntil,
      })).then((made) => ({ made, closed }));
    },
    push: (payload) => settle((waitUntil) => listeners.push({ data: { json: () => payload }, waitUntil })),
  };
}

describe('a tapped notification', () => {
  it('keeps the address the push carried, for the tap to use', async () => {
    const sw = worker();
    expect(await sw.push({ title: 'Terrible Teddies', body: 'A friend is in.', url: '/?social=room' }))
      .toEqual([['showNotification', 'Terrible Teddies', '/?social=room']]);
    expect(await sw.push({ title: 'x' })).toEqual([['showNotification', 'x', '/']]);
  });

  // The window was focused and the address dropped, so a player with the game
  // open landed on whatever screen it was on, and the room never opened.
  it('tells an open game window where it pointed, then focuses it', async () => {
    const sw = worker();
    const { made, closed } = await sw.tap([sw.windowClient()], { url: '/?social=room' });
    expect(made).toEqual([
      ['postMessage', { type: 'open-url', url: '/?social=room' }],
      ['focus'],
    ]);
    expect(closed).toBe(1);
  });

  it('tells the first window only, and never navigates one, which reloads the page', async () => {
    const sw = worker();
    const { made } = await sw.tap([sw.windowClient(), sw.windowClient()], { url: '/?social=room' });
    expect(made.map(([what]) => what)).toEqual(['postMessage', 'focus']);
    expect(made.flat()).not.toContain('navigate');
  });

  it('opens a window at the address when no game window is open, as it did', async () => {
    const sw = worker();
    const { made, closed } = await sw.tap([], { url: '/?social=room' });
    expect(made).toEqual([['openWindow', '/?social=room']]);
    expect(closed).toBe(1);
  });

  it('opens the game itself for a notification that carries no address', async () => {
    const sw = worker();
    expect((await sw.tap([], {})).made).toEqual([['openWindow', '/']]);
    expect((await sw.tap([], undefined)).made).toEqual([['openWindow', '/']]);
    const open = await sw.tap([sw.windowClient()], {});
    expect(open.made[0]).toEqual(['postMessage', { type: 'open-url', url: '/' }]);
  });

  it('still focuses a window that cannot be messaged', async () => {
    const sw = worker();
    const bare = { focus() { return Promise.resolve(this); } };
    const { made } = await sw.tap([bare], { url: '/?social=room' });
    expect(made).toEqual([]);
  });
});
