// Optional Gemini remark for the booth, in a build made with VITE_BOOTH_AI=1.
// Any other build sends nothing and does not carry the request at all.
//
// The browser never holds a Gemini key and never calls Google: it asks the
// booth-remark edge function, which keeps GEMINI_API_KEY on the server.
// Anything else (no session, a missing function, a refusal, a line that fails
// the booth floors) returns a canned booth line. A turn never waits on the
// network.

import { pickBooth } from './booth';
import { acceptBoothLine } from './boothFilter';
import { COMMENTATOR_PROMPT, OPPONENT_PERSONA } from './boothPrompt';

export { COMMENTATOR_PROMPT, OPPONENT_PERSONA };

let proxyQuiet = false;
// Requests in a row that failed without an answer to read.
let unanswered = 0;
// Bumped when the fight ends or the board leaves, so a late reply cannot
// land in the next log.
let boothEpoch = 0;

// Whether to stop asking until the page is loaded again. A 404 says the
// function is not there, but a page seldom hears it: the browser asks first
// with a preflight, a missing function refuses that, and what is left looks
// the same as a dropped connection. So two of those in a row will do.
function shouldGoQuiet(error) {
  const status = error?.context?.status ?? error?.status;
  if (status === 404) return true;
  unanswered = Number.isFinite(status) ? 0 : unanswered + 1;
  return unanswered >= 2;
}

async function defaultInvoke(body) {
  // Written out in full: Vite only drops what follows if it can read this.
  if (import.meta.env.VITE_BOOTH_AI !== '1') return null;
  if (proxyQuiet) return null;
  try {
    const { supabase } = await import('../utils/supabaseClient.js');
    if (!supabase?.auth?.getSession || !supabase?.functions?.invoke) {
      proxyQuiet = true;
      return null;
    }
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.access_token) return null;
    const { data, error } = await supabase.functions.invoke('booth-remark', { body });
    if (error) {
      // An expired token or a 5xx is this turn only.
      if (shouldGoQuiet(error)) proxyQuiet = true;
      return null;
    }
    unanswered = 0;
    if (data?.unconfigured) proxyQuiet = true;
    return data ?? null;
  } catch (error) {
    if (shouldGoQuiet(error)) proxyQuiet = true;
    return null;
  }
}

async function askServer(situation, heat, invoke) {
  if (typeof invoke !== 'function') return null;
  const text = typeof situation === 'string' ? situation : situation?.text;
  try {
    const data = await invoke({
      situation: text || 'Something filthy just happened at the bar.',
      heat,
    });
    return acceptBoothLine(data?.line);
  } catch {
    return null;
  }
}

/**
 * A booth line. `options.invoke` asks the server for a model remark.
 * Pass `invoke: null` to stay on the canned pool. `options.pool` picks the
 * canned fallback ('turn' by default). `options.heat` is 'naughty' or 'nasty'.
 */
export async function boothRemark(situation, options = {}) {
  const pool = options.pool || 'turn';
  const heat = options.heat === 'nasty' ? 'nasty' : 'naughty';
  const last = options.last ?? null;
  const fallback = () => pickBooth(pool, last, heat);
  const invoke = options.invoke === undefined ? defaultInvoke : options.invoke;
  const line = await askServer(situation, heat, invoke);
  return line || fallback();
}

/**
 * Write one booth line into the battle log. Always canned, so a turn never
 * waits on the network. If the server later answers with a line that fits,
 * that line may follow.
 */
export function noteBooth(addToLog, lastRef) {
  const heat = import.meta.env?.VITE_BOOTH_HEAT === 'nasty' ? 'nasty' : 'naughty';
  const canned = pickBooth('turn', lastRef?.current ?? null, heat);
  const epoch = boothEpoch;
  if (canned) {
    if (lastRef) lastRef.current = canned;
    addToLog(`Booth: "${canned}"`);
  }
  void askServer(
    'A turn is starting at the bar. Comment on it.',
    heat,
    defaultInvoke,
  ).then((line) => {
    if (epoch !== boothEpoch) return;
    if (!line || line === canned) return;
    if (lastRef) lastRef.current = line;
    addToLog(`Booth: "${line}"`);
  });
}

/** Drop any model line still in flight. Game over, Play Again, and leaving the board call this. */
export function retireBooth() {
  boothEpoch += 1;
}

/** Test hook: forget a quiet proxy between cases. */
export function resetBoothProxy() {
  proxyQuiet = false;
  unanswered = 0;
  boothEpoch = 0;
}
