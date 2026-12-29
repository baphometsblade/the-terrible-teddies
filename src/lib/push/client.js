// Opt-in Web Push. Permission is requested only when the player turns pings
// on. Nothing here runs at load. The public VAPID key is not a secret; the
// private key stays in the send-push function.

import { supabase } from '../supabase.js';
import { isInstalled } from '../pwa.js';
import { iosNeedsHomeScreen } from './policy.js';

export const vapidPublicKey = () => String(import.meta.env.VITE_VAPID_PUBLIC_KEY || '').trim();

export const pushConfigured = () => vapidPublicKey().length > 20;

const urlBase64ToUint8Array = (value) => {
  const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
};

export const browserCanPush = () => {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (!navigator.serviceWorker || !('PushManager' in window)) return false;
  return true;
};

export const needsHomeScreen = () => {
  if (typeof navigator === 'undefined') return false;
  return iosNeedsHomeScreen(navigator.userAgent, isInstalled());
};

const tzOffsetMinutes = () => -new Date().getTimezoneOffset();

// A function the database has not got (its migration has not landed) is the
// bar not being open yet, and nothing the player does changes that. Any other
// failed call (no network, a server error, a refused session) is worth another
// try, and the line for it must not say pings are not open: the page used to
// call both 'unavailable'.
const MISSING_FUNCTION = new Set(['PGRST202', 'PGRST205', '42883', '42P01']);
const functionIsMissing = (error, status) =>
  status === 404 || MISSING_FUNCTION.has(String(error?.code || ''));
const failedCall = (error, status) => ({
  ok: false,
  reason: functionIsMissing(error, status) ? 'unavailable' : 'failed',
});

export const loadNotificationPrefs = async () => {
  const { data, error, status } = await supabase.rpc('my_notification_prefs');
  if (error) return failedCall(error, status);
  if (!data || data.ok === false) return { ok: false, reason: 'unavailable' };
  return data;
};

export const saveNotificationPrefs = async (prefs) => {
  const { data, error, status } = await supabase.rpc('set_notification_prefs', {
    p_enabled: Boolean(prefs.enabled),
    p_friends: prefs.friendsOnline !== false,
    p_challenges: prefs.challenges !== false,
    p_turn: prefs.yourTurn !== false,
    p_quiet: prefs.quietEnabled !== false,
    p_start: Number.isInteger(prefs.quietStart) ? prefs.quietStart : 2,
    p_end: Number.isInteger(prefs.quietEnd) ? prefs.quietEnd : 8,
    p_tz: tzOffsetMinutes(),
  });
  if (error) return failedCall(error, status);
  return data && typeof data === 'object' ? data : { ok: false, reason: 'unavailable' };
};

// One marker per browser of what the account was last told about this
// browser's push subscription: { uid, endpoint, at }, the account that was
// signed in, the endpoint saved for it, and when. rearmPushSubscription reads
// it to skip a save the account does not need; turning pings on writes it and
// the sign-out release and turning them off remove it. It is a saving, not a
// fact: storage can be blocked, full or cleared under it, so every touch of it
// is allowed to fail, and no marker only ever means "save once more".
export const PUSH_MARKER_KEY = 'terrible-teddies-push-registered';

// How long a marker stands in for a save: twice a day keeps a browser far
// inside the ten saves an hour the account allows, and heals a row the account
// lost (a push service said the subscription was gone, so the row was pruned).
export const REARM_EVERY_MS = 12 * 60 * 60 * 1000;

const readMarker = () => {
  try {
    const raw = localStorage.getItem(PUSH_MARKER_KEY);
    if (!raw) return null;
    const marker = JSON.parse(raw);
    const whole = typeof marker?.uid === 'string' && typeof marker.endpoint === 'string'
      && Number.isFinite(marker.at);
    return whole ? marker : null;
  } catch {
    return null;
  }
};

const writeMarker = (uid, endpoint) => {
  try {
    localStorage.setItem(PUSH_MARKER_KEY, JSON.stringify({ uid, endpoint, at: Date.now() }));
  } catch { /* blocked or full: no marker, so the next call saves once more */ }
};

const clearMarker = () => {
  try {
    localStorage.removeItem(PUSH_MARKER_KEY);
  } catch { /* nothing could have been kept, so nothing stays */ }
};

