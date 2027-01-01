// What Pub Brawl says. The House's voice (deadpan, no exclamation marks), and
// two kinds of line that are never mixed: a rule, a number or a refusal is
// plain and true, and the joke stands beside it. Pure data and small pure
// builders, so pubLines.test.js can hold every line to its slot and every
// figure to the clock or the ladder it quotes.
//
// The server's own words for a refused move are in src/lib/pvp/lines.js.
import {
  ABANDON_PENALTY, GHOST_OFFER_MS, MULLIGAN_MS, RECONNECT_GRACE_MS, TURN_MS,
  WINDOW_CAP, WINDOW_EVERY_MS, WINDOW_STEP,
} from '@/lib/pvp/timing';
import { MAX_FIELD_SIZE } from '@/components/GameBoard/turn';
import { DECK_SIZE } from '@/lib/social/ladder';

const secs = (ms) => Math.round(ms / 1000);

/** Taunts a player may send in the server's window (pvp_rate, 'pvp_emote'). */
export const EMOTE_BUDGET = Object.freeze({ count: 6, seconds: 30 });
/** Invites a player may open in the server's window (pvp_rate, 'pvp_invite'). */
export const INVITE_BUDGET = Object.freeze({ count: 20, minutes: 10 });

// ---- The lobby -----------------------------------------------------------

export const LOBBY = Object.freeze({
  lede: 'A real person sits opposite. Ten cards each, one table, and gems stay in your pocket.',
  deck: 'What you brought',
  deckAside: 'They judge the deck first. The rest of you can wait.',
  join: 'Take a stool',
  rated: 'Rated. The bar looks for somebody near your number.',
  ratedAside: 'Rated, like everything else you do in here.',
  invite: 'A friend, or the gang',
  inviteAside: 'Pick somebody you can still look at over breakfast.',
  code: 'Invited',
  codeAside: 'Somebody warmed that stool for you. Try not to ask how.',
  how: 'How it works',
  howAside: 'The other rules are unwritten, and the pen was sticky.',
});

/** The rules a player should know before sitting down. Each one is a fact. */
export const HOW = Object.freeze([
  `${DECK_SIZE} cards a side, five to open with. Throw back any you dislike, once, inside ${secs(MULLIGAN_MS)} seconds.`,
  `${secs(TURN_MS)} seconds a turn. Let the clock run out on yours and you lose the match.`,
  `${MAX_FIELD_SIZE} on the table at most. Clear every bear you can reach and their face is next.`,
  'Playing cards and landing hits fills your Rally bar. Cash it in for +1 attack and full health on every bear you have out.',
  `Every finished brawl is rated, invites included. Walking out or timing out costs ${ABANDON_PENALTY} points more.`,
  `Drop off on your turn and the clock gives you ${secs(RECONNECT_GRACE_MS)} seconds extra, once a match.`,
  `Nobody after ${secs(GHOST_OFFER_MS)} seconds? Fight somebody's saved deck instead.`,
]);

export const INVITE = Object.freeze({
  friend: 'Friend challenge',
  gang: 'Gang challenge',
  ready: 'Send this to one person. It seats one.',
  stay: 'Wait here. The table opens the moment they sit, and the clock starts with or without you. The invite lasts half an hour.',
  expired: 'That invite has run out. Make another if you still want a table.',
  aside: 'One stool, one backside.',
  share: 'There is a stool next to mine in Terrible Teddies. Bring a deck.',
  shareTitle: 'Pub Brawl',
  copied: 'Link copied. They meet the door first.',
  shared: 'Sent. They meet the door first.',
  shown: 'Could not copy that. Press and hold the link instead.',
});

/** What an open invite holds, which stays as it was when the choices above it move on. */
export const termsLine = ({ rule, deck }) => `House rule: ${rule}. Your deck: ${deck}.`;

// ---- Looking for somebody ------------------------------------------------

