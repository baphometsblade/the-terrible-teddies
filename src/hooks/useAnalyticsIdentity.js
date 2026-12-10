import { useEffect } from 'react';
import analytics from '@/utils/analytics';

// Tie analytics events to the signed-in user (or let the identity go on
// logout) so purchases and funnels are measured per-user, not per-device.
// Only once auth has settled: while it loads the session is null for every
// player, and taking that for a sign-out made every guest page load a new
// person and re-identified every signed-in player. Keyed on the account, not
// the session object, which supabase-js replaces on every token refresh.
// What PostHog is then told is decided against who it already holds
// (analytics.syncIdentity).
export function useAnalyticsIdentity(session, loading) {
  const uid = session?.user?.id ?? null;
  useEffect(() => {
    if (!loading) analytics.syncIdentity(uid);
  }, [loading, uid]);
}
