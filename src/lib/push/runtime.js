// While the game is open: tell the server whether this tab is focused, report
// presence so friends can be pinged, and toast inbox rows over Realtime.
// Loaded after sign-in. The entry client keeps the Realtime stub.

import { RealtimeClient } from '@supabase/realtime-js';
import { supabase, supabaseAnonKey, supabaseUrl } from '../supabase.js';
import { letGoMark, rearmPushSubscription } from './client.js';

const realtimeUrl = (base) => {
  const url = new URL('realtime/v1', base);
  url.protocol = url.protocol.replace('http', 'ws');
  return url.href;
};

const focusedNow = () => {
  if (typeof document === 'undefined') return false;
  return document.visibilityState === 'visible';
};

/**
 * @param {{ userId: string, accessToken: string, readStatus: () => string|null, onToast: (row: object) => void }} args
 */
export function startPushRuntime({ userId, accessToken, readStatus, onToast }) {
  let stopped = false;
  // Push being let go of after this point (the sign-out release, Pings turned
  // off) is the end of what this runtime may put back. It is stopped only when
  // the session has gone, which is after the release, so a prefs answer that
  // was still out when the player signed out arrives to a runtime that is not
  // `stopped` yet and would otherwise re-subscribe the account that just let go.
  const began = letGoMark();
  let client = null;
  let timer = 0;
  let lastStatus = '';
  const stop = () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onVisible);
    clearInterval(timer);
    try { client?.disconnect(); } catch { /* already gone */ }
    client = null;
  };

  const reportFocus = () => {
    supabase.rpc('set_tab_focused', { p_focused: focusedNow() }).then(() => {}, () => {});
  };

  const reportStatus = () => {
    const next = readStatus() || 'offline';
    if (next === lastStatus) return;
    lastStatus = next;
    supabase.rpc('report_presence', { p_status: next }).then(() => {}, () => {});
  };

  const onVisible = () => {
    reportFocus();
    reportStatus();
  };

  // Not waited on: the reports and the inbox below never depend on what it
  // finds. It never rejects or throws, and nothing here relies on that.
  const rearm = () => {
    try {
      Promise.resolve(rearmPushSubscription({ userId, since: began })).catch(() => {});
    } catch { /* see above */ }
  };

  const run = async () => {
    const prefs = await supabase.rpc('my_notification_prefs');
    if (stopped) return;
    if (prefs.error || !prefs.data || prefs.data.ok !== true) return;
    // The account has pings on, so this browser should hold the subscription
    // for it. Signing out lets it go (client.js) while the account's switch
    // stays on, so a player who signs back in would otherwise find pings on in
    // Settings and none arriving. After the stopped check above, so a runtime
    // that was stopped while the prefs were in flight puts nothing back.
    if (prefs.data.enabled === true) rearm();
    reportFocus();
    reportStatus();
    document.addEventListener('visibilitychange', onVisible);
    timer = setInterval(() => {
      if (stopped) return;
      reportFocus();
      reportStatus();
    }, 60000);
    client = new RealtimeClient(realtimeUrl(supabaseUrl), {
      params: { apikey: supabaseAnonKey },
    });
    await client.setAuth(accessToken);
    if (stopped) {
      try { client.disconnect(); } catch { /* caller already stopped */ }
      return;
    }
    const channel = client.channel(`inbox:${userId}`);
    channel.on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'push_inbox',
      filter: `user_id=eq.${userId}`,
    }, (payload) => {
      const row = payload?.new || payload?.record;
      if (row?.title && onToast) onToast(row);
    });
    channel.subscribe();
  };

  run().catch(stop);
  return stop;
}
