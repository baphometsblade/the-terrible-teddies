import { readConsent } from '@/lib/consent';
import { identitySteps } from '@/lib/analyticsIdentity';

const isProduction = import.meta.env?.PROD;
const isBrowser = typeof window !== 'undefined';

// posthog-js is NOT imported statically, deliberately.
//
// It is 225 kB — 36.6% of the production entry chunk, more than the entire
// src/ tree, and single-handedly what pushed the bundle past vite's 600 kB
// warning. A static import put every byte of it on the boot path for every
// visitor, parsed and executed before React could render the login screen.
// And it does nothing at all unless VITE_POSTHOG_KEY is set — which CLAUDE.md
// documents as optional — so a keyless deploy shipped 225 kB of pure inertia.
//
// Loading it dynamically AFTER the key check means a keyless deploy never
// fetches it at all, and a keyed one fetches it off the critical path.
let ph = null;
let loading = null;
// A failed import must not be terminal. `loading` is the in-flight guard, so
// leaving it set after a rejection wedged the module permanently: `ph` stayed
// null, every later initializePostHog() returned at the guard, and the pending
// buffer — which exists precisely to hold the early trackError calls — filled
// to its cap and was never drained. One flaky chunk fetch silently cost the
// deploy all of its crash telemetry. Failures now clear the guard and a later
// send() re-arms the load, bounded so a permanently blocked SDK (ad blocker,
// CSP) retries a few times rather than on every event forever.
const MAX_INIT_ATTEMPTS = 3;
let initAttempts = 0;

// Calls made before the SDK finishes loading would otherwise vanish, and that
// is most of them — the import races app startup, and trackError in particular
// exists to catch crashes that happen early. Queue them and flush on load.
// Bounded, so a load that never resolves (offline, blocked by an ad blocker,
// CSP) leaks a fixed 50 entries rather than growing for the whole session.
const MAX_PENDING = 50;
const pending = [];

// The door's own start waits (startPostHogAfterBoot). A returning player who
// has allowed analytics is let in on the first render, and a load begun there
// put the SDK's download, parse and run beside the game's own chunks: about
// half a second of a cold start on a throttled phone. What is raised
// meanwhile is held in `pending` above, and goes when the SDK is here. A
// visit that ends sooner than that is not counted at all, which is the price.
//
// After the page's `load` event, this long again. `load` answers for what
// index.html asks for; the game itself (GameShell, then App, then the menu's
// art) is fetched by import() and may still be on its way then, with the main
// thread idle only because it is waiting for the network. Two seconds is
// room for that on a slow phone, and short beside a visit.
const AFTER_LOAD_MS = 2000;
// Then the next idle moment, so the parse does not land in the middle of a
// render or a tap; but no longer than this if the page never has one.
const IDLE_TIMEOUT_MS = 2000;
// And never later than this after the door let the player in, whatever became
// of the load event (one stalled image holds it back) or the idle callback. A
// little more than the two waits above together, so it decides only when the
// load event is late. Longer would cost the events of short visits, which are
// lost if the tab closes before the SDK has them.
const LONGEST_WAIT_MS = 6000;
// Ends the wait and leaves no timer or listener behind; null when no start is
// waiting.
let stopWaiting = null;

// Refusing calls this (ConsentNotice, AccountData): what was held is let go
// of, and a start still waiting is called off.
export const dropQueuedAnalytics = () => {
  stopWaiting?.();
  pending.splice(0, pending.length);
};

// The page's own origin, which the scrubber keeps a path segment of. Without
// one it keeps only the origin of every address.
const pageOrigin = () => {
  try {
    return window.location.origin;
  } catch {
    return undefined;
  }
};

// Not an SDK method: syncIdentity's call, decided when it reaches the SDK,
// against the identity the SDK holds for this device then.
const SYNC_IDENTITY = 'syncIdentity';

// Who App last said the player is (syncIdentity): the account's id, null for
// none, undefined until it has said. Kept whatever the consent or the SDK's
// state, and said to the SDK as it starts. App says it only when auth settles
// or the account changes, so a word refused, or held in a queue a refusal
// dropped, was lost: a player who signed in and then allowed analytics
// stayed anonymous for the rest of the page load.
let identity;

const syncIdentity = (client, uid) => {
  const held = {
    distinctId: client.get_distinct_id?.(),
    identified: client.get_property?.('$user_state') === 'identified',
  };
  for (const step of identitySteps(uid, held)) {
    if (step === 'reset') client.reset();
    else client.identify(uid);
  }
};

