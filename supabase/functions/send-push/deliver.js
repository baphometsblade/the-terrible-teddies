// Send one outbox row. No Deno and no web-push import: the edge function
// passes those in, and the unit test passes fakes.
//
// What becomes of the row:
//  - a push service answers 404 or 410: the browser threw that subscription
//    away, so it is deleted;
//  - a subscription this function will not contact (a host that is not a push
//    service, keys missing, or past the cap) is skipped and counted;
//  - the row is marked sent once one device took the push, or when there was
//    nobody to push to. When every device that could be tried failed (a 429, a
//    5xx, a timeout) the row is left unsent and the caller answers 503:
//    marking it would lose the notification, and a replay with {outbox_id}
//    would be refused as already sent.

// Five to a player, the five newest: save_push_subscription clears a player's
// oldest rows to make room for a sixth new endpoint (v_cap in
// 20261212160000_push_endpoint_allowlist.sql), and never refuses one. Here it
// bounds what one notification fans out to, whatever the table holds.
export const MAX_SUBSCRIPTIONS = 5;

// Handed to web-push on every send. `timeout` is the socket's idle time in
// milliseconds: without it a push service that accepts the connection and goes
// quiet holds the invocation until the platform kills it. `TTL` is how long, in
// seconds, the push service may keep the message for a device that is offline;
// web-push's default is four weeks, far too long for "your turn".
export const SEND_OPTIONS = Object.freeze({ timeout: 5000, TTL: 3600 });

// A push service that answered 429 or 5xx, or never answered, is asked again
// after each of these pauses (milliseconds) before the device counts as failed.
const RETRY_DELAYS_MS = Object.freeze([300, 900]);

// A player's endpoint is whatever the browser registered, so it is always a
// push service's: fcm.googleapis.com, <name>.push.services.mozilla.com,
// <name>.push.apple.com or <name>.notify.windows.com. The host is matched from
// the start of the string up to the first slash, so a userinfo, a port, an IP
// literal, a look-alike suffix or a trusted name in the path all fail. This is
// the pattern in push_endpoint_allowed (20261212160000_push_endpoint_allowlist.sql);
// deliver.test.js runs both against one table.
const PUSH_ENDPOINT = /^https:\/\/(fcm\.googleapis\.com|([a-z0-9-]+\.)+push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)\//;

export const pushEndpointAllowed = (endpoint) => typeof endpoint === 'string' && PUSH_ENDPOINT.test(endpoint);

const statusOf = (error) => Number(error?.statusCode ?? error?.status);

const gone = (error) => {
  const code = statusOf(error);
  return code === 404 || code === 410;
};

// 429 and 5xx are the push service asking to be tried again; no status at all
// is a request that never got an answer (a timeout, a reset). web-push's own
// validation errors have no status either and fail the same way every time:
// the cost of treating them alike is the two short pauses.
const transient = (error) => {
  const code = statusOf(error);
  return Number.isNaN(code) || code === 429 || code >= 500;
};

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const usable = (sub) => Boolean(sub?.endpoint && sub.p256dh && sub.auth) && pushEndpointAllowed(sub.endpoint);

/** One device: sent, gone, or failed with the push service's status (null when it gave none). */
async function attempt(sub, payload, ctx) {
  const target = { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } };
  const pause = ctx.sleep || wait;
  for (let retries = 0; ; retries += 1) {
    try {
      await ctx.send(target, payload, { ...SEND_OPTIONS });
      return { state: 'sent' };
    } catch (error) {
      if (gone(error)) return { state: 'gone' };
      if (!transient(error) || retries === RETRY_DELAYS_MS.length) {
        const code = statusOf(error);
        return { state: 'failed', status: Number.isNaN(code) ? null : code };
      }
      await pause(RETRY_DELAYS_MS[retries]);
    }
  }
}