// Whether the account already holds this endpoint, as far as the marker can
// say. A marker dated after now (the clock was set back) proves nothing.
const markerCovers = (marker, userId, endpoint) => {
  if (!marker || marker.uid !== userId || marker.endpoint !== endpoint) return false;
  const age = Date.now() - marker.at;
  return age >= 0 && age <= REARM_EVERY_MS;
};

// What enablePushSubscription leaves for the re-arm. The switch is not handed
// the account, so it is read from the client's own session, which the save that
// just answered used a moment ago. Not waited on and never failing: the marker
// must not hold the switch or change what it answers.
const markForSignedInAccount = async (endpoint) => {
  try {
    const { data } = await supabase.auth.getSession();
    const uid = data?.session?.user?.id;
    if (uid && endpoint) writeMarker(uid, endpoint);
  } catch { /* no marker: the next sign-in saves once more */ }
};

export async function enablePushSubscription() {
  if (needsHomeScreen()) return { ok: false, reason: 'install' };
  if (!pushConfigured() || !browserCanPush()) return { ok: false, reason: 'unsupported' };
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return { ok: false, reason: 'denied' };
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription = existing || await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey()),
  });
  const json = subscription.toJSON();
  const { data, error, status } = await supabase.rpc('save_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
  });
  if (error) return failedCall(error, status);
  if (data && data.ok) markForSignedInAccount(json.endpoint);
  return data && data.ok ? { ok: true, endpoint: json.endpoint } : (data || { ok: false });
}

// How long the re-arm may take before it gives up. Longer than the sign-out's
// 3 s: nobody is standing at a button for this, and a first subscribe() can
// take a push service a few seconds on a poor connection.
export const REARM_TIMEOUT_MS = 10000;

const TIMED_OUT = Object.freeze({ ok: false, rearmed: false, reason: 'timeout' });
const LET_GO = Object.freeze({ ok: true, rearmed: false, reason: 'let-go' });

// How many times push has been let go of since this page loaded (the sign-out
// release, or Pings turned off). A call notes the count it began at.
let letGoCount = 0;

/**
 * Where the let-go count stands now. Something that will want to put the
 * subscription back later (the push runtime, started with a sign-in) takes the
 * mark when it begins and hands it to rearmPushSubscription as `since`: push
 * having been let go of in between (the sign-out release, Pings turned off)
 * ends what that session may put back, however late its own answers arrive.
 * The count a re-arm notes when it *starts* cannot say so, since a late answer
 * starts it after the release.
 */
export const letGoMark = () => letGoCount;

// A call is overtaken once its deadline has passed (its caller has been
// answered already) or push has been let go of since it began. It then has
// nothing more to start: the session or the switch it was for is over, and
// the account signed in by the time a slow answer arrives may be another.
const overtaken = (call) => call.over || call.began !== letGoCount;

// Why a call has nothing to do, or '' when it has. Every answer here is read
// from the page, so none of them can wait.
const reasonToLeaveAlone = (userId) => {
  if (typeof userId !== 'string' || userId === '') return 'no-user';
  if (needsHomeScreen()) return 'install';
  if (!pushConfigured() || !browserCanPush()) return 'unsupported';
  // 'granted' only: 'default' would make subscribe() ask, and asking belongs to
  // the switch in Settings, on a tap.
  if (Notification.permission !== 'granted') return 'permission';
  return '';
};

