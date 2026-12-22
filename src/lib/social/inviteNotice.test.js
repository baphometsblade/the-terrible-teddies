import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../supabase.js';
import { latestFunction, reasonsIn, sourceOf } from '../migrationSql.js';
import { SOCIAL_CONTEXT_REASONS, SOCIAL_REASONS, redeemFriendInvite } from './client.js';
import { inviteUnanswered } from './friends.js';
import {
  INVITE_LINE_MAX, INVITE_REFUSED_ANY, INVITE_REFUSED_TITLE, INVITE_TITLE_MAX, inviteNotice,
} from './inviteNotice.js';

vi.mock('../supabase.js', () => ({ supabase: { rpc: vi.fn(), auth: { getSession: vi.fn() } } }));

// The invite is asked for as the account that holds it, and only while that
// account is the one signed in (redeemFriendInvite).
const USER = 'ada';
beforeEach(() => {
  supabase.auth.getSession.mockResolvedValue({ data: { session: { user: { id: USER } } } });
});
afterEach(() => {
  supabase.rpc.mockReset();
  supabase.auth.getSession.mockReset();
});

// What the player's invite link comes to, from the answer the server really
// gave: through redeemFriendInvite, so a transport failure, a missing function
// and a ruling are the shapes the client really hands back.
const redeem = async (response) => {
  supabase.rpc.mockResolvedValueOnce(response);
  return inviteNotice(await redeemFriendInvite('abcdef123456', USER));
};
const ruled = (data) => ({ data, error: null });
const NOTHING = { notice: null };

// Every reason redeem_friend_invite can answer, from the newest migration that
// defines it, less the one that is a success.
const REFUSALS = [...reasonsIn(latestFunction('redeem_friend_invite').body)].sort();

describe('an invite the server accepted', () => {
  // It is the welcome App opens, with its own line (what the Room opening says
  // is read from App below), so nothing is announced as a refusal.
  it('is not announced here', async () => {
    expect(await redeem(ruled({ ok: true, user_id: 'u-1', username: 'Ada' }))).toEqual(NOTHING);
  });
});

describe('an invite the server refused', () => {
  it('can be refused for exactly the reasons the SQL has, each worded for an invite', () => {
    expect(REFUSALS).toEqual(['capped', 'missing', 'no', 'self', 'slow', 'used']);
    expect(Object.keys(SOCIAL_CONTEXT_REASONS.invite).sort()).toEqual(REFUSALS);
  });

  // The hook asks again after a pace refusal and says nothing meanwhile
  // (`inviteUnanswered`), so the line for it is the table's, and never said.
  const RULINGS = REFUSALS.filter((reason) => !inviteUnanswered({ ok: false, reason }));

  it('is a ruling for every reason but the pace refusal, which is asked again', () => {
    expect(REFUSALS.filter((reason) => !RULINGS.includes(reason))).toEqual(['slow']);
  });

  it.each(RULINGS)('announces "%s" in its own words', async (reason) => {
    const result = await redeem(ruled({ ok: false, reason }));
    expect(result).toEqual({
      notice: { title: INVITE_REFUSED_TITLE, description: SOCIAL_CONTEXT_REASONS.invite[reason] },
    });
    // Not the line every other place shares: that one is about decks and
    // challenges, which an invite is neither of.
    expect(result.notice.description).not.toBe(SOCIAL_REASONS[reason]);
  });

  it('says a used-up invite is used up, not that the players fought enough', async () => {
    const { notice } = await redeem(ruled({ ok: false, reason: 'capped' }));
    expect(notice.description).toMatch(/\b40 times\b/);
    expect(notice.description).not.toMatch(/fought|week|bar allows/i);
  });

  it('does not say a block was why, which the bar keeps to itself', () => {
    for (const line of Object.values(SOCIAL_CONTEXT_REASONS.invite)) {
      expect(line).not.toMatch(/block|ignor|muted?/i);
    }
  });

  it('says what a reason it has no line for is, not that the server could not be reached', async () => {
    const { notice } = await redeem(ruled({ ok: false, reason: 'from-a-newer-server' }));
    expect(notice).toEqual({ title: INVITE_REFUSED_TITLE, description: INVITE_REFUSED_ANY });
    expect(notice.description).not.toBe(SOCIAL_REASONS.unreachable);
    // A refusal with no reason at all is still a refusal.
    expect(inviteNotice({ ok: false })).toEqual({
      notice: { title: INVITE_REFUSED_TITLE, description: INVITE_REFUSED_ANY },
    });
  });

  it('reads only an invite line\'s own entry, whatever a server sends', () => {
    for (const reason of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(inviteNotice({ ok: false, reason }).notice.description).toBe(INVITE_REFUSED_ANY);
    }
  });
});

