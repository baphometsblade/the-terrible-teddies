import { useEffect, useRef, useState } from 'react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { DOUBLE_PRESS_MS, ignoreKeyRepeat } from '@/lib/keyRepeat';
import { ALL_CARDS } from '@/stores/gameStore';
import { safeName } from '@/lib/social/ladder';
import { cardsFromIds } from '@/lib/social/ghostDeck';
import { REPORT_REASONS } from '@/lib/social/room';
import { copyText } from '@/lib/social/victoryCard';
import { encodeQr } from '@/lib/social/qr';
import {
  HANDLES_FLAG, LIVE_DARE_NOTICE, PRESENCE_EVENT, friendInviteUrl, handleVisibility, presenceLabel, setPresenceHidden, xIntentUrl,
} from '@/lib/social/friends';
import { flagEnabled, loadFeatureFlags } from '@/lib/featureFlags';
import {
  blockPlayer, challengeFriend, createFriendInvite, findPlayers, loadBlockedPlayers,
  loadFriendRequests, loadFriends, loadSuggestions, reasonText, removeFriend, reportPlayer,
  requestFriend, respondFriend, setAppearOffline, unblockPlayer,
} from '@/lib/social/client';
import { linkPlatform, loadAuthProviders, loadMyLinks, unlinkPlatform } from '@/lib/social/links';
import { subscribePresence } from '@/lib/social/presence';

const btn = `inline-flex h-11 items-center justify-center gap-2 rounded-xl px-4 font-display font-bold ${FOCUS_OUTLINE}`;
const field = `mt-1 h-11 w-full rounded-xl border border-white/10 bg-night-950/60 px-3 text-plush-100 ${FOCUS_OUTLINE}`;

// find_players answers 'missing' for a search it will not run: under two
// characters, or over its cap (24 on a server that predates the 32-character
// handles). Either way it found nobody, and the generic line for 'missing'
// ("That challenge is not on the bar") is about dare codes.
const NO_ONE = 'Nobody by that name is in the bar.';

// Blocking ends the stool and both follows, and a mis-tap used to do all of it
// on one press, so it takes two, as taking a deck off the bar does
// (SocialHouse): the first press arms the button and says what will happen,
// the second does it, and an armed button gives up on its own.
const BLOCK_ARMED_MS = 6000;
// What the first press says. The line about lifting a block is only true on a
// server that can list blocks (the same test as the Blocked section's), so it
// is only said there; an old server's player is told no more than they were.
const blockAsk = (name, canLift) => `Press again to block ${name}. The stool and the follows go with it.${
  canLift ? ' Lifting the block later does not bring them back.' : ''}`;
const BLOCKED_NOTICE = 'Blocked. They will not see you at the bar.';
const BLOCKED_NOTICE_UNDO = `${BLOCKED_NOTICE} You can undo that from Blocked, further down. The stool and the follows do not come back.`;
// Said where the Unblock buttons are, before one is pressed, and again by the
// notice after: unblock_player deletes the block and nothing else.
const UNBLOCK_RULE = 'Unblocking ends the block and nothing else. The stool and the follows do not come back.';
const unblockedNotice = (name) => `Unblocked ${name}. The stool and the follows do not come back.`;
// list_blocked_players always names a row (ladder_display_name falls back to
// Player_<id>), so this is for a row that somehow has no name.
const nameOf = (row) => row.username || 'that player';

const startGhost = (ticket, onStart, setNotice) => {
  const cards = cardsFromIds(ticket.deck, ALL_CARDS);
  if (cards.length < 8) {
    setNotice('That deck did not survive the night.');
    return;
  }
  onStart({
    matchId: ticket.matchId,
    rivalName: safeName(ticket.rivalName, 'A rival'),
    label: safeName(ticket.label, 'Saved deck'),
    cards,
  });
};

const QrCode = ({ text }) => {
  const modules = encodeQr(text);
  if (!modules) return null;
  const n = modules.length;
  const quiet = 4;
  const size = n + quiet * 2;
  const rects = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (!modules[r][c]) continue;
      rects.push(<rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width="1" height="1" />);
    }
  }
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Invite QR code"
      className="mt-3 h-44 w-44 rounded-lg bg-[#f5f0e6] p-1 text-[#120c1c]"
      shapeRendering="crispEdges"
    >
      {rects}
    </svg>
  );
};

