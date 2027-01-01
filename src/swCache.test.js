// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

// The cache strategy in public/sw.js, run as the worker runs it. The age
// door lives in the document, so that document is never stored. Hashed
// assets are, because a new build writes new names. A 404 is not, or a
// missing chunk would stay missing after a deploy.
const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');

function memoryCaches() {
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async (request) => store.get(typeof request === 'string' ? request : request.url),
      put: async (request, response) => {
        store.set(typeof request === 'string' ? request : request.url, response);
      },
      keys: async () => [...store.keys()].map((url) => ({ url })),
      delete: async (request) => store.delete(typeof request === 'string' ? request : request.url),
    };
  };
  return {
    stores,
    api: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (name) => stores.delete(name),
    },
  };
}

function worker({ fetchImpl, cachesImpl } = {}) {
  const listeners = {};
  const memory = memoryCaches();
  const held = [];
  const self = {
    addEventListener: (name, fn) => { listeners[name] = fn; },
    location: { origin: 'https://bar.example' },
    skipWaiting() {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(source, {
    self,
    caches: cachesImpl || memory.api,
    fetch: fetchImpl,
    Response,
    URL,
    Promise,
  });
  const request = async (url, init = {}) => {
    let answer;
    listeners.fetch({
      request: { method: 'GET', url, mode: init.mode || 'cors', ...init },
      respondWith: (promise) => { answer = promise; },
      waitUntil: (promise) => { held.push(promise); },
    });
    const response = await answer;
    await Promise.all(held.splice(0));
    return response;
  };
  return { listeners, memory, request };
}

const ok = (body, type = 'application/javascript') => new Response(body, {
  status: 200,
  headers: { 'Content-Type': type },
});

describe('the service worker cache', () => {
  it('never stores a navigation, and answers offline with its own page', async () => {
    const { request, memory } = worker({
      fetchImpl: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    const answer = await request('https://bar.example/', { mode: 'navigate' });
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain('Could not reach the bar');
    expect(memory.stores.size).toBe(0);
  });

  it('serves a hashed asset from the cache on the next visit', async () => {
    let hits = 0;
    const { request } = worker({
      fetchImpl: async () => {
        hits += 1;
        return ok('console.log(1)');
      },
    });
    const first = await request('https://bar.example/assets/index-abc.js');
    expect(await first.text()).toBe('console.log(1)');
    const second = await request('https://bar.example/assets/index-abc.js');
    expect(await second.text()).toBe('console.log(1)');
    expect(hits).toBe(1);
  });

  it('does not store a missing chunk', async () => {
    const { request, memory } = worker({
      fetchImpl: async () => new Response('gone', { status: 404 }),
    });
    const answer = await request('https://bar.example/assets/GameBoard-old.js');
    expect(answer.status).toBe(404);
    const cache = await memory.api.open('tt-static-v1');
    expect(await cache.match('https://bar.example/assets/GameBoard-old.js')).toBeUndefined();
  });

  it('leaves the document, the worker and other origins alone', async () => {
    const seen = [];
    const { request } = worker({
      fetchImpl: async (req) => {
        seen.push(typeof req === 'string' ? req : req.url);
        return ok('fresh', 'text/html');
      },
    });
    expect(await request('https://bar.example/index.html')).toBeUndefined();
    expect(await request('https://bar.example/sw.js')).toBeUndefined();
    expect(await request('https://cdn.example/x.js')).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it('drops an older cache of this app and leaves another app\'s cache alone', async () => {
    const { listeners, memory } = worker({ fetchImpl: async () => ok('x') });
    await memory.api.open('tt-static-v0');
    await memory.api.open('other-app');
    let waited;
    listeners.activate({ waitUntil: (promise) => { waited = promise; } });
    await waited;
    expect(await memory.api.keys()).toEqual(['other-app']);
  });

  it('still fetches a hashed asset when the cache cannot be opened', async () => {
    let hits = 0;
    const { request } = worker({
      fetchImpl: async () => {
        hits += 1;
        return ok('console.log(2)');
      },
      cachesImpl: {
        open: async () => { throw new Error('quota'); },
        keys: async () => [],
        delete: async () => true,
      },
    });
    const answer = await request('https://bar.example/assets/index-abc.js');
    expect(await answer.text()).toBe('console.log(2)');
    expect(hits).toBe(1);
  });

  it('asks the network once when two tabs refresh the same picture', async () => {
    let hits = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { request } = worker({
      fetchImpl: async () => {
        hits += 1;
        await gate;
        return ok('art', 'image/jpeg');
      },
    });
    const first = request('https://bar.example/cards/one.jpg');
    const second = request('https://bar.example/cards/one.jpg');
    release();
    expect(await (await first).text()).toBe('art');
    expect(await (await second).text()).toBe('art');
    expect(hits).toBe(1);
  });
});