// What the re-arm does once it may. A browser refusing any of these calls
// throws out of here, and rearmPushSubscription answers for it.
//
// Each step that would start something (a subscription, a save, a marker)
// first asks whether the call has been overtaken. The sign-out release is the
// other way about on purpose: its clean-up is wanted whenever it lands, while
// a re-arm belongs to the session that asked, and one that went on to save
// after the release would hand the browser back to the account that had just
// let it go. What the browser itself was already doing finishes on its own,
// and the next call finds it.
async function putSubscriptionBack(userId, call) {
  const workers = navigator.serviceWorker;
  // The lookup answers undefined when no worker is registered (a dev build, a
  // refused registration). `ready` would never answer at all.
  const registration = typeof workers.getRegistration === 'function'
    ? await workers.getRegistration()
    : undefined;
  if (!registration) return { ok: true, rearmed: false, reason: 'no-worker' };
  const held = await registration.pushManager.getSubscription();
  if (overtaken(call)) return LET_GO;
  // The permission is granted, so subscribing cannot ask.
  const subscription = held || await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey()),
  });
  if (overtaken(call)) return LET_GO;
  const json = subscription.toJSON();
  if (markerCovers(readMarker(), userId, json.endpoint)) {
    return { ok: true, rearmed: false, reason: 'fresh' };
  }
  const { data, error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
  });
  if (overtaken(call)) return LET_GO;
  if (error) return { ok: false, rearmed: false, reason: 'unavailable' };
  if (data?.ok !== true) {
    // The account's own words ('slow', 'missing', 'unsupported') when it gave
    // one; a server this page has not met may give another.
    return { ok: false, rearmed: false, reason: typeof data?.reason === 'string' ? data.reason : 'unavailable' };
  }
  writeMarker(userId, json.endpoint);
  return { ok: true, rearmed: true };
}

/**
 * Puts this browser's push subscription back on the account that has just
 * signed in, for an account that already has pings switched on. Letting go at
 * sign-out (releasePushForSignOut) leaves the account's own switch on, so
 * without this a player who signs out and back in finds pings on in Settings
 * while this browser holds no subscription and the account holds no row, and
 * pings silently never arrive.
 *
 * It never asks: nothing here calls Notification.requestPermission, and with
 * any permission but 'granted' there is nothing to do. It also does nothing
 * where there is no push (no key, no browser support, an iPhone tab that is
 * not on the Home Screen) or no registered worker. Otherwise it takes the
 * subscription the browser holds, or subscribes (the permission is already
 * given, so that is silent), and saves it, unless the marker says the account
 * was told this very endpoint for this account within REARM_EVERY_MS, in which
 * case there is no call at all. A save that does not land leaves no marker.
 *
 * Never throws, and bounded: past `timeoutMs` it says so and does nothing more.
 * It also stops at its next step when push is let go of while it works (the
 * sign-out release, Pings turned off), since saving after that would undo it.
 *
 *   ok       nothing went wrong (a call with nothing to do is ok)
 *   rearmed  the account was sent the subscription in this call
 *   reason   why not, for a test or a log: 'no-user', 'install', 'unsupported',
 *            'permission', 'no-worker', 'fresh', 'let-go'; or, when ok is
 *            false, 'timeout', 'failed', 'unavailable' or what the account
 *            answered
 *
 * `userId` is the account that is signed in, from the session the caller
 * already holds. It names whose marker this is and is never read from here.
 * `since`, when given, is letGoMark() as it stood when that session began: a
 * re-arm asked for after push was let go of in between is refused ('let-go'),
 * which is how a prefs answer that lands after the sign-out release cannot
 * hand the browser back to the account that has just let it go.
 *
 * @param {{ userId: string, timeoutMs?: number, since?: number }} options
 * @returns {Promise<{ ok: boolean, rearmed: boolean, reason?: string }>}
 */
