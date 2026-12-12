import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../supabase.js';
import { latestFunction, reasonsIn, sourceOf } from '../migrationSql.js';
import { SOCIAL_CONTEXT_REASONS, SOCIAL_REASONS, redeemFriendInvite } from './client.js';
import { friendCodeFromHref } from './friends.js';
import {
  INVITE_ACCEPTED, INVITE_LINE_MAX, INVITE_REFUSED_ANY, INVITE_REFUSED_TITLE, INVITE_TITLE_MAX, inviteNotice,
  redeemOnce, withoutInvite,
} from './inviteNotice.js';

vi.mock('../supabase.js', () => ({ supabase: { rpc: vi.fn() } }));

afterEach(() => {
  supabase.rpc.mockReset();
});

// What the player's invite link comes to, from the answer the server really
// gave: through redeemFriendInvite, so a transport failure, a missing function
// and a ruling are the shapes the client really hands back.
const redeem = async (response) => {
  supabase.rpc.mockResolvedValueOnce(response);
  return inviteNotice(await redeemFriendInvite('abcdef123456'));
};
const ruled = (data) => ({ data, error: null });
const NOTHING = { clear: false, notice: null };

// Every reason redeem_friend_invite can answer, from the newest migration that
// defines it, less the one that is a success.
const REFUSALS = [...reasonsIn(latestFunction('redeem_friend_invite').body)].sort();

describe('an invite the server accepted', () => {
  it('is announced as it always was, and spends the code', async () => {
    const result = await redeem(ruled({ ok: true, user_id: 'u-1', username: 'Ada' }));
    expect(result).toEqual({
      clear: true,
      notice: { title: 'You are in', description: 'Their deck is one tap away.' },
    });
    expect(result.notice).toBe(INVITE_ACCEPTED);
  });
});

