import { noteFailure, noteSuccess } from './supabaseHealth.js';
import { isRetryableError, withRetry } from './retry.js';

// Feature flags. Clients may read the table and nothing else (the migration
// grants SELECT and no write). A missing table, or a bad row, falls back to
// the caller's default so a flag can never be the thing that breaks boot.

const KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;
const CACHE_KEY = 'terrible-teddies-flags';

let cache = null;
let loaded = false;
let inflight = null;

export function parseFlagRows(rows) {
  const flags = {};
  if (!Array.isArray(rows)) return flags;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (typeof row.key !== 'string' || !KEY_RE.test(row.key)) continue;
    if (typeof row.enabled !== 'boolean') continue;
    flags[row.key] = row.enabled;
  }
  return flags;
}

const storageOf = () => {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
};

export function readCachedFlags() {
  if (cache) return cache;
  try {
    const raw = storageOf()?.getItem(CACHE_KEY);
    cache = parseFlagRows(raw ? Object.entries(JSON.parse(raw)).map(([key, enabled]) => ({ key, enabled })) : []);
  } catch {
    cache = {};
  }
  return cache;
}

export function flagEnabled(key, fallback = false) {
  const flags = readCachedFlags();
  if (!flags || !Object.prototype.hasOwnProperty.call(flags, key)) return fallback;
  return flags[key] === true;
}

// Plain http is for a Supabase stack on this machine. To anywhere else the
// answer could be changed on its way.
const SERVER_URL = /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/i;

// A REST read, not the Supabase client. Importing that client pulls
// supabase-js into the age-gate entry, and the landing only needs this
// table. The key is the public anon key Vite already inlines.
export function featureFlagRequest(supabaseUrl, anonKey, columns = 'key,enabled') {
  const url = String(supabaseUrl || '').trim().replace(/\/$/, '');
  const key = String(anonKey || '').trim();
  if (!SERVER_URL.test(url) || !key) return null;
  return {
    href: `${url}/rest/v1/feature_flags?select=${encodeURIComponent(columns)}`,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    },
  };
}

function fetchFlags(req) {
  return fetch(req.href, { headers: req.headers }).then(async (res) => {
    if (!res.ok) return { data: null, error: { message: `HTTP ${res.status}`, status: res.status } };
    return { data: await res.json(), error: null };
  }).catch((error) => ({ data: null, error }));
}

export function loadFeatureFlags(client) {
  if (loaded) return Promise.resolve(cache || {});
  if (inflight) return inflight;
  const req = featureFlagRequest(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_ANON_KEY,
  );
  // A build with no server has nobody to ask, which is not a server that has
  // stopped answering.
  if (!client && !req) return Promise.resolve(readCachedFlags());
  const read = client
    ? () => client.from('feature_flags').select('key, enabled')
    : () => fetchFlags(req);
  inflight = withRetry(
    read,
    { onFailure: noteFailure },
  ).then((result) => {
    inflight = null;
    if (!result || result.error) {
      if (result?.error && isRetryableError(result.error)) noteFailure();
      return readCachedFlags();
    }
    cache = parseFlagRows(result.data);
    loaded = true;
    noteSuccess();
    try {
      storageOf()?.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {
      // The memory copy is enough for this page.
    }
    return cache;
  }).catch(() => {
    inflight = null;
    noteFailure();
    return readCachedFlags();
  });
  return inflight;
}

export function resetFlagsForTests() {
  cache = null;
  loaded = false;
  inflight = null;
}
