// What a refusal says, held to the server that refuses.
//
// The server answers one reason code in several unrelated places, and the
// client used to put one sentence on each code. 'capped' alone is a follow
// limit, a full gang, the cup, two ladder windows and an invite's uses, and it
// said "You two have fought enough this week." to a player who followed too
// many people. These tests read the migrations (src/lib/migrationSql.js: the
// newest definition of each function) and fail when a line stops being true of
// the place it is shown, when a figure in a line is not the one the SQL holds,
// or when the server learns to refuse somewhere nobody has worded.

import { describe, expect, it, vi } from 'vitest';
import {
  callsIn, latestFunction, latestFunctions, reasonsIn, sourceOf,
} from '../migrationSql.js';
import {
  SOCIAL_CONTEXT_REASONS, SOCIAL_LIMITS, SOCIAL_REASONS, reasonText,
} from './client.js';
import { REFERRAL_BONUS, REFERRAL_CAP } from './room.js';

vi.mock('../supabase.js', () => ({ supabase: { rpc: vi.fn() } }));

const CLIENT_SOURCE = sourceOf('src/lib/social/client.js');
const ROOM_SOURCE = sourceOf('src/components/SocialRoom.jsx');

// Where each context asks: the RPCs whose answers it words.
const ASKS = {
  follow: ['follow_player'],
  gang: ['join_gang'],
  cup: ['draw_cup'],
  forfeit: ['forfeit_open_match'],
  'ladder-queue': ['draw_ghost'],
  'ladder-challenge': ['open_challenge', 'challenge_friend'],
  referral: ['redeem_referral'],
  invite: ['redeem_friend_invite'],
};

const functions = latestFunctions();

// Every reason a function can answer, the functions it calls included: the
// ladder's caps are in ladder_issue, which draw_ghost, open_challenge and
// challenge_friend all go through.
const reasonsOf = (name, seen = new Set()) => {
  const fn = functions.get(name);
  if (!fn || seen.has(name)) return new Set();
  seen.add(name);
  const reasons = reasonsIn(fn.body);
  for (const callee of callsIn(fn.body)) {
    for (const reason of reasonsOf(callee, seen)) reasons.add(reason);
  }
  return reasons;
};

const capFrom = (text, what) => {
  const found = /\bv_(?:n|played|uses)\s*>=\s*(\d+)\s+THEN\s+RETURN[^;]*'capped'/.exec(text);
  expect(found, `${what} no longer refuses at a count`).not.toBeNull();
  return Number(found[1]);
};

