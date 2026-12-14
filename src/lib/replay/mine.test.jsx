import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listReplays = vi.hoisted(() => vi.fn());
vi.mock('./client.js', () => ({ listReplays }));

import { replayMineKey, useReplayNights } from './mine.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const sessionFor = (id, token = `token-${id}`) => ({ access_token: token, user: { id } });

const Probe = ({ session }) => {
  const nights = useReplayNights(session);
  return <ul data-nights="">{nights.map((row) => <li key={row.id}>{row.id}</li>)}</ul>;
};

let root;
let host;
const render = (session) => act(async () => { root.render(<Probe session={session} />); });
const ids = () => [...host.querySelectorAll('li')].map((li) => li.textContent);

beforeEach(() => {
  listReplays.mockReset();
  listReplays.mockResolvedValue({ ok: true, rows: [] });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('the replay_mine session guard', () => {
  it('needs a real access token and an account id', () => {
    expect(replayMineKey(null)).toBeNull();
    expect(replayMineKey({})).toBeNull();
    expect(replayMineKey({ access_token: 'jwt' })).toBeNull();
    expect(replayMineKey({ access_token: '', user: { id: 'a' } })).toBeNull();
    expect(replayMineKey({ access_token: 'jwt', user: { id: 'a' } })).toBe('a');
  });

  it('does not call replay_mine before sign-in, then fetches when a session appears', async () => {
    listReplays.mockResolvedValue({ ok: true, rows: [{ id: 'night-1' }] });
    await render(null);
    expect(listReplays).not.toHaveBeenCalled();
    expect(ids()).toEqual([]);

    await render(sessionFor('user-1'));
    expect(listReplays).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual(['night-1']);
  });

  it('does not refetch on a token refresh, and clears the list on sign-out', async () => {
    listReplays.mockResolvedValue({ ok: true, rows: [{ id: 'night-1' }] });
    await render(sessionFor('user-1', 'token-a'));
    await render(sessionFor('user-1', 'token-b'));
    expect(listReplays).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual(['night-1']);

    await render(null);
    expect(listReplays).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual([]);
  });

  it('fetches again when a different account signs in', async () => {
    listReplays
      .mockResolvedValueOnce({ ok: true, rows: [{ id: 'a-night' }] })
      .mockResolvedValueOnce({ ok: true, rows: [{ id: 'b-night' }] });
    await render(sessionFor('user-a'));
    expect(ids()).toEqual(['a-night']);
    await render(sessionFor('user-b'));
    expect(listReplays).toHaveBeenCalledTimes(2);
    expect(ids()).toEqual(['b-night']);
  });
});
