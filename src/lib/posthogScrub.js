// What leaves the browser in a PostHog event, as far as addresses go.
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
// Wired in as posthog's before_send (src/utils/analytics.js), and loaded with
// the SDK (src/lib/posthogClient.js), so none of it is on the first paint.
// Pure, and no SDK import. It never throws: a throw in before_send loses the
// event and reaches the app's own call.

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

function scrubEntry(key, value, origin, depth) {
  if (QUERY_PROPS.has(key.replace(PREFIX, ''))) return undefined;
  if (URL_KEY.test(key)) return scrubUrl(value, origin);
  if (REFERRER_KEY.test(key)) return scrubReferrer(value, origin);
  if (PATH_KEY.test(key)) return scrubPath(value);
  if (!isPlainObject(value) || depth >= MAX_DEPTH) return value;
  if (key === '$initial_person_info') return scrubPersonInfo(value, origin, depth);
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
