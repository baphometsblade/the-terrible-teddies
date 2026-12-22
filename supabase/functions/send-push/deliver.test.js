import { describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { createECDH, randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  MAX_SUBSCRIPTIONS, SEND_OPTIONS, deliverOutbox, findOutbox, outboxFromRequest, pushContext,
  pushEndpointAllowed,
} from './deliver.js';
import {
  FRIEND_ONLINE_DEBOUNCE_MS, PUSH_HOURLY_CAP, pushCopy, shouldEnqueue,
} from '../../../src/lib/push/policy.js';

const prefsOn = {
  enabled: true,
  friends_online: true,
  challenges: true,
  your_turn: true,
  quietEnabled: false,
  quietStart: 2,
  quietEnd: 8,
  tzOffsetMinutes: 0,
};

// A real push service's host. deliverOutbox contacts nothing else
// (pushEndpointAllowed), so the made-up push.example these tests used to send
// to would now be skipped, which is the point of the allowlist and not what
// these cases are about.
const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/device-1', p256dh: 'p256dh-key', auth: 'auth-key' };

describe('a trigger decision reaches the push function', () => {
  it('sends a friend-online ping once, then the debounce holds the next one', async () => {
    const now = new Date('2026-11-10T18:00:00Z');
    const first = shouldEnqueue({
      kind: 'friends_online', prefs: prefsOn, now, sentThisHour: 0,
    });
    expect(first).toEqual({ inbox: true, web: true, reason: 'send' });
    const copy = pushCopy('friends_online', 'Bea');
    const send = vi.fn(() => Promise.resolve());
    const dropped = [];
    const result = await deliverOutbox({
      id: 'row-1', user_id: 'user-b', title: copy.title, body: copy.body, url: '/?social=room',
    }, {
      listSubscriptions: async () => [sub],
      send,
      dropSubscription: async (endpoint) => { dropped.push(endpoint); },
      markSent: async () => {},
    });
    expect(result.sent).toBe(1);
    // The third argument is web-push's options (timeout, TTL): a send with none
    // can hang until the platform kills the invocation and sits queued for four
    // weeks on a phone that is off.
    expect(send).toHaveBeenCalledWith(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify({ title: copy.title, body: copy.body, url: '/?social=room' }),
      SEND_OPTIONS,
    );
    expect(dropped).toEqual([]);

    const again = shouldEnqueue({
      kind: 'friends_online',
      prefs: prefsOn,
      now: new Date(now.getTime() + 60 * 60 * 1000),
      lastAt: now.toISOString(),
      sentThisHour: 1,
    });
    expect(again.reason).toBe('debounce');
    expect(again.web).toBe(false);
    expect(again.inbox).toBe(false);
  });

  it('does not send when the player has not opted in, or that type is off', () => {
    expect(shouldEnqueue({ kind: 'challenge_live', prefs: { ...prefsOn, enabled: false } }).reason).toBe('off');
    expect(shouldEnqueue({
      kind: 'your_turn',
      prefs: { ...prefsOn, your_turn: false },
    }).reason).toBe('type');
    expect(shouldEnqueue({
      kind: 'accept_request',
      prefs: { ...prefsOn, challenges: false },
    }).inbox).toBe(false);
  });

  it('keeps the toast and skips the push during quiet hours and a focused turn', () => {
    const night = new Date('2026-11-10T04:30:00Z');
    const quiet = shouldEnqueue({
      kind: 'challenge_ghost',
      prefs: { ...prefsOn, quietEnabled: true, quietStart: 2, quietEnd: 8, tzOffsetMinutes: 0 },
      now: night,
    });
    expect(quiet).toEqual({ inbox: true, web: false, reason: 'quiet' });
    const focused = shouldEnqueue({
      kind: 'your_turn', prefs: prefsOn, focused: true, now: new Date('2026-11-10T18:00:00Z'),
    });
    expect(focused).toEqual({ inbox: true, web: false, reason: 'focused' });
  });

  it('stops after the hourly cap', () => {
    const capped = shouldEnqueue({
      kind: 'challenge_live', prefs: prefsOn, sentThisHour: PUSH_HOURLY_CAP,
    });
    expect(capped.reason).toBe('rate');
    expect(capped.inbox).toBe(false);
  });

  it('deletes a subscription the push service says is gone', async () => {
    const dropped = [];
    const gone = new Error('gone');
    gone.statusCode = 410;
    const missing = new Error('missing');
    missing.statusCode = 404;
    const send = vi.fn()
      .mockRejectedValueOnce(gone)
      .mockRejectedValueOnce(missing);
    const markSent = vi.fn(async () => {});
    const result = await deliverOutbox({
      id: 'row-2', user_id: 'user-b', title: 'Your turn', body: pushCopy('your_turn').body,
    }, {
      listSubscriptions: async () => [
        { endpoint: 'https://fcm.googleapis.com/fcm/send/old', p256dh: 'a', auth: 'b' },
        { endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/older', p256dh: 'c', auth: 'd' },
      ],
      send,
      dropSubscription: async (endpoint) => { dropped.push(endpoint); },
      markSent,
    });
    // The result now carries failed and skipped as well. Both devices were
    // gone, so there is nobody left to push to and the row is marked sent.
    expect(result).toEqual({ sent: 0, dropped: 2, failed: 0, skipped: 0 });
    expect(dropped).toEqual([
      'https://fcm.googleapis.com/fcm/send/old',
      'https://updates.push.services.mozilla.com/wpush/v2/older',
    ]);
    expect(markSent).toHaveBeenCalledWith('row-2', 0);
  });

  it('reads a webhook body and refuses to invent a row', () => {
    expect(outboxFromRequest({
      type: 'INSERT',
      record: { id: '1', user_id: 'u', title: 'Your turn', body: 'hi' },
    }).id).toBe('1');
    expect(outboxFromRequest({ hello: true })).toBeNull();
  });

  it('generates a VAPID pair in memory and does not write it down', () => {
    const keys = webpush.generateVAPIDKeys();
    expect(keys.publicKey.length).toBeGreaterThan(20);
    expect(keys.privateKey.length).toBeGreaterThan(20);
    const tree = readFileSync(resolve(process.cwd(), 'docs/PUSH_SETUP.md'), 'utf8');
    expect(tree).not.toContain(keys.privateKey);
    expect(tree).toContain('npx web-push generate-vapid-keys');
  });

  it('uses the same debounce the migration names', () => {
    expect(FRIEND_ONLINE_DEBOUNCE_MS).toBe(4 * 60 * 60 * 1000);
    const sql = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261110170000_push_notifications.sql'),
      'utf8',
    );
    expect(sql).toContain("INTERVAL '4 hours'");
    expect(sql).toContain('v_sent >= 10');
    expect(sql).toContain("Your turn, darling. Don''t keep them waiting.");
    expect(sql).toContain('push_your_turn');
  });
});

// What a browser registers, one family per line. A refused real endpoint is a
// player who turns pings on and never gets one, so these are written the way
// the services print them.
const ACCEPTED = [
  'https://fcm.googleapis.com/fcm/send/dQw4w9WgXcQ:APA91bGexampleexampleexampleexample',
  'https://fcm.googleapis.com/wp/ExampleToken_-1',
  'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABexample',
  'https://updates.push.services.mozilla.com/wpush/v1/abcdef',
  'https://web.push.apple.com/QExample_token-1',
  'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2fexample%3d',
  'https://db5p.notify.windows.com/w/?token=BQYAAAB',
];

// Everything the old check (`^https://`) let through, and the ways of dressing
// a bad host up as a good one.
const REFUSED = [
  'https://127.0.0.1:9/x',
  'https://169.254.169.254/latest/meta-data/?a=1',
  'https://kong:8000/rest/v1/',
  'https://localhost/x',
  'https://[::1]/x',
  'https://2130706433/x',
  'https://example.com/push',
  'http://fcm.googleapis.com/fcm/send/x',
  'HTTPS://fcm.googleapis.com/fcm/send/x',
  'https://fcm.googleapis.com@evil.example/x',
  'https://evil.example\\@fcm.googleapis.com/x',
  'https://fcm.googleapis.com.evil.example/x',
  'https://fcm.googleapis.com./x',
  'https://evilfcm.googleapis.com/x',
  'https://sub.fcm.googleapis.com/x',
  'https://storage.googleapis.com/fcm.googleapis.com/',
  'https://evil.example/fcm.googleapis.com/',
  'https://evil.example/?u=https://fcm.googleapis.com/',
  'https://evil.example#@fcm.googleapis.com/',
  'https://push.apple.com/x',
  'https://evil-push.apple.com/x',
  'https://web.push.apple.com.evil.example/x',
  'https://push.services.mozilla.com/x',
  'https://notify.windows.com/x',
  'https://fcm.googleapis.com:443/x',
  'https://fcm.googleapis.com:8443/x',
  'https://FCM.googleapis.com/x',
  'https://fcm.googleapis.com',
  // A good host with one dot spoiled. The pattern spells twelve literal dots
  // and an unescaped one matches any character, so each of these is the name
  // that one dropped backslash would let in. The twelfth, the Apple label
  // dot's, is evil-push.apple.com above.
  'https://fcm-googleapis.com/x',
  'https://fcm.googleapis-com/x',
  'https://evil-push.services.mozilla.com/x',
  'https://x.push-services.mozilla.com/x',
  'https://x.push.services-mozilla.com/x',
  'https://x.push.services.mozilla-com/x',
  'https://x.push-apple.com/x',
  'https://x.push.apple-com/x',
  'https://evil-notify.windows.com/x',
  'https://x.notify-windows.com/x',
  'https://x.notify.windows-com/x',
  '',
];

// push_endpoint_allowed's pattern, and the migration text around it.
// PostgreSQL's ARE and JavaScript read this pattern the same way, so the
// migration's own text can be run here as it stands.
const allowlistMigration = () => {
  const sql = readFileSync(
    resolve(process.cwd(), 'supabase/migrations/20261212160000_push_endpoint_allowlist.sql'),
    'utf8',
  );
  const literal = /p_endpoint ~ '([^']+)'/.exec(sql);
  expect(literal, 'push_endpoint_allowed lost its pattern').not.toBeNull();
  return { sql, pattern: literal[1] };
};

