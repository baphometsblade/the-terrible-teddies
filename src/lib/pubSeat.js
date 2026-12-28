// The Pub Brawl match this tab is sitting at, so that a reload in the middle
// of one goes back to the table by itself.
//
// The match is the server's and nothing here is needed to play it: Pub Brawl
// asks for a seat the account already has whenever it opens. What a reload lost
// was the way there. It landed on the menu, usually under Daily Rewards, with
// the turn's clock running and nothing on screen saying so.
//
// One sessionStorage record: a tab's own (a second tab opened on the menu
// stays there), kept through a reload and through a phone putting the tab
// away. It names the account, so nobody else who signs in is sent to a table
// that is not theirs, and it is only good for a few minutes after the match
// was last seen in play, which is longer than a match can go on without this
// seat (a turn, its one extension and the sweep behind them).

export const PUB_SEAT_KEY = 'terrible-teddies-pub-seat';
export const PUB_SEAT_MS = 5 * 60_000;

/** The match is in play in this tab, for this account. */
export function holdPubSeat(uid, now = Date.now()) {
  if (!uid) return;
  try {
    window.sessionStorage.setItem(PUB_SEAT_KEY, JSON.stringify({ uid, at: now }));
  } catch { /* blocked: a reload finds the menu, as it always did */ }
}

/** The match is over, or the player has left the pub. */
export function dropPubSeat() {
  try { window.sessionStorage.removeItem(PUB_SEAT_KEY); } catch { /* nothing was kept */ }
}

/** Whether this tab was sitting at a match for this account a moment ago. */
export function hasPubSeat(uid, now = Date.now()) {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(PUB_SEAT_KEY));
    const age = now - kept?.at;
    return !!uid && kept?.uid === uid && age >= 0 && age < PUB_SEAT_MS;
  } catch {
    return false;
  }
}
