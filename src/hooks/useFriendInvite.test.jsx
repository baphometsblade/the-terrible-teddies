import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The notice reads its lines from the client's own tables, so only the call is
// replaced.
vi.mock('@/lib/social/client', async (importOriginal) => ({ ...(await importOriginal()), redeemFriendInvite: vi.fn() }));

import { redeemFriendInvite } from '@/lib/social/client';
import { FRIEND_INVITE_KEY } from '@/lib/social/friends';
import { holdBack, resetHistoryGuard } from '@/lib/historyGuard';
import { INVITE_RETRY_MS, WELCOME_AFTER_MS, useFriendInvite } from './useFriendInvite';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const CODE = 'abcdef123456';
const ADA = '11111111-1111-4111-8111-111111111111';
const BO = '22222222-2222-4222-8222-222222222222';
// What client.js answers when the request never got through.
const OFFLINE = { ok: false, reason: 'server', message: 'Couldn’t reach the server. Nothing was changed.' };

let host;
let root;
// Whether a welcome is due, and the room opening for it. The menu is not bare
// unless a test says so, which leaves the welcome due.
let due;
const openRoom = vi.fn();
// What the player is told of a refusal (App passes its toast).
const announce = vi.fn();
const Shell = ({ uid, onBareMenu }) => {
  due = useFriendInvite(uid, onBareMenu, openRoom, announce);
  return null;
};

// The hook as App holds it: one App for the life of the page, the account
// under it changing, in the StrictMode main.jsx renders it in.
const land = (address) => {
  window.history.replaceState({}, '', address);
  root = createRoot(host);
};
// The ladder's calls are a chunk of their own, so each request starts with an
// import, which only real time settles.
const settle = () => act(async () => {
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(0);
});
const as = async (uid, onBareMenu = false) => {
  await act(async () => root.render(<StrictMode><Shell uid={uid} onBareMenu={onBareMenu} /></StrictMode>));
  await settle();
};
const wait = async (ms) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await settle();
};
// A reload in the same tab: React starts over, the address and the tab's
// storage are what they were left as.
const reload = async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
};
const askedFor = () => redeemFriendInvite.mock.calls.map(([code, uid]) => [code, uid]);
let visibility;
const show = async (state) => {
  visibility = state;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  redeemFriendInvite.mockReset();
  redeemFriendInvite.mockResolvedValue({ ok: true });
  openRoom.mockReset();
  announce.mockReset();
  window.sessionStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetHistoryGuard();
  vi.useRealTimers();
  window.history.replaceState({}, '', '/');
});

