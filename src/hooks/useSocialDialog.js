import { useCallback, useEffect, useRef, useState } from 'react';

// The dare in this page load's address (?duel=CODE), as the ladder's first
// opening. App strips the address once a session exists and opens the ladder
// with the same code again; the two are one opening.
const arrivalOpening = () => {
  const params = new URLSearchParams(window.location.search);
  return params.has('duel') ? { code: params.get('duel') } : null;
};

/**
 * The ladder (SocialHouse): whether it is open, and what this opening is for.
 *
 * A dare link opens it on Brawls with the challenger, a room link or a friend
 * invite on the room, and the end of a brawl with its receipt. Each is news
 * for one opening. They used to be states of their own that nothing cleared,
 * so every later opening until a reload landed on the old challenger. Now the
 * opening is one value, null while the ladder is shut, so closing it, however
 * it is closed, forgets what it was opened for. The two change in the same
 * render, so the leaving dialog keeps the props it was last drawn with
 * (AnimatePresence) and neither changes tab nor asks for a card on its way out.
 *
 * `openSocial({ code, tab })` while it is already open adds to that opening
 * rather than replacing it: an address can name a dare and the room at once,
 * and the room must not take away the challenger the dare is showing.
 *
 * The receipt goes once it has been read, not merely once the ladder has
 * shut. A ladder can shut without having shown it: its code did not load and
 * the notice's Not now closed every dialog, or the player closed it while it was
 * still counting. It then waits for the next opening. SocialHouse says when
 * it has drawn one (`noteReceiptShown`).
 *
 * `setSocialReceipt(receipt, forUid)` takes the account whose brawl it was. The
 * report can be out long enough for someone else to have signed in here, and a
 * receipt that comes in for an account that has gone is dropped.
 *
 * @param {string | undefined} userId the signed-in account
 */
export function useSocialDialog(userId) {
  const [opening, setOpening] = useState(arrivalOpening);
  // Apart from the opening, because a brawl's result comes in while the
  // ladder is shut, or in the moment after it reopens.
  const [socialReceipt, setReceipt] = useState(null);
  const shownReceipt = useRef(null);
  const account = useRef(userId);
  account.current = userId;

  const openSocial = useCallback((arrival) => setOpening((now) => ({ ...now, ...arrival })), []);
  const setSocialReceipt = useCallback((receipt, forUid) => {
    if (forUid === account.current) setReceipt(receipt);
  }, []);
  const noteReceiptShown = useCallback((receipt) => { shownReceipt.current = receipt; }, []);
  const closeSocial = useCallback(() => {
    setOpening(null);
    // Only the one that was read: another may have come in since.
    setReceipt((now) => (now === shownReceipt.current ? null : now));
  }, []);
  // An unread one can outlast its account's visit, and it is nobody else's.
  useEffect(() => () => setReceipt(null), [userId]);

  return {
    showSocial: opening !== null,
    duelCode: opening?.code || '',
    socialTab: opening?.tab || '',
    socialReceipt,
    openSocial,
    closeSocial,
    setSocialReceipt,
    noteReceiptShown,
  };
}
