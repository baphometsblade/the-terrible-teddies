import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What the server says, in the order FriendsBar asks. `flags` is which logins
// the project has switched on; `mine` is what this player has linked.
const server = vi.hoisted(() => ({ flags: {}, mine: {}, found: [] }));
vi.mock('@/lib/social/client', () => ({
  blockPlayer: vi.fn(),
  challengeFriend: vi.fn(),
  createFriendInvite: vi.fn(),
  findPlayers: vi.fn(() => Promise.resolve({ ok: true, rows: server.found })),
  loadFriendRequests: vi.fn(() => Promise.resolve({ rows: [] })),
  loadFriends: vi.fn(() => Promise.resolve({ rows: [] })),
  loadSuggestions: vi.fn(() => Promise.resolve({ rows: [] })),
  reasonText: vi.fn(() => 'unavailable'),
  removeFriend: vi.fn(),
  reportPlayer: vi.fn(),
  requestFriend: vi.fn(),
  respondFriend: vi.fn(),
  setAppearOffline: vi.fn(),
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
import { challengeFriend, findPlayers, loadFriends } from '@/lib/social/client';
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
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  }
};
const open = async () => {
  await act(async () => { root.render(<FriendsBar onStartBrawl={() => {}} />); });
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
