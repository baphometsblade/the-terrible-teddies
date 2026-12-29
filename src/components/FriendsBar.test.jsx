import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What the server says, in the order FriendsBar asks. `flags` is which logins
// the project has switched on; `mine` is what this player has linked; `pals`
// sit with them; `blocked` is the answer to list_blocked_players, which on a
// server that predates it is "unavailable".
const server = vi.hoisted(() => ({
  flags: {}, mine: {}, found: [], pals: [], blocked: { unavailable: true, rows: [] },
}));
vi.mock('@/lib/social/client', () => ({
  blockPlayer: vi.fn(),
  challengeFriend: vi.fn(),
  createFriendInvite: vi.fn(),
  findPlayers: vi.fn(() => Promise.resolve({ ok: true, rows: server.found })),
  loadBlockedPlayers: vi.fn(() => Promise.resolve(server.blocked)),
  loadFriendRequests: vi.fn(() => Promise.resolve({ rows: [] })),
  loadFriends: vi.fn(() => Promise.resolve({ rows: server.pals })),
  loadSuggestions: vi.fn(() => Promise.resolve({ rows: [] })),
  reasonText: vi.fn(() => 'unavailable'),
  removeFriend: vi.fn(),
  reportPlayer: vi.fn(),
  requestFriend: vi.fn(),
  respondFriend: vi.fn(),
  setAppearOffline: vi.fn(),
  unblockPlayer: vi.fn(),
}));
vi.mock('@/lib/social/links', () => ({
  linkPlatform: vi.fn(),
  loadAuthProviders: vi.fn(() => Promise.resolve(server.flags)),
  loadMyLinks: vi.fn(() => Promise.resolve(server.mine)),
  unlinkPlatform: vi.fn(),
}));
vi.mock('@/lib/social/presence', () => ({ subscribePresence: vi.fn(() => () => {}) }));

// The feature flags, as src/lib/featureFlags.js keeps them: `cached` is what
// the device already holds when the bar mounts (flagEnabled reads it), and
// loadFeatureFlags brings `answer` into it once `gate` lets the request
// through. A request that fails (`fail`) leaves the cache as it was, which is
// what the real one does. Nothing here is a clock: a test opens the gate.
const flags = vi.hoisted(() => ({ cached: {}, answer: {}, fail: false, gate: null }));
vi.mock('@/lib/featureFlags', () => ({
  flagEnabled: vi.fn((key, fallback = false) => (
    Object.prototype.hasOwnProperty.call(flags.cached, key) ? flags.cached[key] === true : fallback
  )),
  loadFeatureFlags: vi.fn(() => (flags.gate || Promise.resolve()).then(() => {
    if (!flags.fail) flags.cached = { ...flags.answer };
    return flags.cached;
  })),
}));

import FriendsBar from './FriendsBar';
import { HANDLES_FLAG, LIVE_DARE_NOTICE, handleVisibility } from '@/lib/social/friends';
import {
  blockPlayer, challengeFriend, findPlayers, loadBlockedPlayers, loadFriends, reasonText, reportPlayer, unblockPlayer,
} from '@/lib/social/client';
import { flagEnabled, loadFeatureFlags } from '@/lib/featureFlags';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;

beforeEach(() => {
  flags.cached = {};
  flags.answer = {};
  flags.fail = false;
  flags.gate = null;
  vi.mocked(flagEnabled).mockClear();
  vi.mocked(loadFeatureFlags).mockClear();
  server.flags = { discord: false, x: false };
  server.mine = { ok: true, discord: { linked: false }, x: { linked: false }, appear_offline: false };
  server.found = [];
  server.pals = [];
  server.blocked = { unavailable: true, rows: [] };
  // Calls, not implementations: the mocks below are set per test.
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  host.remove();
  // Bare mocks keep an implementation a test gave them until it is taken away.
  vi.mocked(blockPlayer).mockReset();
  vi.mocked(unblockPlayer).mockReset();
  vi.mocked(reportPlayer).mockReset();
});

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  }
};
// The bar says what it did through the ladder's own line (SocialHouse, which
// draws it outside the part that scrolls). This is that line.
const Ladder = () => {
  const [notice, setNotice] = useState(null);
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      <FriendsBar onStartBrawl={() => {}} setNotice={setNotice} />
    </>
  );
};
const open = async () => {
  await act(async () => { root.render(<Ladder />); });
  await flush();
};
const paragraphs = () => [...host.querySelectorAll('p')].map((p) => p.textContent.trim());