export async function rearmPushSubscription(options) {
  try {
    const { userId, timeoutMs = REARM_TIMEOUT_MS, since } = options || {};
    const leaveAlone = reasonToLeaveAlone(userId);
    if (leaveAlone) return { ok: true, rearmed: false, reason: leaveAlone };
    // `since` is the mark (letGoMark) from when the caller's session began.
    // Without one, the call is what it was: it began just now.
    const call = { over: false, began: Number.isInteger(since) ? since : letGoCount };
    // Let go of before this call was made: the session it is for is over, and
    // there is nothing to look up first.
    if (overtaken(call)) return LET_GO;
    let timer;
    const gaveUp = new Promise((resolve) => {
      timer = setTimeout(() => {
        call.over = true;
        resolve(TIMED_OUT);
      }, timeoutMs);
    });
    try {
      return await Promise.race([putSubscriptionBack(userId, call), gaveUp]);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { ok: false, rearmed: false, reason: 'failed' };
  }
}

// The registration this page's worker lives under, or undefined when none is
// registered (a dev build, a refused registration). `ready` answers with it
// too, but it never settles while nothing is registered, so whatever waited on
// it hung: the lookup that can say "none" comes first. Every browser that can
// push has the lookup; one that somehow did not is waited on through `ready`.
const workerRegistration = (workers) => (
  typeof workers.getRegistration === 'function' ? workers.getRegistration() : workers.ready
);

// Each half answers true or false and never throws, so neither can take the
// other down with it.
const letSubscriptionGo = async (subscription) => {
  try {
    // A browser says false when the subscription was already gone.
    return (await subscription.unsubscribe()) !== false;
  } catch {
    return false;
  }
};

const dropAccountRow = async (endpoint) => {
  try {
    const { error } = await supabase.rpc('delete_push_subscription', { p_endpoint: endpoint });
    return !error;
  } catch {
    return false;
  }
};

/**
 * Lets this device's push go: the account's row for the browser's
 * subscription, and the subscription itself. The two are copies of one thing
 * and each goes on its own, so a push service that never answers cannot keep
 * the row, and a server that never answers cannot keep the subscription. The
 * row call is the player's own, so it needs the live session.
 *
 *   ok        the account holds no row for this device any more (or never did)
 *   released  the browser's subscription was there and has been unsubscribed
 *
 * Never throws: a browser that will not say what it holds is `ok: false`.
 *
 * `progress`, when given, is written to as it goes: `progress.released` turns
 * true the moment the unsubscribe has gone through, so a caller that gives up
 * waiting (releasePushForSignOut's deadline) still knows what the browser did
 * by then. The row and the subscription finish on their own clocks, and the
 * answer that comes last must not hide the one that came first.
 * @returns {Promise<{ ok: boolean, released: boolean }>}
 */
async function letGoOfPush(progress) {
  // Whatever the browser and the account go on to say, nothing is registered
  // for this device after a release, so the marker goes first and
  // unconditionally: a push service can hand the same endpoint back to the
  // next subscribe(), and a marker that outlived the release would make the
  // next re-arm take the account's deleted row for a fresh one. A re-arm that
  // is still working is overtaken by the same count, so it cannot write the
  // marker back, or the row.
  letGoCount += 1;
  clearMarker();
  try {
    if (!browserCanPush()) return { ok: true, released: false };
    const registration = await workerRegistration(navigator.serviceWorker);
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return { ok: true, released: false };
    const { endpoint } = subscription;
    const [released, rowGone] = await Promise.all([
      letSubscriptionGo(subscription).then((gone) => {
        if (progress) progress.released = gone;
        return gone;
      }),
      endpoint ? dropAccountRow(endpoint) : true,
    ]);
    return { ok: rowGone, released };
  } catch {
    return { ok: false, released: false };
  }
}

export async function disablePushSubscription() {
  const { ok } = await letGoOfPush();
  return ok ? { ok: true } : { ok: false, reason: 'unavailable' };
}

/**
 * Signing out hands the browser to whoever signs in next, so this account's
 * pings must not stay attached to it: the row on the account and the
 * subscription in the browser both go, and the row goes while the session is
 * still live (call this before supabase.auth.signOut()).
 *
 * Bounded and never throws, because a release that hangs or fails must never
 * be the reason a player stays signed in on a shared device: a push service
 * can leave an unsubscribe waiting for good, and there is nothing to wait for
 * when no worker is registered. Past `timeoutMs` it gives up and says so.
 *
 * `released` is for a sign-out that then fails: the player stays signed in and
 * the subscription is theirs to be given back (enablePushSubscription, which
 * does not ask again once the permission is granted). It is true only on proof
 * that a subscription was there and the browser unsubscribed it, and on a
 * timeout it says what had been proved by then: a slow row delete must not
 * hide an unsubscribe that went through, or a failed sign-out would leave a
 * signed-in player with neither a subscription nor a way back to one. A
 * timeout before the unsubscribe answered stays false, since nothing is known
 * to be gone.
 *
 * @returns {Promise<{ ok: boolean, released: boolean, timedOut?: true }>}
 */
export async function releasePushForSignOut({ timeoutMs = 3000 } = {}) {
  let timer;
  const progress = { released: false };
  const gaveUp = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, released: progress.released, timedOut: true }),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([letGoOfPush(progress), gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}
