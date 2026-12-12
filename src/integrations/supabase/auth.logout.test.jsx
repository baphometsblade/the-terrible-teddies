import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The provider and the real push client (src/lib/push/client.js) run against
// one stand-in for the Supabase client, which is the module both import, so
// what the test reads is the order the calls reached the server in.
vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: vi.fn(),
    auth: {
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
      signOut: vi.fn(),
      initialize: vi.fn(),
    },
  },
}));

import { SupabaseProvider, useSupabaseAuth } from './auth';
import { supabase } from '../../lib/supabase';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-one';
const SESSION = { access_token: 'token', user: { id: '11111111-1111-4111-8111-111111111111' } };
const NEVER = () => new Promise(() => {});

let host;
let root;
let auth;

const Probe = () => {
  auth = useSupabaseAuth();
  return null;
};

// A browser holding one push subscription.
const holdingSubscription = (subscription) => {
  vi.stubGlobal('Notification', function Notification() {});
  vi.stubGlobal('PushManager', function PushManager() {});
  Object.defineProperty(navigator, 'serviceWorker', {
    value: {
      getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }),
    },
    configurable: true,
  });
};

const signOutOrder = () => supabase.auth.signOut.mock.invocationCallOrder[0];

beforeEach(async () => {
  supabase.rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  supabase.auth.getSession.mockReset().mockResolvedValue({ data: { session: SESSION } });
  supabase.auth.onAuthStateChange.mockReset().mockReturnValue({ data: { subscription: { unsubscribe() {} } } });
  supabase.auth.signOut.mockReset().mockResolvedValue({ error: null });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<SupabaseProvider><Probe /></SupabaseProvider>); });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete navigator.serviceWorker;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('logout, the provider\'s sign-out', () => {
  it('has the session to sign out of', () => {
    expect(auth.session).toEqual(SESSION);
  });

  it('asks the account to drop this device\'s row before it signs out, and then the session goes', async () => {
    const subscription = { endpoint: ENDPOINT, unsubscribe: vi.fn(async () => true) };
    holdingSubscription(subscription);

    await act(async () => { await auth.logout(); });

    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: ENDPOINT });
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    // The call needs the live session: the row goes first, and only then
    // is the session ended.
    expect(supabase.rpc.mock.invocationCallOrder[0]).toBeLessThan(signOutOrder());
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(auth.session).toBeNull();
  });

  it('signs out at once in a browser with no push', async () => {
    await act(async () => { await auth.logout(); });

    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(auth.session).toBeNull();
  });

  it('is not kept signed in by a push service that never answers', async () => {
    // Loaded before the clock is faked: a module arriving is real work, and
    // the clock must not be moved while it is still on its way.
    await import('@/lib/push/client');
    vi.useFakeTimers();
    holdingSubscription({ endpoint: ENDPOINT, unsubscribe: NEVER });

    await act(async () => {
      let done = false;
      const loggingOut = auth.logout().then(() => { done = true; });
      // Three seconds is the release's own deadline. Stepping lets its timer
      // be set before the clock gets past it, however many ticks that takes.
      for (let step = 0; step < 12 && !done; step += 1) await vi.advanceTimersByTimeAsync(500);
      await loggingOut;
    });

    // The row went while the unsubscribe hung, then the player signed out.
    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: ENDPOINT });
    expect(supabase.rpc.mock.invocationCallOrder[0]).toBeLessThan(signOutOrder());
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(auth.session).toBeNull();
  });

  it('is not kept signed in by a server that will not take the delete', async () => {
    // The page ships before the SQL does: against a database without the
    // function the call errors, and the player still signs out.
    supabase.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    const subscription = { endpoint: ENDPOINT, unsubscribe: vi.fn(async () => true) };
    holdingSubscription(subscription);

    await act(async () => { await auth.logout(); });

    // It was asked, and the browser's half still happened.
    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: ENDPOINT });
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(auth.session).toBeNull();
  });

  it('is not kept signed in by a push client that will not load', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The client loads on demand (this provider is on the boot path and it is
    // not), so on a bad connection the chunk can be the thing that fails.
    vi.resetModules();
    vi.doMock('@/lib/push/client', () => {
      throw new Error('Failed to fetch dynamically imported module');
    });
    try {
      await act(async () => { await auth.logout(); });
    } finally {
      vi.doUnmock('@/lib/push/client');
      vi.resetModules();
    }

    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(auth.session).toBeNull();
    expect(quiet).toHaveBeenCalledWith('Letting go of pings failed:', expect.any(Error));
  });
});
