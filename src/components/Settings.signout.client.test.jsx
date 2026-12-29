import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Sign Out against the installed supabase-js, not a stand-in for it: what it
// does with the session when its request fails is its own business, and what
// Settings says has to be true of that.
const server = vi.hoisted(() => ({ logout: null, asked: [] }));
vi.mock('@/utils/supabaseClient', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return {
    supabase: createClient('https://example.supabase.co', 'anon-key', {
      auth: { autoRefreshToken: false },
      global: {
        fetch: async (input) => {
          const url = new URL(String(input));
          if (url.pathname.endsWith('/logout')) {
            server.asked.push(url.search);
            return server.logout(json);
          }
          return json({ message: 'no such function' }, 404);
        },
      },
    }),
  };
});
vi.mock('@/lib/push/client', async (importOriginal) => ({
  ...(await importOriginal()),
  releasePushForSignOut: vi.fn(async () => ({ ok: true, released: true })),
  enablePushSubscription: vi.fn(async () => ({ ok: true })),
}));

import Settings from './Settings';
import { supabase } from '@/utils/supabaseClient';
import { enablePushSubscription } from '@/lib/push/client';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const USER = { id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated' };

let host;
let root;

beforeEach(async () => {
  server.asked = [];
  enablePushSubscription.mockClear();
  MotionGlobalConfig.skipAnimations = true;
  const expires = Math.floor(Date.now() / 1000) + 3600;
  localStorage.setItem(supabase.auth.storageKey, JSON.stringify({
    access_token: `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded({ sub: USER.id, exp: expires })}.c2ln`,
    refresh_token: 'refresh', expires_at: expires, expires_in: 3600, token_type: 'bearer', user: USER,
  }));
  expect((await supabase.auth.getSession()).data.session?.user.id).toBe(USER.id);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  MotionGlobalConfig.skipAnimations = false;
});

it.each([
  ['the server says yes', () => new Response(null, { status: 204 })],
  ['the request never arrives', () => { throw new TypeError('Failed to fetch'); }],
  ['the server fails', (json) => json({ msg: 'internal' }, 500)],
])('signs this device out, and says nothing else, when %s', async (_name, logout) => {
  server.logout = logout;
  const onClose = vi.fn();
  await act(async () => { root.render(<Settings onClose={onClose} />); });
  await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Sign Out').click(); });
  await act(async () => { await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 4000 }); });

  expect((await supabase.auth.getSession()).data.session).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(enablePushSubscription).not.toHaveBeenCalled();
  expect(server.asked).toEqual(['?scope=local']);
});