describe('which endpoints send-push will contact', () => {
  it('accepts what each browser family registers', () => {
    for (const endpoint of ACCEPTED) expect(pushEndpointAllowed(endpoint), endpoint).toBe(true);
  });

  it('refuses every other host, and every disguise for a good one', () => {
    for (const endpoint of REFUSED) expect(pushEndpointAllowed(endpoint), endpoint).toBe(false);
    for (const nothing of [null, undefined, 42, {}, ['https://fcm.googleapis.com/x']]) {
      expect(pushEndpointAllowed(nothing)).toBe(false);
    }
  });

  it('is the same list save_push_subscription applies, and the same five', () => {
    const { sql, pattern } = allowlistMigration();
    const inSql = new RegExp(pattern);
    for (const endpoint of [...ACCEPTED, ...REFUSED]) {
      expect(inSql.test(endpoint), `${endpoint}: SQL and JS disagree`).toBe(pushEndpointAllowed(endpoint));
    }
    const cap = /v_cap CONSTANT INTEGER := (\d+);/.exec(sql);
    const trim = /ranked\.place > (\d+)/.exec(sql);
    expect(Number(cap?.[1])).toBe(MAX_SUBSCRIPTIONS);
    expect(Number(trim?.[1])).toBe(MAX_SUBSCRIPTIONS);
  });

  it('refuses a look-alike for every literal dot of the pattern, so none can lose its backslash unnoticed', () => {
    // An unescaped dot matches any character, which turns a host into a family
    // of hosts (fcm-googleapis.com for fcm.googleapis.com) and nothing else
    // about the pattern changes. So take the pattern as it stands, spoil one
    // `\.` at a time, and require that some name in REFUSED would then get in.
    // JavaScript refuses every REFUSED name above and agrees with this pattern
    // on all of them, so the same names guard both. A service added to the
    // pattern brings dots of its own, and this fails until they have theirs.
    const { pattern } = allowlistMigration();
    const dots = [...pattern.matchAll(/\\\./g)].map((hit) => hit.index);
    expect(dots.length, 'the pattern has no escaped dots left to check').toBeGreaterThan(0);
    for (const at of dots) {
      const spoiled = new RegExp(`${pattern.slice(0, at)}.${pattern.slice(at + 2)}`);
      expect(
        REFUSED.some((endpoint) => spoiled.test(endpoint)),
        `no REFUSED name would notice the dot in ...${pattern.slice(Math.max(0, at - 14), at + 16)}...`,
      ).toBe(true);
    }
  });
});