// Linking a login puts a handle where pals can read it, so the screen that
// offers the link says who can, in the words the rule is kept in. What it says
// about strangers is the migrated find_players' rule, and the server says it
// has that (the handles_for_pals flag) or the line says less.
describe('who can see a linked handle, said where the logins are linked', () => {
  beforeEach(() => { flags.answer = { [HANDLES_FLAG]: true }; });

  it('says it for both logins when both are on', async () => {
    server.flags = { discord: true, x: true };
    await open();
    const line = handleVisibility({ discord: true, x: true, masked: true });
    expect(paragraphs()).toContain(line);
    expect(line).toMatch(/Pals can see/);
    expect(line).toMatch(/Discord handle only by typing all of it/);
    expect(line).toMatch(/X handle is for pals only/);
  });

  it('says only what is true of Discord when that is the one on offer', async () => {
    server.flags = { discord: true, x: false };
    await open();
    expect(paragraphs()).toContain(handleVisibility({ discord: true, x: false, masked: true }));
    expect(paragraphs().join(' ')).not.toMatch(/\bX handle\b/);
  });

  it('says only what is true of X when that is the one on offer', async () => {
    server.flags = { discord: false, x: true };
    await open();
    const line = handleVisibility({ discord: false, x: true, masked: true });
    expect(paragraphs()).toContain(line);
    expect(line).not.toMatch(/Discord/);
  });

  it('keeps saying it for a login that is linked and no longer on offer', async () => {
    server.flags = { discord: false, x: false };
    server.mine = { ok: true, discord: { linked: true, name: 'bea.bear' }, x: { linked: false }, appear_offline: false };
    await open();
    expect(paragraphs()).toContain(handleVisibility({ discord: true, x: false, masked: true }));
  });

  it('has nothing to say when there is no login to link', async () => {
    await open();
    expect(paragraphs()).toContain('Discord and X are not on this bar yet.');
    expect(paragraphs().some((text) => /Pals can see/.test(text))).toBe(false);
  });
});

// The client deploys the moment it is merged and the migration only when the
// owner applies it, so for a while the server still answers every search with
// both handles. A sentence about what a stranger can find would then be a false
// privacy promise, and the line says only that pals can see the handle.
describe('who can see a linked handle, before the server says it keeps them from strangers', () => {
  const ABOUT_STRANGERS = /only by typing|for pals only|Nobody else|nobody|never|cannot/i;
  const handleLines = () => paragraphs().filter((text) => /^Pals can see/.test(text));

  it('says only that pals can see them when the server has no such flag', async () => {
    server.flags = { discord: true, x: true };
    flags.answer = { consent_banner: true };
    await open();
    expect(handleLines()).toEqual(['Pals can see the handles you link.']);
  });

  it('says only that pals can see them when the flag is off', async () => {
    server.flags = { discord: true, x: true };
    flags.answer = { [HANDLES_FLAG]: false };
    await open();
    expect(handleLines()).toEqual(['Pals can see the handles you link.']);
  });

  it('says only that pals can see them when the flags request fails', async () => {
    server.flags = { discord: true, x: true };
    flags.answer = { [HANDLES_FLAG]: true };
    flags.fail = true;
    await open();
    expect(loadFeatureFlags).toHaveBeenCalledTimes(1);
    expect(handleLines()).toEqual(['Pals can see the handles you link.']);
  });

  it('says it in the singular when one login is on offer', async () => {
    server.flags = { discord: false, x: true };
    await open();
    expect(handleLines()).toEqual(['Pals can see the handle you link.']);
    act(() => root.unmount());
    root = createRoot(host);
    server.flags = { discord: true, x: false };
    await open();
    expect(handleLines()).toEqual(['Pals can see the handle you link.']);
  });

  it('says nothing about what a stranger can find, anywhere on the screen', async () => {
    server.flags = { discord: true, x: true };
    server.mine = { ok: true, discord: { linked: true, name: 'bea.bear' }, x: { linked: false }, appear_offline: false };
    await open();
    for (const text of paragraphs()) expect(text).not.toMatch(ABOUT_STRANGERS);
  });

  it('shows the short line until the flag arrives, and the full one after', async () => {
    server.flags = { discord: true, x: true };
    flags.answer = { [HANDLES_FLAG]: true };
    let release;
    flags.gate = new Promise((resolve) => { release = resolve; });
    await open();
    const short = 'Pals can see the handles you link.';
    const full = handleVisibility({ discord: true, x: true, masked: true });
    expect(handleLines()).toEqual([short]);

    await act(async () => { release(); });
    await flush();
    expect(handleLines()).toEqual([full]);
    expect(full).toMatch(ABOUT_STRANGERS);
  });

  it('starts from the flag the device already holds, and does not wait for the request', async () => {
    server.flags = { discord: true, x: true };
    flags.cached = { [HANDLES_FLAG]: true };
    flags.fail = true;
    flags.gate = new Promise(() => {});
    await open();
    expect(flagEnabled).toHaveBeenCalledWith(HANDLES_FLAG, false);
    expect(handleLines()).toEqual([handleVisibility({ discord: true, x: true, masked: true })]);
  });

  it('stops listening for the flag when the bar goes away', async () => {
    server.flags = { discord: true, x: true };
    flags.answer = { [HANDLES_FLAG]: true };
    let release;
    flags.gate = new Promise((resolve) => { release = resolve; });
    await open();
    expect(flagEnabled).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => { release(); });
    await flush();
    // The answer came to nobody: it was not read into a bar that is gone.
    expect(flagEnabled).toHaveBeenCalledTimes(1);
  });
});

