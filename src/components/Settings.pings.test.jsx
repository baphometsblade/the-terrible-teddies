import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: { rpc: vi.fn(), auth: { signOut: vi.fn() } },
}));
vi.mock('@/lib/cloudSave', async (importOriginal) => ({
  ...(await importOriginal()),
  saveNow: vi.fn(),
}));
vi.mock('@/lib/push/client', () => ({
  browserCanPush: vi.fn(),
  disablePushSubscription: vi.fn(),
  enablePushSubscription: vi.fn(),
  loadNotificationPrefs: vi.fn(),
  needsHomeScreen: vi.fn(),
  pushConfigured: vi.fn(),
  releasePushForSignOut: vi.fn(),
  saveNotificationPrefs: vi.fn(),
}));

import Settings from './Settings';
import { latestFunction, latestFunctions, wiredFunctions } from '@/lib/migrationSql';
import {
  browserCanPush, disablePushSubscription, enablePushSubscription, loadNotificationPrefs,
  needsHomeScreen, pushConfigured, saveNotificationPrefs,
} from '@/lib/push/client';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// What each Pings switch promises is a ping, so it has to be a ping something
// sends. This holds the switches Settings draws to the SQL that sends them:
//
//   switch -> the account's column it shows (found by loading a save with that
//             column off and seeing which switch goes dark)
//   column -> the kinds of ping that column turns off (push_kind_on's CASE)
//   kind   -> the functions that enqueue it (a body that calls push_enqueue
//             and names the kind), counted only if something runs them
//             (wiredFunctions: the game or an edge function calls it, a
//             trigger on a table that is written, a call from one of those)
//
// Your turn was a switch with no sender: push_your_turn has no caller, so the
// row saved a choice and changed nothing. It is gone, and this test is what
// brings it back: the day a match function calls push_your_turn, the column
// has a sender and no switch, and the failure says to add the switch again.
//
// A kind is judged by its function, not by the branch inside it: the trigger
// that raises `accept_challenge` also raises the two dares, so it counts as
// sent although only accept_friend_challenge sets that status and nothing
// calls it. The Dares line is held to that separately, below.

const PUSH_ENQUEUE_CALL = /\bpublic\.push_enqueue\s*\(/;

// push_kind_on: WHEN p_kind = 'friends_online' THEN p.friends_online
//               WHEN p_kind IN ('challenge_live', ...) THEN p.challenges
const KINDS_BY_COLUMN = (() => {
  const byColumn = new Map();
  const body = latestFunction('push_kind_on').body;
  for (const [, one, many, column] of body.matchAll(/WHEN\s+p_kind\s*(?:=\s*'(\w+)'|IN\s*\(([^)]*)\))\s*THEN\s+p\.(\w+)/gi)) {
    const kinds = one ? [one] : [...many.matchAll(/'(\w+)'/g)].map((match) => match[1]);
    byColumn.set(column, [...(byColumn.get(column) ?? []), ...kinds]);
  }
  return byColumn;
})();
const COLUMNS = [...KINDS_BY_COLUMN.keys()];
const KINDS = [...KINDS_BY_COLUMN.values()].flat();

const ENQUEUERS = [...latestFunctions()].filter(([, definition]) => PUSH_ENQUEUE_CALL.test(definition.body));
const WIRED = wiredFunctions();
const sendersOf = (kind) => ENQUEUERS
  .filter(([name, definition]) => definition.body.includes(`'${kind}'`) && WIRED.has(name))
  .map(([name]) => name);

// What my_notification_prefs answers for a player with pings on and nothing
// turned off.
const ALL_ON = {
  ok: true, enabled: true, friends_online: true, challenges: true, your_turn: true,
  quiet_enabled: true, quiet_start: 2, quiet_end: 8,
};

let host;
let root;

