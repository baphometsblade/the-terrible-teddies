import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What the runtime reaches: the account's client, the push client's re-arm, and
// Realtime, whose client is replaced by one that remembers what it was asked.
const realtime = vi.hoisted(() => ({ clients: [] }));

vi.mock('../supabase.js', () => ({
  supabase: { rpc: vi.fn() },
  supabaseAnonKey: 'anon-key',
  supabaseUrl: 'https://project.supabase.co',
}));
vi.mock('./client.js', () => ({ rearmPushSubscription: vi.fn(), letGoMark: vi.fn(() => 0) }));
vi.mock('@supabase/realtime-js', () => ({
  RealtimeClient: class RealtimeClient {
    constructor(url, options) {
      this.url = url;
      this.options = options;
      this.setAuth = vi.fn(async () => {});
      this.disconnect = vi.fn();
      this.subscribe = vi.fn();
      this.channel = vi.fn(() => ({ on: vi.fn(), subscribe: this.subscribe }));
      realtime.clients.push(this);
    }
  },
}));

import { supabase } from '../supabase.js';
import { letGoMark, rearmPushSubscription } from './client.js';
import { startPushRuntime } from './runtime.js';

const USER = '11111111-1111-4111-8111-111111111111';
const NEVER = () => new Promise(() => {});

// What my_notification_prefs answers: a row, with pings on or off.
const prefsRow = (over = {}) => ({
  ok: true, enabled: false, friends_online: true, challenges: true, your_turn: true,
  quiet_enabled: true, quiet_start: 2, quiet_end: 8, tz_offset_minutes: 0, ...over,
});

// Every other call to the account is answered with nothing in particular.
const answerPrefs = (answer) => supabase.rpc.mockImplementation(async (name) => (
  name === 'my_notification_prefs' ? answer : { data: null, error: null }
));

let stops;

const start = () => {
  const stop = startPushRuntime({
    userId: USER,
    accessToken: 'access-token',
    readStatus: () => 'menu',
    onToast: vi.fn(),
  });
  stops.push(stop);
  return stop;
};

// Lets run() get to the end of whatever it is going to do: a zero-length move
// of the clock hands control to a macrotask, by which every promise that can
// settle has.
const settle = () => vi.advanceTimersByTimeAsync(0);

const reported = (name) => supabase.rpc.mock.calls.filter(([called]) => called === name);

beforeEach(() => {
  vi.useFakeTimers();
  stops = [];
  realtime.clients.length = 0;
  supabase.rpc.mockReset();
  rearmPushSubscription.mockReset().mockResolvedValue({ ok: true, rearmed: false });
  letGoMark.mockReset().mockReturnValue(0);
});

afterEach(() => {
  stops.forEach((stop) => stop());
  vi.useRealTimers();
});

describe('startPushRuntime puts the subscription back for an account that has pings on', () => {
  it('once, for the account that is signed in', async () => {
    answerPrefs({ data: prefsRow({ enabled: true }), error: null });

    start();
    await settle();

    expect(rearmPushSubscription).toHaveBeenCalledTimes(1);
    expect(rearmPushSubscription).toHaveBeenCalledWith({ userId: USER, since: 0 });
  });

  it('and the reports and the inbox go on as they did', async () => {
    answerPrefs({ data: prefsRow({ enabled: true }), error: null });

    const stop = start();
    await settle();

    expect(reported('set_tab_focused')).toHaveLength(1);
    expect(reported('report_presence')).toEqual([['report_presence', { p_status: 'menu' }]]);
    expect(realtime.clients).toHaveLength(1);
    expect(realtime.clients[0].setAuth).toHaveBeenCalledWith('access-token');
    expect(realtime.clients[0].channel).toHaveBeenCalledWith(`inbox:${USER}`);
    expect(realtime.clients[0].subscribe).toHaveBeenCalledTimes(1);

    stop();
    expect(realtime.clients[0].disconnect).toHaveBeenCalledTimes(1);
  });

  it('again for each start, since sparing the account a save is the client\'s marker\'s work', async () => {
    answerPrefs({ data: prefsRow({ enabled: true }), error: null });

    start();
    await settle();
    start();
    await settle();

    expect(rearmPushSubscription).toHaveBeenCalledTimes(2);
  });
});

