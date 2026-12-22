import { useEffect } from 'react';
import { houseRewardsWaiting } from '@/lib/rewardTicket';

// A finished fight the server could not be asked about, or was asked about too
// soon, waits on this device (houseClient's queue). What sends it again is a
// timer in the page that queued it, so after a reload nothing did: that code
// comes with the board, and the next fight's deal closes the ticket of the one
// before, so by then it was too late to be paid. This sends it at the sign-in
// instead, ahead of any fight, and again whenever supabase-js replaces the
// session (a return to the tab, a token refresh), for a send that failed or a
// session that had run out.
//
// The sending is a chunk of its own, fetched only by an account that has
// something waiting.
export function useHouseRewards(session) {
  useEffect(() => {
    const uid = session?.user?.id;
    if (!uid || !houseRewardsWaiting(uid)) return;
    import('@/lib/houseClient')
      .then(({ flushHouseRewards }) => flushHouseRewards({ force: true }))
      .catch(() => {});
  }, [session]);
}
