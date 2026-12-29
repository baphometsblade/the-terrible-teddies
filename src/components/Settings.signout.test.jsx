import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: { rpc: vi.fn(), auth: { signOut: vi.fn(), getSession: vi.fn() } },
}));
vi.mock('@/lib/cloudSave', async (importOriginal) => ({
  ...(await importOriginal()),
  saveNow: vi.fn(),
}));
vi.mock('@/lib/push/client', () => ({
  browserCanPush: vi.fn(),
  disablePushSubscription: vi.fn(),
  enablePushSubscription: vi.fn(),
  loadNotificationPrefs: vi.fn(),
  needsHomeScreen: vi.fn(),
  pushConfigured: vi.fn(),
  releasePushForSignOut: vi.fn(),
  saveNotificationPrefs: vi.fn(),
}));

import Settings from './Settings';
import { supabase } from '@/utils/supabaseClient';
import { saveNow } from '@/lib/cloudSave';
import {
  browserCanPush, disablePushSubscription, enablePushSubscription, loadNotificationPrefs,
  needsHomeScreen, pushConfigured, releasePushForSignOut, saveNotificationPrefs,
} from '@/lib/push/client';
import { PUSH_NOTES, PUSH_NOTE_FALLBACK } from '@/lib/push/copy';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const STILL_IN = "Couldn't sign out — check your connection and try again. You are still signed in.";
// What my_notification_prefs answers for a player who has not turned pings on.
const PREFS_OFF = {
  ok: true, enabled: false, friends_online: true, challenges: true, your_turn: true,
  quiet_enabled: true, quiet_start: 2, quiet_end: 8,
};

let host;
let root;
// What happened, in order, across the mocks.
let order;

beforeEach(() => {
  order = [];
  saveNow.mockReset().mockImplementation(async () => { order.push('save'); return 'saved'; });
  releasePushForSignOut.mockReset().mockImplementation(async () => {
    order.push('release');
    return { ok: true, released: true };
  });
  supabase.auth.signOut.mockReset().mockImplementation(async () => { order.push('signOut'); return { error: null }; });
  enablePushSubscription.mockReset().mockImplementation(async () => { order.push('restore'); return { ok: true }; });
  disablePushSubscription.mockReset().mockResolvedValue({ ok: true });
  loadNotificationPrefs.mockReset().mockResolvedValue(PREFS_OFF);
  saveNotificationPrefs.mockReset().mockResolvedValue({ ok: true });
  pushConfigured.mockReset().mockReturnValue(true);
  browserCanPush.mockReset().mockReturnValue(true);
  needsHomeScreen.mockReset().mockReturnValue(false);
  MotionGlobalConfig.skipAnimations = true;
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  MotionGlobalConfig.skipAnimations = false;
});

const open = async (onClose = vi.fn()) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<Settings onClose={onClose} />); });
  return onClose;
};

const buttonNamed = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const press = async (element) => { await act(async () => { element.click(); }); };
const signOut = () => press(buttonNamed('Sign Out'));
const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? null;
// The note under the Pings switches. A second status is mounted empty for the
// save switch, so only the ones with words count.
const noteText = () => [...host.querySelectorAll('[role="status"]')].map((p) => p.textContent).filter(Boolean);
const pingsSwitch = () => host.querySelector('#ping-master');

const refuse = (answer) => enablePushSubscription.mockImplementation(async () => answer);