describe('a friend invite', () => {
  it('waits for an account, then is redeemed once for it', async () => {
    land(`/?friend=${CODE}`);
    await as(null);
    expect(redeemFriendInvite).not.toHaveBeenCalled();
    await as(ADA);
    expect(askedFor()).toEqual([[CODE, ADA]]);
    expect(due).toBe(true);
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBeNull();
  });

  it('befriends nobody else who signs in on the page after them', async () => {
    land(`/?friend=${CODE}`);
    await as(ADA);
    await as(null);
    await as(BO);
    expect(askedFor()).toEqual([[CODE, ADA]]);
    expect(due).toBe(false);
  });

  // An app's own browser hands its address over with "open in browser", and
  // that one starts with an empty tab storage: the address is all it has.
  it('stays in the address until an account takes it, then a reload does not hand it to the next', async () => {
    land(`/?friend=${CODE}&utm_source=share#top`);
    await as(null);
    expect(window.location.search).toBe(`?friend=${CODE}&utm_source=share`);
    window.sessionStorage.clear();
    await reload();
    await as(ADA);
    expect(window.location.search).toBe('?utm_source=share');
    expect(window.location.hash).toBe('#top');
    await as(null);
    await reload();
    await as(BO);
    expect(askedFor()).toEqual([[CODE, ADA]]);
  });

  it('is kept by the tab for whoever signs in first, through a reload', async () => {
    land(`/?friend=${CODE}`);
    await as(null);
    await reload();
    await as(ADA);
    expect(askedFor()).toEqual([[CODE, ADA]]);
  });

  // A player from an invite link plays a hand while the sign-up email is on
  // its way, and the session arrives from the tab that confirmed it. Back is
  // guarded by an entry of its own during the hand (historyGuard), and the one
  // under it is the address again once the hand is over.
  it.each(['a tab that keeps it', 'one with no storage'])('is out of the address under a practice hand too, in %s', async (tab) => {
    if (tab !== 'a tab that keeps it') {
      vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('blocked'); });
    }
    land(`/?friend=${CODE}`);
    await as(null);
    const handOver = holdBack(() => {});
    await as(ADA);
    handOver();
    await wait(10); // jsdom goes back on a timer
    expect(window.history.state?.tt).toBeUndefined();
    expect(window.location.search).toBe('');

    await as(null);
    await reload();
    await as(BO);
    expect(askedFor()).toEqual([[CODE, ADA]]);
  });

  it('is asked again for the same account when the request does not get through', async () => {
    redeemFriendInvite.mockResolvedValueOnce(OFFLINE).mockRejectedValueOnce(new Error('chunk'));
    land(`/?friend=${CODE}`);
    await as(ADA);
    expect(askedFor()).toEqual([[CODE, ADA]]);
    await wait(INVITE_RETRY_MS[0]);
    await wait(INVITE_RETRY_MS[1]);
    expect(askedFor()).toEqual([[CODE, ADA], [CODE, ADA], [CODE, ADA]]);
    expect(due).toBe(true);
    await wait(60_000);
    expect(redeemFriendInvite).toHaveBeenCalledTimes(3);
  });

  it('stops asking after a few tries, and asks again when the connection or the tab comes back', async () => {
    redeemFriendInvite.mockResolvedValue(OFFLINE);
    land(`/?friend=${CODE}`);
    await as(ADA);
    for (const ms of INVITE_RETRY_MS) await wait(ms);
    await wait(60_000);
    const tries = 1 + INVITE_RETRY_MS.length;
    expect(redeemFriendInvite).toHaveBeenCalledTimes(tries);

    await show('hidden');
    await wait(60_000);
    expect(redeemFriendInvite).toHaveBeenCalledTimes(tries);
    await show('visible');
    expect(redeemFriendInvite).toHaveBeenCalledTimes(tries + 1);

    redeemFriendInvite.mockResolvedValue({ ok: true });
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await settle();
    expect(redeemFriendInvite).toHaveBeenCalledTimes(tries + 2);
    expect(due).toBe(true);
  });

  it('that failed stays with its account through a sign-out, another account and a reload', async () => {
    redeemFriendInvite.mockResolvedValue(OFFLINE);
    land(`/?friend=${CODE}`);
    await as(ADA);
    await as(null);
    await as(BO);
    await wait(60_000);
    await show('visible');
    expect(askedFor()).toEqual([[CODE, ADA]]);

    await reload();
    await as(BO);
    expect(askedFor()).toEqual([[CODE, ADA]]);
    await as(null);
    redeemFriendInvite.mockResolvedValue({ ok: true });
    await as(ADA);
    expect(askedFor()).toEqual([[CODE, ADA], [CODE, ADA]]);
    expect(due).toBe(true);
  });

  it('answered after its account signed out welcomes that account, and not the next', async () => {
    let answer;
    redeemFriendInvite.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    land(`/?friend=${CODE}`);
    await as(ADA);
    await as(BO);
    await act(async () => answer({ ok: true }));
    await settle();
    expect(due).toBe(false);
    await as(ADA);
    expect(due).toBe(true);
    expect(redeemFriendInvite).toHaveBeenCalledTimes(1);
  });

  // A ruling is the asking account's news. It still spends the link, but it is
  // not told to the player who signed in while the request was out.
  it('refused after its account signed out is told to nobody, and not asked again', async () => {
    let answer;
    redeemFriendInvite.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    land(`/?friend=${CODE}`);
    await as(ADA);
    await as(BO);
    await act(async () => answer({ ok: false, reason: 'self' }));
    await settle();
    expect(announce).not.toHaveBeenCalled();
    expect(due).toBe(false);
    await as(ADA);
    await wait(60_000);
    expect(announce).not.toHaveBeenCalled();
    expect(redeemFriendInvite).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBeNull();
  });

  // The server took the first request and its answer was lost on the way
  // back. The second hears that this account has used the code already.
  it('that landed without its answer still says so', async () => {
    redeemFriendInvite.mockResolvedValueOnce(OFFLINE).mockResolvedValueOnce({ ok: false, reason: 'used' });
    land(`/?friend=${CODE}`);
    await as(ADA);
    await wait(INVITE_RETRY_MS[0]);
    expect(due).toBe(true);
  });

  it.each(['used', 'missing', 'self', 'no', 'capped', 'unavailable'])('refused as %s is over', async (reason) => {
    redeemFriendInvite.mockResolvedValue({ ok: false, reason });
    land(`/?friend=${CODE}`);
    await as(ADA);
    await wait(60_000);
    await show('visible');
    expect(redeemFriendInvite).toHaveBeenCalledTimes(1);
    expect(due).toBe(false);
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBeNull();
  });

  // A link the server ruled against used to vanish without a word.
  it.each(['used', 'missing', 'self', 'no', 'capped'])('refused as %s is said once, in the House\'s words', async (reason) => {
    redeemFriendInvite.mockResolvedValue({ ok: false, reason });
    land(`/?friend=${CODE}`);
    await as(ADA);
    await wait(60_000);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(expect.objectContaining({
      queue: true, title: 'Invite refused', description: expect.any(String),
    }));
    expect(announce.mock.calls[0][0].description.length).toBeGreaterThan(0);
  });

  it('is not announced when it went through, when nobody answered, or when its own lost try landed', async () => {
    land(`/?friend=${CODE}`);
    await as(ADA);
    expect(due).toBe(true);
    expect(announce).not.toHaveBeenCalled();
    await reload();
    announce.mockClear();

    // Nobody answered: tried again, and said nothing meanwhile.
    redeemFriendInvite.mockReset();
    redeemFriendInvite.mockResolvedValueOnce(OFFLINE).mockResolvedValueOnce({ ok: false, reason: 'used' });
    land(`/?friend=${CODE}`);
    await as(BO);
    expect(announce).not.toHaveBeenCalled();
    // The second try hears the first one landed: that is a welcome, not a refusal.
    await wait(INVITE_RETRY_MS[0]);
    expect(announce).not.toHaveBeenCalled();
  });

  it('opened again is a new arrival, for whoever signs in next', async () => {
    land(`/?friend=${CODE}`);
    await as(ADA);
    await act(async () => root.unmount());
    land(`/?friend=${CODE}`);
    await as(BO);
    expect(askedFor()).toEqual([[CODE, ADA], [CODE, BO]]);
  });

  it('still works for the page where the tab has no storage', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('blocked'); });
    land(`/?friend=${CODE}`);
    await as(null);
    // The address is all a reload would have to go on.
    expect(window.location.search).toBe(`?friend=${CODE}`);
    await as(ADA);
    expect(window.location.search).toBe('');
    await as(BO);
    expect(askedFor()).toEqual([[CODE, ADA]]);
  });
});

// As Daily Rewards and the tutorial open by themselves (App): onto the bare
// menu, after a beat, which anything else opening calls off.
describe('the welcome', () => {
  it('waits for the bare menu, then opens the room once', async () => {
    land(`/?friend=${CODE}`);
    await as(ADA);
    await wait(60_000);
    expect(openRoom).not.toHaveBeenCalled();
    await as(ADA, true);
    expect(openRoom).not.toHaveBeenCalled();
    expect(due).toBe(true);
    await wait(WELCOME_AFTER_MS);
    expect(openRoom).toHaveBeenCalledTimes(1);
    expect(due).toBe(false);
    await wait(60_000);
    expect(openRoom).toHaveBeenCalledTimes(1);
  });

  it('is put off, and not lost, by a menu that is bare only for a moment', async () => {
    land(`/?friend=${CODE}`);
    await as(ADA, true);
    await wait(WELCOME_AFTER_MS - 1);
    await as(ADA, false);
    await wait(60_000);
    expect(openRoom).not.toHaveBeenCalled();
    await as(ADA, true);
    await wait(WELCOME_AFTER_MS);
    expect(openRoom).toHaveBeenCalledTimes(1);
  });
});
