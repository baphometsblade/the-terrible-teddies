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

import FriendsBar from './FriendsBar';
import { LIVE_DARE_NOTICE, handleVisibility } from '@/lib/social/friends';
import { challengeFriend, findPlayers, loadFriends } from '@/lib/social/client';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;

beforeEach(() => {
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
// offers the link says who can, in the words the rule is kept in.
describe('who can see a linked handle, said where the logins are linked', () => {
  it('says it for both logins when both are on', async () => {
    server.flags = { discord: true, x: true };
    await open();
    const line = handleVisibility({ discord: true, x: true });
    expect(paragraphs()).toContain(line);
    expect(line).toMatch(/Pals can see/);
    expect(line).toMatch(/Discord handle only by typing all of it/);
    expect(line).toMatch(/X handle is for pals only/);
  });

  it('says only what is true of Discord when that is the one on offer', async () => {
    server.flags = { discord: true, x: false };
    await open();
    expect(paragraphs()).toContain(handleVisibility({ discord: true, x: false }));
    expect(paragraphs().join(' ')).not.toMatch(/\bX handle\b/);
  });

  it('says only what is true of X when that is the one on offer', async () => {
    server.flags = { discord: false, x: true };
    await open();
    const line = handleVisibility({ discord: false, x: true });
    expect(paragraphs()).toContain(line);
    expect(line).not.toMatch(/Discord/);
  });

  it('keeps saying it for a login that is linked and no longer on offer', async () => {
    server.flags = { discord: false, x: false };
    server.mine = { ok: true, discord: { linked: true, name: 'bea.bear' }, x: { linked: false }, appear_offline: false };
    await open();
    expect(paragraphs()).toContain(handleVisibility({ discord: true, x: false }));
  });

  it('has nothing to say when there is no login to link', async () => {
    await open();
    expect(paragraphs()).toContain('Discord and X are not on this bar yet.');
    expect(paragraphs().some((text) => /Pals can see/.test(text))).toBe(false);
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
  });
});