const row = { id: 'row-9', user_id: 'user-b', title: 'Your turn', body: 'Back to you.' };
const answer = (statusCode) => Object.assign(new Error(`HTTP ${statusCode}`), { statusCode });
const device = (n) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, p256dh: `p256dh-${n}`, auth: `auth-${n}`,
});
const contextFor = (over = {}) => ({
  listSubscriptions: async () => [device(1)],
  send: vi.fn(() => Promise.resolve()),
  dropSubscription: vi.fn(async () => {}),
  markSent: vi.fn(async () => {}),
  sleep: vi.fn(async () => {}),
  ...over,
});

describe('who one notification is sent to', () => {
  it('tries at most five devices, in the order given, and counts the rest as skipped', async () => {
    const devices = [1, 2, 3, 4, 5, 6, 7, 8].map(device);
    const ctx = contextFor({ listSubscriptions: async () => devices });
    const result = await deliverOutbox(row, ctx);
    expect(ctx.send.mock.calls.map(([target]) => target.endpoint)).toEqual(
      devices.slice(0, MAX_SUBSCRIPTIONS).map((d) => d.endpoint),
    );
    expect(result).toEqual({ sent: 5, dropped: 0, failed: 0, skipped: 3 });
  });

  it('never contacts a stored endpoint that is not a push service, and still sends to the rest', async () => {
    const stored = [
      { endpoint: 'https://127.0.0.1:9/internal', p256dh: 'a', auth: 'b' },
      { endpoint: 'https://169.254.169.254/latest/meta-data/', p256dh: 'a', auth: 'b' },
      device(1),
    ];
    const ctx = contextFor({ listSubscriptions: async () => stored });
    const result = await deliverOutbox(row, ctx);
    expect(ctx.send).toHaveBeenCalledTimes(1);
    expect(ctx.send.mock.calls[0][0].endpoint).toBe(device(1).endpoint);
    expect(result).toEqual({ sent: 1, dropped: 0, failed: 0, skipped: 2 });
    expect(ctx.markSent).toHaveBeenCalledWith('row-9', 1);
  });

  it('counts a refused row against the five, so a crowd of them cannot widen the fan-out', async () => {
    const bad = (n) => ({ endpoint: `https://10.0.0.${n}/x`, p256dh: 'a', auth: 'b' });
    const ctx = contextFor({
      listSubscriptions: async () => [bad(1), bad(2), ...[1, 2, 3, 4, 5, 6].map(device)],
    });
    const result = await deliverOutbox(row, ctx);
    expect(ctx.send).toHaveBeenCalledTimes(MAX_SUBSCRIPTIONS);
    expect(result.skipped).toBe(3);
  });

  it('has nobody to push to when every row is refused: nothing is contacted and the row is marked sent', async () => {
    const ctx = contextFor({
      listSubscriptions: async () => [{ endpoint: 'https://evil.example/x', p256dh: 'a', auth: 'b' }],
    });
    const result = await deliverOutbox(row, ctx);
    expect(ctx.send).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: 0, dropped: 0, failed: 0, skipped: 1 });
    expect(ctx.markSent).toHaveBeenCalledWith('row-9', 0);
  });

  it('skips a row that lost its keys', async () => {
    const ctx = contextFor({
      listSubscriptions: async () => [
        { endpoint: device(1).endpoint, p256dh: '', auth: 'b' },
        { endpoint: device(2).endpoint, p256dh: 'a', auth: null },
        null,
        device(3),
      ],
    });
    const result = await deliverOutbox(row, ctx);
    expect(ctx.send).toHaveBeenCalledTimes(1);
    expect(result.skipped).toBe(3);
  });

  it('marks a row sent that nobody was subscribed for', async () => {
    const ctx = contextFor({ listSubscriptions: async () => [] });
    expect(await deliverOutbox(row, ctx)).toEqual({ sent: 0, dropped: 0, failed: 0, skipped: 0 });
    expect(ctx.markSent).toHaveBeenCalledWith('row-9', 0);
  });
});