export const SEARCH_TITLE = 'Looking for a similar problem';
// One at a time under the two stools, while the bar looks. Decoration: the
// facts (how long, how wide) are printed beside them.
export const SEARCH_LINES = Object.freeze([
  'Somebody is wiping the other stool. Do not ask what with.',
  'The whole bar is pretending it was not looking either.',
  'Two regulars looked up. One of them licked the glass.',
  'Checking the stalls. Somebody is always in there with somebody.',
  'Your type walked in. Then your type saw your deck.',
  'It is always this quiet right before the trousers come off.',
  'Somebody asked what you are into. We said ten cards.',
  'The last one who sat there left walking sideways.',
]);

/** The facts of the wait, plain, beside the figures the queue gives. */
export const QUEUE_WAIT = Object.freeze({
  wider: `The longer you wait, the less picky it gets. ${WINDOW_STEP} points wider every ${secs(WINDOW_EVERY_MS)} seconds, up to ${WINDOW_CAP}.`,
  soon: `After ${secs(GHOST_OFFER_MS)} seconds you can fight a saved deck instead.`,
  ghost: 'Nobody yet. A ghost is somebody\'s saved deck, and it is rated too.',
});

/** How many stools the bar can see, including this one. */
export const waitingWords = (n) => {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  if (count <= 1) return 'Nobody else is looking.';
  return `${count} looking, you included.`;
};