beforeEach(() => {
  enablePushSubscription.mockReset().mockResolvedValue({ ok: true });
  disablePushSubscription.mockReset().mockResolvedValue({ ok: true });
  loadNotificationPrefs.mockReset().mockResolvedValue(ALL_ON);
  saveNotificationPrefs.mockReset().mockResolvedValue({ ok: true });
  pushConfigured.mockReset().mockReturnValue(true);
  browserCanPush.mockReset().mockReturnValue(true);
  needsHomeScreen.mockReset().mockReturnValue(false);
  MotionGlobalConfig.skipAnimations = true;
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  MotionGlobalConfig.skipAnimations = false;
});

const open = async (prefs = {}) => {
  loadNotificationPrefs.mockResolvedValue({ ...ALL_ON, ...prefs });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<Settings onClose={vi.fn()} />); });
};

const press = async (element) => { await act(async () => { element.click(); }); };
const pingSwitches = () => [...host.querySelectorAll('[role="switch"][id^="ping-"]')];
const labelOf = (id) => host.querySelector(`#${id}-label`)?.textContent ?? id;
const lineOf = (id) => host.querySelector(`#${id}-desc`)?.textContent ?? '';

// What to say about one column, or null when its switch and its senders agree.
// `switches` are the labels of the switches that show the column; `senders`
// maps each of its kinds that something sends to the functions that send it.
const complaint = ({ column, kinds, switches, senders }) => {
  if (switches.length > 0 && senders.size === 0) {
    return `Settings draws "${switches.join('", "')}" for ${column}, a promise of ${kinds.join(', ')}, and nothing `
      + 'sends any of them: no function that enqueues one is called by the game, an edge function, the scheduler or '
      + 'a trigger on a table that is written. Remove the switch.';
  }
  if (switches.length === 0 && senders.size > 0) {
    const names = [...senders].map(([kind, functions]) => `${kind} (by ${functions.join(', ')})`).join(', ');
    return `${names} ${senders.size === 1 ? 'is' : 'are'} sent, but nothing in Settings turns ${column} off: `
      + 'this kind is sent now: add its switch back.';
  }
  return null;
};

describe('the complaint', () => {
  it('says to remove a switch whose kinds nothing sends', () => {
    expect(complaint({ column: 'your_turn', kinds: ['your_turn'], switches: ['Your turn'], senders: new Map() }))
      .toMatch(/"Your turn" for your_turn, a promise of your_turn, and nothing sends any of them.*Remove the switch\.$/);
  });

  it('says to add a switch back for a kind that is sent now', () => {
    const senders = new Map([['your_turn', ['pvp_commit']]]);
    expect(complaint({ column: 'your_turn', kinds: ['your_turn'], switches: [], senders }))
      .toMatch(/your_turn \(by pvp_commit\) is sent, but nothing in Settings turns your_turn off: this kind is sent now: add its switch back\.$/);
  });

  it('has nothing to say when the switch and the sender agree', () => {
    const senders = new Map([['friends_online', ['report_presence']]]);
    expect(complaint({ column: 'friends_online', kinds: ['friends_online'], switches: ['They walked in'], senders })).toBeNull();
    expect(complaint({ column: 'your_turn', kinds: ['your_turn'], switches: [], senders: new Map() })).toBeNull();
  });
});

describe('every Pings switch is one something sends', () => {
  it('reads the SQL: three columns, each with kinds, and every enqueuer says which kind it sends', () => {
    expect([...COLUMNS].sort()).toEqual(['challenges', 'friends_online', 'your_turn']);
    expect(ENQUEUERS.length).toBeGreaterThan(0);
    // A function that enqueues a kind this test cannot read would be a sender
    // it silently misses.
    for (const [name, definition] of ENQUEUERS) {
      expect(KINDS.filter((kind) => definition.body.includes(`'${kind}'`)), `${name} enqueues a kind push_kind_on does not know`)
        .not.toHaveLength(0);
    }
  });

  it.each(COLUMNS)('has a switch for %s exactly when something sends its kinds', async (column) => {
    // The account's column is off and the others are on: the switch that
    // shows it is the one that reads unchecked.
    await open({ [column]: false });
    const switches = pingSwitches()
      .filter((element) => element.getAttribute('aria-checked') === 'false')
      .map((element) => labelOf(element.id));

    const kinds = KINDS_BY_COLUMN.get(column);
    const senders = new Map(kinds.map((kind) => [kind, sendersOf(kind)]).filter(([, functions]) => functions.length > 0));
    expect(complaint({ column, kinds, switches, senders })).toBeNull();
  });
});