describe('Sign Out and the push subscription', () => {
  it('lets the push go after the save and before it signs out', async () => {
    const onClose = await open();
    await signOut();

    expect(order).toEqual(['save', 'release', 'signOut']);
    expect(onClose).toHaveBeenCalledTimes(1);
    // A sign-out that worked has nothing to put back.
    expect(enablePushSubscription).not.toHaveBeenCalled();
  });

  it('ends this device\'s session, and leaves the player\'s other devices signed in', async () => {
    await open();
    await signOut();

    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('waits for the release: it is not a request sent and forgotten', async () => {
    let finish;
    releasePushForSignOut.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await open();
    await signOut();

    // The row can only be deleted while the session is live, so nothing signs
    // out until the release has answered.
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(buttonNamed('Signing out…').disabled).toBe(true);

    await act(async () => { finish({ ok: true, released: true }); });
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
  });

  it('still signs out when the release gave up at its deadline', async () => {
    releasePushForSignOut.mockResolvedValue({ ok: false, released: false, timedOut: true });
    const onClose = await open();
    await signOut();

    expect(releasePushForSignOut).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(alertText()).toBeNull();
  });

  it.each([
    ['rejects', () => releasePushForSignOut.mockRejectedValue(new Error('push service error'))],
    ['throws at once', () => releasePushForSignOut.mockImplementation(() => { throw new Error('sync'); })],
    ['answers nothing', () => releasePushForSignOut.mockResolvedValue(undefined)],
  ])('still signs out when the release %s', async (_name, breakIt) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    breakIt();
    const onClose = await open();
    await signOut();

    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(alertText()).toBeNull();
    expect(quiet).toHaveBeenCalledWith('Letting go of pings failed:', expect.anything());
  });
});

describe('a sign-out that fails', () => {
  const offline = () => supabase.auth.signOut.mockImplementation(async () => {
    order.push('signOut');
    return { error: { message: 'offline' } };
  });

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    offline();
    // The session is still on the device, which is what makes it a failure.
    supabase.auth.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: 'token' } }, error: null });
  });

  it('keeps the player in, says so, and puts the subscription back when it had been released', async () => {
    const onClose = await open();
    await signOut();

    expect(alertText()).toBe(STILL_IN);
    expect(onClose).not.toHaveBeenCalled();
    expect(buttonNamed('Sign Out').disabled).toBe(false);
    // After the sign-out that failed, never before it.
    expect(order).toEqual(['save', 'release', 'signOut', 'restore']);
    expect(enablePushSubscription).toHaveBeenCalledTimes(1);
  });

  it('is a sign-out when the server could not be told but no session is left here', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    const onClose = await open();
    await signOut();

    expect(alertText()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    // The account has left the device, so its pings stay off it.
    expect(enablePushSubscription).not.toHaveBeenCalled();
  });

  it.each([
    ['cannot be refreshed', async () => ({ data: { session: null }, error: { message: 'offline' } })],
    ['cannot be read', async () => { throw new Error('storage'); }],
  ])('keeps the player in when the session that is left %s', async (_name, answer) => {
    supabase.auth.getSession.mockImplementation(answer);
    const onClose = await open();
    await signOut();

    expect(alertText()).toBe(STILL_IN);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not wait on a session that never answers', async () => {
    supabase.auth.getSession.mockImplementation(() => new Promise(() => {}));
    await open();
    vi.useFakeTimers();
    try {
      await signOut();
      expect(buttonNamed('Signing out…').disabled).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    } finally {
      vi.useRealTimers();
    }
    expect(alertText()).toBe(STILL_IN);
    expect(buttonNamed('Sign Out').disabled).toBe(false);
  });

  it.each([
    ['there was nothing to release', { ok: true, released: false }],
    ['the release timed out', { ok: false, released: false, timedOut: true }],
    ['the release could not say', { ok: false, released: false }],
  ])('puts nothing back when %s', async (_name, answer) => {
    releasePushForSignOut.mockResolvedValue(answer);
    await open();
    await signOut();

    // A player who never turned pings on must not be asked for the permission
    // by a sign-out that did not happen.
    expect(releasePushForSignOut).toHaveBeenCalledTimes(1);
    expect(alertText()).toBe(STILL_IN);
    expect(enablePushSubscription).not.toHaveBeenCalled();
  });

  it('puts nothing back when the release threw', async () => {
    releasePushForSignOut.mockRejectedValue(new Error('boom'));
    await open();
    await signOut();

    expect(releasePushForSignOut).toHaveBeenCalledTimes(1);
    expect(alertText()).toBe(STILL_IN);
    expect(enablePushSubscription).not.toHaveBeenCalled();
  });

  it('shows the error without waiting for the subscription to come back', async () => {
    enablePushSubscription.mockImplementation(() => new Promise(() => {}));
    await open();
    await signOut();

    expect(enablePushSubscription).toHaveBeenCalledTimes(1);
    expect(alertText()).toBe(STILL_IN);
    expect(buttonNamed('Sign Out').disabled).toBe(false);
  });

  it.each([
    ['rejects', () => enablePushSubscription.mockRejectedValue(new Error('push service error'))],
    ['throws at once', () => enablePushSubscription.mockImplementation(() => { throw new Error('sync'); })],
  ])('goes no further than the log when putting it back %s', async (_name, breakIt) => {
    breakIt();
    await open();
    await signOut();

    // A rejection nobody handled would fail this run on its own.
    expect(alertText()).toBe(STILL_IN);
    expect(buttonNamed('Sign Out').disabled).toBe(false);
    expect(console.error).toHaveBeenCalledWith('Putting pings back failed:', expect.any(Error));
  });

  it('ignores what putting it back answered', async () => {
    enablePushSubscription.mockResolvedValue({ ok: false, reason: 'slow' });
    await open();
    await signOut();

    // The sign-out error is the only message: a refusal is not said beneath it.
    expect(enablePushSubscription).toHaveBeenCalledTimes(1);
    expect(alertText()).toBe(STILL_IN);
    expect(noteText()).toEqual([]);
  });
});