// What ladder_issue holds each kind of ticket to: the text of the queue's
// branch and of the challenge's.
const ladderBranches = () => {
  const found = /IF\s+p_kind\s*=\s*'queue'\s+THEN([\s\S]*?)\bELSE\b([\s\S]*?)social_rate_limit\(\s*'social_ticket'/
    .exec(latestFunction('ladder_issue').body);
  expect(found, 'ladder_issue no longer splits queue from challenge').not.toBeNull();
  return { queue: found[1], challenge: found[2] };
};

const lines = () => Object.entries(SOCIAL_CONTEXT_REASONS)
  .flatMap(([context, table]) => Object.entries(table).map(([reason, line]) => ({ context, reason, line })));

describe('the figures in the lines are the ones the SQL holds', () => {
  it('names each cap at the count the server refuses at', () => {
    const sql = {
      follows: capFrom(latestFunction('follow_player').body, 'follow_player'),
      gangMembers: capFrom(latestFunction('join_gang').body, 'join_gang'),
      cupDances: capFrom(latestFunction('draw_cup').body, 'draw_cup'),
      queueFights: capFrom(ladderBranches().queue, 'ladder_issue (queue)'),
      dailyDares: capFrom(ladderBranches().challenge, 'ladder_issue (challenge)'),
      inviteUses: capFrom(latestFunction('redeem_friend_invite').body, 'redeem_friend_invite'),
    };
    const tries = /WHEN\s+'social_invite_take'\s+THEN\s+v_max\s*:=\s*(\d+);\s*v_window\s*:=\s*(\d+)/
      .exec(latestFunction('social_rate_limit').body);
    expect(tries, 'social_rate_limit no longer holds a limit for taking an invite').not.toBeNull();
    sql.inviteTries = Number(tries[1]);
    expect(SOCIAL_LIMITS).toEqual(sql);

    // And the line says the figure the SQL holds, not only a constant that
    // happens to match it today.
    const said = (context, reason) => SOCIAL_CONTEXT_REASONS[context][reason];
    expect(said('follow', 'capped')).toContain(` ${sql.follows} `);
    expect(said('gang', 'capped')).toContain(` ${sql.gangMembers}.`);
    expect(said('cup', 'capped')).toContain(` ${sql.cupDances} `);
    expect(said('ladder-queue', 'capped')).toContain(` ${sql.queueFights} `);
    expect(said('ladder-challenge', 'capped')).toContain(` ${sql.dailyDares} `);
    expect(said('invite', 'capped')).toContain(` ${sql.inviteUses} `);
    expect(said('invite', 'slow')).toContain(` ${sql.inviteTries} `);
  });

  it('says "or more" of the follows, because a friend is made without counting them', () => {
    // follow_player refuses at the cap, but accepting a friend request and
    // befriending a login follow without looking at the count, so a player can
    // hold more than the cap and be refused at it all the same: the line is
    // true at any count from the cap up, and names no exact one.
    for (const name of ['respond_friend', 'social_befriend']) {
      const { body } = latestFunction(name);
      expect(body, `${name} no longer follows`).toMatch(/INSERT\s+INTO\s+public\.follows/i);
      expect(body, `${name} now counts follows: the follow line can name the number`).not.toMatch(/\bcount\s*\(/i);
    }
    expect(SOCIAL_CONTEXT_REASONS.follow.capped).toMatch(new RegExp(`\\b${SOCIAL_LIMITS.follows} players or more\\b`));
  });

  it('says "this week" and "a day" only where the window is one', () => {
    // The ladder's season is the ISO week, in UTC.
    expect(latestFunction('ladder_season_id').body).toMatch(/'IYYY'[\s\S]*'-W'[\s\S]*'IW'/);
    const { queue, challenge } = ladderBranches();
    expect(queue).toMatch(/status\s*=\s*'reported'/);
    expect(queue).toMatch(/season_id\s*=\s*v_season/);
    expect(latestFunction('draw_cup').body).toMatch(/kind\s*=\s*'cup'\s+AND\s+season_id\s*=\s*v_season/);
    // A challenge is counted over a rolling day, whatever became of the ticket.
    expect(challenge).toMatch(/INTERVAL\s+'1 day'/);
    expect(challenge).not.toMatch(/status\s*=/);
    expect(SOCIAL_CONTEXT_REASONS['ladder-challenge'].capped).toMatch(/in a day/);
    expect(SOCIAL_CONTEXT_REASONS['ladder-challenge'].capped).not.toMatch(/today|tomorrow|midnight/);
    // Taking an invite is ten tries in 24 hours, from the first.
    const window = /WHEN\s+'social_invite_take'\s+THEN\s+v_max\s*:=\s*\d+;\s*v_window\s*:=\s*(\d+)/
      .exec(latestFunction('social_rate_limit').body);
    expect(Number(window[1])).toBe(86400);
    expect(SOCIAL_CONTEXT_REASONS.invite.slow).toMatch(/a day/);
  });

  // The Room says what a referral code pays, how often, and what has to come
  // first (Referral codes), so each of those is the function's.
  it('says of a referral code what redeem_referral does with one', () => {
    const { body } = latestFunction('redeem_referral');
    const paid = [...body.matchAll(/ladder_bonus\(\s*v_(\w+)\s*,\s*(\d+)\s*\)/g)].map(([, who, n]) => [who, Number(n)]);
    expect(paid).toEqual([['uid', REFERRAL_BONUS], ['who', REFERRAL_BONUS]]);
    const cap = /IF\s+v_n\s*<\s*(\d+)\s+THEN\s+v_theirs\s*:=/.exec(body);
    expect(Number(cap?.[1])).toBe(REFERRAL_CAP);
    expect(body).toMatch(/v_season\s*:=\s*public\.ladder_season_id\(/);
    expect(body).toMatch(/referee\s*=\s*v_uid\)\s+THEN\s+RETURN[^;]*'used'/);
    expect(body).toMatch(/status\s*=\s*'reported'\s*\)\s+THEN\s+RETURN[^;]*'play'/);
    expect(ROOM_SOURCE).toMatch(/They finish a ladder fight, then type your code in here\. You both get up to \{REFERRAL_BONUS\} rating\. A player cashes one code, once, and yours pays you \{REFERRAL_CAP\} times a week\./);
  });

  it('names the controls the lines point at as the screen does', () => {
    // "Drop some first" is the Room's own button, and the cup's unit is its dance.
    expect(SOCIAL_CONTEXT_REASONS.follow.capped).toMatch(/\bDrop some first\b/);
    expect(ROOM_SOURCE).toMatch(/>Drop<\/button>/);
    expect(SOCIAL_CONTEXT_REASONS.cup.capped).toMatch(/\bdances\b/);
    expect(ROOM_SOURCE).toMatch(/\bdances this week\b/);
  });
});

describe('every line is a refusal the server can give where it is shown', () => {
  it('words each context for the RPCs it is used with, and every context is asked somewhere', () => {
    expect(Object.keys(SOCIAL_CONTEXT_REASONS).sort()).toEqual(Object.keys(ASKS).sort());
    for (const { context, reason } of lines()) {
      const answers = ASKS[context].flatMap((rpc) => [...reasonsOf(rpc)]);
      expect(answers, `${context} words '${reason}', which ${ASKS[context].join(' or ')} never answers`).toContain(reason);
    }
  });

  it('gives every place the server can say "capped" a line of its own', () => {
    // The RPCs this client calls, by name, and which of them can come back
    // capped. A new one means a new context here, or the player is told
    // something that is only true somewhere else.
    const called = [...CLIENT_SOURCE.matchAll(/\b(?:call|rowsOf|rpc)\(\s*'(\w+)'/g)].map((match) => match[1]);
    const capped = [...new Set(called)].filter((name) => reasonsOf(name).has('capped'));
    expect(capped.length).toBeGreaterThan(0);
    const worded = new Set(Object.values(ASKS).flat());
    for (const name of capped) {
      expect(worded.has(name), `${name} can answer 'capped' and no context words it`).toBe(true);
    }
    for (const [context, rpcs] of Object.entries(ASKS)) {
      if (rpcs.some((name) => reasonsOf(name).has('capped'))) {
        expect(SOCIAL_CONTEXT_REASONS[context].capped, `${context} needs its own 'capped'`).toEqual(expect.any(String));
      }
    }
  });

  it('never gives two places the same sentence, nor the shared one', () => {
    const capped = Object.values(SOCIAL_CONTEXT_REASONS).map((table) => table.capped).filter(Boolean);
    expect(capped.length).toBe(6);
    expect(new Set([...capped, SOCIAL_REASONS.capped]).size).toBe(capped.length + 1);
    const all = lines().map((entry) => entry.line);
    expect(new Set(all).size).toBe(all.length);
    for (const { context, reason, line } of lines()) {
      expect(line, `${context}/${reason} repeats the shared line`).not.toBe(SOCIAL_REASONS[reason]);
    }
  });

  it('keeps the fighting sentence to the two places that are about fights', () => {
    for (const { context, reason, line } of lines()) {
      if (reason === 'capped' && !context.startsWith('ladder-')) {
        expect(line, `${context} is not about fights`).not.toMatch(/\bfought\b|\bfights?\b/i);
      }
    }
    expect(SOCIAL_REASONS.capped).not.toMatch(/\bfought\b|\bfights?\b|\bweek\b/i);
  });
});

describe('the House voice', () => {
  it('is plain: whole sentences, no shouting, no exclamation marks', () => {
    for (const { context, reason, line } of lines()) {
      const where = `${context}/${reason}: "${line}"`;
      expect(line, where).toMatch(/[.]$/);
      expect(line, where).not.toMatch(/!/);
      expect(line, where).not.toMatch(/\b[A-Z]{2,}\b/);
      expect(line.length, where).toBeLessThanOrEqual(100);
    }
  });
});

describe('reasonText', () => {
  it('uses the shared line when the caller does not say where it asked', () => {
    for (const [reason, line] of Object.entries(SOCIAL_REASONS)) {
      expect(reasonText({ ok: false, reason })).toBe(line);
    }
  });

  it('words a code for the place it was asked, and leaves the rest of the place alone', () => {
    expect(reasonText({ ok: false, reason: 'capped' }, 'follow')).toBe(SOCIAL_CONTEXT_REASONS.follow.capped);
    expect(reasonText({ ok: false, reason: 'capped' }, 'gang')).toBe(SOCIAL_CONTEXT_REASONS.gang.capped);
    expect(reasonText({ ok: false, reason: 'missing' }, 'gang')).toBe('No gang wears that tag.');
    expect(reasonText({ ok: false, reason: 'missing' }, 'invite')).toBe(SOCIAL_CONTEXT_REASONS.invite.missing);
    // A code the place does not word is the shared line, not a gap.
    expect(reasonText({ ok: false, reason: 'in' }, 'gang')).toBe(SOCIAL_REASONS.in);
    expect(reasonText({ ok: false, reason: 'slow' }, 'follow')).toBe(SOCIAL_REASONS.slow);
    expect(reasonText({ ok: false, reason: 'missing' }, 'follow')).toBe(SOCIAL_REASONS.missing);
  });

  it('falls back as it always did for what it does not know', () => {
    expect(reasonText({ ok: false, reason: 'capped' }, 'no-such-place')).toBe(SOCIAL_REASONS.capped);
    expect(reasonText({ ok: false, reason: 'from-a-newer-server' }, 'gang')).toBe(SOCIAL_REASONS.unreachable);
    expect(reasonText({ ok: false, reason: 'from-a-newer-server' })).toBe(SOCIAL_REASONS.unreachable);
    expect(reasonText({ ok: false })).toBe(SOCIAL_REASONS.unreachable);
    expect(reasonText(null, 'follow')).toBe(SOCIAL_REASONS.unreachable);
    expect(reasonText(undefined)).toBe(SOCIAL_REASONS.unreachable);
  });

  it("says the server's own message first, in any place", () => {
    const result = { ok: false, reason: 'server', message: 'Deck must be 10 cards' };
    expect(reasonText(result)).toBe('Deck must be 10 cards');
    expect(reasonText(result, 'follow')).toBe('Deck must be 10 cards');
    expect(reasonText({ ...result, reason: 'capped' }, 'gang')).toBe('Deck must be 10 cards');
  });

  it('reads only the tables\' own entries, whatever a server or a caller sends', () => {
    // A bare lookup answers "constructor" with the function every object has.
    for (const word of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(reasonText({ ok: false, reason: word })).toBe(SOCIAL_REASONS.unreachable);
      expect(reasonText({ ok: false, reason: word }, 'follow')).toBe(SOCIAL_REASONS.unreachable);
      expect(reasonText({ ok: false, reason: 'capped' }, word)).toBe(SOCIAL_REASONS.capped);
    }
  });

  it('cannot be edited from outside', () => {
    expect(Object.isFrozen(SOCIAL_CONTEXT_REASONS)).toBe(true);
    for (const table of Object.values(SOCIAL_CONTEXT_REASONS)) expect(Object.isFrozen(table)).toBe(true);
    expect(Object.isFrozen(SOCIAL_LIMITS)).toBe(true);
  });
});