describe('an invite the server refused', () => {
  it('can be refused for exactly the reasons the SQL has, each worded for an invite', () => {
    expect(REFUSALS).toEqual(['capped', 'missing', 'no', 'self', 'slow', 'used']);
    expect(Object.keys(SOCIAL_CONTEXT_REASONS.invite).sort()).toEqual(REFUSALS);
  });

  it.each(REFUSALS)('announces "%s" in its own words, and spends the code', async (reason) => {
    const result = await redeem(ruled({ ok: false, reason }));
    expect(result).toEqual({
      clear: true,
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
    const { clear, notice } = await redeem(ruled({ ok: false, reason: 'from-a-newer-server' }));
    expect(clear).toBe(true);
    expect(notice).toEqual({ title: INVITE_REFUSED_TITLE, description: INVITE_REFUSED_ANY });
    expect(notice.description).not.toBe(SOCIAL_REASONS.unreachable);
    // A refusal with no reason at all is still a refusal.
    expect(inviteNotice({ ok: false })).toEqual({
      clear: true,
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
  // The code stays, so the next start in this tab tries again, and nothing is
  // announced: the offline line and the backend notice say the rest.
  it('is kept when the network is down', async () => {
    expect(await redeem({
      data: null,
      error: { name: 'TypeError', message: 'TypeError: Failed to fetch' },
      status: 0,
    })).toEqual(NOTHING);
  });

  it('is kept when the server fails or the session has gone', async () => {
    expect(await redeem({ data: null, error: { code: 'XX000', message: 'boom' }, status: 500 })).toEqual(NOTHING);
    expect(await redeem({ data: null, error: { code: '', message: 'Bad Gateway' }, status: 502 })).toEqual(NOTHING);
    expect(await redeem({ data: null, error: { code: 'PT401', message: 'not signed in' }, status: 401 })).toEqual(NOTHING);
    expect(await redeem({ data: null, error: { code: 'PT429', message: 'slow down' }, status: 429 })).toEqual(NOTHING);
  });

  it('is kept when the migration is not there yet', async () => {
    for (const [code, status] of [['PGRST202', 404], ['PGRST205', 404], ['42883', 400], ['42P01', 400], ['', 404]]) {
      expect(await redeem({ data: null, error: { code, message: 'no such function' }, status })).toEqual(NOTHING);
    }
  });

  it('is kept when the answer is not an answer', async () => {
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

  it('treats the three codes that mean "no answer" as no answer, whatever else they carry', () => {
    for (const reason of ['server', 'unavailable', 'unreachable']) {
      expect(inviteNotice({ ok: false, reason, message: 'Whatever it said' })).toEqual(NOTHING);
    }
  });
});

describe('what is said fits a toast', () => {
  const lines = [
    ...Object.entries(SOCIAL_CONTEXT_REASONS.invite),
    ['unknown reason', INVITE_REFUSED_ANY],
    ['accepted', INVITE_ACCEPTED.description],
  ];

  it('keeps every title to one line and every description to two', () => {
    expect(INVITE_REFUSED_TITLE.length).toBeLessThanOrEqual(INVITE_TITLE_MAX);
    expect(INVITE_ACCEPTED.title.length).toBeLessThanOrEqual(INVITE_TITLE_MAX);
    for (const [what, line] of lines) {
      expect(line.length, `${what}: "${line}" is ${line.length}`).toBeLessThanOrEqual(INVITE_LINE_MAX);
    }
  });

  it('is the House, plainly: whole sentences, no shouting, no exclamation marks', () => {
    for (const text of [INVITE_REFUSED_TITLE, INVITE_ACCEPTED.title, ...lines.map(([, line]) => line)]) {
      expect(text).not.toMatch(/!|\b[A-Z]{2,}\b|\n/);
    }
    for (const [what, line] of lines) expect(line, what).toMatch(/\.$/);
  });
});

describe('redeemOnce', () => {
  // A promise the test settles by hand, so nothing waits on a timer.
  const hold = () => {
    const held = {};
    held.promise = new Promise((resolve, reject) => { held.resolve = resolve; held.reject = reject; });
    return held;
  };

  it('shares one call among everyone who asks while it is out', async () => {
    const answer = hold();
    const redeem = vi.fn(() => answer.promise);
    const first = redeemOnce('u1:abcdef123456', redeem);
    const second = redeemOnce('u1:abcdef123456', redeem);

    answer.resolve({ ok: true });
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(redeem).toHaveBeenCalledTimes(1);
  });

  it('forgets a call once it has answered, so the next sign-in redeems for itself', async () => {
    const redeem = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, reason: 'used' });
    expect(await redeemOnce('u1:abcdef123456', redeem)).toEqual({ ok: true });
    expect(await redeemOnce('u1:abcdef123456', redeem)).toEqual({ ok: false, reason: 'used' });
    expect(redeem).toHaveBeenCalledTimes(2);
  });

  it('keeps two accounts, and two codes, apart', async () => {
    const redeem = vi.fn(async () => ({ ok: true }));
    await Promise.all([
      redeemOnce('u1:abcdef123456', redeem),
      redeemOnce('u2:abcdef123456', redeem),
      redeemOnce('u1:fedcba654321', redeem),
    ]);
    expect(redeem).toHaveBeenCalledTimes(3);
  });

  it('gives a failure to everyone who asked, and then forgets it', async () => {
    const answer = hold();
    const redeem = vi.fn(() => answer.promise);
    const first = redeemOnce('u1:abcdef123456', redeem);
    const second = redeemOnce('u1:abcdef123456', redeem);
    answer.reject(new Error('the network went'));

    await expect(first).rejects.toThrow('the network went');
    await expect(second).rejects.toThrow('the network went');
    redeem.mockResolvedValueOnce({ ok: true });
    expect(await redeemOnce('u1:abcdef123456', redeem)).toEqual({ ok: true });
    expect(redeem).toHaveBeenCalledTimes(2);
  });

  it('turns a call that throws before it answers into a failure like any other', async () => {
    await expect(redeemOnce('u1:abcdef123456', () => { throw new Error('sync'); })).rejects.toThrow('sync');
    expect(await redeemOnce('u1:abcdef123456', async () => 'again')).toBe('again');
  });
});

describe('withoutInvite', () => {
  it.each([
    ['https://example.test/?friend=abcdef123456', '/'],
    ['https://example.test/?friend=abcdef123456&utm_source=share', '/?utm_source=share'],
    ['https://example.test/?utm_source=share&friend=abcdef123456#room', '/?utm_source=share#room'],
    ['https://example.test/play?friend=abcdef123456&duel=XYZ', '/play?duel=XYZ'],
  ])('takes the invite out of %s and keeps the rest', (href, left) => {
    expect(withoutInvite(href)).toBe(left);
  });

  it('has nothing to rewrite when the address carries no invite, or is not an address', () => {
    for (const href of [
      'https://example.test/', 'https://example.test/?utm_source=share', 'https://example.test/?friends=1',
      'not an address', '', undefined, null,
    ]) {
      expect(withoutInvite(href), String(href)).toBeNull();
    }
  });

  it('leaves an address the reader finds no invite in', () => {
    for (const href of [
      'https://example.test/?friend=abcdef123456',
      'https://example.test/?utm_source=share&friend=abcdef123456&duel=XYZ#room',
    ]) {
      expect(friendCodeFromHref(href), href).not.toBe('');
      const left = new URL(withoutInvite(href), 'https://example.test').href;
      expect(friendCodeFromHref(left), left).toBe('');
    }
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

  it('is one hook, which App calls with the account, the toast and the Room', () => {
    expect(app).toMatch(/useFriendInvite\(session\?\.user\?\.id, \{ toast, onAccepted: openSocialRoom \}\);/);
    // The page's copy of the code lives in the hook, where it is spent: App
    // keeping a second one is how a ruled link was taken again.
    expect(app).not.toMatch(/pendingFriend|captureFriendInvite|readFriendInvite|clearFriendInvite/);
  });

  it('drops the stored code in one place, and only when the answer says so, with the page\'s own copy', () => {
    expect(hook.match(/clearFriendInvite\(/g)).toHaveLength(1);
    expect(hook).toMatch(/if \(clear\) \{\s*spent\.current = true;\s*clearFriendInvite\(tabStorage\(\)\);\s*\}/);
    expect(hook).toMatch(/const \{ clear, notice \} = inviteNotice\(result\);/);
  });

  it('asks once for each account and code, whatever runs the effect twice', () => {
    expect(hook).toMatch(/await redeemOnce\(`\$\{userId\}:\$\{code\}`, \(\) => redeemFriendInvite\(code\)\);/);
  });

  it('takes a spent link out of the address too, last: a failure of the rewrite must not cost the player the answer', () => {
    expect(hook).toMatch(/const address = clear \? withoutInvite\(window\.location\.href\) : null;/);
    expect(hook.match(/replaceState\(/g)).toHaveLength(1);
    expect(hook.indexOf('replaceState')).toBeGreaterThan(hook.indexOf('toast('));
  });

  it('loads the client and the notice on demand, never on the boot path', () => {
    expect(hook).toMatch(/import\('\.\.\/lib\/social\/client\.js'\)/);
    expect(hook).toMatch(/import\('\.\.\/lib\/social\/inviteNotice\.js'\)/);
    for (const source of [app, hook]) {
      expect(source).not.toMatch(/^import[^;]*from '(?:\.\.?\/)+lib\/social\/(?:client|inviteNotice)/m);
    }
  });
});