describe('what every send asks of web-push', () => {
  it('passes a five second timeout and a one hour TTL', async () => {
    expect(SEND_OPTIONS).toEqual({ timeout: 5000, TTL: 3600 });
    const ctx = contextFor();
    await deliverOutbox(row, ctx);
    expect(ctx.send.mock.calls[0][2]).toEqual({ timeout: 5000, TTL: 3600 });
  });

  it('is read by the real library: the request carries that timeout and that TTL', () => {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const subscription = {
      endpoint: device(1).endpoint,
      keys: {
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
    };
    const details = webpush.generateRequestDetails(subscription, '{"title":"x"}', { ...SEND_OPTIONS });
    expect(details.timeout).toBe(5000);
    expect(details.headers.TTL).toBe(3600);
    // Without the options the same call asks for four weeks and no timeout.
    const bare = webpush.generateRequestDetails(subscription, '{"title":"x"}');
    expect(bare.headers.TTL).toBe(2419200);
    expect(bare.timeout).toBeUndefined();
  });
});

describe('a send that fails does not lose the notification', () => {
  it('leaves the row unsent when the only device keeps answering 503', async () => {
    const ctx = contextFor({ send: vi.fn(() => Promise.reject(answer(503))) });
    const result = await deliverOutbox(row, ctx);
    expect(result).toEqual({
      sent: 0, dropped: 0, failed: 1, skipped: 0, retry: true, statuses: [503],
    });
    // markSent is what made the old code answer "sent" for a push nobody got.
    expect(ctx.markSent).not.toHaveBeenCalled();
    // The first try and two more, after 300 ms and then 900 ms.
    expect(ctx.send).toHaveBeenCalledTimes(3);
    expect(ctx.sleep.mock.calls).toEqual([[300], [900]]);
  });

  it('asks again after a 429 and marks the row sent when the second try lands', async () => {
    const send = vi.fn().mockRejectedValueOnce(answer(429)).mockResolvedValue({ statusCode: 201 });
    const ctx = contextFor({ send });
    const result = await deliverOutbox(row, ctx);
    expect(result).toEqual({ sent: 1, dropped: 0, failed: 0, skipped: 0 });
    expect(ctx.sleep.mock.calls).toEqual([[300]]);
    expect(ctx.markSent).toHaveBeenCalledWith('row-9', 1);
  });

  it('asks again when the request never got an answer (a timeout has no status)', async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(new Error('Socket timeout'))
      .mockRejectedValueOnce(new Error('Socket timeout'))
      .mockResolvedValue({ statusCode: 201 });
    const ctx = contextFor({ send });
    const result = await deliverOutbox(row, ctx);
    expect(result.sent).toBe(1);
    expect(ctx.sleep.mock.calls).toEqual([[300], [900]]);
  });

  it('does not ask again about an answer that will not change, but still leaves the row unsent', async () => {
    for (const code of [400, 401, 403, 413]) {
      const ctx = contextFor({ send: vi.fn(() => Promise.reject(answer(code))) });
      const result = await deliverOutbox(row, ctx);
      expect(result, String(code)).toMatchObject({ sent: 0, failed: 1, retry: true, statuses: [code] });
      expect(ctx.send).toHaveBeenCalledTimes(1);
      expect(ctx.sleep).not.toHaveBeenCalled();
      expect(ctx.markSent).not.toHaveBeenCalled();
    }
  });

  it('marks the row sent when one device took the push, though another failed', async () => {
    const send = vi.fn((target) => (
      target.endpoint === device(2).endpoint ? Promise.reject(answer(503)) : Promise.resolve()
    ));
    const ctx = contextFor({ send, listSubscriptions: async () => [device(1), device(2)] });
    const result = await deliverOutbox(row, ctx);
    // Not retried: asking again would ring the first phone twice.
    expect(result).toEqual({ sent: 1, dropped: 0, failed: 1, skipped: 0 });
    expect(ctx.markSent).toHaveBeenCalledWith('row-9', 1);
  });

  it('still deletes a subscription that is gone when the others failed, and leaves the row unsent', async () => {
    const send = vi.fn((target) => (
      target.endpoint === device(1).endpoint ? Promise.reject(answer(410)) : Promise.reject(answer(503))
    ));
    const ctx = contextFor({ send, listSubscriptions: async () => [device(1), device(2)] });
    const result = await deliverOutbox(row, ctx);
    expect(ctx.dropSubscription).toHaveBeenCalledWith(device(1).endpoint);
    expect(result).toMatchObject({ sent: 0, dropped: 1, failed: 1, retry: true });
    expect(ctx.markSent).not.toHaveBeenCalled();
  });

  it('sends to all of a player\'s devices at once, so a hung one costs a single timeout', async () => {
    const started = [];
    const gate = {};
    gate.open = new Promise((resolveGate) => { gate.release = resolveGate; });
    const send = vi.fn(async (target) => {
      started.push(target.endpoint);
      await gate.open;
    });
    const ctx = contextFor({ send, listSubscriptions: async () => [1, 2, 3].map(device) });
    const pending = deliverOutbox(row, ctx);
    // Let every queued continuation run. One at a time, the first send would
    // sit on the gate for ever and the second would never start.
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    expect(started).toHaveLength(3);
    gate.release();
    expect((await pending).sent).toBe(3);
  });

  it('waits on a real timer between tries when no pause is injected', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn().mockRejectedValueOnce(answer(503)).mockResolvedValue({ statusCode: 201 });
      const ctx = contextFor({ send, sleep: undefined });
      const pending = deliverOutbox(row, ctx);
      await vi.advanceTimersByTimeAsync(299);
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect((await pending).sent).toBe(1);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects, marking nothing, when the subscriptions cannot be read', async () => {
    const ctx = contextFor({ listSubscriptions: async () => { throw new Error('statement timeout'); } });
    await expect(deliverOutbox(row, ctx)).rejects.toThrow('statement timeout');
    expect(ctx.send).not.toHaveBeenCalled();
    expect(ctx.markSent).not.toHaveBeenCalled();
  });

  it('rejects when the row cannot be marked, instead of answering as if it had been', async () => {
    const ctx = contextFor({ markSent: vi.fn(async () => { throw new Error('connection reset'); }) });
    await expect(deliverOutbox(row, ctx)).rejects.toThrow('connection reset');
  });
});

