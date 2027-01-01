// Shared fight slip. The preview is a wink. The deck never leaves the game.

import { renderSlipPage } from '../src/lib/social/slipPage.js';
import { visitorMayLook } from './sharePace.js';

const DEFAULT_URL = 'https://wqdrbywcktxgytkyqcco.supabase.co';
const DEFAULT_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndxZHJieXdja3R4Z3l0a3lxY2NvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM5NDk4ODEsImV4cCI6MjEwOTUyNTg4MX0.lAlqB-vxgoIlC3U2wl3T8f_M7Jf3Y7nAqTmCh2Aw8Zw';

// The page goes out without the names rather than wait any longer than this: a
// person sees nothing until it does, and a chat's link preview gives up.
const PREVIEW_WAIT_MS = 2500;

/** The slip's row; `{ gone: true }` when there is none with this id; null when the database did not say. */
async function preview(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { gone: true };
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || DEFAULT_ANON_KEY;
  const response = await fetch(`${url}/rest/v1/rpc/slip_preview`, {
    method: 'POST',
    headers: {
      apikey: key,
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ p_id: id }),
    signal: AbortSignal.timeout(PREVIEW_WAIT_MS),
  });
  if (!response.ok) return null;
  const data = await response.json();
  if (Array.isArray(data) && data.length === 0) return { gone: true };
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || !row.username) return null;
  return row;
}

async function publicReplay(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return '';
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || DEFAULT_ANON_KEY;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/replay_slip`, {
      method: 'POST',
      headers: {
        apikey: key,
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ p_match: id }),
      signal: AbortSignal.timeout(PREVIEW_WAIT_MS),
    });
    if (!response.ok) return '';
    const data = await response.json();
    if (data && data.error === 'slow') return null;
    return data && data.ok && typeof data.code === 'string' ? data.code : '';
  } catch {
    return '';
  }
}

export default async function handler(req, res) {
  const id = String((req.query && req.query.id) || '');
  const allowed = visitorMayLook(req);
  const [found, replayAnswer] = await Promise.all([
    // A slip that cannot reach the server still renders a safe page.
    // A visitor past the pace gets that same page, not a missing link.
    allowed ? preview(id).catch(() => null) : Promise.resolve(null),
    allowed ? publicReplay(id) : Promise.resolve(null),
  ]);
  // A paced tape lookup is not a night with no tape. Ask once more.
  const replay = replayAnswer === null && allowed ? await publicReplay(id) : replayAnswer;
  const tape = typeof replay === 'string' ? replay : '';
  // A night somebody shared can still be watched when its slip is gone.
  const gone = Boolean(found?.gone) && !tape;
  const html = renderSlipPage({
    id,
    name: found?.username,
    rival: found?.rival_name,
    won: found?.won,
    tier: found?.tier,
    taunt: found?.taunt,
    replay: tape,
    gone,
  });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // A page with no names on it, because the database did not say, is not kept long.
  // A tape lookup that was only paced is the same: the watch link may be there next time.
  res.setHeader('Cache-Control', `public, max-age=${found && replay !== null ? 60 : 10}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(gone ? 404 : 200).send(html);
}