describe('searching for a pal', () => {
  it('asks for all of a Discord handle, and has room for the longest there is', async () => {
    await open();
    const input = host.querySelector('#pal-search');
    expect(input.closest('label').textContent).toMatch(/^A name, or a whole Discord handle/);
    expect(Number(input.getAttribute('maxlength'))).toBe(32);
  });

  it('shows a Discord handle only on the row the server sent one for', async () => {
    server.found = [
      { user_id: 'u1', username: 'Beatrix', discord_name: 'bea.rix.bear', relation: 'none' },
      { user_id: 'u2', username: 'Beatrice', discord_name: null, relation: 'none' },
    ];
    await open();
    const input = host.querySelector('#pal-search');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      set.call(input, 'bea.rix.bear');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const find = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Find them');
    await act(async () => { find.click(); });
    await flush();
    const rows = [...host.querySelectorAll('ul li')].map((li) => li.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('bea.rix.bear');
    expect(rows[1]).not.toMatch(/bea\./);
  });

  // The server answers 'missing' for a search it will not run: under two
  // characters, or over its cap, which on a server that predates the
  // 32-character handles is 24, so a long handle typed whole finds nobody there.
  // The line for 'missing' elsewhere is about dare codes.
  it('says nobody is there when the server will not run the search, not that a challenge is missing', async () => {
    vi.mocked(findPlayers).mockImplementationOnce(() => Promise.resolve({ ok: false, reason: 'missing', rows: [] }));
    await open();
    const input = host.querySelector('#pal-search');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      set.call(input, 'a.handle.of.twenty.eight.chr');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const find = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Find them');
    await act(async () => { find.click(); });
    await flush();
    expect(host.querySelector('[role="status"]').textContent).toBe('Nobody by that name is in the bar.');
    expect(host.querySelectorAll('ul li')).toHaveLength(0);
  });

  it('still says what the server said for any other refusal', async () => {
    vi.mocked(findPlayers).mockImplementationOnce(() => Promise.resolve({ ok: false, reason: 'slow', rows: [] }));
    await open();
    const find = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Find them');
    await act(async () => { find.click(); });
    await flush();
    // The stand-in for reasonText answers 'unavailable' for everything.
    expect(host.querySelector('[role="status"]').textContent).toBe('unavailable');
  });
});

// A live dare records a row and pings the friend. Nothing opens a room from it,
// and the line under the button used to say a room was booked.
describe('a live dare', () => {
  it('says what happened: on file, nothing starts, pings only if they are on', async () => {
    vi.mocked(loadFriends).mockImplementationOnce(() => Promise.resolve({
      rows: [{ user_id: 'u1', username: 'Beatrix', tier: 'Regular' }],
    }));
    vi.mocked(challengeFriend).mockImplementationOnce(() => Promise.resolve({
      ok: true, mode: 'live', challenge_id: 'c1', status: 'open', seam: 'friend_challenges',
    }));
    await open();
    const row = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Beatrix'));
    await act(async () => { row.click(); });
    const dare = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Say it to their face');
    await act(async () => { dare.click(); });
    await flush();
    expect(challengeFriend).toHaveBeenCalledWith('u1', 'live');
    const said = host.querySelector('[role="status"]').textContent;
    expect(said).toBe(LIVE_DARE_NOTICE);
    // It must not promise a room: nothing can open one.
    expect(said).not.toMatch(/booked|room opens|gets here/i);
    expect(said).toMatch(/nothing starts/i);
    expect(said).toMatch(/pings are on/i);
    // And it must not read as live play being closed: Pub Brawl is a live room
    // on the menu, and the notice sends the player there.
    expect(said).toMatch(/Pub Brawl/);
    expect(said).not.toMatch(/not open|closed/i);
  });
});

// The server answers `capped` in a dozen places, and a dare's is a day's worth
// of dares between two players: so a refused dare asks for the line of the
// ladder's challenge cap, whichever way it was sent, and not the shared one
// (which says "That is as many as the bar allows." and nothing of what).
describe('a refused dare', () => {
  it.each([
    ['live', 'Say it to their face', { ok: false, reason: 'capped' }],
    ['ghost', 'Slide into their DMs. Well, their deck.', { ok: false, reason: 'capped', ticket: null }],
  ])('is worded for the ladder\'s challenge cap, sent as a %s dare', async (_mode, label, refusal) => {
    vi.mocked(loadFriends).mockImplementationOnce(() => Promise.resolve({
      rows: [{ user_id: 'u1', username: 'Beatrix', tier: 'Regular' }],
    }));
    vi.mocked(challengeFriend).mockImplementationOnce(() => Promise.resolve(refusal));
    await open();
    const row = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Beatrix'));
    await act(async () => { row.click(); });
    const send = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
    await act(async () => { send.click(); });
    await flush();
    expect(reasonText).toHaveBeenCalledWith(refusal, 'ladder-challenge');
    // The stand-in for reasonText answers 'unavailable' for everything.
    expect(host.querySelector('[role="status"]').textContent).toBe('unavailable');
  });
});

// A block ends the stool and both follows, and the game could never undo one:
// unblock_player existed and nothing called it. The Blocked list is the way
// back, and it only exists on a server that has list_blocked_players.
const BLOCKED = [
  { user_id: 'b1', username: 'Dana', blocked_at: '2026-12-12T10:00:00Z' },
  { user_id: 'b2', username: 'Eli', blocked_at: '2026-12-11T10:00:00Z' },
];
const buttons = () => [...host.querySelectorAll('button')];
const buttonNamed = (name) => buttons().find((b) => b.textContent.trim() === name);
const headingNamed = (name) => [...host.querySelectorAll('h4')].find((h) => h.textContent.trim() === name);
const status = () => host.querySelector('[role="status"]')?.textContent;
const press = async (button) => { await act(async () => { button.click(); }); await flush(); };

describe('the Blocked list', () => {
  it('is not on the screen while the server cannot list blocks, and says nothing about it', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await open();
    expect(host.querySelector('#pals-heading')).not.toBeNull();
    expect(loadBlockedPlayers).toHaveBeenCalled();
    expect(headingNamed('Blocked')).toBeUndefined();
    expect(buttons().some((b) => /Unblock/.test(b.textContent))).toBe(false);
    expect(status()).toBeUndefined();
    expect(errors).not.toHaveBeenCalled();
  });

  it('is not on the screen when the list fails to load, and says nothing about it', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    server.blocked = { error: 'Could not load your blocked list.', rows: [] };
    await open();
    expect(host.querySelector('#pals-heading')).not.toBeNull();
    expect(headingNamed('Blocked')).toBeUndefined();
    expect(host.textContent).not.toMatch(/blocked list/i);
    expect(status()).toBeUndefined();
    expect(errors).not.toHaveBeenCalled();
  });

  it('is not on the screen when the load itself throws, and the panel still opens', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(loadBlockedPlayers).mockImplementationOnce(() => Promise.reject(new Error('offline')));
    await open();
    expect(host.querySelector('#pals-heading')).not.toBeNull();
    expect(headingNamed('Blocked')).toBeUndefined();
    expect(status()).toBeUndefined();
    expect(errors).not.toHaveBeenCalled();
  });

  it('is not on the screen when the answer has no list in it', async () => {
    server.blocked = { rows: undefined };
    await open();
    expect(host.querySelector('#pals-heading')).not.toBeNull();
    expect(headingNamed('Blocked')).toBeUndefined();
  });

  it('is not on the screen while nobody is blocked', async () => {
    server.blocked = { rows: [] };
    await open();
    expect(host.querySelector('#pals-heading')).not.toBeNull();
    expect(headingNamed('Blocked')).toBeUndefined();
    expect(buttons().some((b) => /Unblock/.test(b.textContent))).toBe(false);
  });

  it('lists each blocked player under a heading, with an Unblock button of their own', async () => {
    server.blocked = { rows: BLOCKED };
    await open();
    const heading = headingNamed('Blocked');
    expect(heading).toBeDefined();
    const section = heading.parentElement;
    const rows = [...section.querySelectorAll('ul > li')];
    expect(rows.map((li) => li.querySelector('span').textContent)).toEqual(['Dana', 'Eli']);
    const unblock = rows.map((li) => li.querySelector('button'));
    expect(unblock.map((b) => b.textContent.trim())).toEqual(['Unblock', 'Unblock']);
    // Two of them on a screen, so each says whose it is.
    expect(unblock.map((b) => b.getAttribute('aria-label'))).toEqual(['Unblock Dana', 'Unblock Eli']);
    for (const b of unblock) {
      expect(b.getAttribute('type')).toBe('button');
      expect(b.className).toMatch(/\bh-11\b/);
    }
    // Said where the buttons are, before one is pressed.
    expect(section.textContent).toMatch(/Unblocking ends the block and nothing else\. The stool and the follows do not come back\./);
  });

  it('unblocks the one asked for, reads the list again and says what it did and did not do', async () => {
    server.blocked = { rows: BLOCKED };
    vi.mocked(unblockPlayer).mockImplementation(async (id) => {
      server.blocked = { rows: server.blocked.rows.filter((row) => row.user_id !== id) };
      return { ok: true };
    });
    await open();
    const reads = vi.mocked(loadBlockedPlayers).mock.calls.length;
    await press(host.querySelector('[aria-label="Unblock Eli"]'));
    expect(unblockPlayer).toHaveBeenCalledTimes(1);
    expect(unblockPlayer).toHaveBeenCalledWith('b2');
    expect(vi.mocked(loadBlockedPlayers).mock.calls.length).toBeGreaterThan(reads);
    const rows = [...headingNamed('Blocked').parentElement.querySelectorAll('ul > li span')].map((s) => s.textContent);
    expect(rows).toEqual(['Dana']);
    // What it did, and what it did not: the block is gone, nothing else came back.
    expect(status()).toBe('Unblocked Eli. The stool and the follows do not come back.');
    expect(status()).not.toMatch(/!/);
  });

  it('puts the focus on the Blocked heading when others remain, and on the pals when the last one goes', async () => {
    server.blocked = { rows: BLOCKED };
    vi.mocked(unblockPlayer).mockImplementation(async (id) => {
      server.blocked = { rows: server.blocked.rows.filter((row) => row.user_id !== id) };
      return { ok: true };
    });
    await open();
    await press(host.querySelector('[aria-label="Unblock Dana"]'));
    expect(document.activeElement).toBe(headingNamed('Blocked'));
    await press(host.querySelector('[aria-label="Unblock Eli"]'));
    expect(headingNamed('Blocked')).toBeUndefined();
    expect(document.activeElement).toBe(headingNamed('Who sits with you'));
  });

  it('leaves the focus where the player put it, when it was not lost', async () => {
    server.blocked = { rows: BLOCKED };
    vi.mocked(unblockPlayer).mockImplementation(async (id) => {
      server.blocked = { rows: server.blocked.rows.filter((row) => row.user_id !== id) };
      return { ok: true };
    });
    await open();
    const search = host.querySelector('#pal-search');
    await act(async () => { search.focus(); });
    await act(async () => { host.querySelector('[aria-label="Unblock Dana"]').click(); });
    await flush();
    expect(document.activeElement).toBe(search);
  });

  it('says why in the server\'s words when it will not unblock, and leaves the row', async () => {
    server.blocked = { rows: BLOCKED };
    const refusal = { ok: false, reason: 'server', message: 'The bar could not do that.' };
    vi.mocked(unblockPlayer).mockImplementation(async () => refusal);
    await open();
    await press(host.querySelector('[aria-label="Unblock Dana"]'));
    expect(unblockPlayer).toHaveBeenCalledWith('b1');
    expect(reasonText).toHaveBeenCalledWith(refusal);
    // The stand-in for reasonText answers 'unavailable' for everything.
    expect(status()).toBe('unavailable');
    expect(status()).not.toMatch(/Unblocked/);
    const rows = [...headingNamed('Blocked').parentElement.querySelectorAll('ul > li span')].map((s) => s.textContent);
    expect(rows).toEqual(['Dana', 'Eli']);
    expect(host.querySelector('[aria-label="Unblock Dana"]').disabled).toBe(false);
  });

  it('is not unblocked by a key held down', async () => {
    server.blocked = { rows: BLOCKED };
    await open();
    const unblock = host.querySelector('[aria-label="Unblock Dana"]');
    // Chrome clicks a focused button on every auto-repeat of Enter.
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    await act(async () => { unblock.dispatchEvent(held); });
    expect(held.defaultPrevented).toBe(true);
    const first = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => { unblock.dispatchEvent(first); });
    expect(first.defaultPrevented).toBe(false);
    expect(unblockPlayer).not.toHaveBeenCalled();
  });
});

