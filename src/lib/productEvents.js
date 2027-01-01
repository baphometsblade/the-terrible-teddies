import { supabase } from '@/utils/supabaseClient';
import { hasAnalyticsConsent, readConsent } from './consent.js';
import { useGameStore } from '@/stores/gameStore';
import analytics from '@/utils/analytics';
import { noteFailure, noteSuccess } from './supabaseHealth.js';
import { isRetryableError, withRetry } from './retry.js';
import { startWebVitals } from './webVitals.js';
import { nightlyMilestone } from './dailyFight.js';
import { ARRIVALS } from './arrival.js';
import { PATREON_SURFACES } from './patreon.js';
import {
  DOOR_PASS_KEY, EMAIL_CONFIRM_KEY, LANDING_ENTER_KEY, noteVisitDay, takeDayTwoPending, takeMark,
} from './funnelMarks.js';

// Product analytics. No name, no email, no account id — the allowlist below
// is the entire payload. Nothing is sent unless VITE_PRODUCT_ANALYTICS is on
// and the cookie choice is "granted". Unset, or "0" / "off" / "false", this
// module never calls the analytics pipe.

export const FUNNEL = Object.freeze(['shop_view', 'pack_open', 'match_start', 'match_end']);

// gem_interest: the closed gem shop's "which would you buy" pick (a bundle
// id or 'none'), the demand reading for before the till opens.
// The 2026-12-08 upgrades, each counted so it can be judged:
//   practice_start {first}        a guest sits down for a hand before an account
//   signup {after_practice}       an account made (the address may still need confirming)
//   result_shown {nudged, practice} a result panel that offers Play Again
//   play_again {nudged, practice} Play Again, and whether a one-more line was up
//   streak_payout {value}         the nightly streak paid this many card packs
// And whether sharing brings anyone in:
//   share {surface, outcome}      a share control was used, and what became of it
//   via (on practice_start and signup) the shared link this visit arrived
//                                 through (lib/arrival.js); absent for the front door
// And whether anyone follows the developer's Patreon link:
//   patreon_open {surface}        the link was followed, from the closed gem
//                                 shop ('shop') or Settings ('settings');
//                                 whether anyone backs it is Patreon's to know
// The new-player funnel, each counted so a drop can be found:
//   landing_enter                 the front page's way in was pressed
//   door_pass                     the age door let the device in
//   signup_start                  Sign Up was pressed (the address may still need confirming)
//   email_confirm                 this load arrived from a confirmation link
//   day2_return                   this device came back the calendar day after its first visit
// match_start / match_end / pack_open carry `first` when it is the save's first.
const EVENT_NAMES = new Set([
  ...FUNNEL, 'funnel', 'web_vital', 'gem_interest',
  'practice_start', 'signup', 'result_shown', 'play_again', 'streak_payout',
  'share', 'patreon_open',
  'landing_enter', 'door_pass', 'signup_start', 'email_confirm', 'day2_return',
]);
const FLAGS = ['first', 'after_practice', 'nudged', 'practice'];
// Where a share was made. 'nightly' and 'ladder' are named before their
// controls ship, so those can count from their first day.
export const SHARE_SURFACES = Object.freeze(['pull', 'replay', 'nightly', 'ladder', 'recap']);
// Every place `surface` can name: the share surfaces and the two screens that
// carry the Patreon link (lib/patreon.js). A fixed list either way.
const SURFACES = Object.freeze([...SHARE_SURFACES, ...PATREON_SURFACES]);
// What became of it: shareCard()'s answers ('shared', 'shared-text',
// 'dismissed', 'download'), a copied link, the replay feed's 'friends', a
// link left on screen to copy by hand ('shown'), or the server refusing.
export const SHARE_OUTCOMES = Object.freeze([
  'shared', 'shared-text', 'copied', 'download', 'dismissed', 'friends', 'shown', 'failed',
]);
const TIERS = new Set(['regular', 'premium', 'legendary']);
const DIFFICULTIES = new Set(['easy', 'normal', 'hard']);
const METRICS = new Set(['LCP', 'INP', 'CLS', 'FCP', 'TTFB']);

// Read by name: import.meta.env passed whole puts every VITE_ variable of the
// build in the bundle (src/utils/envGuard.test.js).
const buildEnv = () => ({ VITE_PRODUCT_ANALYTICS: import.meta.env.VITE_PRODUCT_ANALYTICS });

