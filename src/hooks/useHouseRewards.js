import { useEffect } from 'react';
import { fightsWaiting } from '@/lib/fightBook';

// A finished fight the account does not hold yet waits on this device
// (fightBook.js). What sends it again is a timer in the page that played it,
// and after that only the next deal, since that code comes with the board: a
// player who opened no fight in time would not be paid. This sends it at the
// sign-in instead, and again whenever supabase-js replaces the session (a token
// refresh, a session that had run out), when the network comes back, when the
// tab does, and as the page goes away.
//
// The sending is a chunk of its own, fetched only by an account that has
// something waiting.
export function useHouseRewards(session) {
  useEffect(() => {
    const uid = session?.user?.id;
    if (!uid) return undefined;
    const send = () => {
      if (!fightsWaiting(uid)) return;
      import('@/lib/fightLedger')
        .then(({ deliver }) => deliver({ force: true }))
        .catch(() => {});
    };
    send();
    window.addEventListener('online', send);
    window.addEventListener('pagehide', send);
    document.addEventListener('visibilitychange', send);
    return () => {
      window.removeEventListener('online', send);
      window.removeEventListener('pagehide', send);
      document.removeEventListener('visibilitychange', send);
    };
  }, [session]);
}