// What the Pings switch says when turning pings on does not take: one plain
// line for each reason a refusal arrives with (src/lib/push/copy.js).
describe('the Pings switch, when turning pings on is refused', () => {
  const PINNED = {
    install: 'Add to Home Screen to get pings. Safari only rings an installed app.',
    denied: 'The browser said no. The toggle stays off.',
    unsupported: "This browser's push service is not one the bar can reach. The toggle stays off.",
    unavailable: 'Pings are not open on this server yet.',
    failed: 'The bar could not keep that subscription. Try again in a moment.',
    slow: 'Too many tries this hour. Try again in an hour.',
    missing: 'The browser gave the bar a subscription it could not use. The toggle stays off.',
  };

  const turnOn = async () => {
    await open();
    await press(pingsSwitch());
  };

  it('has the line pinned for every reason, and no reason without one', () => {
    expect(PUSH_NOTES).toEqual(PINNED);
    expect(PUSH_NOTE_FALLBACK).toBe('The bar could not keep that subscription.');
  });

  it.each(Object.entries(PINNED))('says the %s line, and leaves the toggle off', async (reason, line) => {
    refuse({ ok: false, reason });
    await turnOn();

    expect(noteText()).toEqual([line]);
    expect(pingsSwitch().getAttribute('aria-checked')).toBe('false');
    expect(saveNotificationPrefs).not.toHaveBeenCalled();
  });

  it('says the install line before it asks anything, on a phone that needs the home screen', async () => {
    needsHomeScreen.mockReturnValue(true);
    await turnOn();

    expect(noteText()).toEqual([PINNED.install]);
    expect(enablePushSubscription).not.toHaveBeenCalled();
  });

  it.each([
    ['no reason at all', { ok: false }],
    ['a reason from a server newer than this page', { ok: false, reason: 'rate_card_changed' }],
    ['a reason that is a word of the language itself', { ok: false, reason: 'constructor' }],
    ['a reason that is not a word at all', { ok: false, reason: 42 }],
  ])('falls back to the plain line for %s', async (_name, answer) => {
    refuse(answer);
    await turnOn();

    expect(noteText()).toEqual([PUSH_NOTE_FALLBACK]);
  });

  it('says the plain line, and stays usable, when the browser refuses outright instead of answering', async () => {
    // pushManager.subscribe() rejects where the push service is off (Brave
    // without Google's, a private window): a throw has no reason, and it was
    // an unhandled rejection with the switch snapping back in silence.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      enablePushSubscription.mockRejectedValue(new DOMException('Registration failed - push service error', 'AbortError'));
      await turnOn();
      // Let a rejection nobody caught reach the process before it is counted.
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(noteText()).toEqual([PUSH_NOTE_FALLBACK]);
      expect(pingsSwitch().getAttribute('aria-checked')).toBe('false');
      expect(saveNotificationPrefs).not.toHaveBeenCalled();
      expect(quiet).toHaveBeenCalledWith('Turning pings on failed:', expect.any(DOMException));
      expect(unhandled).not.toHaveBeenCalled();

      // It is not left busy: the next press asks again.
      enablePushSubscription.mockResolvedValue({ ok: true, endpoint: 'https://fcm.googleapis.com/fcm/send/device-one' });
      await press(pingsSwitch());
      expect(pingsSwitch().getAttribute('aria-checked')).toBe('true');
      expect(noteText()).toEqual([]);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('turns on, with no note, when the subscription is kept', async () => {
    refuse({ ok: true, endpoint: 'https://fcm.googleapis.com/fcm/send/device-one' });
    await turnOn();

    expect(noteText()).toEqual([]);
    expect(saveNotificationPrefs).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
    expect(pingsSwitch().getAttribute('aria-checked')).toBe('true');
  });

  it('says the unavailable line when the settings, not the subscription, could not be saved', async () => {
    refuse({ ok: true });
    saveNotificationPrefs.mockResolvedValue({ ok: false, reason: 'unavailable' });
    await turnOn();
    expect(noteText()).toEqual([PINNED.unavailable]);

    // Any other failure to save keeps its own line.
    act(() => root.unmount());
    host.remove();
    saveNotificationPrefs.mockResolvedValue({ ok: false, reason: 'slow' });
    await turnOn();
    expect(noteText()).toEqual(['The bar could not save that.']);

    // A call that did not work (no network, a server error) is not the bar
    // being closed, and says the plain one.
    act(() => root.unmount());
    host.remove();
    saveNotificationPrefs.mockResolvedValue({ ok: false, reason: 'failed' });
    await turnOn();
    expect(noteText()).toEqual(['The bar could not save that.']);
  });

  it('keeps every line plain: short, two sentences at most, no shouting, none the same as another', () => {
    const lines = Object.values(PUSH_NOTES);
    expect(new Set(lines).size).toBe(lines.length);
    for (const line of [...lines, PUSH_NOTE_FALLBACK]) {
      expect(line.length, line).toBeLessThanOrEqual(90);
      expect((line.match(/[.?!](\s|$)/g) ?? []).length, line).toBeLessThanOrEqual(2);
      expect(line, line).not.toMatch(/!/);
      expect(line, line).not.toMatch(/\b[A-Z]{3,}\b/);
      expect(line.endsWith('.'), line).toBe(true);
    }
    // The limit says when to come back.
    expect(PUSH_NOTES.slow).toMatch(/\bhour\b/);
    expect(PUSH_NOTES.unsupported).toMatch(/push service/);
  });
});
