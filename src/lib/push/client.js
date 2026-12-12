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

export const loadNotificationPrefs = async () => {
  const { data, error } = await supabase.rpc('my_notification_prefs');
  if (error || !data || data.ok === false) return { ok: false, reason: 'unavailable' };
  return data;
};

export const saveNotificationPrefs = async (prefs) => {
  const { data, error } = await supabase.rpc('set_notification_prefs', {
    p_enabled: Boolean(prefs.enabled),
    p_friends: prefs.friendsOnline !== false,
    p_challenges: prefs.challenges !== false,
    p_turn: prefs.yourTurn !== false,
    p_quiet: prefs.quietEnabled !== false,
    p_start: Number.isInteger(prefs.quietStart) ? prefs.quietStart : 2,
    p_end: Number.isInteger(prefs.quietEnd) ? prefs.quietEnd : 8,
    p_tz: tzOffsetMinutes(),
  });
  if (error) return { ok: false, reason: 'unavailable' };
  return data && typeof data === 'object' ? data : { ok: false, reason: 'unavailable' };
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
  const { data, error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
  });
  if (error) return { ok: false, reason: 'unavailable' };
  return data && data.ok ? { ok: true, endpoint: json.endpoint } : (data || { ok: false });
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