describe('blocking a pal', () => {
  const PALS = [
    { user_id: 'u1', username: 'Beatrix', tier: 'Regular' },
    { user_id: 'u2', username: 'Cid', tier: 'Regular' },
  ];
  const openProfile = async (name) => {
    const row = buttons().find((b) => b.textContent.includes(name));
    await act(async () => { row.click(); });
  };
  const blockButton = () => buttons().find((b) => /^(Block|Press again to block)$/.test(b.textContent.trim()));
  const ask = () => host.querySelector('[aria-live="polite"]')?.textContent;
  // Date.now is what tells a second press from the second tap of a double-tap.
  const clock = () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    return { advance: (ms) => { now += ms; } };
  };
  // What the server does with a block, for a server that can list them.
  const serverBlocks = () => vi.mocked(blockPlayer).mockImplementation(async (id) => {
    if (!server.blocked.unavailable) {
      server.blocked = { rows: [{ user_id: id, username: 'Beatrix', blocked_at: 'now' }, ...server.blocked.rows] };
    }
    return { ok: true };
  });

  it('takes two presses: the first arms the button, says what will happen and calls nothing', async () => {
    server.pals = PALS;
    await open();
    await openProfile('Beatrix');
    const button = blockButton();
    const idle = button.className;
    await press(button);
    expect(blockPlayer).not.toHaveBeenCalled();
    // The same box either way: only the words change, so nothing moves under
    // the finger that is about to press again.
    expect(blockButton()).toBe(button);
    expect(button.textContent.trim()).toBe('Press again to block');
    expect(button.className).toBe(idle);
    expect(button.className).toMatch(/\bh-11\b/);
    // For a screen reader, and not in the notice at the top: that would push
    // this button down the page.
    expect(ask()).toBe('Press again to block Beatrix. The stool and the follows go with it.');
    expect(status()).toBeUndefined();
  });

  it('does not promise an undo to a player whose server cannot list blocks', async () => {
    server.pals = PALS;
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    expect(ask()).not.toMatch(/lift|undo|Blocked/i);
  });

  it('says, where the server can list blocks, that lifting one later does not bring them back', async () => {
    server.pals = PALS;
    server.blocked = { rows: [] };
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    expect(ask()).toBe('Press again to block Beatrix. The stool and the follows go with it. Lifting the block later does not bring them back.');
  });

  it('blocks on the second press, and not before the double-tap that armed it is over', async () => {
    server.pals = PALS;
    serverBlocks();
    const time = clock();
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    // The second tap of a double-tap is not an answer.
    time.advance(100);
    await press(blockButton());
    expect(blockPlayer).not.toHaveBeenCalled();
    expect(blockButton().textContent.trim()).toBe('Press again to block');
    time.advance(400);
    await press(blockButton());
    expect(blockPlayer).toHaveBeenCalledTimes(1);
    expect(blockPlayer).toHaveBeenCalledWith('u1');
    // The card goes with the block.
    expect(blockButton()).toBeUndefined();
    expect(buttons().some((b) => b.textContent.includes('Say it to their face'))).toBe(false);
  });

  it('gives up after six seconds, and the next press arms it again instead of blocking', async () => {
    server.pals = PALS;
    serverBlocks();
    const time = clock();
    await open();
    await openProfile('Beatrix');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { blockButton().click(); });
    await act(async () => { vi.advanceTimersByTime(5999); });
    expect(blockButton().textContent.trim()).toBe('Press again to block');
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(blockButton().textContent.trim()).toBe('Block');
    expect(ask()).toBe('');
    time.advance(60_000);
    await act(async () => { blockButton().click(); });
    expect(blockPlayer).not.toHaveBeenCalled();
    expect(blockButton().textContent.trim()).toBe('Press again to block');
  });

  it('is not confirmed by a key held down', async () => {
    server.pals = PALS;
    const time = clock();
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    time.advance(1000);
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    await act(async () => { blockButton().dispatchEvent(held); });
    expect(held.defaultPrevented).toBe(true);
    const first = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => { blockButton().dispatchEvent(first); });
    expect(first.defaultPrevented).toBe(false);
    expect(blockPlayer).not.toHaveBeenCalled();
  });

  it('is taken back when the focus leaves the button', async () => {
    server.pals = PALS;
    await open();
    await openProfile('Beatrix');
    const button = blockButton();
    await act(async () => { button.focus(); });
    await press(button);
    expect(button.textContent.trim()).toBe('Press again to block');
    await act(async () => { button.blur(); });
    expect(button.textContent.trim()).toBe('Block');
    expect(ask()).toBe('');
  });

  it('is taken back by Escape, which then leaves the dialog open', async () => {
    server.pals = PALS;
    await open();
    await openProfile('Beatrix');
    // The dialog hears Escape on document.
    const heard = vi.fn();
    document.addEventListener('keydown', heard);
    try {
      const button = blockButton();
      await press(button);
      const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      await act(async () => { button.dispatchEvent(escape()); });
      expect(button.textContent.trim()).toBe('Block');
      expect(heard).not.toHaveBeenCalled();
      // Not armed: Escape is the dialog's, as it always was.
      await act(async () => { button.dispatchEvent(escape()); });
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', heard);
    }
  });

  it('is taken back by any other move: another action, or another pal', async () => {
    server.pals = PALS;
    vi.mocked(challengeFriend).mockImplementation(() => Promise.resolve({ ok: true, mode: 'live' }));
    const time = clock();
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    await press(buttonNamed('Say it to their face'));
    expect(blockButton().textContent.trim()).toBe('Block');
    // Armed for one pal, then another's card is opened: the question was not about them.
    await press(blockButton());
    expect(blockButton().textContent.trim()).toBe('Press again to block');
    await openProfile('Cid');
    expect(blockButton().textContent.trim()).toBe('Block');
    time.advance(1000);
    await press(blockButton());
    expect(blockPlayer).not.toHaveBeenCalled();
    expect(ask()).toBe('Press again to block Cid. The stool and the follows go with it.');
  });

  it('keeps the old words after a block on a server that cannot list blocks', async () => {
    server.pals = PALS;
    serverBlocks();
    const time = clock();
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    time.advance(500);
    await press(blockButton());
    expect(status()).toBe('Blocked. They will not see you at the bar.');
    expect(headingNamed('Blocked')).toBeUndefined();
  });

  it('says it can be undone from Blocked once Blocked has them', async () => {
    server.pals = PALS;
    server.blocked = { rows: [] };
    serverBlocks();
    const time = clock();
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    time.advance(500);
    await press(blockButton());
    expect(status()).toMatch(/^Blocked\. They will not see you at the bar\. /);
    expect(status()).toMatch(/undo that from Blocked/);
    expect(status()).toMatch(/The stool and the follows do not come back\./);
    expect(status()).not.toMatch(/!/);
    const rows = [...headingNamed('Blocked').parentElement.querySelectorAll('ul > li span')].map((s) => s.textContent);
    expect(rows).toEqual(['Beatrix']);
  });

  it('does not point at Blocked when the list could not be read after the block', async () => {
    server.pals = PALS;
    server.blocked = { rows: [] };
    vi.mocked(blockPlayer).mockImplementation(async () => {
      server.blocked = { error: 'Could not load your blocked list.', rows: [] };
      return { ok: true };
    });
    const time = clock();
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    time.advance(500);
    await press(blockButton());
    expect(status()).toBe('Blocked. They will not see you at the bar.');
    expect(headingNamed('Blocked')).toBeUndefined();
  });

  it('says why when the block is refused, and keeps the card', async () => {
    server.pals = PALS;
    const refusal = { ok: false, reason: 'slow' };
    vi.mocked(blockPlayer).mockImplementation(async () => refusal);
    const time = clock();
    await open();
    await openProfile('Beatrix');
    await press(blockButton());
    time.advance(500);
    await press(blockButton());
    expect(blockPlayer).toHaveBeenCalledWith('u1');
    expect(reasonText).toHaveBeenCalledWith(refusal);
    expect(status()).toBe('unavailable');
    expect(blockButton().textContent.trim()).toBe('Block');
    expect(buttonNamed('Say it to their face')).toBeDefined();
  });
});