describe('an invite the server did not rule on', () => {
  // Nothing is announced: the offline line and the backend notice say the rest.
  // Whether the link stays to be asked again is the hook's call (inviteUnanswered,
  // pinned in useFriendInvite.test.jsx); here it is only that nothing is said.
  it('is not announced when the network is down', async () => {
    expect(await redeem({
      data: null,
      error: { name: 'TypeError', message: 'TypeError: Failed to fetch' },
      status: 0,
    })).toEqual(NOTHING);
  });

  it('is not announced when the server fails or the session has gone', async () => {
    expect(await redeem({ data: null, error: { code: 'XX000', message: 'boom' }, status: 500 })).toEqual(NOTHING);
    expect(await redeem({ data: null, error: { code: '', message: 'Bad Gateway' }, status: 502 })).toEqual(NOTHING);
    expect(await redeem({ data: null, error: { code: 'PT401', message: 'not signed in' }, status: 401 })).toEqual(NOTHING);
    expect(await redeem({ data: null, error: { code: 'PT429', message: 'slow down' }, status: 429 })).toEqual(NOTHING);
  });

  // The hook spends this one (asking a server with no such function again
  // would be told the same), and says nothing, since nothing was ruled.
  it('is not announced when the migration is not there yet', async () => {
    for (const [code, status] of [['PGRST202', 404], ['PGRST205', 404], ['42883', 400], ['42P01', 400], ['', 404]]) {
      expect(await redeem({ data: null, error: { code, message: 'no such function' }, status })).toEqual(NOTHING);
    }
  });

  it('is not announced when the answer is not an answer', async () => {
    expect(await redeem(ruled(null))).toEqual(NOTHING);
    expect(await redeem(ruled('ok'))).toEqual(NOTHING);
    // An array is an object to the client's own check, but it is not a ruling.
    expect(await redeem(ruled([]))).toEqual(NOTHING);
    expect(inviteNotice(undefined)).toEqual(NOTHING);
    expect(inviteNotice(null)).toEqual(NOTHING);
    expect(inviteNotice('ok')).toEqual(NOTHING);
    // An object that says neither yes nor no is not a ruling either.
    expect(inviteNotice({})).toEqual(NOTHING);
    expect(inviteNotice({ ok: 'yes' })).toEqual(NOTHING);
  });

  it('says nothing for the codes that mean the call failed, whatever else they carry', () => {
    for (const reason of ['server', 'unsent', 'slow', 'unavailable', 'unreachable']) {
      expect(inviteNotice({ ok: false, reason, message: 'Whatever it said' })).toEqual(NOTHING);
    }
  });

  // One decision, not two: whatever the hook asks again, this never says.
  it('agrees with the hook on every reason that is no answer', async () => {
    for (const reason of [...REFUSALS, 'server', 'unsent', 'unavailable', 'unreachable', 'from-a-newer-server']) {
      const answer = { ok: false, reason };
      if (inviteUnanswered(answer)) expect(inviteNotice(answer), reason).toEqual(NOTHING);
    }
    expect(inviteUnanswered({ ok: false, reason: 'slow' })).toBe(true);
  });
});

