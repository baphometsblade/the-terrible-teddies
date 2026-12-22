import { afterEach, describe, expect, it } from 'vitest';
import {
  DISCORD_SCOPES, FRIEND_INVITE_KEY, HANDLES_FLAG, LIVE_DARE_NOTICE, LIVE_SEAM, X_SCOPES,
  applyFriendAction, canSeePresence, captureFriendInvite, challengePlan, claimFriendInvite, cleanGuildIds,
  cleanInvite, clearFriendInvite, enabledPlatforms, friendCodeFromHref, friendInviteUrl, guildIdsFromPayload,
  handleVisibility, inviteUnanswered, readFriendInvite,
  presenceForScreen, presenceHidden, rankSearch, readPresence, setPresenceHidden,
  suggestFriends, xIntentUrl,
} from './friends.js';

afterEach(() => setPresenceHidden(false));

describe('friend and suggestion rules', () => {
  it('keeps only discord snowflakes, and drops names from a guild payload', () => {
    expect(cleanGuildIds(['1', '12345678901234567', '12345678901234567', 'nope'])).toEqual([
      '12345678901234567',
    ]);
    expect(guildIdsFromPayload([
      { id: '12345678901234567', name: 'The Back Room' },
      { id: 'nope', name: 'Nope' },
    ])).toEqual(['12345678901234567']);
    expect(JSON.stringify(guildIdsFromPayload([{ id: '12345678901234567', name: 'Secret' }]))).not.toMatch(/Secret/);
  });

  it('suggests linked players who share a server, most overlap first, and skips pals and blocks', () => {
    const people = suggestFriends({
      selfId: 'me',
      mine: ['h1', 'h2'],
      friendIds: ['pal'],
      blockedIds: ['nope'],
      people: [
        { id: 'me', name: 'Me', linkedDiscord: true, guilds: ['h1'] },
        { id: 'pal', name: 'Pal', linkedDiscord: true, guilds: ['h1', 'h2'] },
        { id: 'nope', name: 'Nope', linkedDiscord: true, guilds: ['h1', 'h2'] },
        { id: 'one', name: 'One', linkedDiscord: true, guilds: ['h1'] },
        { id: 'two', name: 'Two', linkedDiscord: true, guilds: ['h1', 'h2', 'h1'] },
        { id: 'stranger', name: 'Stranger', linkedDiscord: true, guilds: ['h9'] },
        { id: 'unlinked', name: 'Unlinked', linkedDiscord: false, guilds: ['h1'] },
      ],
    });
    expect(people.map((row) => row.id)).toEqual(['two', 'one']);
    expect(people[0].shared).toBe(2);
  });

  it('ranks an in-game name ahead of a Discord handle', () => {
    const rows = rankSearch('bea', [
      { username: 'Beatrice', discord_name: 'bea' },
      { username: 'Bea', discord_name: 'other' },
      { username: 'Someone', discord_name: 'beatrice' },
    ]);
    expect(rows.map((row) => row.username)).toEqual(['Bea', 'Beatrice', 'Someone']);
  });

  // find_players ranks 0 exact name, 1 name prefix, 2 a whole Discord handle,
  // 4 the rest; part of a handle finds nobody, so it ranks nothing.
  it('ranks as the server does: name, name prefix, a whole handle, then the rest', () => {
    const rows = rankSearch('Bea', [
      { username: 'Zed', discord_name: 'bea' },
      { username: 'Albea', discord_name: null },
      { username: 'Beatrice', discord_name: null },
      { username: 'Bea', discord_name: null },
      { username: 'Cora', discord_name: 'beatrice' },
    ]);
    expect(rows.map((row) => row.username)).toEqual(['Bea', 'Beatrice', 'Zed', 'Albea', 'Cora']);
  });

  // The line the link flow prints. The rule it states is find_players': a pal
  // sees both handles, a stranger finds a Discord handle only by typing all of
  // it, an X handle is a pal's alone. That is the migrated server's rule, so
  // the sentences about strangers are said only when the caller knows the
  // server is migrated (`masked`, from the handles_for_pals flag).
  it('says who can see a linked handle, for the logins on offer and no others', () => {
    const both = handleVisibility({ discord: true, x: true, masked: true });
    expect(both).toMatch(/^Pals can see the handles you link\./);
    expect(both).toMatch(/Discord handle only by typing all of it into the search/);
    expect(both).toMatch(/X handle is for pals only/);

    const discord = handleVisibility({ discord: true, x: false, masked: true });
    expect(discord).toMatch(/^Pals can see the handle you link\./);
    expect(discord).toMatch(/only by typing all of it into the search/);
    expect(discord).not.toMatch(/\bX\b/);

    const x = handleVisibility({ discord: false, x: true, masked: true });
    expect(x).toMatch(/^Pals can see the handle you link\./);
    expect(x).not.toMatch(/Discord|typing/);

    expect(handleVisibility({ discord: false, x: false, masked: true })).toBe('');
    expect(handleVisibility()).toBe('');
    expect([both, discord, x].some((line) => line.includes('!'))).toBe(false);
  });

  it('keeps the three masked sentences exactly as they were worded', () => {
    expect(handleVisibility({ discord: true, x: true, masked: true })).toBe(
      'Pals can see the handles you link. Anyone else finds your Discord handle only by typing all of it into the search. Your X handle is for pals only.',
    );
    expect(handleVisibility({ discord: true, x: false, masked: true })).toBe(
      'Pals can see the handle you link. Anyone else finds it only by typing all of it into the search.',
    );
    expect(handleVisibility({ discord: false, x: true, masked: true })).toBe(
      'Pals can see the handle you link. Nobody else can.',
    );
  });

  // Until the migration is applied the old find_players answers every search
  // with both handles, so a sentence about what a stranger can find is a false
  // privacy promise. Anything but a true `masked` is the unmigrated case.
  it('says only what holds on every server when the masking is not known to be live', () => {
    for (const masked of [false, undefined, null, 0, 1, 'true', 'yes', {}]) {
      const both = handleVisibility({ discord: true, x: true, masked });
      const discord = handleVisibility({ discord: true, x: false, masked });
      const x = handleVisibility({ discord: false, x: true, masked });
      expect(both, String(masked)).toBe('Pals can see the handles you link.');
      expect(discord, String(masked)).toBe('Pals can see the handle you link.');
      expect(x, String(masked)).toBe('Pals can see the handle you link.');
      expect(handleVisibility({ discord: false, x: false, masked }), String(masked)).toBe('');
    }
    expect(handleVisibility({ discord: true, x: true })).toBe('Pals can see the handles you link.');
    expect(handleVisibility({ discord: true })).toBe('Pals can see the handle you link.');
    expect(handleVisibility({ x: true })).toBe('Pals can see the handle you link.');
  });

  it('never tells a stranger-facing story on the unmasked line', () => {
    const stranger = /only by typing|for pals only|Nobody else|nobody|never|cannot/i;
    for (const masked of [false, undefined]) {
      for (const offered of [{ discord: true, x: true }, { discord: true, x: false }, { discord: false, x: true }]) {
        const line = handleVisibility({ ...offered, masked });
        expect(line).not.toMatch(stranger);
        expect(line).not.toMatch(/stranger|search|find|anyone/i);
        expect(line).not.toContain('!');
      }
    }
    // The masked line is where those claims live, so the pattern does bite.
    expect(handleVisibility({ discord: true, x: true, masked: true })).toMatch(stranger);
    expect(handleVisibility({ discord: false, x: true, masked: true })).toMatch(stranger);
  });

  // The server seeds this feature_flags row in the same migration that changes
  // find_players. A different key reads as "not migrated" forever, which fails
  // safe but says less than it could, so the key is pinned.
  it('reads the flag the migration seeds', () => {
    expect(HANDLES_FLAG).toBe('handles_for_pals');
  });

  it('moves a request the way the server does, and a block ends it', () => {
    expect(applyFriendAction('none', 'request').status).toBe('out');
    expect(applyFriendAction('in', 'request').status).toBe('friends');
    expect(applyFriendAction('in', 'accept').status).toBe('friends');
    expect(applyFriendAction('in', 'decline').status).toBe('none');
    expect(applyFriendAction('friends', 'remove').status).toBe('none');
    expect(applyFriendAction('out', 'accept').refused).toBe(true);
    expect(applyFriendAction('friends', 'block').status).toBe('blocked');
    expect(applyFriendAction('blocked', 'request').refused).toBe(true);
    expect(applyFriendAction('blocked', 'unblock').status).toBe('none');
  });

  it('shows presence to friends only, and not to someone who stepped out or was blocked', () => {
    const base = { viewer: 'a', subject: 'b', friendIds: ['b'], blocks: [], offlineIds: [] };
    expect(canSeePresence(base)).toBe(true);
    expect(canSeePresence({ ...base, friendIds: [] })).toBe(false);
    expect(canSeePresence({ ...base, offlineIds: ['b'] })).toBe(false);
    expect(canSeePresence({ ...base, blocks: [['a', 'b']] })).toBe(false);
    expect(canSeePresence({ ...base, viewer: 'b', subject: 'b', offlineIds: ['b'] })).toBe(true);
    expect(canSeePresence({ ...base, viewer: '', subject: 'b' })).toBe(false);
  });

  it('deals a ghost brawl now and leaves live PvP a row to fulfill', () => {
    expect(challengePlan('ghost')).toEqual({ mode: 'ghost', playsNow: true, seam: 'ladder_matches' });
    expect(challengePlan('live')).toEqual({ mode: 'live', playsNow: false, seam: LIVE_SEAM });
    expect(challengePlan('ranked')).toBeNull();
  });

  // Pub Brawl is a live room on the menu. The notice used to say "Live rooms
  // are not open yet", which read as live play being closed.
  it('tells a live dare as a message, and points at the live room that does exist', () => {
    expect(LIVE_DARE_NOTICE).toBe(
      'Dare sent. A dare is only a message, so nothing starts by itself. Pub Brawl is where a live one happens. If their pings are on, they will hear about it.',
    );
    expect(LIVE_DARE_NOTICE).toMatch(/Pub Brawl/);
    expect(LIVE_DARE_NOTICE).toMatch(/nothing starts/i);
    expect(LIVE_DARE_NOTICE).toMatch(/pings are on/i);
    expect(LIVE_DARE_NOTICE).not.toMatch(/not open|closed|booked|room opens|gets here/i);
    expect(LIVE_DARE_NOTICE).not.toContain('!');
  });

  it('hides link buttons until the provider is actually on', () => {
    expect(enabledPlatforms(null)).toEqual({ discord: false, x: false });
    expect(enabledPlatforms({ external: { discord: true } })).toEqual({ discord: true, x: false });
    expect(enabledPlatforms({ external: { twitter: true } }).x).toBe(true);
    expect(enabledPlatforms({ external: { x: true } }).x).toBe(true);
  });

  it('builds an invite and an X intent without asking X for followers', () => {
    const code = 'abcdef123456';
    expect(cleanInvite(`  ${code.toUpperCase()} `)).toBe(code);
    expect(friendCodeFromHref(`https://terribleteddies.vercel.app/?friend=${code}`)).toBe(code);
    expect(friendInviteUrl(code)).toBe(`https://terribleteddies.vercel.app/?friend=${code}`);
    const intent = xIntentUrl(friendInviteUrl(code));
    expect(intent.startsWith('https://x.com/intent/post?text=')).toBe(true);
    expect(decodeURIComponent(intent)).toMatch(/Slide into their DMs/);
    expect(decodeURIComponent(intent)).toContain(friendInviteUrl(code));
    expect(X_SCOPES).not.toMatch(/follows/);
    expect(DISCORD_SCOPES).toBe('identify guilds');
  });

  it('is at the bar, in a fight, or around, and quiet when appearing offline', () => {
    expect(presenceForScreen('menu', false)).toBe('bar');
    expect(presenceForScreen('deck', true)).toBe('bar');
    expect(presenceForScreen('game', false)).toBe('match');
    expect(presenceForScreen('deck', false)).toBe('online');
    setPresenceHidden(true);
    expect(presenceHidden()).toBe(true);
    expect(presenceForScreen('menu', false)).toBeNull();
  });

  it('reads the latest presence meta and drops anything else', () => {
    expect(readPresence({
      a: [{ status: 'online' }, { status: 'match' }],
      b: [{ status: 'asleep' }],
    })).toEqual({ a: 'match' });
  });
});

