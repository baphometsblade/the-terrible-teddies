import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { HOUSE_QUEUE_KEY } from '@/lib/rewardTicket';
import { useHouseRewards } from './useHouseRewards';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: { auth: { getSession: vi.fn() }, functions: { invoke: vi.fn() }, rpc: vi.fn() },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ACTIONS = [{ t: 'end' }];
let refreshes = 0;
// supabase-js hands over a new session object on every token refresh.
const sessionFor = (id) => ({ access_token: `token-${(refreshes += 1)}`, user: { id } });
const leave = (...rows) => localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify(
  rows.map(([ticketId, owner]) => ({ ticketId, actions: ACTIONS, at: Date.now(), owner })),
));
const asked = () => supabase.functions.invoke.mock.calls.map(([, { body }]) => body.ticket_id);

const Probe = ({ session }) => {
  useHouseRewards(session);
  return null;
};

let root;
const render = async (session) => {
  supabase.auth.getSession.mockResolvedValue({ data: { session } });
  await act(async () => root.render(<Probe session={session} />));
};
// Long enough for the chunk to be fetched and the queue sent, for the tests
// that say nothing was.
const quiet = () => act(() => new Promise((resolve) => { setTimeout(resolve, 100); }));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  supabase.functions.invoke.mockResolvedValue({ data: { ok: true, replay: false }, error: null });
  supabase.rpc.mockResolvedValue({ data: { ok: true, coins: 0 }, error: null });
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
});

describe('results left waiting by an earlier page', () => {
  // The page that queued it is gone, and its timer with it. No battle has been
  // opened in this one, and none has to be.
  it('are sent when their account is signed in', async () => {
    leave(['annas', 'anna']);
    await render(sessionFor('anna'));
    await vi.waitFor(() => expect(asked()).toEqual(['annas']));
    await vi.waitFor(() => expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull());
  });

  it('wait for a session, and for their own account\'s', async () => {
    leave(['annas', 'anna']);
    await render(null);
    await render(sessionFor('bert'));
    await quiet();
    expect(asked()).toEqual([]);
    await render(null);
    await render(sessionFor('anna'));
    await vi.waitFor(() => expect(asked()).toEqual(['annas']));
  });

  it('are sent again when the session is renewed, if they did not get through', async () => {
    leave(['annas', 'anna']);
    supabase.functions.invoke.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await render(sessionFor('anna'));
    await vi.waitFor(() => expect(asked()).toEqual(['annas']));
    await quiet();
    expect(JSON.parse(localStorage.getItem(HOUSE_QUEUE_KEY))).toHaveLength(1);
    await render(sessionFor('anna'));
    await vi.waitFor(() => expect(asked()).toEqual(['annas', 'annas']));
    await vi.waitFor(() => expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull());
  });
});
