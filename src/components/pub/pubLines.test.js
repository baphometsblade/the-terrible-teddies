import { describe, expect, it } from 'vitest';
import { cardsFor } from '@/lib/pvp/decks';
import { applyIntent, createMatch, projectFor } from '@/lib/combat/engine';
import { ABANDON_PENALTY, GHOST_OFFER_MS, MULLIGAN_MS, RECONNECT_GRACE_MS, ratingWindow, TURN_MS, WINDOW_CAP } from '@/lib/pvp/timing';
import { latestFunction } from '@/lib/migrationSql';
import { rallyField } from '@/utils/battleUtils';
import { MOMENTUM_MAX } from '@/components/GameBoard/turn';
import { TAUNTS } from '@/lib/social/taunts';
import { BEAR_MOVES } from '@/data/bearMoves';
import { moveRules } from '@/lib/moveWords';
import * as lines from './pubLines';

const {
  ACCEPT_REFUSED, CREATE_REFUSED, EMOTE_BUDGET, FORFEIT, HOW, INVITE, INVITE_BUDGET, LOBBY, MULLIGAN, OVER,
  promptFor, QUEUE_WAIT, reasonLine, REASONS, REVEAL, SEARCH_LINES, SEARCH_TITLE, swapLabel, TABLE, THEIR_TURN,
  unfieldableLine, waitWords,
} = lines;

/** Every string in the table, whatever it is filed under. */
const all = (value, path = '') => {
  if (typeof value === 'string') return [[path, value]];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => all(inner, path ? `${path}.${key}` : key));
};

describe('the pub speaks in the House voice', () => {
  it('without an exclamation mark, a dash for a pause or a shout', () => {
    const rows = all(lines);
    expect(rows.length).toBeGreaterThan(60);
    for (const [path, line] of rows) {
      expect(line, path).not.toMatch(/!/);
      expect(line, path).not.toMatch(/—/);
      expect(line, path).not.toMatch(/\b[A-Z]{4,}\b/);
      expect(line.trim(), path).toBe(line);
    }
  });

  it('and never says the same thing twice', () => {
    const jokes = [...SEARCH_LINES, ...THEIR_TURN, ...all(REASONS).map(([, line]) => line),
      LOBBY.deckAside, LOBBY.ratedAside, LOBBY.inviteAside, LOBBY.codeAside, LOBBY.howAside, INVITE.aside, REVEAL.aside, MULLIGAN.aside, FORFEIT.aside];
    expect(new Set(jokes).size).toBe(jokes.length);
  });
});

describe('every line fits its slot', () => {
  const fits = (rows, max) => rows.forEach((line) => expect(line.length, line).toBeLessThanOrEqual(max));

  // Two lines of 13px between the clock and the button on a 320px phone.
  it('on the strip across the felt', () => {
    fits([TABLE.away, TABLE.selfAway, TABLE.offline, TABLE.slow, TABLE.asking, TABLE.unsent, TABLE.signedOut, TABLE.stale, TABLE.outOfTurn, TABLE.waiting], 72);
    fits(THEIR_TURN, 56);
    for (const canPlay of [true, false]) {
      for (const canSwing of [true, false]) fits([promptFor({ canPlay, canSwing })], 44);
    }
    for (const canPlay of [true, false]) {
      for (const canSwing of [true, false]) fits([promptFor({ canPlay, canSwing, canPress: true })], 44);
    }
    fits([
      promptFor({ aiming: 'X', narrow: true }), promptFor({ aiming: 'X', faceOpen: true, narrow: true }), promptFor({ move: 'X', narrow: true }),
    ], 24);
  });

  // Three lines of 12px between the clock and the X at 360, where a line is about
  // twenty letters. Under that the strip says where the move is instead.
  it('and so does every move that is pressed', () => {
    const pressed = Object.values(BEAR_MOVES).filter((move) => move.cost);
    expect(pressed.length).toBeGreaterThan(30);
    fits(pressed.map((move) => promptFor({ move: moveRules(move) })), 52);
  });

  it('on a button', () => {
    fits([LOBBY.join, INVITE.friend, INVITE.gang, OVER.back, OVER.again, OVER.challenge, OVER.slip, OVER.replay, FORFEIT.stay, swapLabel(5)], 18);
    fits([FORFEIT.go, MULLIGAN.costly], 24);
  });

  it('under the two stools, which are two lines at 320', () => fits(SEARCH_LINES, 64));

  it('in the lobby', () => {
    fits(HOW, 130);
    fits([LOBBY.deckAside, LOBBY.inviteAside, LOBBY.codeAside, LOBBY.howAside, LOBBY.ratedAside], 64);
    fits([SEARCH_TITLE, REVEAL.title, MULLIGAN.title, FORFEIT.title, FORFEIT.leaveTitle], 32);
  });
});