const FriendsBar = ({ onStartBrawl }) => {
  const [ready, setReady] = useState(false);
  const [closed, setClosed] = useState(false);
  const [friends, setFriends] = useState([]);
  const [requests, setRequests] = useState([]);
  const [suggestions, setSuggestions] = useState([]);
  const [presence, setPresence] = useState({});
  const [providers, setProviders] = useState({ discord: false, x: false });
  const [linked, setLinked] = useState({ discord: false, x: false });
  const [handles, setHandles] = useState({ discord: '', x: '' });
  const [offline, setOffline] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState([]);
  const [invite, setInvite] = useState('');
  const [profile, setProfile] = useState(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // Whether the server keeps a linked handle from a stranger's search. Not
  // assumed: the client deploys before the migration that does it, so the line
  // under the link buttons says only what holds on every server until the
  // flag that migration seeds says otherwise. A cached answer starts it (a
  // returning player's flags are already on the device); a flags request that
  // fails leaves it as it was.
  const [masked, setMasked] = useState(() => flagEnabled(HANDLES_FLAG, false));
  // The players this one has blocked, or null while there is no list: a
  // server without list_blocked_players, a load that failed, or none yet. They
  // look alike on purpose (see refresh). A list, even an empty one, is also
  // what says this server can lift a block from here, so null keeps every
  // line that mentions lifting one off the screen.
  const [blocked, setBlocked] = useState(null);
  // The pal whose Block button has had its first press, if any.
  const [armedFor, setArmedFor] = useState(null);
  const armTimer = useRef(null);
  const armedAt = useRef(0);
  const blockedHeading = useRef(null);
  const palsHeading = useRef(null);
  const refocusBlocked = useRef(false);

  const refresh = async () => {
    const [pals, asks, ideas, mine, flags, locked] = await Promise.all([
      loadFriends(),
      loadFriendRequests(),
      loadSuggestions(),
      loadMyLinks(),
      loadAuthProviders(),
      // An extra, so nothing it does may close the panel: a load that throws
      // is a load that failed.
      loadBlockedPlayers().catch(() => ({ error: true, rows: [] })),
    ]);
    if (pals.unavailable) {
      setClosed(true);
      setReady(true);
      return null;
    }
    setClosed(false);
    setFriends(pals.rows || []);
    setRequests(asks.rows || []);
    setSuggestions(ideas.rows || []);
    setProviders(flags);
    if (mine.ok) {
      setHandles({
        discord: mine.discord?.linked ? mine.discord.name : '',
        x: mine.x?.linked ? mine.x.name : '',
      });
      setOffline(Boolean(mine.appear_offline));
      setLinked({ discord: Boolean(mine.discord?.linked), x: Boolean(mine.x?.linked) });
    }
    // Silent when the list cannot be had: no banner and no notice, because a
    // panel that complains about a feature the player never asked for is
    // worse than one that simply does not offer it, and an old server must
    // look as it did before the list existed.
    const listed = locked.unavailable || locked.error || !Array.isArray(locked.rows) ? null : locked.rows;
    setBlocked(listed);
    setReady(true);
    return listed;
  };

  useEffect(() => { refresh(); }, []);
  useEffect(() => subscribePresence(setPresence), []);
  useEffect(() => {
    let live = true;
    loadFeatureFlags().then(() => {
      if (live) setMasked(flagEnabled(HANDLES_FLAG, false));
    });
    return () => { live = false; };
  }, []);
  useEffect(() => () => clearTimeout(armTimer.current), []);

  // An armed Block button is armed by its first press and by nothing else:
  // any other move the player makes puts it back.
  const disarmBlock = () => {
    clearTimeout(armTimer.current);
    setArmedFor(null);
  };

  const run = async (work) => {
    if (busy) return;
    disarmBlock();
    setBusy(true);
    setNotice('');
    try { await work(); } finally { setBusy(false); }
  };

  // The Unblock button leaves with its row, and the focus with it (Chrome also
  // drops it from any button that is disabled while a request runs): it goes
  // to the Blocked heading, or to the pals above when that was the last one,
  // once the request is over and only if it was lost.
  useEffect(() => {
    if (busy || !refocusBlocked.current) return;
    refocusBlocked.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    (blockedHeading.current || palsHeading.current)?.focus();
  }, [busy]);

  const onChallenge = (row, mode) => run(async () => {
    const result = await challengeFriend(row.user_id, mode);
    if (mode === 'ghost') {
      if (!result.ticket) { setNotice(reasonText(result, 'ladder-challenge')); return; }
      startGhost(result.ticket, onStartBrawl, setNotice);
      return;
    }
    if (result.ok === false) { setNotice(reasonText(result, 'ladder-challenge')); return; }
    setNotice(LIVE_DARE_NOTICE);
  });

  const onSearch = () => run(async () => {
    const result = await findPlayers(query);
    if (result.ok === false) {
      setNotice(result.reason === 'missing' ? NO_ONE : reasonText(result));
      setFound([]);
      return;
    }
    setFound(result.rows || []);
    if (!result.rows?.length) setNotice(NO_ONE);
  });

  const onInvite = () => run(async () => {
    const result = await createFriendInvite();
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    setInvite(result.code || '');
  });

  const onCopyInvite = () => run(async () => {
    const url = friendInviteUrl(invite);
    if (!url) return;
    const ok = await copyText(url);
    setNotice(ok ? 'Invite copied. Send it to someone with terrible judgment.' : url);
  });

  const onLink = (platform) => run(async () => {
    const result = await linkPlatform(platform);
    if (result.ok === false) { setNotice(result.message || reasonText(result)); return; }
    if (result.reason === 'linked') {
      setNotice(platform === 'discord' ? 'Discord is already on this tab.' : 'X is already on this tab.');
      await refresh();
    }
  });

  const onUnlink = (platform) => run(async () => {
    const result = await unlinkPlatform(platform);
    if (result.ok === false) { setNotice(result.message || reasonText(result)); return; }
    setNotice(platform === 'discord'
      ? 'Discord is off. The server matches went with it.'
      : 'X is off. The handle went with it.');
    await refresh();
  });

  const onOffline = () => run(async () => {
    const next = !offline;
    const result = await setAppearOffline(next);
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    setPresenceHidden(next);
    setOffline(next);
    try { window.dispatchEvent(new Event(PRESENCE_EVENT)); } catch { /* no window in a test render */ }
  });

  const onBlock = () => {
    if (!profile) return;
    const who = profile.user_id;
    if (armedFor !== who) {
      armedAt.current = Date.now();
      setArmedFor(who);
      clearTimeout(armTimer.current);
      armTimer.current = setTimeout(() => setArmedFor(null), BLOCK_ARMED_MS);
      return;
    }
    // The second tap of the double-tap that armed it is not an answer.
    if (Date.now() - armedAt.current < DOUBLE_PRESS_MS) return;
    run(async () => {
      const result = await blockPlayer(who);
      if (result.ok === false) { setNotice(reasonText(result)); return; }
      setProfile(null);
      // Said after the list is read, so it only points at Blocked when
      // Blocked has them.
      const listed = await refresh();
      setNotice(listed?.some((row) => row.user_id === who) ? BLOCKED_NOTICE_UNDO : BLOCKED_NOTICE);
    });
  };

  const onUnblock = (row) => run(async () => {
    refocusBlocked.current = true;
    const result = await unblockPlayer(row.user_id);
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    setNotice(unblockedNotice(nameOf(row)));
    await refresh();
  });

  if (!ready) return <p className="text-sm text-plush-200">Checking who is in.</p>;
  if (closed) return <p className="text-sm text-plush-200">Pals are not open on this server yet.</p>;

  const inviteUrl = friendInviteUrl(invite);
  const armed = Boolean(profile) && armedFor === profile.user_id;
  const showDiscord = providers.discord || linked.discord;
  const showX = providers.x || linked.x;

  return (
    <section aria-labelledby="pals-heading" className="space-y-4">
      <h3 id="pals-heading" className="label-caps text-plush-300">Pals</h3>
      {notice && <p role="status" className="text-sm text-plush-200">{notice}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={offline}
          onClick={onOffline}
          disabled={busy}
          className={`${btn} ${offline ? 'btn-brass' : 'btn-glass'}`}
        >
          {offline ? 'Appearing offline' : 'Appear offline'}
        </button>
        <p className="text-sm text-plush-300">Let them wonder where you went.</p>
      </div>

      <div>
        <h4 className="text-sm font-bold text-plush-100">Logins</h4>
        {!showDiscord && !showX && (
          <p className="mt-2 text-sm text-plush-200">Discord and X are not on this bar yet.</p>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          {showDiscord && (linked.discord ? (
            <button type="button" onClick={() => onUnlink('discord')} disabled={busy} className={`${btn} btn-glass`}>
              Unlink Discord{handles.discord ? ` (${handles.discord})` : ''}
            </button>
          ) : (
            <button type="button" onClick={() => onLink('discord')} disabled={busy} className={`${btn} btn-brass`}>
              Link Discord
            </button>
          ))}
          {showX && (linked.x ? (
            <button type="button" onClick={() => onUnlink('x')} disabled={busy} className={`${btn} btn-glass`}>
              Unlink X{handles.x ? ` (@${handles.x})` : ''}
            </button>
          ) : (
            <button type="button" onClick={() => onLink('x')} disabled={busy} className={`${btn} btn-glass`}>
              Link X
            </button>
          ))}
        </div>
        {(showDiscord || showX) && (
          <p className="mt-2 text-xs text-plush-300">{handleVisibility({ discord: showDiscord, x: showX, masked })}</p>
        )}
        {showDiscord && (
          <p className="mt-2 text-xs text-plush-300">We keep a hash of shared servers, not the gossip.</p>
        )}
      </div>

      <div>
        <h4 className="text-sm font-bold text-plush-100">Bring someone</h4>
        <button type="button" onClick={onInvite} disabled={busy} className={`${btn} btn-brass mt-2`}>
          Write an invite
        </button>
        {inviteUrl && (
          <div className="mt-3">
            <p className="break-all text-xs text-plush-300">{inviteUrl}</p>
            <QrCode text={inviteUrl} />
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={onCopyInvite} disabled={busy} className={`${btn} btn-glass`}>
                Copy the invite
              </button>
              <a
                className={`${btn} btn-glass`}
                href={xIntentUrl(inviteUrl)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Share the invite on X
              </a>
            </div>
          </div>
        )}
      </div>

      <div>
        <label className="block text-sm text-plush-200" htmlFor="pal-search">
          A name, or a whole Discord handle
          <input
            id="pal-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={32}
            className={field}
          />
        </label>
        <button type="button" onClick={onSearch} disabled={busy} className={`${btn} btn-glass mt-2`}>
          Find them
        </button>
        <ul className="mt-2 space-y-2">
          {found.map((row) => (
            <li key={row.user_id} className="flex min-h-11 flex-wrap items-center gap-2 rounded-xl btn-glass px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-display font-bold text-white">{row.username}</span>
              {row.discord_name && <span className="text-xs text-plush-300">{row.discord_name}</span>}
              {row.relation === 'none' && (
                <button
                  type="button"
                  className={`${btn} btn-brass`}
                  disabled={busy}
                  onClick={() => run(async () => {
                    const result = await requestFriend(row.user_id);
                    setNotice(result.ok === false ? reasonText(result) : 'Asked. Try not to hover.');
                    if (result.ok !== false) await refresh();
                  })}
                >
                  Ask them to sit
                </button>
              )}
              {row.relation === 'friend' && <span className="text-xs text-plush-200">Already sat down</span>}
              {row.relation === 'pending_out' && <span className="text-xs text-plush-200">Asked</span>}
              {row.relation === 'pending_in' && <span className="text-xs text-plush-200">They asked</span>}
            </li>
          ))}
        </ul>
      </div>

      {suggestions.length > 0 && (
        <div>
          <h4 className="text-sm font-bold text-plush-100">Same servers. Same bad ideas.</h4>
          <ul className="mt-2 space-y-2">
            {suggestions.map((row) => (
              <li key={row.user_id} className="flex min-h-11 flex-wrap items-center gap-2 rounded-xl btn-glass px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-display font-bold text-white">{row.username}</span>
                  <span className="block text-xs text-plush-300">
                    {row.shared} {row.shared === 1 ? 'server' : 'servers'} in common
                  </span>
                </span>
                <button
                  type="button"
                  className={`${btn} btn-brass`}
                  disabled={busy}
                  onClick={() => run(async () => {
                    const result = await requestFriend(row.user_id);
                    setNotice(result.ok === false ? reasonText(result) : 'Asked. They share a room already.');
                    if (result.ok !== false) await refresh();
                  })}
                >
                  Ask them to sit
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {requests.length > 0 && (
        <div>
          <h4 className="text-sm font-bold text-plush-100">At the door</h4>
          <ul className="mt-2 space-y-2">
            {requests.map((row) => (
              <li key={row.id} className="rounded-xl btn-glass px-3 py-2">
                <p className="truncate font-display font-bold text-white">{row.username}</p>
                {row.direction === 'in' ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={`${btn} btn-brass`}
                      disabled={busy}
                      onClick={() => run(async () => {
                        const result = await respondFriend(row.id, true);
                        setNotice(result.ok === false ? reasonText(result) : 'They said yes. Terrible judgment, the both of you.');
                        await refresh();
                      })}
                    >
                      Let them sit
                    </button>
                    <button
                      type="button"
                      className={`${btn} btn-glass`}
                      disabled={busy}
                      onClick={() => run(async () => {
                        await respondFriend(row.id, false);
                        setNotice('Not tonight.');
                        await refresh();
                      })}
                    >
                      Not tonight
                    </button>
                  </div>
                ) : <p className="text-xs text-plush-300">Waiting on them.</p>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h4 ref={palsHeading} tabIndex={-1} className="text-sm font-bold text-plush-100 focus:outline-none">Who sits with you</h4>
        {friends.length === 0 && <p className="mt-2 text-sm text-plush-200">No pals yet. The stool next to you is getting ideas.</p>}
        <ul className="mt-2 space-y-2">
          {friends.map((row) => (
            <li key={row.user_id}>
              <button
                type="button"
                onClick={() => { disarmBlock(); setProfile(row); }}
                className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left btn-glass ${FOCUS_OUTLINE}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-display font-bold text-white">{row.username}</span>
                  <span className="block truncate text-xs text-plush-300">
                    {presenceLabel(presence[row.user_id])}
                    {row.discord_name ? ` · ${row.discord_name}` : ''}
                    {row.x_name ? ` · @${row.x_name}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-plush-200">{row.tier}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {profile && (
        <div className="panel-glass rounded-xl p-3">
          <h4 className="font-display text-xl font-extrabold text-white">{safeName(profile.username, 'A pal')}</h4>
          <p className="mt-1 text-sm text-plush-200">{presenceLabel(presence[profile.user_id])}. {profile.tier}.</p>
          <div className="mt-3 flex flex-col gap-2">
            <button type="button" disabled={busy} onClick={() => onChallenge(profile, 'ghost')} className={`inline-flex min-h-11 w-full items-center justify-center rounded-xl px-4 py-2 text-center font-display font-bold whitespace-normal btn-brass ${FOCUS_OUTLINE}`}>
              Slide into their DMs. Well, their deck.
            </button>
            <button type="button" disabled={busy} onClick={() => onChallenge(profile, 'live')} className={`${btn} btn-glass w-full`}>
              Say it to their face
            </button>
            <button
              type="button"
              disabled={busy}
              className={`${btn} btn-glass`}
              onClick={() => run(async () => {
                await removeFriend(profile.user_id);
                setProfile(null);
                setNotice('Stool is free again. The follows stayed.');
                await refresh();
              })}
            >
              Stand up
            </button>
            {/* Armed or not, the same box: only the words change, so nothing
                moves under a finger that is about to press again. */}
            <button
              type="button"
              disabled={busy}
              className={`${btn} btn-glass`}
              onClick={onBlock}
              onBlur={disarmBlock}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && armed) {
                  // Takes the question back and leaves the dialog open: the
                  // dialog hears Escape on document, below React's root, and
                  // React's stopPropagation stops the native event there.
                  event.preventDefault();
                  event.stopPropagation();
                  disarmBlock();
                  return;
                }
                ignoreKeyRepeat(event);
              }}
            >
              {armed ? 'Press again to block' : 'Block'}
            </button>
          </div>
          {/* What the first press says, for a screen reader. Not the notice at
              the top of the panel: a line that appears up there moves this
              button down the page, where a browser that does not anchor the
              scroll puts "Stand up" under the finger that was about to press
              Block again. This one takes no room. */}
          <span className="sr-only" aria-live="polite" aria-atomic="true">
            {armed ? blockAsk(safeName(profile.username, 'this player'), blocked !== null) : ''}
          </span>
          <div className="mt-2 flex flex-wrap gap-2">
            {REPORT_REASONS.map((reason) => (
              <button
                key={reason.id}
                type="button"
                disabled={busy}
                className={`${btn} btn-glass`}
                onClick={() => run(async () => {
                  const result = await reportPlayer(profile.user_id, reason.id);
                  setNotice(result.ok === false ? reasonText(result) : 'The bar has it. They do not get a copy.');
                })}
              >
                {reason.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {blocked && blocked.length > 0 && (
        <div>
          <h4 ref={blockedHeading} tabIndex={-1} className="text-sm font-bold text-plush-100 focus:outline-none">Blocked</h4>
          <p className="mt-1 text-xs text-plush-300">{UNBLOCK_RULE}</p>
          <ul className="mt-2 space-y-2">
            {blocked.map((row) => (
              <li key={row.user_id} className="flex min-h-11 flex-wrap items-center gap-2 rounded-xl btn-glass px-3 py-2">
                {/* Wraps rather than cutting the name short: this is the list a
                    player reads to decide whom to let back in. */}
                <span className="min-w-0 flex-1 break-words font-display font-bold text-white">{nameOf(row)}</span>
                <button
                  type="button"
                  aria-label={`Unblock ${nameOf(row)}`}
                  disabled={busy}
                  onClick={() => onUnblock(row)}
                  onKeyDown={ignoreKeyRepeat}
                  className={`${btn} btn-brass`}
                >
                  Unblock
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};

export default FriendsBar;