// What the tab keeps of an invite. Who asks the server and when is
// useFriendInvite.test.jsx.
describe('an invite kept by the tab', () => {
  const CODE = 'abcdef123456';
  const LINK = `https://terribleteddies.vercel.app/?friend=${CODE}`;
  afterEach(() => sessionStorage.clear());

  it('is nobody\'s on arrival, and one account\'s from the first claim', () => {
    const arrived = captureFriendInvite(LINK, sessionStorage);
    expect(arrived).toEqual({ code: CODE, uid: '' });
    expect(claimFriendInvite(arrived, undefined, sessionStorage)).toBeNull();
    expect(readFriendInvite(sessionStorage)).toEqual({ code: CODE, uid: '' });

    expect(claimFriendInvite(arrived, 'ada', sessionStorage)).toEqual({ code: CODE, uid: 'ada' });
    const kept = captureFriendInvite('https://terribleteddies.vercel.app/', sessionStorage);
    expect(kept).toEqual({ code: CODE, uid: 'ada' });
    expect(claimFriendInvite(kept, 'bo', sessionStorage)).toBeNull();
    expect(claimFriendInvite(kept, 'ada', sessionStorage)).toEqual(kept);

    clearFriendInvite(sessionStorage);
    expect(readFriendInvite(sessionStorage)).toBeNull();
  });

  it('reads the bare code an earlier build left, and drops what is not a code', () => {
    sessionStorage.setItem(FRIEND_INVITE_KEY, CODE);
    expect(readFriendInvite(sessionStorage)).toEqual({ code: CODE, uid: '' });
    sessionStorage.setItem(FRIEND_INVITE_KEY, 'nope:ada');
    expect(readFriendInvite(sessionStorage)).toBeNull();
  });

  it('holds without storage', () => {
    expect(captureFriendInvite(LINK, null)).toEqual({ code: CODE, uid: '' });
    expect(claimFriendInvite({ code: CODE, uid: '' }, 'ada', null)).toEqual({ code: CODE, uid: 'ada' });
    expect(readFriendInvite(null)).toBeNull();
  });

  it('is owed another try only when nobody answered about it', () => {
    expect(inviteUnanswered(null)).toBe(true);
    for (const reason of ['server', 'unsent', 'slow']) expect(inviteUnanswered({ ok: false, reason })).toBe(true);
    for (const reason of ['used', 'missing', 'self', 'no', 'capped', 'unavailable']) {
      expect(inviteUnanswered({ ok: false, reason })).toBe(false);
    }
    expect(inviteUnanswered({ ok: true })).toBe(false);
  });
});