// The runtime is stopped only when the session has gone, which is after the
// sign-out's release of the push subscription. An answer that was still out
// when the player signed out therefore reaches a runtime that is not `stopped`
// yet, and the mark it took when it began is what tells the re-arm that push
// has been let go of since.
describe('startPushRuntime hands the re-arm the mark it began with', () => {
  it('and not the one that stands when the account answers', async () => {
    letGoMark.mockReturnValue(4);
    let answer;
    supabase.rpc.mockImplementation((name) => (
      name === 'my_notification_prefs'
        ? new Promise((resolve) => { answer = resolve; })
        : Promise.resolve({ data: null, error: null })
    ));

    start();
    // The player signs out: push is let go of, and only then does the account answer.
    letGoMark.mockReturnValue(5);
    answer({ data: prefsRow({ enabled: true }), error: null });
    await settle();

    expect(rearmPushSubscription).toHaveBeenCalledTimes(1);
    expect(rearmPushSubscription).toHaveBeenCalledWith({ userId: USER, since: 4 });
  });

  it('taking it once for each start, so a later sign-in has its own', async () => {
    answerPrefs({ data: prefsRow({ enabled: true }), error: null });
    letGoMark.mockReturnValue(1);
    start();
    letGoMark.mockReturnValue(2);
    start();
    await settle();
    expect(rearmPushSubscription.mock.calls.map(([options]) => options.since).sort()).toEqual([1, 2]);
  });
});

describe('startPushRuntime puts nothing back', () => {
  it.each([
    ['the account has pings off', { data: prefsRow({ enabled: false }), error: null }],
    ['the answer does not say', { data: (({ enabled: _enabled, ...rest }) => rest)(prefsRow()), error: null }],
    ['the answer says it in a way that is not true', { data: prefsRow({ enabled: 'true' }), error: null }],
    ['the answer is an error', { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }],
    ['the answer is an error that came with a row', { data: prefsRow({ enabled: true }), error: { code: '500' } }],
    ['the account answered ok false', { data: { ok: false, reason: 'unavailable', enabled: true }, error: null }],
    ['the account answered ok in a way that is not true', { data: prefsRow({ ok: 'yes', enabled: true }), error: null }],
    ['the account answered nothing', { data: null, error: null }],
  ])('when %s', async (_name, answer) => {
    answerPrefs(answer);

    start();
    await settle();

    expect(rearmPushSubscription).not.toHaveBeenCalled();
  });

  it('when the runtime was stopped while the prefs were in flight', async () => {
    let answer;
    supabase.rpc.mockImplementation((name) => (
      name === 'my_notification_prefs'
        ? new Promise((resolve) => { answer = resolve; })
        : Promise.resolve({ data: null, error: null })
    ));

    const stop = start();
    stop();
    answer({ data: prefsRow({ enabled: true }), error: null });
    await settle();

    expect(rearmPushSubscription).not.toHaveBeenCalled();
    // A stopped runtime reports nothing and opens nothing either.
    expect(reported('set_tab_focused')).toHaveLength(0);
    expect(realtime.clients).toHaveLength(0);
  });
});

describe('startPushRuntime does not depend on the re-arm', () => {
  // Each way it can go wrong: it throws, it rejects, it never settles, or it
  // answers with something that is not a promise.
  const WAYS = [
    ['throws', () => rearmPushSubscription.mockImplementation(() => { throw new Error('sync'); })],
    ['rejects', () => rearmPushSubscription.mockRejectedValue(new Error('async'))],
    ['never settles', () => rearmPushSubscription.mockImplementation(NEVER)],
    ['answers with no promise', () => rearmPushSubscription.mockReturnValue(undefined)],
  ];

  it.each(WAYS)('when it %s, the reports and the inbox start all the same', async (_name, install) => {
    answerPrefs({ data: prefsRow({ enabled: true }), error: null });
    install();

    const stop = start();
    await settle();

    expect(rearmPushSubscription).toHaveBeenCalledTimes(1);
    expect(reported('set_tab_focused')).toHaveLength(1);
    expect(reported('report_presence')).toHaveLength(1);
    expect(realtime.clients).toHaveLength(1);
    expect(realtime.clients[0].subscribe).toHaveBeenCalledTimes(1);

    // The minute's report is still on its clock, and stop() still stops all of it.
    await vi.advanceTimersByTimeAsync(60000);
    expect(reported('set_tab_focused')).toHaveLength(2);
    stop();
    expect(realtime.clients[0].disconnect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60000);
    expect(reported('set_tab_focused')).toHaveLength(2);
  });

  it('and a rejection of it is nobody\'s unhandled rejection', async () => {
    // Real timers: Node raises an unhandled rejection after a macrotask, which
    // a faked clock would never hand over.
    vi.useRealTimers();
    const unhandled = [];
    const note = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      answerPrefs({ data: prefsRow({ enabled: true }), error: null });
      // A thenable rather than a rejected promise: the mock attaches a handler
      // to any promise it returns, to record how it ended, and that would make
      // the rejection handled whatever the runtime did with it.
      const failure = new Error('async');
      rearmPushSubscription.mockReturnValue({ then: (_resolve, reject) => reject(failure) });

      start();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(rearmPushSubscription).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  });
});