// Under Block stood "Their name is a problem" and two more, and nothing said a
// press on one filed a report on the pal whose card was open.
describe('reporting a pal', () => {
  const notice = () => host.querySelector('[role="status"]')?.textContent;
  const REASONS = ['Their name is a problem', 'That finish smelled wrong', 'They will not stop'];
  const named = (label) => buttons().find((b) => b.textContent.trim() === label);
  const card = async (name) => {
    const row = buttons().find((b) => b.textContent.includes(name));
    await act(async () => { row.click(); });
  };
  beforeEach(() => {
    server.pals = [
      { user_id: 'u1', username: 'Beatrix', tier: 'Regular' },
      { user_id: 'u2', username: 'Cid', tier: 'Regular' },
    ];
  });

  it('is behind a control that says so, and files nothing before Send', async () => {
    vi.mocked(reportPlayer).mockResolvedValue({ ok: true });
    await open();
    await card('Beatrix');
    for (const label of REASONS) expect(named(label)).toBeUndefined();
    await press(named('Report them'));
    const group = host.querySelector('[role="group"][aria-labelledby="pal-report"]');
    for (const label of REASONS) expect(group.contains(named(label))).toBe(true);
    expect(named('Send the report').disabled).toBe(true);
    await press(named(REASONS[2]));
    expect(reportPlayer).not.toHaveBeenCalled();
    await press(named('Send the report'));
    expect(vi.mocked(reportPlayer).mock.calls).toEqual([['u1', 'spam']]);
    expect(notice()).toBe('The bar has it. They do not get a copy.');
    expect(named('Send the report')).toBeUndefined();
  });

  it('does not carry a reason picked for one pal to the next', async () => {
    await open();
    await card('Beatrix');
    await press(named('Report them'));
    await press(named(REASONS[0]));
    await card('Cid');
    expect(named('Send the report')).toBeUndefined();
    await press(named('Report them'));
    expect(named('Send the report').disabled).toBe(true);
  });

  it('keeps the reason and says why when the bar refuses', async () => {
    vi.mocked(reportPlayer).mockResolvedValue({ ok: false, reason: 'slow' });
    await open();
    await card('Beatrix');
    await press(named('Report them'));
    await press(named(REASONS[1]));
    await press(named('Send the report'));
    expect(notice()).toBe('unavailable');
    expect(named(REASONS[1]).getAttribute('aria-pressed')).toBe('true');
  });
});
