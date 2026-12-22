// What leaves the browser in a PostHog event, and what PostHog keeps on the
// device, as far as addresses go.
//
// posthog-js puts the page's whole address (query and hash) and the referrer
// on every event, and on an identify the address this device first arrived
// on. Those carry a friend's invite, a duel or pub code, a replay or slip id
// (all in the query), the code in a /duel/<code> or /slip/<id> referrer, and
// on an email-confirmation landing the account's tokens in the hash until
// supabase-js has cleared them. productEvents promises that its allowlist is
// the whole payload, and arrival.js that the arrival leaves only as `via`.
//
// Of an address, this keeps:
//   on this site      the origin, the first path segment (/duel/abc is
//                     /duel) and the utm_* tags of the query; never a hash
//   anywhere else     the origin
//   unreadable        nothing: the property is dropped
//
// Wired in as posthog's before_send and `loaded` (src/utils/analytics.js), and
// loaded with the SDK (src/lib/posthogClient.js), so none of it is on the
// first paint. No SDK import. It never throws: a throw in before_send loses
// the event and reaches the app's own call.

// posthog's word for "no referrer" (event-utils.js), kept: it is no address.
const DIRECT = '$direct';
// The names posthog-js (1.404) gives an address, a referrer and a page path,
// with the prefixes it adds for a person's first visit ($initial_) and a
// session's entry ($session_entry_): $current_url, $session_entry_url,
// $initial_current_url, $referrer, $initial_referrer, $pathname,
// $prev_pageview_pathname and the rest. Matched by ending, so a name a later
// version adds in the same pattern is scrubbed too.
const URL_KEY = /(^|_)url$/i;
const REFERRER_KEY = /referrer$/i;
const PATH_KEY = /pathname$/i;
const PREFIX = /^\$(initial|session_entry)_/;
// The rest of the query, which posthog also reads into properties of their
// own: its campaign parameters other than utm_* (CAMPAIGN_PARAMS in
// event-utils.js; li_fat_id is read off a cookie as well), and the search
// terms it reads off a search engine's referrer (ph_keyword).
const QUERY_PROPS = new Set([
  'gad_source', 'mc_cid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid',
  'twclid', 'li_fat_id', 'igshid', 'ttclid', 'rdt_cid', 'epik', 'qclid', 'sccid', 'irclid', '_kx',
  'ph_keyword',
]);
// How far into nested objects (posthog's web-vitals capture nests an
// address one level down) the names are looked for.
const MAX_DEPTH = 4;

const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const firstSegment = (pathname) => {
  const segment = pathname.split('/')[1];
  return segment ? `/${segment}` : '/';
};

/**
 * An address as it may leave: this site's origin, first path segment and
 * utm_* tags; another site's origin; or undefined for anything that is not an
 * http(s) address. `origin` is the page's own (window.location.origin).
 */
export function scrubUrl(value, origin) {
  if (typeof value !== 'string') return undefined;
  let url;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.origin !== origin) return url.origin;
  const tags = new URLSearchParams();
  for (const [key, tag] of url.searchParams) if (key.startsWith('utm_')) tags.append(key, tag);
  const query = tags.toString();
  return `${url.origin}${firstSegment(url.pathname)}${query ? `?${query}` : ''}`;
}

/** A path on this site as it may leave: its first segment, or undefined. */
export function scrubPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/')) return undefined;
  return firstSegment(value.split(/[?#]/)[0]);
}

const scrubReferrer = (value, origin) => (value === DIRECT ? DIRECT : scrubUrl(value, origin));

function scrubProps(props, origin, depth) {
  const out = {};
  for (const key of Object.keys(props)) {
    try {
      const value = scrubEntry(key, props[key], origin, depth);
      if (value !== undefined) out[key] = value;
    } catch {
      // A property that cannot be read or scrubbed is not sent.
    }
  }
  return out;
}

// posthog's stored first visit: { r: referrer, u: address }.
function scrubPersonInfo({ r, u, ...rest }, origin, depth) {
  const out = scrubProps(rest, origin, depth + 1);
  const referrer = scrubReferrer(r, origin);
  if (referrer !== undefined) out.r = referrer;
  const url = scrubUrl(u, origin);
  if (url !== undefined) out.u = url;
  return out;
}

// posthog's stored start of this session: { sessionId, props }, the props as
// in the first visit above, or by name from an older version. The `r` keeps
// its place when it cannot be read, because posthog tells the two apart by it
// (session-props.js) and reads no address out of the older one.
function scrubSessionEntry(entry, origin, depth) {
  const props = 'r' in entry.props
    ? { r: null, ...scrubPersonInfo(entry.props, origin, depth) }
    : scrubProps(entry.props, origin, depth + 1);
  return { ...entry, props };
}

function scrubEntry(key, value, origin, depth) {
  if (QUERY_PROPS.has(key.replace(PREFIX, ''))) return undefined;
  if (URL_KEY.test(key)) return scrubUrl(value, origin);
  if (REFERRER_KEY.test(key)) return scrubReferrer(value, origin);
  if (PATH_KEY.test(key)) return scrubPath(value);
  if (!isPlainObject(value) || depth >= MAX_DEPTH) return value;
  if (key === '$initial_person_info') return scrubPersonInfo(value, origin, depth);
  if (key === '$client_session_props' && isPlainObject(value.props)) return scrubSessionEntry(value, origin, depth);
  return scrubProps(value, origin, depth + 1);
}

/**
 * posthog's before_send: the event, with every address in its properties,
 * $set and $set_once scrubbed (see the top of this file). Returns a new
 * object and leaves the one it was handed alone. Never throws; an event that
 * cannot even be read is not sent (null).
 */
export function scrubPostHogEvent(event, origin) {
  try {
    if (!isPlainObject(event)) return event;
    const out = { ...event };
    for (const field of ['properties', '$set', '$set_once']) {
      if (isPlainObject(out[field])) out[field] = scrubProps(out[field], origin, 0);
    }
    return out;
  } catch {
    return null;
  }
}

// The SDK's two stores, each with the public methods that write to it: what it
// keeps in localStorage and a cookie, and what it keeps in sessionStorage.
const STORES = [
  ['persistence', 'register', 'unregister'],
  ['sessionPersistence', 'register_for_session', 'unregister_for_session'],
];

/**
 * The same rule for what a started SDK keeps on the device (posthog-js 1.404).
 * None of its options covers it: masking names query parameters only, not a
 * path or a referrer, and save_referrer leaves the session's entry alone.
 *
 * It keeps, whole: the first address and referrer the device arrived by
 * ($initial_person_info, in localStorage and in a cookie that goes with every
 * request to this site), the ones this session came in by
 * ($client_session_props, localStorage), and this tab's referrer, search
 * terms and ad click ids (sessionStorage). It writes them with the first event
 * it captures, and again after a reset and with each new session, so this runs
 * with every event as well as once as the SDK starts, which is what cleans a
 * device an earlier version left them on. Only what has changed is written.
 * Never throws.
 */
export function scrubStoredAddresses(client, origin) {
  for (const [store, set, drop] of STORES) {
    const kept = client?.[store]?.props;
    if (!isPlainObject(kept)) continue;
    const clean = scrubProps(kept, origin, 0);
    for (const key of Object.keys(kept)) {
      try {
        if (kept[key] === undefined) continue;
        if (!(key in clean)) client[drop](key);
        else if (JSON.stringify(clean[key]) !== JSON.stringify(kept[key])) client[set]({ [key]: clean[key] });
      } catch {
        // One that cannot be rewritten does not keep the rest from it.
      }
    }
  }
}
