import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState,
} from 'react';
import { houseRuleById } from '@/lib/houseRules';
import {
  GIVE_UP_MS, LIVE_POLL_MS, leaveOnTheWayOut, newActionId, pollDelay, pvpPost, watchViews,
} from '@/lib/pvp/client';
import { cardsFor, knownDeck } from '@/lib/pvp/decks';
import { INVITE_TTL_MS, QUEUE_POLL_MS } from '@/lib/pvp/timing';
import { dropPubSeat, hasPubSeat, holdPubSeat } from '@/lib/pubSeat';
import { collectiblePool, isCardAvailable, refreshPackSeasons } from '@/lib/seasons';
import { cardsFromIds, toGhostId } from '@/lib/social/ghostDeck';
import { drawGhost, loadSocial, ticketFrom } from '@/lib/social/client';
import { PUBLIC_ORIGIN, safeName, tierAt } from '@/lib/social/ladder';
import { copyText } from '@/lib/social/victoryCard';
import { openReplay, replayForMatch } from '@/lib/replay/client';
import { supabase } from '@/utils/supabaseClient';
import { ALL_CARDS, useGameStore } from '@/stores/gameStore';
import { playSound } from '@/utils/sounds';
import { isYours } from './pub/pubTable';
import PubForfeit from './pub/PubForfeit';
import PubLobby from './pub/PubLobby';
import PubOver from './pub/PubOver';
import PubReveal from './pub/PubReveal';
import PubSearching from './pub/PubSearching';
import PubTable from './pub/PubTable';
import { takeMatch } from './pub/pubBook';
import { focusLost } from './pub/pubKit';
import {
  ACCEPT_REFUSED, GHOST_FALLBACK, GHOST_NONE, INVITE, LOBBY, OVER, QUEUE_FALLBACK, QUEUE_LOST, QUEUE_STUCK,
  SEAT_ASKING, TABLE, unfieldableLine,
} from './pub/pubLines';
import {
  acceptNotice, clockSkew, codeFrom, createNotice, deckCards, faceOf, moveNotice,
} from './pub/pubTable';

const REVEAL_MS = 2000;
// A move is a round trip. Past the first of these the table says it is still
// waiting; past GIVE_UP_MS it stops, so one lost answer cannot hold the match.
const SLOW_MS = 2500;
const NOTICE_MS = 6000;
const BEAT_MS = 10000;
const LIVE_CODE = /^[0-9a-f]{10}$/i;

const inPlay = (view) => !!(view?.matchId && view.phase !== 'over');
// 'claimed' is a stool whose match is being dealt at this moment.
const seated = (status) => status.status === 'waiting' || status.status === 'claimed';
const unreachable = () => ({ ok: false, error: 'unreachable' });
// Nothing came back, or the bar failed with the work perhaps half done: a stool
// is written before the answer that says so. What it did is not known.
const lost = (result) => result?.error === 'unreachable' || result?.error === 'server';
const patiently = (call) => Promise.race([
  call,
  new Promise((resolve) => { setTimeout(() => resolve(unreachable()), GIVE_UP_MS); }),
]).catch(unreachable);

/**
 * The live rated game. The server decides everything: this asks, keeps the view
 * it was last sent, and hands it to whichever screen that view belongs to (the
 * lobby, the queue, who sat down, the table, the end). See src/components/pub.
 */