export function productAnalyticsEnabled(env = buildEnv(), storage) {
  const raw = String(env?.VITE_PRODUCT_ANALYTICS ?? '').trim().toLowerCase();
  if (!raw || raw === '0' || raw === 'false' || raw === 'off') return false;
  return hasAnalyticsConsent(storage);
}

export function sanitizeProps(props) {
  const out = {};
  if (!props || typeof props !== 'object') return out;
  if (typeof props.tier === 'string' && TIERS.has(props.tier)) out.tier = props.tier;
  if (typeof props.won === 'boolean') out.won = props.won;
  if (typeof props.difficulty === 'string' && DIFFICULTIES.has(props.difficulty)) out.difficulty = props.difficulty;
  if (typeof props.tab === 'string' && /^[a-z]{1,16}$/.test(props.tab)) out.tab = props.tab;
  if (typeof props.step === 'string' && FUNNEL.includes(props.step)) out.step = props.step;
  if (Number.isInteger(props.step_index) && props.step_index >= 1 && props.step_index <= FUNNEL.length) {
    out.step_index = props.step_index;
  }
  if (typeof props.metric === 'string' && METRICS.has(props.metric)) out.metric = props.metric;
  if (typeof props.value === 'number' && Number.isFinite(props.value) && props.value >= 0 && props.value < 1e7) {
    out.value = props.value;
  }
  if (typeof props.over_budget === 'boolean') out.over_budget = props.over_budget;
  for (const flag of FLAGS) if (typeof props[flag] === 'boolean') out[flag] = props[flag];
  if (typeof props.bundle === 'string' && /^(gems_[a-z]{1,12}|none)$/.test(props.bundle)) out.bundle = props.bundle;
  if (SURFACES.includes(props.surface)) out.surface = props.surface;
  if (SHARE_OUTCOMES.includes(props.outcome)) out.outcome = props.outcome;
  if (ARRIVALS.includes(props.via)) out.via = props.via;
  return out;
}

// Counting must never cost a player anything: this runs inside the Shop's
// effect, the store's subscriber (so inside the action that wrote, a battle's
// result among them) and the screen observer, and a throw in any of those
// takes the game down with it. A failed count is dropped.
/**
 * Sends one product event. Returns whether it went to the analytics pipe,
 * which holds it until the SDK has loaded: `onSent`, if given, runs once
 * PostHog has this event (analytics.trackEvent), and never if it is refused
 * or dropped. A funnel step sent beside it does not carry it.
 */
const PENDING_KEY = 'terrible-teddies-funnel-pending';
const PENDING_MAX = 20;

const pendingStore = () => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