/**
 * Resolves with the counts, and `retry: true` (plus the failed devices'
 * statuses) when the row was left unsent. Rejects when the subscriptions
 * cannot be read or the row cannot be marked: neither is an answer from a
 * push service, and the caller must not call the row delivered.
 *
 * @param {{ id: string, user_id: string, title: string, body: string, url?: string }} record
 * @param {{ listSubscriptions: Function, send: Function, dropSubscription: Function, markSent: Function, sleep?: Function }} ctx
 */
export async function deliverOutbox(record, ctx) {
  if (!record?.id || !record.user_id) {
    return { sent: 0, dropped: 0, failed: 0, skipped: 0, reason: 'missing' };
  }
  const subs = (await ctx.listSubscriptions(record.user_id)) || [];
  const targets = subs.filter(usable).slice(0, MAX_SUBSCRIPTIONS);
  const skipped = subs.length - targets.length;
  const payload = JSON.stringify({
    title: record.title || 'The bar',
    body: record.body || '',
    url: record.url || '/',
  });
  // At most five, so all of them at once: a push service that hangs costs one
  // timeout, not five in a row.
  const outcomes = await Promise.all(targets.map((sub) => attempt(sub, payload, ctx)));
  let sent = 0;
  let dropped = 0;
  const statuses = [];
  for (let i = 0; i < outcomes.length; i += 1) {
    const outcome = outcomes[i];
    if (outcome.state === 'sent') {
      sent += 1;
    } else if (outcome.state === 'gone') {
      await ctx.dropSubscription(targets[i].endpoint);
      dropped += 1;
    } else {
      statuses.push(outcome.status);
    }
  }
  const failed = statuses.length;
  if (sent === 0 && failed > 0) return { sent, dropped, failed, skipped, retry: true, statuses };
  await ctx.markSent(record.id, sent);
  return { sent, dropped, failed, skipped };
}

// supabase-js hands a failed query back as a value. These turn it into the
// exception the function needs, with a message a log or Sentry can group on.
const queryFailed = (what, error) => new Error(
  `send-push: ${what} failed: ${error?.message || error?.code || 'unknown error'}`,
);

/**
 * The calls deliverOutbox makes, bound to a service-role supabase-js client and
 * to web-push. They live here, not in index.ts, so a test can hand them fakes.
 * Reading the subscriptions and marking the row both throw on an error: a read
 * that failed looked like "no subscriptions" and was marked sent, and a mark
 * that failed was never noticed. Dropping a dead subscription only logs, since
 * a failed cleanup must not undo a delivery; the next push meets the same
 * 410 and tries again.
 */
export const pushContext = (supabase, webpush) => ({
  listSubscriptions: async (userId) => {
    // Newest first: if a player somehow holds more than the cap, these are the
    // devices most likely to be alive. More rows than the cap are read so that
    // the ones deliverOutbox skips do not crowd out the ones it can use.
    const { data, error } = await supabase
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(MAX_SUBSCRIPTIONS * 4);
    if (error) throw queryFailed('reading subscriptions', error);
    return data || [];
  },
  send: (sub, payload, options) => webpush.sendNotification(sub, payload, options),
  dropSubscription: async (endpoint) => {
    const { error } = await supabase.rpc('drop_push_endpoint', { p_endpoint: endpoint });
    if (error) console.error('send-push: could not drop a dead subscription:', error.message || error.code);
  },
  markSent: async (id) => {
    const { error } = await supabase.rpc('mark_push_sent', { p_id: id });
    if (error) throw queryFailed('marking the row sent', error);
  },
});

/** The row a replay names, or null when there is none. Throws when it cannot look. */
export async function findOutbox(supabase, id) {
  const { data, error } = await supabase.from('push_outbox').select('*').eq('id', id).maybeSingle();
  if (error) throw queryFailed('reading the outbox row', error);
  return data;
}

/** The body a Database Webhook or a direct call may post. */
export const outboxFromRequest = (body) => {
  if (!body || typeof body !== 'object') return null;
  if (body.record && body.record.user_id && body.record.id) return body.record;
  if (body.user_id && body.id && body.title) return body;
  return null;
};