export const waitWords = (ms) => {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

// ---- The table -----------------------------------------------------------

export const REVEAL = Object.freeze({
  title: 'They sat down',
  aside: 'Try to behave. The clock is already running.',
});

export const TABLE = Object.freeze({
  away: 'They stepped out. The stool is held.',
  selfAway: 'You stepped out. The stool is held.',
  offline: 'Connection dropped. Holding your stool. We keep asking.',
  slow: 'Still waiting on the bar. Your move is on its way.',
  asking: 'Still waiting on the bar.',
  unsent: 'No answer from the bar. Check your connection and try again.',
  signedOut: 'You are signed out. Sign in again to take that seat.',
  stale: 'The stool moved. Look again.',
  outOfTurn: 'Not your turn.',
  bareFoe: 'Their side is bare.',
  bareSelf: 'Nobody out on your side.',
  waiting: 'Your hand is set. They are still fondling theirs.',
  look: 'Point at a card to read it.',
  taunts: 'Say something',
  tauntsAside: `${EMOTE_BUDGET.count} in ${EMOTE_BUDGET.seconds} seconds, then the bar cuts you off.`,
});

/** What the Rally button is for, beside how full its bar is. */
export const rallyWords = (momentum, max) => `Momentum ${momentum} of ${max}. A full bar gives every bear you have out +1 attack and full health.`;

// Their turn. The plaque already says whose it is, so this is the joke.
export const THEIR_TURN = Object.freeze([
  'They are thinking. You can hear the zip.',
  'Their move. Hands where they can see them.',
  'They are taking their time. Nobody has ever complained.',
]);

export const MULLIGAN = Object.freeze({
  title: 'Throw any back',
  body: 'Once only. What you throw back can come back.',
  aside: 'You have sent worse home with less.',
  keep: 'Keep the hand',
  costly: 'Pick the costly ones',
});

export const swapLabel = (n) => (n === 0 ? MULLIGAN.keep : `Swap ${n} ${n === 1 ? 'card' : 'cards'}`);

/**
 * What to do now, in one line over the felt. `move` is the rules of the move a
 * bear was picked for, when that is all it can do: a narrow phone has no room
 * for them there, and holds the card up instead.
 */
export const promptFor = ({ aiming, faceOpen, move = '', canPlay, canSwing, canPress = false, narrow = false }) => {
  if (move) return narrow ? 'Its move is below.' : move;
  // The bear that is up is lit and lifted, so a narrow phone leaves out its name.
  if (aiming && narrow) return faceOpen ? 'Their face is open.' : 'Pick a victim.';
  if (aiming) return faceOpen ? `Their face is open. ${aiming} is ready.` : `Pick a victim for ${aiming}.`;
  if (canPlay && canSwing) return 'Play a card, or pick a bear to swing.';
  if (canPlay && canPress) return 'Play a card, or pick a bear for its move.';
  if (canPlay) return 'Play a card, or end the turn.';
  if (canSwing && canPress) return 'Pick a bear to swing, or for its move.';
  if (canSwing) return 'Pick a bear to swing.';
  if (canPress) return 'Pick a bear for its move.';
  return 'Nothing left to do. End the turn.';
};

// ---- Walking out ---------------------------------------------------------

export const FORFEIT = Object.freeze({
  title: 'Forfeit the match?',
  leaveTitle: 'Leave the match?',
  body: `It counts as a loss, and walking out costs ${ABANDON_PENALTY} ladder points on top.`,
  aside: 'They will finish without you. They usually do.',
  stay: 'Keep your stool',
  go: 'Forfeit. That is a loss',
});

// ---- After ---------------------------------------------------------------

export const OVER = Object.freeze({
  won: 'You drank them under the table.',
  lost: 'You are under it.',
  back: 'Back to the bar',
  again: 'Sit again',
  challenge: 'Challenge again',
  slip: 'The slip',
  replay: 'Watch it back',
  winding: 'The tape is still being wound.',
});

/** How it ended, by the engine's reason and by who is reading. */
export const REASONS = Object.freeze({
  hp: { won: 'They ran out of stuffing first. You are not much better.', lost: 'You ran out of stuffing. They kept the loose bits.' },
  fatigue: { won: 'Their deck ran dry and took them with it.', lost: 'Your deck ran dry and took you with it.' },
  forfeit: { won: 'They walked out. Half a drink left, and one shoe.', lost: 'You walked out. The stool is still warm.' },
  timeout: { won: 'They let the clock run out. You finished first, for once.', lost: 'You let the clock run out. Nobody waits that long.' },
});

export const reasonLine = (reason, won) => REASONS[reason]?.[won ? 'won' : 'lost'] || '';

// ---- Refusals ------------------------------------------------------------

/** Why an invite was not opened, by the code the server answers. */
export const CREATE_REFUSED = Object.freeze({
  gang: 'You have no gang to ask. Join one or start one first.',
  slow: `That is ${INVITE_BUDGET.count} invites in ${INVITE_BUDGET.minutes} minutes. Give it a while.`,
});
export const CREATE_FALLBACK = 'No invite came back. Try again in a moment.';

/** Why an invite did not seat this player. */
export const ACCEPT_REFUSED = Object.freeze({
  missing: 'That code is not open. It is used up, or mistyped.',
  self: 'That is your own invite. Sit opposite somebody else.',
  gang: 'That table is for their gang only.',
  taken: 'Somebody else got to that stool first.',
  busy: 'One of you is already in a brawl.',
  slow: 'Too many tries. Give the bar a while.',
  deck: 'That stool\'s deck is no longer legal. Ask them for a new invite.',
});
export const ACCEPT_FALLBACK = 'That invite is not open.';

export const QUEUE_FALLBACK = 'The queue did not take that.';
export const QUEUE_STUCK = 'The bar did not hear that. You may still be in the queue.';
export const SEAT_ASKING = 'The bar is not answering. Still asking after your table.';
export const QUEUE_LOST = 'Your place in the queue is gone. Take a stool again.';
export const GHOST_NONE = 'Nobody left a deck that is in season.';
export const GHOST_FALLBACK = 'No ghost on the bar.';

/** The cards a deck may not hold, by name, and the way to put it right. */
export const unfieldableLine = (names) => {
  const [first, second] = names;
  const who = names.length === 1 ? first : names.length === 2 ? `${first} and ${second}` : `${first} and ${names.length - 1} more`;
  return `You cannot field ${who}. Swap ${names.length === 1 ? 'it' : 'them'} out in the Deck Builder.`;
};