describe('pings that cannot be read', () => {
  it.each([
    ['failed', 'The bar could not read your pings. Nothing has changed.'],
    ['unavailable', 'Pings are not open on this server yet.'],
  ])('says so, and asks again when it is pressed (%s)', async (reason, line) => {
    loadNotificationPrefs.mockResolvedValue({ ok: false, reason });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(<Settings onClose={vi.fn()} />); });
    expect(host.textContent).toContain(line);
    expect(host.textContent).not.toContain('Checking the bell.');
    expect(pingSwitches()).toHaveLength(0);

    loadNotificationPrefs.mockRejectedValueOnce(new Error('gone'));
    const again = () => [...host.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Try again');
    await press(again());
    expect(host.textContent).toContain('The bar could not read your pings.');

    loadNotificationPrefs.mockResolvedValue(ALL_ON);
    await press(again());
    expect(again()).toBeUndefined();
    expect(pingSwitches().length).toBeGreaterThan(0);
  });
});

describe('the Your turn row', () => {
  it.each([true, false])('is not in Settings, whatever the account has stored for it (%s)', async (stored) => {
    await open({ your_turn: stored });
    expect(host.querySelector('#ping-turn')).toBeNull();
    expect(host.textContent).not.toMatch(/your turn|in the background/i);
  });

  it('is still saved as the account had it, so a stored off survives the day a match sends one', async () => {
    await open({ your_turn: false });
    await press(host.querySelector('#ping-online'));
    expect(saveNotificationPrefs).toHaveBeenCalledTimes(1);
    expect(saveNotificationPrefs.mock.calls[0][0]).toMatchObject({
      enabled: true, friendsOnline: false, challenges: true, yourTurn: false,
    });
  });

  it('is saved on when it was never turned off', async () => {
    await open();
    await press(host.querySelector('#ping-challenge'));
    expect(saveNotificationPrefs.mock.calls[0][0]).toMatchObject({ challenges: false, yourTurn: true });
  });
});

describe('the Dares line', () => {
  // What the line promises, as the kinds that would have to be sent for it to
  // be true. The line names a dare and a friend request answered, and nothing
  // else.
  const PROMISES = [
    [/dares you/, ['challenge_live', 'challenge_ghost']],
    [/friend request/, ['accept_request']],
  ];

  it('promises only what is sent', async () => {
    await open();
    const line = lineOf('ping-challenge');
    for (const [words, kinds] of PROMISES) {
      expect(line).toMatch(words);
      for (const kind of kinds) {
        expect(sendersOf(kind), `"${line}" promises ${kind}, which nothing sends`).not.toHaveLength(0);
      }
    }
  });

  it('does not promise a dare picked up, which nothing sends', async () => {
    await open();
    // The old line, "A challenge, or someone saying yes.", could be heard as a
    // dare accepted. accept_friend_challenge is the only thing that accepts
    // one, and no code calls it.
    expect(lineOf('ping-challenge')).not.toMatch(/saying yes|pick(?:s|ed)? up|accept(?:s|ed)? (?:a|your|the) dare/i);
    expect(
      WIRED.has('accept_friend_challenge'),
      'accept_friend_challenge is called now, so a dare picked up is sent: the Dares line can say so (and this test can go)',
    ).toBe(false);
  });

  it('is one short line, in the House voice', async () => {
    await open();
    const line = lineOf('ping-challenge');
    expect(line.length).toBeLessThanOrEqual(60);
    expect(line).toMatch(/^[A-Z].*\.$/);
    expect(line).not.toMatch(/!/);
  });
});