describe('every rule is the rule', () => {
  it('quotes the clocks it is played by', () => {
    const how = HOW.join(' ');
    expect(how).toContain(`${TURN_MS / 1000} seconds a turn`);
    expect(how).toContain(`inside ${MULLIGAN_MS / 1000} seconds`);
    expect(how).toContain(`${RECONNECT_GRACE_MS / 1000} seconds extra`);
    expect(how).toContain(`after ${GHOST_OFFER_MS / 1000} seconds`);
    expect(how).toContain(`${ABANDON_PENALTY} points more`);
    expect(FORFEIT.body).toContain(`${ABANDON_PENALTY} ladder points`);
  });

  it('deals the opening the page describes', () => {
    const deck = cardsFor([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const view = projectFor(createMatch({
      seed: 4, deckA: deck, deckB: deck, nameA: 'One', nameB: 'Two', rules: { id: 'standard', hp: 0, energy: 0, damage: 0 }, first: 'a',
    }), 'a');
    expect(HOW[0]).toMatch(/^10 cards a side, five to open with\./);
    expect(view.self.hand).toHaveLength(5);
  });

  // It said "New ones come off the top", and the bar shuffles the thrown ones in
  // before it draws: throw three back and one of them is in the hand again more
  // often than not.
  it('says a card thrown back can come back, which it can', () => {
    const deck = cardsFor([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const returned = Array.from({ length: 40 }, (_, seed) => {
      const start = createMatch({
        seed, deckA: deck, deckB: deck, nameA: 'One', nameB: 'Two', rules: { id: 'standard', hp: 0, energy: 0, damage: 0 }, first: 'a',
      });
      const toss = projectFor(start, 'a').self.hand.slice(0, 3).map((card) => card.instanceId);
      const { state } = applyIntent(start, { seat: 'a', intent: { type: 'mulligan', toss } });
      return projectFor(state, 'a').self.hand.some((card) => toss.includes(card.instanceId));
    }).filter(Boolean);
    expect(returned.length).toBeGreaterThan(20);
    expect(MULLIGAN.body).toMatch(/^Once only\. .*can come back\.$/);
  });

  // It said "one more attack" for a while, which reads as another swing.
  it('promises of a Rally what a Rally does', () => {
    const bear = { type: 'action', attack: 3, defense: 5, currentHp: 1 };
    const [after] = rallyField([bear]);
    expect(after.attack - bear.attack).toBe(1);
    expect(after.currentHp).toBe(bear.defense);
    expect(after.hasAttacked).toBe(bear.hasAttacked);
    for (const line of [HOW.find((row) => row.includes('Rally')), lines.rallyWords(4, MOMENTUM_MAX)]) {
      expect(line).toMatch(/\+1 attack and full health/);
    }
  });

  it('widens as the matchmaker does', () => {
    const [, step, every, cap] = /(\d+) points wider every (\d+) seconds, up to (\d+)\./.exec(QUEUE_WAIT.wider).map(Number);
    expect(ratingWindow(every * 1000) - ratingWindow(0)).toBe(step);
    expect(cap).toBe(WINDOW_CAP);
    expect(ratingWindow(1e9)).toBe(cap);
  });

  it('counts taunts and invites as the server does', () => {
    const { body } = latestFunction('pvp_rate');
    const budget = (action) => new RegExp(`'${action}' THEN v_max := (\\d+); v_window := (\\d+)`).exec(body).slice(1).map(Number);
    expect(budget('pvp_emote')).toEqual([EMOTE_BUDGET.count, EMOTE_BUDGET.seconds]);
    expect(budget('pvp_invite')).toEqual([INVITE_BUDGET.count, INVITE_BUDGET.minutes * 60]);
    expect(TABLE.tauntsAside).toContain(`${EMOTE_BUDGET.count} in ${EMOTE_BUDGET.seconds} seconds`);
    expect(CREATE_REFUSED.slow).toContain(`${INVITE_BUDGET.count} invites in ${INVITE_BUDGET.minutes} minutes`);
  });

  it('has a line for every way a match can end and an invite can be refused', () => {
    for (const reason of ['hp', 'fatigue', 'forfeit', 'timeout']) {
      expect(reasonLine(reason, true)).toBeTruthy();
      expect(reasonLine(reason, false)).toBeTruthy();
      expect(reasonLine(reason, true)).not.toBe(reasonLine(reason, false));
    }
    expect(reasonLine('something new', true)).toBe('');
    for (const code of ['missing', 'self', 'gang', 'taken', 'busy', 'slow']) expect(ACCEPT_REFUSED[code]).toBeTruthy();
    for (const code of ['gang', 'slow']) expect(CREATE_REFUSED[code]).toBeTruthy();
  });

  it('names the cards a deck may not hold, and how many more', () => {
    expect(unfieldableLine(['Duke'])).toBe('You cannot field Duke. Swap it out in the Deck Builder.');
    expect(unfieldableLine(['Duke', 'Earl'])).toBe('You cannot field Duke and Earl. Swap them out in the Deck Builder.');
    expect(unfieldableLine(['Duke', 'Earl', 'Baron'])).toBe('You cannot field Duke and 2 more. Swap them out in the Deck Builder.');
  });

  it('counts a wait in minutes and seconds', () => {
    expect([0, 9_999, 61_000, -4, undefined].map(waitWords)).toEqual(['0:00', '0:09', '1:01', '0:00', '0:00']);
  });

  it('has a taunt to say', () => expect(TAUNTS.length).toBeGreaterThan(3));
});