const PubBrawl = forwardRef(function PubBrawl({ initialCode = '', onGhost, onLeave, onMatch }, ref) {
  const playerName = useGameStore((s) => s.playerName);
  const ownedCards = useGameStore((s) => s.ownedCards);
  const currentDeck = useGameStore((s) => s.currentDeck);
  const savedDecks = useGameStore((s) => s.savedDecks);
  const recordLiveBrawl = useGameStore((s) => s.recordLiveBrawl);
  const decks = useMemo(() => [{ name: 'The one you fight with', cards: currentDeck || [] }, ...(savedDecks || [])], [currentDeck, savedDecks]);

  const [deckIndex, setDeckIndex] = useState(0);
  const [rule, setRule] = useState('standard');
  const [code, setCode] = useState(initialCode || '');
  // The player came by an invite's link, and has not sat at that table yet.
  const [arrived, setArrived] = useState(!!initialCode);
  const [host, setHost] = useState(null);
  const [invite, setInvite] = useState('');
  const [inviteBorn, setInviteBorn] = useState(0);
  const [terms, setTerms] = useState({ rule: '', deck: '' });
  const [linkNote, setLinkNote] = useState('');
  // One line at a time, beside the control it answers.
  const [note, setNote] = useState({ where: '', text: '' });
  const [queue, setQueue] = useState(null);
  const [since, setSince] = useState(0);
  const [view, setView] = useState(null);
  const [reveal, setReveal] = useState(false);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState('');
  const [slow, setSlow] = useState(false);
  const [asking, setAsking] = useState(null);
  const [rating, setRating] = useState(null);
  const [paid, setPaid] = useState(null);
  // Whose save this is. Another tab can sign somebody else in during a match.
  const owner = useGameStore((s) => s.ownerUserId);
  const soundEnabled = useGameStore((s) => s.soundEnabled);
  const [playedBy] = useState(owner ?? null);
  const [userId, setUserId] = useState('');

  const rootRef = useRef(null);
  const titleRef = useRef(null);
  // The decks this page put down, for the fight log: the one it queued with,
  // and the one an invite was made or taken up with, which stays as it was
  // while the player does something else. A match come back to after a reload
  // does not say which deck it was, and is filed without one.
  const deckRef = useRef({ queue: null, invite: null });
  const viewRef = useRef(null);
  const queueRef = useRef(null);
  const inviteRef = useRef('');
  const liveRef = useRef(false);
  const seenAtRef = useRef(0);
  const skewRef = useRef(null);
  const busyRef = useRef('');
  // Matches this screen is finished with. The queue's own row keeps naming the
  // last one, so without this it would be shown, and paid, again.
  const done = useRef(new Set());
  const booked = useRef(new Set());
  const knowsLast = useRef(false);
  // A seat was asked for or given up and the answer did not say how it went
  // (`lost`), so the bar may be holding one.
  const unsure = useRef(false);
  const leaveSent = useRef(null);
  // The request that is out, and how many times the player has walked away from
  // the queue, for a fight waiting on either (the handle's standUp).
  const asked = useRef(null);
  const walkedOff = useRef(0);
  const faults = useRef(0);
  // A seat being asked for is as good as held: the answer lands on the server
  // whether or not anybody is still here to see it.
  const seatAskedFor = () => busyRef.current === 'join' || busyRef.current === 'code';
  viewRef.current = view;
  queueRef.current = queue;
  inviteRef.current = invite;

  const say = useCallback((where, text) => setNote({ where, text: text || '' }), []);
  const said = (where) => (note.where === where ? note.text : '');

  // ---- The deck ----------------------------------------------------------

  const deck = decks[deckIndex] || decks[0];
  const shown = useMemo(() => deckCards(deck?.cards), [deck]);
  const deckIds = useMemo(() => (deck?.cards || []).map((id) => toGhostId(id)).filter((id) => id != null), [deck]);
  const ownedSet = new Set((ownedCards || []).map(String));
  const shut = (cardsFor(deckIds) || []).filter((card) => (
    !isCardAvailable(card.id) || !(ownedSet.has(String(card.id)) || (card.filed != null && ownedSet.has(String(card.filed))))
  ));
  const deckError = knownDeck(deck?.cards || []) || (shut.length ? unfieldableLine([...new Set(shut.map((card) => card.name))]) : '');
  const face = useMemo(() => faceOf(shown), [shown]);

  // ---- What the server says ----------------------------------------------

  /**
   * How the line is, from an answer to one of the screen's own looks: down when
   * nothing came back, and when the bar has failed twice running (once is a
   * stumble, and the next look is seconds away). Any other answer clears it.
   */
  const hear = useCallback((answer) => {
    faults.current = answer?.error === 'server' ? faults.current + 1 : 0;
    if (answer?.error === 'unreachable' || faults.current > 1) setOffline(true);
    else if (!faults.current) setOffline(false);
  }, []);

  /** Keep a view, unless it is of a match this screen is done with or behind the one it has. */
  const keep = useCallback((next) => {
    if (!next?.matchId || done.current.has(next.matchId)) return false;
    const now = viewRef.current;
    if (now?.matchId && now.matchId !== next.matchId && (inPlay(now) || now.phase === 'over')) return false;
    skewRef.current = clockSkew(next.servedAt, Date.now(), skewRef.current);
    if (now?.matchId === next.matchId) {
      if (Number(next.version) < Number(now.version)) return true;
      const settled = next.yourDelta ?? now.yourDelta ?? null;
      viewRef.current = { ...next, yourDelta: settled };
    } else {
      viewRef.current = next;
      // Who sat down, once a match and only as it opens. A seat taken up again
      // after a reload goes straight back to its table.
      if (next.phase === 'mulligan' && !next.mulliganDone) setReveal(true);
      setNote({ where: '', text: '' });
      setPaid(null);
      setInvite('');
      setInviteBorn(0);
      setLinkNote('');
      // An invite's match did not come from the queue, and a stool still held
      // there would be dealt a stranger as this one ends. The bar stands both
      // players up itself (20261228130100); one without that is asked to.
      if (inPlay(next) && next.kind && next.kind !== 'ladder') leaveSent.current = pvpPost('pvp-queue', { op: 'leave' });
    }
    setQueue(null);
    queueRef.current = null;
    unsure.current = false;
    setView(viewRef.current);
    return true;
  }, []);

  useEffect(() => {
    let live = true;
    let timer = null;
    // Asked again until it says who this is: a token that needed renewing on a
    // bad line reads as nobody, and nobody has no seat and hears of no match.
    const whose = () => supabase.auth.getSession().catch(() => null).then((found) => {
      if (!live) return;
      const id = found?.data?.session?.user?.id;
      if (id) setUserId(id);
      else timer = setTimeout(whose, QUEUE_POLL_MS);
    });
    whose();
    refreshPackSeasons();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  const readRating = useCallback(() => loadSocial().then((mine) => {
    const value = Number(mine?.rating);
    if (mine?.ok && Number.isFinite(value)) setRating(value);
  }).catch(() => {}), []);

  // A seat this account already has: a match left by a reload or a closed tab,
  // or a place in the queue. The match before those is remembered so that it is
  // not taken for a new one.
  useEffect(() => {
    if (!userId) return undefined;
    let live = true;
    readRating();
    pvpPost('pvp-queue', { op: 'status' }).then((status) => {
      if (!live) return;
      if (!status?.ok) {
        // Nobody knows whether there is a seat, and a match's clock does not
        // wait for a bad line. The poll goes on asking until the bar says.
        if (viewRef.current || queueRef.current || knowsLast.current) return;
        unsure.current = true;
        if (hasPubSeat(userId) && !busyRef.current) say('join', SEAT_ASKING);
        return;
      }
      if (status.view?.phase === 'over') done.current.add(status.view.matchId);
      knowsLast.current = true;
      if (viewRef.current) return;
      // A match under way is shown whatever was pressed while this was out. A
      // place in the queue is left to the press.
      if (inPlay(status.view)) keep(status.view);
      else if (!queueRef.current && !busyRef.current && seated(status)) {
        setSince(Date.now() - (Number(status.waitMs) || 0));
        setQueue(status);
      }
    });
    return () => { live = false; };
  }, [userId, keep, readRating, say]);

  useEffect(() => {
    if (!userId) return undefined;
    const stop = watchViews(userId, (payload) => {
      if (!payload?.matchId) return;
      seenAtRef.current = Date.now();
      // Nobody here asked for this match, and it is over: another tab's.
      if (payload.phase === 'over' && !viewRef.current && !queueRef.current && !inviteRef.current) return;
      if (keep(payload)) hear(payload);
    }, (live) => { liveRef.current = live; });
    return () => {
      liveRef.current = false;
      stop();
    };
  }, [userId, keep, hear]);

  const matchId = view?.matchId || '';
  useEffect(() => {
    if (!reveal || !matchId) return undefined;
    const timer = setTimeout(() => setReveal(false), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [reveal, matchId]);

  useEffect(() => {
    let stop = false;
    // An invite somebody may take at any moment used to be heard of only on
    // the socket. A subscribed channel that misses a push left the host on
    // "Wait here" while the guest's clock ran, so the host looks as the queue
    // does: slowly with the socket, faster without it.
    const hosting = () => !!inviteRef.current;
    const looking = () => unsure.current || hosting();
    const tick = async () => {
      const current = viewRef.current;
      if (inPlay(current)) {
        if (liveRef.current && Date.now() - seenAtRef.current < LIVE_POLL_MS) return;
        seenAtRef.current = Date.now();
        const sync = await pvpPost('pvp-action', { op: 'sync', matchId: current.matchId });
        if (stop) return;
        hear(sync);
        if (sync?.view) keep(sync.view);
        return;
      }
      const waiting = !!queueRef.current;
      if (current || !(waiting || looking())) return;
      const status = await pvpPost('pvp-queue', { op: 'status' });
      if (stop || viewRef.current) return;
      // Left while the answer was out: whatever it says is about a place that
      // has been given up. Except a match, which leaving the queue does not end.
      if (waiting && !queueRef.current && !inPlay(status?.view)) return;
      hear((waiting || looking()) ? status : null);
      if (!status?.ok) return;
      const wondered = unsure.current && !busyRef.current;
      if (wondered) unsure.current = false;
      // What the look on opening would have settled, when that one was lost.
      const first = !knowsLast.current;
      knowsLast.current = true;
      if (wondered) setNote((was) => (was.text === SEAT_ASKING ? { where: '', text: '' } : was));
      if (status.view) {
        if (status.view.phase === 'over' && !waiting && first) done.current.add(status.view.matchId);
        else keep(status.view);
        return;
      }
      if (!waiting) {
        if (!wondered || !seated(status)) return;
        say('', '');
        setSince(Date.now() - (Number(status.waitMs) || 0));
        setQueue(status);
        return;
      }
      if (status.status === 'empty' || status.status === 'left') {
        // Given up for the ghost that is on its way, which says how it went.
        if (busyRef.current === 'ghost') return;
        setQueue(null);
        say('join', QUEUE_LOST);
        return;
      }
      setQueue((was) => (was ? { ...was, ...status } : was));
    };
    // One look at a time, on the schedule pollDelay sets: the old bare
    // setInterval sent a queue call every 750 ms even while the last one was
    // still out, and kept asking from a hidden tab.
    let timer = null;
    let out = false;
    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const delay = () => {
      const current = viewRef.current;
      return pollDelay({
        inMatch: inPlay(current),
        queued: !current && (!!queueRef.current || looking() || seatAskedFor()),
        live: liveRef.current,
        hidden: hidden(),
      });
    };
    const schedule = (ms) => {
      clearTimeout(timer);
      timer = null;
      if (!stop && ms != null) timer = setTimeout(run, ms);
    };
    const run = async () => {
      if (stop || out) return;
      if (delay() == null) return; // visibilitychange picks it up again
      out = true;
      try {
        await tick();
      } catch {
        // A look that broke is a look that said nothing. The next one is due.
      } finally {
        out = false;
        schedule(delay());
      }
    };
    const onVisibility = () => schedule(hidden() ? delay() : 0);
    document.addEventListener('visibilitychange', onVisibility);
    schedule(delay());
    return () => {
      stop = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [keep, say, hear]);

  const live = inPlay(view);
  const act = useCallback((intent) => {
    const current = viewRef.current;
    return pvpPost('pvp-action', {
      op: 'act',
      matchId: current.matchId,
      actionId: newActionId(),
      turn: current.turnNumber,
      version: current.version,
      intent,
    });
  }, []);

  // A reload in the middle of a match comes straight back here (App reads it).
  // Leaving the pub is the player's own answer, so it ends with the screen.
  const version = view?.version;
  const heardMatch = useRef('');
  const heardVersion = useRef(null);
  useEffect(() => {
    if (!matchId) return;
    if (heardMatch.current !== matchId) {
      heardMatch.current = matchId;
      heardVersion.current = version;
      playSound('matchFound', soundEnabled);
      return;
    }
    if (heardVersion.current !== version) {
      heardVersion.current = version;
      if (view && !isYours(view) && view.phase !== 'over') playSound('opponentMove', soundEnabled);
    }
  }, [matchId, version, view, soundEnabled]);
  useEffect(() => {
    if (live) holdPubSeat(userId);
    else if (matchId) dropPubSeat();
  }, [live, matchId, version, userId]);
  useEffect(() => dropPubSeat, []);

  // The seat is kept warm whatever the other side does: this used to start
  // over at every move, so a quick rival could keep it from ever beating.
  useEffect(() => {
    if (!live) return undefined;
    const beat = setInterval(() => {
      if (!inPlay(viewRef.current)) return;
      act({ type: 'heartbeat' }).then((result) => {
        if (!result?.view) return;
        hear(result);
        keep(result.view);
      });
    }, BEAT_MS);
    const onShow = () => {
      if (document.visibilityState !== 'visible' || !inPlay(viewRef.current)) return;
      act({ type: 'heartbeat' }).then((result) => {
        if (!result?.view) return;
        hear(result);
        keep(result.view);
      });
      pvpPost('pvp-action', { op: 'sync', matchId: viewRef.current.matchId }).then((sync) => {
        if (sync?.view) {
          hear(sync);
          keep(sync.view);
        }
      });
    };
    document.addEventListener('visibilitychange', onShow);
    return () => {
      clearInterval(beat);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [live, matchId, act, keep, hear]);

  const book = useCallback((over) => {
    if (over?.phase !== 'over' || booked.current.has(over.matchId)) return;
    booked.current.add(over.matchId);
    if (!takeMatch(over.matchId, playedBy)) return;
    setPaid(recordLiveBrawl({
      won: !!over.youWon,
      damage: over.self?.damage || 0,
      healing: over.self?.healing || 0,
      cards: over.self?.cards || 0,
      finalHP: over.self?.health ?? 0,
      night: over.night,
      // For the fight log. A live turn is one seat's, a turn at home is both.
      turns: Math.ceil((over.turnNumber || 0) / 2),
      quit: !over.youWon && over.reason === 'forfeit',
      deck: deckRef.current[over.kind === 'ladder' ? 'queue' : 'invite'],
    }) || null);
  }, [recordLiveBrawl, playedBy]);

  const settled = view?.phase === 'over' ? view.yourDelta : undefined;
  useEffect(() => {
    if (view?.phase !== 'over') return;
    book(view);
    setAsking(null);
    setReveal(false);
  }, [view, book]);
  useEffect(() => {
    if (settled === null || settled === undefined) return;
    setRating(null);
    readRating();
  }, [settled, matchId, readRating]);

  // ---- What the player asks ----------------------------------------------

  /** One request at a time, with a word when it drags. */
  const ask = async (what, call) => {
    if (busyRef.current) return null;
    busyRef.current = what;
    setBusy(what);
    const late = setTimeout(() => setSlow(true), SLOW_MS);
    let settled;
    asked.current = new Promise((resolve) => { settled = resolve; });
    try {
      return await call();
    } finally {
      clearTimeout(late);
      busyRef.current = '';
      setBusy('');
      setSlow(false);
      settled();
    }
  };
  const send = (intent) => ask('move', async () => {
    if (!inPlay(viewRef.current)) return null;
    // What was said about the last move is not about this one.
    say('', '');
    const result = await patiently(act(intent));
    if (result?.view) {
      hear(result);
      keep(result.view);
      return result;
    }
    // The table this move was made on is not the table any more. 'closed' is a
    // match that ended while it was on its way, and the end speaks for itself.
    const moved = { stale: TABLE.stale, out_of_turn: TABLE.outOfTurn, closed: '' }[result?.error];
    if (moved !== undefined) {
      const sync = await patiently(pvpPost('pvp-action', { op: 'sync', matchId: viewRef.current?.matchId }));
      if (sync?.view) keep(sync.view);
      say('table', moved);
      return result;
    }
    say('table', moveNotice(result));
    return result;
  });

  const join = () => ask('join', async () => {
    // Sent past a leave that is still out, this one would be undone by it.
    await leaveSent.current;
    say('', '');
    deckRef.current.queue = deck?.cards || null;
    const result = await patiently(pvpPost('pvp-queue', { op: 'join', deck: deckIds, name: playerName }));
    unsure.current = lost(result);
    if (result?.ok) hear(result);
    if (result?.view && keep(result.view)) return;
    if (result?.ok) {
      setSince(Date.now() - (Number(result.waitMs) || 0));
      setQueue(result);
      queueRef.current = result;
    } else if (['unreachable', 'auth', 'server'].includes(result?.error)) say('join', moveNotice(result));
    else say('join', result?.message || QUEUE_FALLBACK);
  });

  // A cancel that lost a race can answer claimed, or a match. Stay on the
  // stool, or sit at the table, rather than walking off a place still held.
  const heldAfterLeave = async (result, held) => {
    if (result?.view && keep(result.view)) return true;
    if (!result?.ok || !seated(result)) return false;
    const status = await patiently(pvpPost('pvp-queue', { op: 'status' }));
    if (status?.view && keep(status.view)) return true;
    if (status?.ok && seated(status)) {
      setSince(Date.now() - (Number(status.waitMs) || 0));
      setQueue(status);
      queueRef.current = status;
      say('join', QUEUE_STUCK);
      return true;
    }
    if (status?.ok && (status.status === 'left' || status.status === 'empty')) return false;
    // The cancel said the stool is still held, and this look did not say otherwise.
    // A match or a newer sitting that arrived meanwhile stays as it is.
    if (inPlay(viewRef.current) || (queueRef.current && queueRef.current !== held)) return true;
    if (held) {
      setQueue(held);
      queueRef.current = held;
    }
    unsure.current = true;
    say('join', QUEUE_STUCK);
    return true;
  };

  const leaveQueue = async () => {
    const held = queueRef.current;
    const since = held?.enqueued_at;
    walkedOff.current += 1;
    setQueue(null);
    queueRef.current = null;
    hear(null);
    leaveSent.current = patiently(pvpPost('pvp-queue', {
      op: 'leave', giveUp: true, enqueuedAt: since,
    }));
    const result = await leaveSent.current;
    if (await heldAfterLeave(result, held)) return;
    if (!lost(result)) return;
    unsure.current = true;
    say('join', QUEUE_STUCK);
  };

  // Before a fight that leaves this screen: a rival could sit down to a stool
  // still held, while the player was away fighting. True once it is given up.
  const standUp = async () => {
    say('', '');
    const left = await patiently(pvpPost('pvp-queue', { op: 'leave' }));
    // It answers ok as well when a rival has the stool already, so look.
    const now = left?.ok ? await patiently(pvpPost('pvp-queue', { op: 'status' })) : left;
    if (!now?.ok) {
      say(queueRef.current ? 'ghost' : 'join', QUEUE_STUCK);
      return false;
    }
    if (inPlay(now.view)) {
      keep(now.view);
      return false;
    }
    if (!seated(now)) return true;
    // Somebody is sitting down to it now. The next look at the queue has them.
    setSince(Date.now() - (Number(now.waitMs) || 0));
    setQueue((was) => ({ ...was, ...now }));
    return false;
  };

  const ghost = () => ask('ghost', async () => {
    if (!(await standUp())) return;
    const drawn = await patiently(drawGhost());
    // A live rival sat down meanwhile, or the player left the queue or the pub.
    // The fight is on the ladder, so nobody is put in it who stopped waiting.
    if (!queueRef.current) return;
    setQueue(null);
    queueRef.current = null;
    const ticket = ticketFrom(drawn);
    const known = ticket ? cardsFor(ticket.deck) : null;
    const closed = known && known.some((card) => !isCardAvailable(card.id));
    // With the cards themselves, as the ladder sends them: if the server will
    // not lock the deal, the board plays these, and without them it dealt a
    // house crew under this rival's name.
    const cards = ticket ? cardsFromIds(ticket.deck, collectiblePool(ALL_CARDS)) : [];
    if (known && !closed && cards.length === known.length && onGhost) {
      onGhost({
        ...ticket,
        rivalName: safeName(ticket.rivalName, 'A rival'),
        label: safeName(ticket.label, 'Saved deck'),
        cards,
      });
    } else say('join', drawn?.reason === 'empty' || closed ? GHOST_NONE : GHOST_FALLBACK);
  });

  const createInvite = (kind) => ask('invite', async () => {
    say('', '');
    const result = await patiently(pvpPost('pvp-invite', {
      op: 'create', deck: deckIds, name: playerName, kind, rule,
    }));
    if (result?.code) {
      deckRef.current.invite = deck?.cards || null;
      setInvite(result.code);
      setInviteBorn(Date.now());
      setTerms({ rule: houseRuleById(rule).label, deck: deck.name });
      setLinkNote('');
    } else say('invite', createNotice(result));
  });

  const accept = () => ask('code', async () => {
    say('', '');
    // Down before the answer: the socket can bring the table first.
    const hosting = deckRef.current.invite;
    deckRef.current.invite = deck?.cards || null;
    const result = await patiently(pvpPost('pvp-invite', {
      op: 'accept', code: codeFrom(code), deck: deckIds, name: playerName,
    }));
    unsure.current = lost(result);
    if (result?.view && keep(result.view)) {
      hear(result);
      setCode('');
      setArrived(false);
    } else {
      // Turned away, so an invite of the player's own is still the deck it was.
      if (result?.ok === false && !lost(result)) deckRef.current.invite = hosting;
      say('code', acceptNotice(result));
    }
  });

  const link = invite ? `${PUBLIC_ORIGIN}/?pub=${invite}` : '';
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const copy = async () => setLinkNote((await copyText(link)) ? INVITE.copied : INVITE.shown);
  const share = async () => {
    try {
      await navigator.share({ title: INVITE.shareTitle, text: INVITE.share, url: link });
      setLinkNote(INVITE.shared);
    } catch (error) {
      // Closing the share sheet is a change of mind, not a failure.
      if (error?.name !== 'AbortError') await copy();
    }
  };

  // Whose table a code is for, before sitting at it. Only a whole code is
  // looked up, and a used one says so here rather than after the press.
  const wanted = codeFrom(code);
  useEffect(() => {
    setHost(null);
    if (!userId || !LIVE_CODE.test(wanted)) return undefined;
    let current = true;
    const timer = setTimeout(() => {
      pvpPost('pvp-invite', { op: 'preview', code: wanted }).then((found) => {
        if (!current) return;
        if (found?.ok && found.name) setHost({ name: safeName(found.name, 'A rival'), rule: houseRuleById(found.rules?.id) });
        else if (found?.error === 'missing') say('code', ACCEPT_REFUSED.missing);
        else if (found?.error === 'slow') say('code', ACCEPT_REFUSED.slow);
      });
    }, 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [wanted, userId, say]);

  const again = () => {
    const last = viewRef.current;
    if (last?.matchId) done.current.add(last.matchId);
    viewRef.current = null;
    setView(null);
    setPaid(null);
    say('', '');
    // A rated queue match sits again at once. An invite goes back to the
    // lobby, where a new challenge can be sent.
    if (last?.kind === 'ladder') join();
  };

  const watch = () => patiently(replayForMatch(view.matchId)).then((found) => {
    if (found?.id) openReplay({ id: found.id });
    else say('over', OVER.winding);
  });

  const forfeit = async () => {
    const leaving = !!asking?.leaving;
    let result = await send({ type: 'forfeit' });
    // The other side moved first, so this one was turned away with the old
    // table. The player has answered already; ask again on the new one.
    for (let tries = 0; tries < 2 && result?.error === 'stale' && inPlay(viewRef.current); tries += 1) {
      result = await send({ type: 'forfeit' });
    }
    if (!leaving || !result) return;
    // Gone either way: a forfeit that never arrived is a seat left empty, and
    // the clock ends that one. The result is booked here because the screen, and
    // the effect that books it, are about to go. It is on the table's own view
    // when the match had ended before the forfeit got there.
    book(result?.view || viewRef.current);
    onLeave?.();
  };

  // A page that closes takes its player off the stool, and so does one that is
  // taken away (another tab signed somebody else in). Nothing is sent about a
  // match: a reload is a page closing too, and comes straight back to it.
  useEffect(() => {
    const giveUp = () => {
      if (!inPlay(viewRef.current) && (queueRef.current || unsure.current || seatAskedFor())) leaveOnTheWayOut();
    };
    window.addEventListener('pagehide', giveUp);
    return () => {
      window.removeEventListener('pagehide', giveUp);
      if (queueRef.current) leaveOnTheWayOut();
    };
  }, []);

  // The link stops seating anyone at half an hour. The host should not keep
  // offering it after that.
  useEffect(() => {
    if (!invite || !inviteBorn) return undefined;
    const left = INVITE_TTL_MS - (Date.now() - inviteBorn);
    const expire = () => {
      setInvite('');
      setInviteBorn(0);
      deckRef.current.invite = null;
      setLinkNote('');
      setNote({ where: 'invite', text: INVITE.expired });
    };
    if (left <= 0) {
      expire();
      return undefined;
    }
    const timer = setTimeout(expire, left);
    return () => clearTimeout(timer);
  }, [invite, inviteBorn]);

  // Somebody sat down. The ladder may be open over the queue (a ping's tap), and
  // a fight started there would walk out on this one.
  useEffect(() => {
    if (live) onMatch?.();
  }, [live, onMatch]);

  useImperativeHandle(ref, () => ({
    inMatch: () => inPlay(viewRef.current),
    // The ladder can be open over the queue (a ping's tap), and a fight taken
    // there leaves this screen. Seated, it asks for the stool back first.
    seated: () => !!queueRef.current || unsure.current || seatAskedFor(),
    standUp: async () => {
      const before = walkedOff.current;
      // A leave sent past a join that is still out would be undone by it.
      if (busyRef.current) await asked.current;
      const up = (!queueRef.current && !unsure.current) || await ask('ghost', standUp);
      // Somebody sat down first, and that is the fight now; or the player has
      // left the queue since, and is not to be pulled into another.
      if (!up || inPlay(viewRef.current) || walkedOff.current !== before) return false;
      setQueue(null);
      queueRef.current = null;
      unsure.current = false;
      return true;
    },
    // "← Menu" and the system Back. A live match asks first: it used to forfeit
    // on the spot, so a tap meant as "back" cost the match and the points.
    requestLeave: () => {
      if (inPlay(viewRef.current)) {
        setAsking({ leaving: true });
        return;
      }
      const leave = () => {
        const held = queueRef.current;
        return pvpPost('pvp-queue', {
          op: 'leave', giveUp: true, enqueuedAt: held?.enqueued_at,
        }).then(async (result) => {
          if (await heldAfterLeave(result, held)) return;
          queueRef.current = null;
          onLeave?.();
        });
      };
      if (seatAskedFor()) asked.current.then(leave);
      else if (queueRef.current || unsure.current) leave();
      else {
        queueRef.current = null;
        onLeave?.();
      }
    },
  }));

  // ---- Which screen ------------------------------------------------------

  let stage = 'lobby';
  if (view) stage = reveal ? 'reveal' : view.phase === 'over' ? 'over' : 'table';
  else if (queue) stage = 'queue';

  // The control that was pressed goes with the screen it was on. The focus
  // follows to the new screen's heading, unless the player has put it somewhere.
  // App puts it on the title as the pub opens, and the title is not where it
  // stays when what opens is a match already under way.
  const lastStage = useRef(stage);
  useEffect(() => {
    if (lastStage.current === stage) return;
    lastStage.current = stage;
    const page = document.scrollingElement;
    if (page) page.scrollTop = 0;
    if (focusLost() || document.activeElement === titleRef.current) rootRef.current?.querySelector('[data-pub-focus]')?.focus({ preventScroll: true });
  }, [stage]);

  useEffect(() => {
    if (note.where !== 'table' || !note.text) return undefined;
    const timer = setTimeout(() => setNote({ where: '', text: '' }), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [note]);

  // A pull to refresh would reload the page in the middle of a turn.
  useEffect(() => {
    if (stage !== 'table') return undefined;
    const { style } = document.documentElement;
    const was = style.overscrollBehavior;
    style.overscrollBehavior = 'none';
    return () => { style.overscrollBehavior = was; };
  }, [stage]);

  const standing = rating === null ? null : { rating, tier: tierAt(rating).name };
  const lag = (where) => said(where) || (slow && busy === where ? TABLE.asking : '');

  return (
    <div ref={rootRef} className="game-surface mx-auto w-full max-w-5xl text-white" data-screen="pub" data-pub-stage={stage}>
      <div className={stage === 'table' ? 'sr-only' : `text-center ${stage === 'lobby' ? 'lg:text-left' : ''}`}>
        <h1 ref={titleRef} tabIndex={-1} data-pub-focus={stage === 'lobby' ? '' : undefined} className="font-display text-3xl font-extrabold text-brass-200 focus:outline-none sm:text-4xl">Pub Brawl</h1>
        {stage === 'lobby' && <p className="mt-1 text-sm leading-snug text-plush-200 sm:text-base">{LOBBY.lede}</p>}
      </div>

      {stage === 'lobby' && (
        <PubLobby
          decks={decks}
          deckIndex={deckIndex}
          onDeck={(index) => { setDeckIndex(index); say('', ''); }}
          cards={shown}
          deckError={deckError}
          standing={standing}
          busy={busy}
          onJoin={join}
          joinNote={lag('join')}
          rule={rule}
          onRule={setRule}
          invite={invite}
          terms={terms}
          link={link}
          linkNote={linkNote}
          canShare={canShare}
          onInvite={createInvite}
          onCopy={copy}
          onShare={share}
          inviteNote={lag('invite')}
          offline={offline}
          code={code}
          onCode={(value) => { setCode(value); say('', ''); }}
          host={host}
          onAccept={accept}
          codeNote={lag('code')}
          invited={arrived}
        />
      )}

      {stage === 'queue' && (
        <PubSearching
          rating={queue.rating || rating}
          since={since}
          offerGhost={!!queue.offerGhost}
          waiting={queue.waiting}
          face={face}
          busy={busy}
          notice={offline ? TABLE.offline : (lag('ghost') || lag('join'))}
          onGhost={ghost}
          onLeave={leaveQueue}
        />
      )}

      {stage === 'reveal' && <PubReveal view={view} face={face} />}

      {stage === 'table' && (
        <PubTable
          key={view.matchId}
          view={view}
          skew={skewRef.current || 0}
          notice={said('table')}
          offline={offline}
          slow={slow && busy === 'move'}
          busy={!!busy}
          onSend={send}
          onSay={(text) => say('table', text)}
          onForfeit={() => setAsking({ leaving: false })}
        />
      )}

      {stage === 'over' && (
        <PubOver
          view={view}
          paid={paid}
          rating={rating}
          notice={said('over')}
          onAgain={again}
          againLabel={view.kind === 'ladder' ? OVER.again : OVER.challenge}
          onLeave={onLeave}
          onReplay={watch}
        />
      )}

      {asking && live && (
        <PubForfeit
          leaving={asking.leaving}
          busy={!!busy}
          notice={said('table') || (slow && busy === 'move' ? TABLE.asking : '')}
          onStay={() => setAsking(null)}
          onGo={forfeit}
        />
      )}
    </div>
  );
});

export default PubBrawl;
