// A notification tapped while the game is open: public/sw.js brings the
// window forward and posts it { type: 'open-url', url }, the url being the one
// the push carried ('/?social=room'). This is the page's side of that, kept
// pure so that what a tap may and may not do is tested rather than read off
// App's source.

/**
 * Whether a message from the service worker asks for the Social room to open.
 *
 * The address is a push payload's, so it is checked as data: it has to be
 * this site's own, and only the room is acted on. What a launch address can do
 * beyond that (?action=battle goes to the board) is not for a notification to
 * do to a game in hand. A live battle is left alone entirely, since the tap
 * has already brought its window forward, which is all a battle can be asked
 * for. So is a live Pub Brawl, whose clock runs on under whatever is opened over
 * it. Nothing here navigates: navigating a window reloads it, and a reload in
 * the middle of a battle books a loss.
 *
 * @param {unknown} message  event.data of the worker's message
 * @param {{ origin: string, screen?: string, inMatch?: boolean }} page  this
 *   page's origin, html[data-screen] ('battle' while a game is in play), and
 *   whether a Pub Brawl is being played
 * @returns {boolean}
 */
export function tapOpensRoom(message, { origin, screen, inMatch = false }) {
  const { type, url } = message ?? {};
  if (type !== 'open-url' || typeof url !== 'string') return false;
  if (screen === 'battle' || inMatch) return false;
  let target;
  try {
    target = new URL(url, origin);
  } catch {
    return false; // not an address, so there is nowhere to open
  }
  return target.origin === origin && target.searchParams.get('social') === 'room';
}