// A caller's onSent, told that the SDK has its event. Whatever it does wrong
// stays its own: it never reaches the SDK, the queue's drain or the caller.
const tellSent = (onSent) => {
  try {
    onSent();
  } catch (error) {
    console.error('An analytics onSent callback failed:', error);
  }
};

// What an earlier visit's SDK left on this device: who the player was, and
// where they first came in from. For a refusal that finds no SDK to reset,
// because its start is still waiting or never worked. The SDK will not be
// fetched now, so no one else would ever clear it. The name is the SDK's own
// (posthogStorage.test.js holds it to the real one).
const forgetRecord = () => {
  const name = `ph_${import.meta.env?.VITE_POSTHOG_KEY}_posthog`;
  localStorage.removeItem(name);
  sessionStorage.removeItem(name);
  document.cookie = `${name}=; max-age=0; path=/`;
};

// `onSent`, if given, runs once the SDK itself has the call: at once if it
// is loaded, or when the queue drains into it. Never for a call refused or
// dropped, so it is the one sign that an event has left this module.
const send = (method, args, onSent) => {
  try {
    // A refusal is final for this device. A reset still runs if the SDK was
    // already loaded, so a later "Refuse" in Settings actually opts out.
    if (readConsent() === 'denied') {
      if (method === 'reset') {
        if (ph) ph.reset();
        else forgetRecord();
      }
      return;
    }
    if (ph) {
      if (method === SYNC_IDENTITY) {
        syncIdentity(ph, ...args);
      } else if (typeof ph[method] === 'function') {
        ph[method](...args);
        if (onSent) tellSent(onSent);
      }
      return;
    }
    if (pending.length < MAX_PENDING) {
      pending.push([method, args, onSent]);
    }
    // Not loaded and nothing in flight: a previous attempt failed. Try again
    // so the queued events get a chance to ship. (A start that is still
    // waiting has made no attempt, so an event does not bring it forward.)
    if (!loading && initAttempts > 0 && initAttempts < MAX_INIT_ATTEMPTS) {
      loadPostHog();
    }
  } catch (error) {
    console.error(`Failed to send analytics ${method}:`, error);
  }
};

// Whether the player allows it now. A refusal can have come from another tab,
// which let go of its own queue and not of this one's.
const mayStart = () => {
  const choice = readConsent();
  if (choice === 'denied') pending.splice(0);
  return choice === 'granted';
};

const loadPostHog = async () => {
  try {
    stopWaiting?.();
    const key = import.meta.env?.VITE_POSTHOG_KEY;
    // Key check FIRST: this is what keeps the 225 kB off a keyless deploy.
    // Consent is next: the SDK stays unloaded until the device allows it.
    if (!key || !isBrowser) return;
    if (!mayStart()) return;
    // Started already, and allowed again (Settings) after a refusal, whose
    // reset let go of the account: say again who the player is. Nothing
    // happens if the SDK still holds them.
    if (ph) {
      if (identity !== undefined) send(SYNC_IDENTITY, [identity]);
      return;
    }
    if (loading) return;
    if (initAttempts >= MAX_INIT_ATTEMPTS) return;
    initAttempts += 1;

    // The SDK and the scrubbers below, in one lazy chunk.
    loading = import('@/lib/posthogClient');
    const mod = await loading;
    // Refused while it was on its way: it is not started, and so puts nothing
    // on the device. A later "Allow" starts it.
    if (!mayStart()) {
      loading = null;
      return;
    }
    const client = mod.default ?? mod;

    client.init(key, {
      // The canonical US ingestion host. posthog-js silently rewrites the old
      // 'https://app.posthog.com' to this value internally, so configuring the
      // old host would make every real request target a host the CSP's
      // connect-src doesn't allow — silently dropping ALL analytics and crash
      // reports in production. csp.test.js pins this to vercel.json.
      api_host: 'https://us.i.posthog.com',
      loaded: (ph) => {
        // Cleans a device an earlier version left a whole address on, whether
        // or not anything is counted this visit (see before_send).
        mod.scrubStoredAddresses(ph, pageOrigin());
        // From here the SDK saves what it keeps this long after a change (or
        // as the page goes), not in the middle of the call that made it. That
        // is what lets before_send's scrubbing come first: a code is never
        // written down, not even for a moment. 250 is the SDK's own figure.
        // Set now rather than with the rest, because as it starts the SDK
        // takes its record out and puts it back, and a second tab opening in
        // between would find no one there and call the guest a new person.
        ph.set_config({ persistence_save_debounce_ms: 250 });
        if (import.meta.env?.DEV) {
          ph.opt_out_capturing();
        }
      },
      autocapture: false,
      capture_pageview: false,
      disable_session_recording: true,
      cross_subdomain_cookie: false,
      secure_cookie: true,
      // posthog puts the page's whole address and the referrer on every
      // event and, on an identify, the first address the device arrived on:
      // invite, duel, pub, replay and slip codes, a /duel/<code> referrer,
      // and on an email-confirmation landing the account's tokens. Every
      // event is scrubbed on its way out (src/lib/posthogScrub.js), which
      // never throws, so a bad value cannot cost the event or the caller.
      //
      // The first of those addresses, and the referrer, it also keeps on the
      // device: in localStorage, in a cookie sent with every request to this
      // site, and in sessionStorage. It notes them down as it captures an
      // event, just before calling this, so they are scrubbed there too.
      before_send: (event) => {
        mod.scrubStoredAddresses(client, pageOrigin());
        return mod.scrubPostHogEvent(event, pageOrigin());
      },
      // And no hash is read at all, so the account's tokens are not even in
      // its memory of the first address.
      disable_capture_url_hashes: true,
      // No /flags or remote-config requests. The game's flags are its own
      // (src/lib/featureFlags.js), /flags sends the first address as a person
      // property without passing before_send, and remote config can switch
      // on captures (heatmaps, web vitals) that carry addresses of their own.
      advanced_disable_flags: true,
    });

    ph = client;
    // Who the player is, as App last said, before anything held goes, so
    // what was held goes as theirs. Said once: the queue's own syncIdentity
    // calls are older, and replaying them would reset and re-identify in
    // between. The rest drains in order, an explicit reset among it.
    if (identity !== undefined) send(SYNC_IDENTITY, [identity]);
    for (const [method, args, onSent] of pending.splice(0)) {
      if (method !== SYNC_IDENTITY) send(method, args, onSent);
    }
  } catch (error) {
    console.error('Failed to initialize PostHog:', error);
    // Clear the in-flight guard so the next send() can re-arm the load; the
    // attempt counter is what stops this from retrying without end.
    loading = null;
  }
};

