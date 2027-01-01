// A shared link is opened by a person, and the preview asks the database as
// the site. The database sees one server address for every visitor, so the
// page paces each visitor here before it asks.

const WINDOW_MS = 60_000;
const MAX = 30;
const hits = new Map();

function visitorKey(req) {
  const headers = req?.headers || {};
  const cf = String(headers['cf-connecting-ip'] || '').trim();
  if (cf && cf.length <= 64) return cf;
  const forwarded = String(headers['x-forwarded-for'] || '');
  const first = forwarded.split(',')[0].trim();
  if (first && first.length <= 64) return first;
  return 'anon';
}

/** True when this visitor may ask for another preview this minute. */
export function visitorMayLook(req, now = Date.now()) {
  const key = visitorKey(req);
  const recent = (hits.get(key) || []).filter((at) => now - at < WINDOW_MS);
  if (recent.length >= MAX) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 4000) {
    for (const [held, times] of hits) {
      if (!times.some((at) => now - at < WINDOW_MS)) hits.delete(held);
    }
  }
  return true;
}

export function resetSharePace() {
  hits.clear();
}
