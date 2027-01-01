// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import duel from '../../../api/duel.js';
import slip from '../../../api/slip.js';
import { resetSharePace } from '../../../api/sharePace.js';

// The two functions behind a shared link, called as the host calls them, with
// the database's answers stubbed. They live in api/, where a test file would
// itself be published as a function, so their test is here.

const CODE = 'abcdef1234';
const ID = '11111111-1111-4111-8111-111111111111';

const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

/** A database that accepts the call and never answers it: only the caller can end it. */
const silence = (_url, init) => new Promise((_resolve, reject) => {
  init.signal?.addEventListener('abort', () => reject(init.signal.reason));
});

/** Call a handler and read what it sent. A page still unsent after a second is `null`. */
async function open(handler, query) {
  const headers = {};
  const page = new Promise((resolve) => {
    const res = {
      setHeader: (name, value) => { headers[name.toLowerCase()] = value; },
      status: (status) => ({ send: (html) => resolve({ status, html, headers }) }),
    };
    handler({ query }, res);
  });
  return Promise.race([page, new Promise((resolve) => { setTimeout(resolve, 1000, null); })]);
}

const keptFor = (page) => Number(/^public, max-age=(\d+)$/.exec(page.headers['cache-control'])[1]);

describe('the pages a shared link opens', () => {
  let waits;

  beforeEach(() => {
    resetSharePace();
    waits = [];
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      waits.push(ms);
      const clock = new AbortController();
      setTimeout(() => clock.abort(new DOMException('too slow', 'TimeoutError')), 20);
      return clock.signal;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('when the database does not answer', () => {
    it.each([['duel', duel, { code: CODE }, 1], ['slip', slip, { id: ID }, 2]])(
      'the %s page is sent without it, and is asked for again soon',
      async (_name, handler, query, calls) => {
        fetch.mockImplementation(silence);
        const page = await open(handler, query);
        expect(page, 'the page is still waiting on the database').not.toBeNull();
        expect(page.status).toBe(200);
        expect(page.html).toContain('Someone');
        expect(waits).toHaveLength(calls);
        for (const ms of waits) expect(ms).toBeLessThanOrEqual(3000);
        fetch.mockImplementation(async () => answer([{ username: 'Ada', tier: 'Barfly' }]));
        expect(keptFor(page)).toBeLessThan(keptFor(await open(handler, query)));
      },
    );

    // One after the other, two slow answers are two waits.
    it('the slip page asks its two questions together', async () => {
      const settle = [];
      fetch.mockImplementation(() => new Promise((resolve) => { settle.push(resolve); }));
      const page = open(slip, { id: ID });
      await Promise.resolve();
      expect(fetch).toHaveBeenCalledTimes(2);
      settle[0](answer([{ username: 'Ada', rival_name: 'Mo', won: true, tier: 'Barfly', taunt: null }]));
      settle[1](answer({ ok: true, code: 'abc123def456' }));
      const { html } = await page;
      expect(html).toContain('Ada was still standing');
      expect(html).toContain('/?replay=abc123def456');
    });

    it.each([
      ['refuses', async () => answer({ message: 'no' }, 503)],
      ['paces the lookup', async () => answer({ message: 'slow down' }, 429)],
      ['cannot be reached', async () => { throw new TypeError('fetch failed'); }],
      ['answers something else', async () => answer({ hello: 'there' })],
    ])('a database that %s is not a link that is gone', async (_name, reply) => {
      fetch.mockImplementation(reply);
      for (const [handler, query, link] of [[duel, { code: CODE }, `/?duel=${CODE}`], [slip, { id: ID }, `/?slip=${ID}`]]) {
        const page = await open(handler, query);
        expect(page.status).toBe(200);
        expect(page.html).toContain(`href="${link}"`);
      }
    });
  });

  // Taking a deck off the bar deletes the row its dare link names, and the
  // page went on saying a deck was on the bar and it was your move.
  describe('when there is nothing at the link', () => {
    it.each([
      ['a deck taken off the bar', duel, { code: CODE }, 1],
      ['a dare link cut short', duel, { code: 'abcde' }, 0],
      ['a slip that is gone', slip, { id: ID }, 2],
      ['a slip link cut short', slip, { id: ID.slice(0, 20) }, 0],
    ])('%s says so and leads to the front door', async (_name, handler, query, calls) => {
      fetch.mockImplementation(async (url) => answer(url.endsWith('/replay_slip') ? { ok: false, error: 'missing' } : []));
      const page = await open(handler, query);
      expect(fetch).toHaveBeenCalledTimes(calls);
      expect(page.status).toBe(404);
      expect(keptFor(page)).toBeLessThanOrEqual(60);
      expect(page.html).not.toMatch(/left a deck|deck was left|Your move|had a night out|a stranger/);
      expect(page.html).not.toMatch(/\?duel=|\?slip=|<script/);
      expect(page.html.match(/<a\b[^>]*>/g)).toEqual(['<a href="/" rel="noreferrer">']);
      expect(page.html).toMatch(/<h1>No (deck|slip) at this link<\/h1>/);
      expect(page.html).toMatch(/og:title" content="No (deck|slip) at this link"/);
    });

    it('a paced tape lookup is asked again, and the watch link stays', async () => {
      let tapes = 0;
      fetch.mockImplementation(async (url) => {
        if (String(url).endsWith('/replay_slip')) {
          tapes += 1;
          return tapes === 1 ? answer({ ok: false, error: 'slow' }) : answer({ ok: true, code: 'abc123def456' });
        }
        return answer([{ username: 'Ada', rival_name: 'Mo', won: true, tier: 'Barfly', taunt: null }]);
      });
      const page = await open(slip, { id: ID });
      expect(tapes).toBe(2);
      expect(page.status).toBe(200);
      expect(page.html).toContain('/?replay=abc123def456');
    });

    it('a night somebody shared is still offered when its slip is gone', async () => {
      fetch.mockImplementation(async (url) => answer(url.endsWith('/replay_slip') ? { ok: true, code: 'abc123def456' } : []));
      const page = await open(slip, { id: ID });
      expect(page.status).toBe(200);
      expect(page.html).toContain('/?replay=abc123def456');
    });
  });
});