// A supabase-js stand-in: every builder call is written down, and the chain
// resolves to what the test says the server answered.
const fakeSupabase = ({ rows = [], error = null, rpcError = null } = {}) => {
  const log = { from: [], chain: [], rpc: [] };
  const builder = () => {
    const q = {
      select: (columns) => { log.chain.push(['select', columns]); return q; },
      eq: (column, value) => { log.chain.push(['eq', column, value]); return q; },
      order: (column, options) => { log.chain.push(['order', column, options]); return q; },
      limit: (count) => { log.chain.push(['limit', count]); return q; },
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error }),
      then: (resolveRows, rejectRows) => Promise.resolve({ data: rows, error }).then(resolveRows, rejectRows),
    };
    return q;
  };
  return {
    log,
    from: (table) => { log.from.push(table); return builder(); },
    rpc: (name, args) => { log.rpc.push([name, args]); return Promise.resolve({ data: null, error: rpcError }); },
  };
};

describe('the calls the function makes, bound to supabase-js and web-push', () => {
  it('reads a player\'s subscriptions newest first, and a bounded number of them', async () => {
    const supabase = fakeSupabase({ rows: [device(2), device(1)] });
    const listed = await pushContext(supabase, {}).listSubscriptions('user-b');
    expect(listed).toEqual([device(2), device(1)]);
    expect(supabase.log.from).toEqual(['push_subscriptions']);
    expect(supabase.log.chain).toEqual([
      ['select', 'endpoint, p256dh, auth'],
      ['eq', 'user_id', 'user-b'],
      ['order', 'created_at', { ascending: false }],
      ['limit', MAX_SUBSCRIPTIONS * 4],
    ]);
  });

  it('throws when the read fails: a failed read is not an empty list', async () => {
    const supabase = fakeSupabase({ error: { message: 'canceling statement due to statement timeout' } });
    await expect(pushContext(supabase, {}).listSubscriptions('user-b'))
      .rejects.toThrow('reading subscriptions failed: canceling statement due to statement timeout');
  });

  it('throws when the row cannot be marked sent, and says which row call it was', async () => {
    const ok = fakeSupabase();
    await pushContext(ok, {}).markSent('row-9');
    expect(ok.log.rpc).toEqual([['mark_push_sent', { p_id: 'row-9' }]]);
    const broken = fakeSupabase({ rpcError: { message: 'permission denied for function mark_push_sent' } });
    await expect(pushContext(broken, {}).markSent('row-9'))
      .rejects.toThrow('marking the row sent failed: permission denied');
  });

  it('only logs when a dead subscription cannot be deleted, so a delivery is not undone by its cleanup', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = fakeSupabase({ rpcError: { message: 'connection reset' } });
    await expect(pushContext(broken, {}).dropSubscription(device(1).endpoint)).resolves.toBeUndefined();
    expect(broken.log.rpc).toEqual([['drop_push_endpoint', { p_endpoint: device(1).endpoint }]]);
    expect(log).toHaveBeenCalledTimes(1);
    // The endpoint is a bearer URL for one browser; it stays out of the log.
    expect(JSON.stringify(log.mock.calls)).not.toContain('fcm.googleapis.com');
  });

  it('hands web-push the subscription, the payload and the options', async () => {
    const sendNotification = vi.fn(() => Promise.resolve({ statusCode: 201 }));
    const target = { endpoint: device(1).endpoint, keys: { p256dh: 'a', auth: 'b' } };
    await pushContext({}, { sendNotification }).send(target, '{"title":"x"}', { ...SEND_OPTIONS });
    expect(sendNotification).toHaveBeenCalledWith(target, '{"title":"x"}', { timeout: 5000, TTL: 3600 });
  });

  it('finds a row to replay, answers null for an unknown one, and throws when it cannot look', async () => {
    expect(await findOutbox(fakeSupabase({ rows: [row] }), 'row-9')).toEqual(row);
    expect(await findOutbox(fakeSupabase(), 'nope')).toBeNull();
    await expect(findOutbox(fakeSupabase({ error: { message: 'connection reset' } }), 'row-9'))
      .rejects.toThrow('reading the outbox row failed: connection reset');
  });
});

describe('the edge function answers for what the context did', () => {
  const source = readFileSync(resolve(process.cwd(), 'supabase/functions/send-push/index.ts'), 'utf8');

  it('builds its calls from pushContext, so the error checks above are the ones that run', () => {
    expect(source).toContain('deliverOutbox(record, pushContext(supabase, webpush))');
    expect(source).toContain('findOutbox(supabase, outboxId)');
    // The old inline context ignored the error of every query it made.
    expect(source).not.toMatch(/const \{ data \} = await supabase/);
  });

  it('answers 503, not 2xx, when the row was left unsent', () => {
    expect(source).toMatch(/if \(result\.retry\) \{[\s\S]*?"retry"[\s\S]*?, 503\);/);
  });
});