// The start for a player who has just pressed "Allow" (ConsentNotice,
// AccountData): at once. It answers a press, long after the boot, and the
// player may go straight on to something worth counting.
//
// ConsentNotice also calls this as it mounts when an "Allow" is already on
// record, which is while the game is still loading. That is no press, and the
// door's start is waiting for the same thing, so the wait goes on. A press is
// never held up by it: a wait begins only with the "Allow" on record, and a
// refusal in between calls it off.
export const initializePostHog = async () => {
  if (stopWaiting) return;
  await loadPostHog();
};

// The door's start (DoorGate), for a device whose "Allow" is already on
// record: once the page is past its boot (the waits are explained at
// AFTER_LOAD_MS). With no key or no "Allow" there is nothing to wait for, and
// a later "Allow" starts it itself. Asking again while it waits, loads or runs
// does nothing, so StrictMode's second render is safe.
//
// What cannot wait cuts it short (hurryPostHog). A page being hidden or left
// does not: the browser drops its requests, and an SDK that has still to
// be fetched, parsed and started cannot send anything by then.
export const startPostHogAfterBoot = () => {
  if (!isBrowser || !import.meta.env?.VITE_POSTHOG_KEY) return;
  if (readConsent() !== 'granted' || ph || loading || stopWaiting) return;
  let afterLoad;
  let idle;
  const start = () => { loadPostHog(); };
  const onLoad = () => {
    afterLoad = setTimeout(() => {
      // Safari has no requestIdleCallback; there the pause is the whole wait.
      if (!window.requestIdleCallback) start();
      else idle = window.requestIdleCallback(start, { timeout: IDLE_TIMEOUT_MS });
    }, AFTER_LOAD_MS);
  };
  const longest = setTimeout(start, LONGEST_WAIT_MS);
  stopWaiting = () => {
    stopWaiting = null;
    clearTimeout(longest);
    clearTimeout(afterLoad);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    window.removeEventListener('load', onLoad);
  };
  if (document.readyState === 'complete') onLoad();
  else window.addEventListener('load', onLoad, { once: true });
};

// For an event the player is about to leave the page on: a crash they will
// reload away, a checkout that goes to Stripe, or the purchase they came back
// from and may close the tab on. Held already by the call before this, it goes
// as soon as the SDK is here. Only a start that is already waiting is brought
// forward, so nothing loads for a player the door has not let in.
const hurryPostHog = () => {
  if (stopWaiting) loadPostHog();
};