// The welcome App opens when the invite is accepted is said in the same spot, so
// it keeps the same budgets (it is read from App's source: App cannot import
// this chunk).
const welcome = (() => {
  const body = /const welcomeFriend = useCallback\(\(\) => \{([\s\S]*?)\}, \[/.exec(sourceOf('src/App.jsx'))?.[1] ?? '';
  return {
    title: /title: '([^']*)'/.exec(body)?.[1],
    description: /description: '([^']*)'/.exec(body)?.[1],
  };
})();

describe('what is said fits a toast', () => {
  const lines = [
    ...Object.entries(SOCIAL_CONTEXT_REASONS.invite),
    ['unknown reason', INVITE_REFUSED_ANY],
    ['welcome', welcome.description],
  ];

  it('finds the welcome in App', () => {
    expect(welcome).toEqual({ title: 'You are in', description: 'Their deck is one tap away.' });
  });

  it('keeps every title to one line and every description to two', () => {
    expect(INVITE_REFUSED_TITLE.length).toBeLessThanOrEqual(INVITE_TITLE_MAX);
    expect(welcome.title.length).toBeLessThanOrEqual(INVITE_TITLE_MAX);
    for (const [what, line] of lines) {
      expect(line.length, `${what}: "${line}" is ${line.length}`).toBeLessThanOrEqual(INVITE_LINE_MAX);
    }
  });

  it('is the House, plainly: whole sentences, no shouting, no exclamation marks', () => {
    for (const text of [INVITE_REFUSED_TITLE, welcome.title, ...lines.map(([, line]) => line)]) {
      expect(text).not.toMatch(/!|\b[A-Z]{2,}\b|\n/);
    }
    for (const [what, line] of lines) expect(line, what).toMatch(/\.$/);
  });
});

// What the effect does with these answers is rendered in
// src/hooks/useFriendInvite.test.jsx (the answer, the spending, the sign-out and
// the next sign-in). What a render cannot see is read from the source here, as
// appWiring.test.js does for the rest of App: who calls it, and that neither
// module is on the boot path.
describe('where the link is redeemed', () => {
  const app = sourceOf('src/App.jsx');
  const hook = sourceOf('src/hooks/useFriendInvite.js');

  it('is one hook, which App calls with the account, the bare menu, the Room and the toast', () => {
    expect(app).toMatch(/useFriendInvite\(userId, onBareMenu, welcomeFriend, toast\);/);
    // The page's copy of the code lives in the hook, where it is claimed and
    // spent: App keeping a second one is how a ruled link was taken again.
    expect(app).not.toMatch(/pendingFriend|captureFriendInvite|readFriendInvite|clearFriendInvite/);
  });

  it('says a ruling once, and only one the server gave', () => {
    expect(hook).toMatch(/const \{ notice \} = inviteNotice\(answer\);/);
    // A try nobody answered returns before anything is said.
    expect(hook.indexOf('if (inviteUnanswered(answer))')).toBeLessThan(hook.indexOf('saidRefusal(answer, announceRef.current)'));
  });

  it('says a ruling to the account the link was asked for, and no one signed in since', () => {
    expect(hook).toMatch(/else if \(signedInRef\.current === uid\) saidRefusal\(answer, announceRef\.current\);/);
    expect(hook).toMatch(/signedInRef\.current = userId;/);
  });

  it('loads the client and the notice on demand, never on the boot path', () => {
    expect(hook).toMatch(/import\('@\/lib\/social\/client'\)/);
    expect(hook).toMatch(/import\('@\/lib\/social\/inviteNotice'\)/);
    for (const source of [app, hook]) {
      expect(source).not.toMatch(/^import[^;]*from '(?:\.\.?\/|@\/)+(?:lib\/)?social\/(?:client|inviteNotice)/m);
    }
  });
});
