import { useEffect, useRef, useState } from 'react';
import { captureFriendInvite, clearFriendInvite, readFriendInvite } from '../lib/social/friends';

// sessionStorage can refuse even to be looked at (the getter throws
// SecurityError where a browser blocks site data); the friends helpers cope with
// a missing storage, so a blocked one is passed on as none.
const tabStorage = () => {
  try { return window.sessionStorage; } catch { return null; }
};

/**
 * An invite link auto-friends once the account exists.
 *
 * The code is captured when the page loads, before any effect strips the
 * address, and is held twice: in sessionStorage (so a reload in this tab still
 * has it) and in this hook (so a browser that refuses storage still redeems
 * it). What the bar answers is said once (inviteNotice): a refusal is
 * announced, and the link is spent only when the server ruled on it. A call that
 * got no answer (offline, a failing server, a missing migration) leaves it for
 * the next start in this tab, and that cannot loop: this runs once for each
 * sign-in, and nothing it writes is one of its dependencies. redeemOnce keeps
 * StrictMode's second pass in development from asking again.
 *
 * **A ruled link is spent in all three places it is remembered**: the stored
 * code, the address (a reload would take it again), and this hook's own copy.
 * AppScreens stays mounted across a sign-out, so the page's copy outlived the
 * ruling and every later sign-in in the same page redeemed the link again: the
 * same account was told "You already took that invite" for a link it had not
 * just opened, and another account was made a pal of the inviter. A link that
 * got no ruling stays in all three, by design, for the next sign-in to retry.
 *
 * The client and the notice are lazy chunks, loaded here and never on the boot
 * path.
 *
 * @param {string | null | undefined} userId the signed-in account, if any
 * @param {object} options
 * @param {(notice: { title: string, description: string, queue: true }) => unknown} options.toast
 * @param {() => void} options.onAccepted what a taken invite opens (the Room)
 */
export function useFriendInvite(userId, { toast, onAccepted }) {
  const [captured] = useState(() => {
    if (typeof window === 'undefined') return '';
    return captureFriendInvite(window.location.href, tabStorage());
  });
  // True once the server has ruled on the captured link.
  const spent = useRef(false);
  // Read by the effect and never a dependency of it: a new function each
  // render would run it again.
  const accepted = useRef(onAccepted);
  accepted.current = onAccepted;

  useEffect(() => {
    if (!userId) return undefined;
    const code = (!spent.current && captured) || readFriendInvite(tabStorage());
    if (!code) return undefined;
    let dead = false;
    Promise.all([import('../lib/social/client.js'), import('../lib/social/inviteNotice.js')])
      .then(async ([{ redeemFriendInvite }, { inviteNotice, redeemOnce, withoutInvite }]) => {
        const result = await redeemOnce(`${userId}:${code}`, () => redeemFriendInvite(code));
        const { clear, notice } = inviteNotice(result);
        // The ruling is the server's whoever is still looking: an account that
        // signed out while the call was out has still taken, or been refused,
        // this link, and the next one must not ask again.
        if (clear) {
          spent.current = true;
          clearFriendInvite(tabStorage());
        }
        if (dead) return;
        if (result?.ok === true) accepted.current();
        if (notice) toast({ queue: true, ...notice });
        // Last, and cosmetic: a reload would take the same link again.
        const address = clear ? withoutInvite(window.location.href) : null;
        if (address) window.history.replaceState(window.history.state, '', address);
      })
      // Nothing was answered, so nothing was ruled: the code stays.
      .catch(() => {});
    return () => { dead = true; };
  }, [userId, captured, toast]);
}
