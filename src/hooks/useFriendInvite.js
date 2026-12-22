import { useCallback, useEffect, useRef, useState } from 'react';
import {
  captureFriendInvite, claimFriendInvite, clearFriendInvite, inviteUnanswered,
} from '@/lib/social/friends';

// After a try nobody answered, while the tab is in view: again 4, 8 and 12 s
// later, then when the connection or the tab comes back. Not a loop.
export const INVITE_RETRY_MS = Object.freeze([4_000, 8_000, 12_000]);

// How long the menu has been bare when the welcome opens. Daily Rewards' beat.
export const WELCOME_AFTER_MS = 500;

// Reading `sessionStorage` itself throws where the browser blocks it. The
// invite then lives in the hook, for the page.
const tabStorage = () => {
  try { return window.sessionStorage; } catch { return null; }
};

// Only this word goes: the address can still hold a dare, a replay or a
// purchase that App has not acted on yet. The entry's state stays, since it
// may be historyGuard's.
const dropInviteFromAddress = () => {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('friend')) return;
  url.searchParams.delete('friend');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
};

// What a refusal is told as: a ruling of the server, in the House's voice.
function saidRefusal(answer, announce) {
  return import('@/lib/social/inviteNotice')
    .then(({ inviteNotice }) => {
      const { notice } = inviteNotice(answer);
      if (notice) announce?.({ queue: true, ...notice });
    })
    .catch(() => {});
}

/**
 * The friend invite this visit arrived with (?friend=CODE), redeemed for the
 * first account that signs in after it, and for no other.
 *
 * The code used to outlive that account: App held it for the life of the page
 * and it stayed in the address, so the next player to sign in on the device
 * was befriended too, with someone who had never asked for them. Now the account
 * claims it, which takes it out of the address and writes the account beside
 * the copy this tab keeps. A request that does not get through leaves it
 * claimed, to be tried again for that account: in a moment, when the connection
 * or the tab comes back, after a reload, or the next time they sign in here.
 *
 * Once it has gone through, `onWelcome` is called on the bare menu, a beat
 * after it is bare. Never as the menu becomes bare: the dialog that just shut
 * can be the ladder the welcome opens, and opened again before it has left,
 * it stays as it was and its Close looks dead.
 *
 * A link the server refused (their own, one used up, one the bar has no record
 * of) used to vanish without a word, and the player never knew why nobody was
 * there. A ruling is now said once, as an announcement (`announce`, a toast
 * function; src/lib/social/inviteNotice.js, a chunk of its own and never on the
 * boot path), and only while the account it was asked for is still the one
 * signed in: the link is spent either way, but a ruling that lands after a
 * sign-out is not the next player's to read. A call that got no answer says
 * nothing: the offline line and the backend notice already say so, and the link
 * is tried again.
 *
 * @param {string | undefined} userId the signed-in account
 * @param {boolean} onBareMenu whether a dialog may open by itself
 * @param {() => void} onWelcome opens the room (the same function each render)
 * @param {(notice: { title: string, description: string, queue: true }) => unknown} [announce]
 *   says what a refusal was, where the player will see it
 * @returns {boolean} whether a welcome is waiting to open
 */
export function useFriendInvite(userId, onBareMenu, onWelcome, announce) {
  // Read in the first render, before any effect strips the address.
  const invite = useRef(undefined);
  if (invite.current === undefined) invite.current = captureFriendInvite(window.location.href, tabStorage());
  // One request at a time, whoever is waiting on it: StrictMode's second
  // effect pass, and an account that signed out and in while it was out.
  const asking = useRef(null);
  // A try was lost on the way there or back. It may have landed all the same.
  const unsure = useRef(false);
  const [welcomeUid, setWelcomeUid] = useState(null);
  // Read when the answer comes, and never a dependency: a new function each
  // render would start the request again.
  const announceRef = useRef(announce);
  announceRef.current = announce;
  // The account signed in when the answer comes, read there. A ruling is the
  // account's own news: told to whoever is signed in by then, it would be a
  // refusal of a link they never opened.
  const signedInRef = useRef(userId);
  signedInRef.current = userId;

  // Whether the invite is settled, one way or the other.
  const ask = useCallback(() => {
    if (!invite.current) return Promise.resolve(true);
    if (!asking.current) {
      const { code, uid } = invite.current;
      asking.current = import('@/lib/social/client')
        .then(({ redeemFriendInvite }) => redeemFriendInvite(code, uid))
        .catch(() => null)
        .then((answer) => {
          asking.current = null;
          if (inviteUnanswered(answer)) {
            if (answer?.reason === 'server') unsure.current = true;
            return false;
          }
          invite.current = null;
          clearFriendInvite(tabStorage());
          // 'used' after a try that was lost is that try, landed.
          const landed = answer.ok || (unsure.current && answer.reason === 'used');
          if (landed) setWelcomeUid(uid);
          else if (signedInRef.current === uid) saidRefusal(answer, announceRef.current);
          return true;
        });
    }
    return asking.current;
  }, []);

  // Until an account claims it the address keeps it, since the address may be
  // all that is carried over to where the player signs in: an app's own browser
  // hands it on with "open in browser", and the tab's storage stays behind.
  // Once claimed it goes from every entry that names it as the page comes to
  // it. A practice hand can have put Back's guard on top (historyGuard), and
  // the entry under that is the address again when the hand is over.
  useEffect(() => {
    const onPop = () => { if (!invite.current || invite.current.uid) dropInviteFromAddress(); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    const mine = claimFriendInvite(invite.current, userId, tabStorage());
    if (!mine) return undefined;
    invite.current = mine;
    dropInviteFromAddress();

    let live = true;
    let tries = 0;
    let timer = 0;
    const tryNow = () => {
      clearTimeout(timer);
      ask().then((settled) => {
        if (settled || !live || document.visibilityState !== 'visible' || tries >= INVITE_RETRY_MS.length) return;
        clearTimeout(timer);
        timer = window.setTimeout(tryNow, INVITE_RETRY_MS[tries]);
        tries += 1;
      });
    };
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      tries = 0;
      tryNow();
    };
    tryNow();
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('online', onReturn);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('online', onReturn);
    };
  }, [userId, ask]);

  const due = Boolean(userId) && welcomeUid === userId;
  useEffect(() => {
    if (!due || !onBareMenu) return undefined;
    const timer = window.setTimeout(() => {
      setWelcomeUid(null);
      onWelcome();
    }, WELCOME_AFTER_MS);
    return () => clearTimeout(timer);
  }, [due, onBareMenu, onWelcome]);

  return due;
}
