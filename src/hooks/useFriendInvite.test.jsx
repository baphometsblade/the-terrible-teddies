import { StrictMode } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// What the bar answers a redemption with, set for each test. The notice's own
// lines come from the real client module: only the call is replaced.
const redeem = vi.hoisted(() => vi.fn());
vi.mock('../lib/social/client.js', async (importOriginal) => ({
  ...(await importOriginal()),
  redeemFriendInvite: (...args) => redeem(...args),
}));

import { FRIEND_INVITE_KEY } from '../lib/social/friends';
import { INVITE_ACCEPTED, INVITE_REFUSED_TITLE } from '../lib/social/inviteNotice.js';
import { useFriendInvite } from './useFriendInvite';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const CODE = 'abcdef123456';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const toast = vi.fn();
const onAccepted = vi.fn();

const Probe = ({ userId }) => {
  useFriendInvite(userId, { toast, onAccepted });
  return null;
};

let root;
const mount = (userId, { strict = false } = {}) => act(async () => {
  const probe = <Probe userId={userId} />;
  root.render(strict ? <StrictMode>{probe}</StrictMode> : probe);
});
// The hook loads the client and the notice with import(): once they are in
// the module cache that is a few ticks, and a test that expects "nothing
// happened" has to wait out all of them.
const settle = () => act(async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
});
const signIn = async (userId, options) => { await mount(userId, options); await settle(); };
const signOut = () => mount(null);

const opened = (query = `?friend=${CODE}`) => {
  window.sessionStorage.clear();
  window.history.replaceState({}, '', `/${query}`);
};

beforeAll(async () => {
  await import('../lib/social/client.js');
  await import('../lib/social/inviteNotice.js');
});

beforeEach(() => {
  redeem.mockReset();
  toast.mockReset();
  onAccepted.mockReset();
  opened();
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('useFriendInvite', () => {
  it('waits for an account: a link in the address redeems nothing while signed out', async () => {
    await signIn(null);
    expect(redeem).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBe(CODE);
  });

  it('redeems the link once the account exists, says so, opens the Room, and spends it everywhere', async () => {
    redeem.mockResolvedValue({ ok: true });
    await signIn(A);
    expect(redeem).toHaveBeenCalledTimes(1);
    expect(redeem).toHaveBeenCalledWith(CODE);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith({ queue: true, ...INVITE_ACCEPTED });
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBeNull();
    expect(window.location.search).toBe('');
  });

  // The review's finding: AppScreens stays mounted across a sign-out, so the
  // hook's own copy of the code outlived the ruling, and the next sign-in in
  // the same page asked the bar again.
  it('does not take a spent link again when the same account signs in again', async () => {
    redeem.mockResolvedValueOnce({ ok: true });
    await signIn(A);
    redeem.mockResolvedValue({ ok: false, reason: 'used' });
    await signOut();
    await signIn(A);
    expect(redeem).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('does not make a later account a pal of the inviter by a link it never opened', async () => {
    redeem.mockResolvedValue({ ok: true });
    await signIn(A);
    await signOut();
    await signIn(B);
    expect(redeem).toHaveBeenCalledTimes(1);
    expect(redeem).toHaveBeenCalledWith(CODE);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('announces a refusal once and spends the link for the rest of the page', async () => {
    redeem.mockResolvedValue({ ok: false, reason: 'used' });
    await signIn(A);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toMatchObject({ queue: true, title: INVITE_REFUSED_TITLE });
    expect(onAccepted).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBeNull();
    expect(window.location.search).toBe('');
    await signOut();
    await signIn(A);
    expect(redeem).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('keeps the link when nobody ruled on it, for the next sign-in to try again', async () => {
    redeem.mockResolvedValueOnce({ ok: false, reason: 'unreachable' });
    await signIn(A);
    expect(toast).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBe(CODE);
    expect(window.location.search).toBe(`?friend=${CODE}`);

    redeem.mockResolvedValue({ ok: true });
    await signOut();
    await signIn(A);
    expect(redeem).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith({ queue: true, ...INVITE_ACCEPTED });
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('keeps the link when the call throws instead of answering', async () => {
    redeem.mockRejectedValueOnce(new Error('network'));
    await signIn(A);
    expect(toast).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBe(CODE);
    redeem.mockResolvedValue({ ok: true });
    await signOut();
    await signIn(A);
    expect(redeem).toHaveBeenCalledTimes(2);
  });

  it('has nothing to redeem when the page was opened without a link', async () => {
    opened('');
    redeem.mockResolvedValue({ ok: true });
    await signIn(A);
    expect(redeem).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('still takes a stored link a reload brought back, and spends it', async () => {
    // The address was already cleaned by the first load; the tab still holds it.
    opened('');
    window.sessionStorage.setItem(FRIEND_INVITE_KEY, CODE);
    redeem.mockResolvedValue({ ok: true });
    await signIn(A);
    expect(redeem).toHaveBeenCalledWith(CODE);
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBeNull();
    await signOut();
    await signIn(A);
    expect(redeem).toHaveBeenCalledTimes(1);
  });

  // A browser that refuses site data: the code lives in the hook alone, so the
  // hook's copy is the only thing that can be spent.
  it('spends the page\'s own copy when storage is refused', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    });
    try {
      redeem.mockResolvedValue({ ok: true });
      // The capture happens in the first render, with storage out of reach.
      await signIn(A);
      expect(redeem).toHaveBeenCalledTimes(1);
      expect(toast).toHaveBeenCalledTimes(1);
      await signOut();
      await signIn(A);
      await signOut();
      await signIn(B);
      expect(redeem).toHaveBeenCalledTimes(1);
      expect(toast).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Object.defineProperty(window, 'sessionStorage', original);
      else delete window.sessionStorage;
    }
  });

  it('keeps the page\'s own copy for a retry when storage is refused and nobody ruled', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    });
    try {
      redeem.mockResolvedValueOnce({ ok: false, reason: 'server' });
      await signIn(A);
      expect(redeem).toHaveBeenCalledTimes(1);
      expect(toast).not.toHaveBeenCalled();
      redeem.mockResolvedValue({ ok: true });
      await signOut();
      await signIn(A);
      expect(redeem).toHaveBeenCalledTimes(2);
      expect(toast).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Object.defineProperty(window, 'sessionStorage', original);
      else delete window.sessionStorage;
    }
  });

  // Both runs start before the bar has answered (a round trip is far longer
  // than finding two cached modules), so the second joins the first's call.
  it('asks once when StrictMode runs the effect twice, and says it once', async () => {
    let answer;
    redeem.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await signIn(A, { strict: true });
    expect(redeem).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ ok: true }); });
    await settle();
    expect(redeem).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('hears nothing for an account that left while the call was out, and does not ask again for it', async () => {
    let answer;
    redeem.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await signIn(A);
    expect(redeem).toHaveBeenCalledTimes(1);
    await signOut();
    await act(async () => { answer({ ok: true }); });
    await settle();
    // The ruling stands (the link is spent), but nobody is there to be told.
    expect(toast).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(FRIEND_INVITE_KEY)).toBeNull();
    await signIn(A);
    expect(redeem).toHaveBeenCalledTimes(1);
  });
});