const readPending = () => {
  try {
    const raw = JSON.parse(pendingStore()?.getItem(PENDING_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
};

const writePending = (rows) => {
  try {
    // Keep the earliest events. The first fight is the one the funnel needs,
    // and a long sitting before the cookie choice must not push it out.
    pendingStore()?.setItem(PENDING_KEY, JSON.stringify(rows.slice(0, PENDING_MAX)));
  } catch {
    /* blocked storage drops the hold */
  }
};

export function dropPendingProduct() {
  try {
    pendingStore()?.removeItem(PENDING_KEY);
  } catch {
    /* as above */
  }
}

const HOLD_UNTIL_CONSENT = new Set([
  'landing_enter', 'door_pass', 'signup_start', 'signup', 'email_confirm',
  'practice_start', 'match_start', 'match_end', 'pack_open', 'day2_return',
  'result_shown', 'play_again',
]);

function holdUntilConsent(name, props) {
  if (readConsent() !== 'unknown' || !HOLD_UNTIL_CONSENT.has(name)) return;
  const rows = readPending();
  rows.push({ name, props: sanitizeProps(props) });
  writePending(rows);
}

export function trackProduct(name, props, onSent) {
  try {
    if (!EVENT_NAMES.has(name)) return false;
    if (!productAnalyticsEnabled()) {
      holdUntilConsent(name, props);
      return false;
    }
    if (onSent) analytics.trackEvent(name, sanitizeProps(props), onSent);
    else analytics.trackEvent(name, sanitizeProps(props));
    const index = FUNNEL.indexOf(name);
    if (index >= 0) {
      analytics.trackEvent('funnel', sanitizeProps({ step: name, step_index: index + 1 }));
    }
    return true;
  } catch {
    // Dropped, never rethrown.
    return false;
  }
}

function flushPendingProduct() {
  const rows = readPending();
  dropPendingProduct();
  for (const row of rows) {
    if (row?.name) trackProduct(row.name, row.props);
  }
}

export function eventsFromStoreChange(prev, next) {
  const events = [];
  if (!prev || !next) return events;
  const battles = Number(next.totalBattles) - Number(prev.totalBattles);
  if (battles === 1) {
    events.push({
      name: 'match_end',
      props: {
        won: Number(next.totalWins) > Number(prev.totalWins),
        difficulty: next.difficulty,
      },
    });
  }
  const tiers = [
    ['cardPacks', 'regular'],
    ['premiumPacks', 'premium'],
    ['legendaryPacks', 'legendary'],
  ];
  const dropped = tiers.filter(([key]) => Number(prev[key]) - Number(next[key]) === 1);
  const held = tiers.filter(([key]) => Number(next[key]) === Number(prev[key]));
  if (battles === 0 && dropped.length === 1 && held.length === 2) {
    const props = { tier: dropped[0][1] };
    if (Number(prev.packOpens) === 0) props.first = true;
    events.push({ name: 'pack_open', props });
  }
  if (battles === 1) {
    const end = events.find((event) => event.name === 'match_end');
    if (end && Number(next.totalBattles) === 1) end.props.first = true;
  }
  // The nightly streak's payout lands in one write with the streak's step
  // (recordDailyResult): the streak up by one, no battle booked in the same
  // write, and exactly the packs that night pays. A save taken from the
  // account moves many fields at once and does not read as one.
  const paidPacks = Number(next.cardPacks) - Number(prev.cardPacks);
  const streak = Number(next.dailyStreak);
  if (battles === 0 && streak === Number(prev.dailyStreak) + 1 && paidPacks > 0
    && nightlyMilestone(streak)?.packs === paidPacks) {
    events.push({ name: 'streak_payout', props: { value: paidPacks } });
  }
  return events;
}

export function eventsFromScreen(prev, next, difficulty, battles) {
  if (next === 'battle' && prev !== 'battle') {
    const props = { difficulty };
    if (Number(battles) === 0) props.first = true;
    return [{ name: 'match_start', props }];
  }
  return [];
}

/**
 * Sends the funnel marks left before consent, then the day-2 return.
 * Called once analytics may run. A refused or missing choice sends nothing.
 */
export function flushFunnelMarks() {
  try {
    if (!productAnalyticsEnabled()) return false;
    if (takeMark(LANDING_ENTER_KEY)) trackProduct('landing_enter');
    if (takeMark(DOOR_PASS_KEY)) trackProduct('door_pass');
    if (takeMark(EMAIL_CONFIRM_KEY)) trackProduct('email_confirm');
    flushPendingProduct();
    const returned = noteVisitDay().day2;
    const heldReturn = takeDayTwoPending();
    if (returned || heldReturn) trackProduct('day2_return');
    return true;
  } catch {
    return false;
  }
}

/** A played match, counted for the staff desk. Not an analytics event: it carries no payload but a boolean, and only for a signed-in player. */
export async function logPlayedMatch(won) {
  try {
    const { data: { session } = {} } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const result = await withRetry(
      () => supabase.rpc('log_played_match', { p_won: won === true }),
      { onFailure: noteFailure },
    );
    if (result?.error) {
      if (isRetryableError(result.error)) noteFailure();
      return;
    }
    noteSuccess();
  } catch {
    noteFailure();
  }
}

let installed = false;

/** Watch the store and the battle screen without editing either one. */
export function installProductObservers() {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  flushFunnelMarks();

  if (typeof analytics.trackShopView === 'function' && !analytics.trackShopView.__product) {
    const orig = analytics.trackShopView.bind(analytics);
    const wrapped = (tab) => {
      orig(tab);
      trackProduct('shop_view', { tab });
    };
    wrapped.__product = true;
    analytics.trackShopView = wrapped;
  }

  let prev = useGameStore.getState();
  useGameStore.subscribe((state) => {
    const events = eventsFromStoreChange(prev, state);
    prev = state;
    for (const event of events) {
      trackProduct(event.name, event.props);
      if (event.name === 'match_end') void logPlayedMatch(event.props.won);
    }
  });

  let screen = document.documentElement.dataset.screen || '';
  const watch = () => {
    const next = document.documentElement.dataset.screen || '';
    const state = useGameStore.getState();
    const events = eventsFromScreen(screen, next, state.difficulty, state.totalBattles);
    screen = next;
    for (const event of events) trackProduct(event.name, event.props);
  };
  const observer = new MutationObserver(watch);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-screen'] });
}

export function armWebVitals() {
  startWebVitals(trackProduct);
}
