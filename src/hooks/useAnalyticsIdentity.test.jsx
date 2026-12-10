import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every call made to analytics about who the player is, in order.
const log = vi.hoisted(() => []);
vi.mock('@/utils/analytics', () => ({
  default: {
    identify: (...args) => log.push(['identify', ...args]),
    reset: (...args) => log.push(['reset', ...args]),
    syncIdentity: (...args) => log.push(['syncIdentity', ...args]),
  },
}));

import { useAnalyticsIdentity } from './useAnalyticsIdentity';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const UID = '11111111-2222-3333-4444-555555555555';
let refreshes = 0;
// supabase-js hands over a new session object on every token refresh.
const sessionFor = (id) => ({ access_token: `token-${(refreshes += 1)}`, user: { id } });

const Probe = ({ session, loading }) => {
  useAnalyticsIdentity(session, loading);
  return null;
};

let root;
const render = (props) => act(async () => root.render(<Probe {...props} />));

beforeEach(() => {
  log.length = 0;
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
});

// App's session starts null while auth loads, for every player. Taking that
// for a sign-out made every guest page load a new person in PostHog and
// re-identified every signed-in one.
describe('useAnalyticsIdentity', () => {
  it('neither resets nor identifies while auth is still loading', async () => {
    await render({ session: null, loading: true });
    expect(log).toEqual([]);
  });

  it('says who a signed-in player is once, after auth has settled', async () => {
    await render({ session: null, loading: true });
    await render({ session: sessionFor(UID), loading: false });
    expect(log).toEqual([['syncIdentity', UID]]);
  });

  it('says it again only when the account changes, not on a token refresh', async () => {
    await render({ session: null, loading: true });
    await render({ session: null, loading: false });
    await render({ session: sessionFor(UID), loading: false });
    await render({ session: sessionFor(UID), loading: false });
    await render({ session: null, loading: false });
    expect(log).toEqual([['syncIdentity', null], ['syncIdentity', UID], ['syncIdentity', null]]);
  });
});