// `onSent` runs once PostHog has the event, which may be later (the SDK
// loads after the door and the player's consent) or never (no key, a chunk
// that will not load, a refusal, a full queue, a tab closed first).
export const trackEvent = (eventName, properties = {}, onSent) => {
  send('capture', [eventName, properties], onSent);
};

const logEvent = (eventName, params = {}) => {
  if (!isBrowser) return;

  if (!isProduction) {
    console.log(`[Analytics] ${eventName}`, params);
  }

  if (window.gtag) {
    window.gtag('event', eventName, params);
  }

  if (window.fbq) {
    window.fbq('trackCustom', eventName, params);
  }

  trackEvent(eventName, params);
};

export const analytics = {
  // The raw event, for callers that name their own (productEvents' funnel).
  // It must live on the default export too: productEvents calls
  // analytics.trackEvent, and without it every product event threw a
  // TypeError the moment a key was set (the Shop's view crashed its dialog).
  // analytics.test.js checks every analytics.<method>() call in src against
  // this object.
  trackEvent,

  init: (gaId) => {
    if (!isBrowser || !gaId || !isProduction) return;
  },

  // Tie subsequent events to a stable user so purchases, funnels, and retention
  // are measured per-user rather than per-device. Pass the Supabase user UUID
  // (an opaque id, not PII) as the distinct id — keep email/PII out of analytics.
  identify: (userId, traits = {}) => {
    try {
      if (isBrowser && userId) send('identify', [userId, traits]);
    } catch (error) {
      console.error('Failed to identify user:', error);
    }
  },

  // Clear the identity on logout so the next (possibly different) user's events
  // aren't merged into the previous person's profile.
  reset: () => {
    try {
      if (isBrowser) send('reset', []);
    } catch (error) {
      console.error('Failed to reset analytics identity:', error);
    }
  },

  // App's call once auth has settled (never while it loads): the signed-in
  // account's id, or null. Resets only when the SDK still holds an account
  // the session no longer does, and identifies only an account it does not
  // already hold (src/lib/analyticsIdentity.js). Kept whatever the consent,
  // and said to the SDK as it starts (loadPostHog), so a player who
  // signs in before allowing analytics is still identified once they do.
  syncIdentity: (uid) => {
    try {
      if (!isBrowser) return;
      identity = uid || null;
      send(SYNC_IDENTITY, [identity]);
    } catch (error) {
      console.error('Failed to sync analytics identity:', error);
    }
  },

  trackPageView: (pagePath) => {
    logEvent('page_view', { page_path: pagePath });
  },

  trackPurchase: ({ itemId, itemName, price, currency, quantity = 1 }) => {
    logEvent('purchase', {
      transaction_id: `txn_${Date.now()}`,
      value: price,
      currency: currency === 'gems' || currency === 'coins' ? 'USD' : currency,
      items: [{ item_id: itemId, item_name: itemName, price, quantity }],
    });
    hurryPostHog();
  },

  trackInGamePurchase: ({ itemId, itemName, cost, currency }) => {
    logEvent('spend_virtual_currency', {
      item_id: itemId,
      item_name: itemName,
      virtual_currency_name: currency,
      value: cost,
    });
  },

  // Real-money checkout started (user clicked a gem bundle, before Stripe
  // redirect). The middle of the funnel between trackShopView (view_item_list)
  // and trackPurchase (purchase) — without it, checkout abandonment at Stripe
  // is invisible.
  trackBeginCheckout: ({ bundleId, gems, price }) => {
    logEvent('begin_checkout', {
      currency: 'USD',
      value: price,
      items: [{ item_id: bundleId, item_name: `${gems} gems`, price, quantity: 1 }],
    });
    hurryPostHog();
  },

  trackBattleComplete: ({ won, difficulty, duration, damageDealt }) => {
    logEvent(won ? 'level_success' : 'level_fail', {
      difficulty,
      duration_seconds: duration,
      damage_dealt: damageDealt,
    });
  },

  trackLevelUp: (newLevel) => {
    logEvent('level_up', { level: newLevel });
  },

  trackCardUnlocked: ({ cardId, cardName, rarity }) => {
    logEvent('unlock_achievement', {
      achievement_id: `card_${cardId}`,
      card_name: cardName,
      rarity,
    });
  },

  trackShopView: (tab) => {
    logEvent('view_item_list', { item_list_name: `shop_${tab}` });
  },

  trackTutorialComplete: () => {
    logEvent('tutorial_complete');
  },

  trackError: (error, context, fatal = false) => {
    logEvent('exception', {
      description: error?.toString?.() || String(error),
      fatal,
      context,
    });
    hurryPostHog();
  },
};

export default analytics;
