import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Swords, Trophy, Link2, Share2, Download, EyeOff } from 'lucide-react';
import { useDialog } from '@/hooks/useDialog';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';
import { ignoreKeyRepeat, DOUBLE_PRESS_MS } from '@/lib/keyRepeat';
import { Medallion, DialogClose } from '@/components/ui/game-chrome';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';
import { deckProblem, challengeUrl, safeName, cleanCode, TIER_ASIDES } from '@/lib/social/ladder';
import { toLadderId as toHenDo } from '@/data/henDoHavoc';
import { toLadderId as toLastOrders } from '@/data/expansion-last-orders';
import { cardsFromIds } from '@/lib/social/ghostDeck';
import { collectiblePool } from '@/lib/seasons';
import {
  loadSocial, loadWeekly, loadCard, publishGhost, unpublishGhost, drawGhost, openChallenge, forfeitOpen, ticketFrom, reasonText, slipUrl,
  loadFriendGhosts, loadFriendsBoard, challengeFriend,
} from '@/lib/social/client';
import SocialRoom from './SocialRoom';
import {
  CARD_W, CARD_H, victorySpec, drawVictoryCard, canvasBlob, shareOrCopy, saveBlob, copyText, SHARE_NOTES,
} from '@/lib/social/victoryCard';
import { shareInk } from '@/lib/social/shareFrame';
import { trackProduct } from '@/lib/productEvents';

const knownNow = () => new Set(collectiblePool(ALL_CARDS).map((card) => card.id));

const TABS = [
  { id: 'card', label: 'Card', name: 'Your card' },
  { id: 'week', label: 'Week', name: 'This week' },
  { id: 'brawl', label: 'Brawl', name: 'Brawls' },
  { id: 'room', label: 'Room', name: 'The room' },
];

const btn = `inline-flex h-11 items-center justify-center gap-2 rounded-xl px-4 font-display font-bold ${FOCUS_OUTLINE}`;

// Taking the deck off the bar kills the dare link that may already be pasted
// somewhere, so it takes two presses: the first says what will happen and arms
// the button, the second does it. An armed button gives up on its own.
const PULL_ARMED_MS = 6000;
const PULL_ASK = 'Press again to pull the deck. The dare link goes with it. A fight already started still finishes.';
// A server that has not got unpublish_ghost yet answers 'unavailable', and the
// ladder's usual line for that ("not open on this server yet") is false here:
// the ladder is open, and the one thing the player needs to hear is that the
// deck, and the dare link already pasted somewhere, are still up.
const PULL_UNAVAILABLE = 'This server cannot take a deck down yet. Yours is still on the bar.';

const SocialHouse = ({ onClose, onStartBrawl, initialCode = '', initialTab = '', receipt = null, onReceiptShown }) => {
  const dialogRef = useDialog(onClose);
  const bodyRef = useRef(null);
  const lineRef = useRef(null);
  const lineHeight = useRef(0);
  // The card's canvas, held in state: it exists only on the card's tab, so
  // a trip to another tab, or a ladder opened on Brawls or in the room, puts
  // up a new, blank one, and the card is drawn whenever one appears.
  const [canvas, setCanvas] = useState(null);
  const specRef = useRef(null);
  // The card as a file, made when it is drawn, so Share can open the sheet
  // while the browser still counts the tap as the player's gesture.
  const blobRef = useRef(null);
  const paintRef = useRef(null);
  const [tab, setTab] = useState(initialCode ? 'brawl' : (initialTab || 'card'));
  const [mine, setMine] = useState(null);
  const [week, setWeek] = useState([]);
  const [weekOf, setWeekOf] = useState('house');
  const [friendsWeek, setFriendsWeek] = useState([]);
  const [ghosts, setGhosts] = useState([]);
  const [weekError, setWeekError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState(initialCode);
  // The player opened from the week, drawn there.
  const [rival, setRival] = useState(null);
  const [pulling, setPulling] = useState(false);
  const pullTimer = useRef(null);
  const pullArmedAt = useRef(0);
  const publishRef = useRef(null);
  // The pull button leaves with the deck, and the focus with it: it goes back
  // to the button that puts a deck on the bar, once that is live again.
  const refocusPublish = useRef(false);
  // Whose deck the code in Brawls is: `{ code, card, problem }`, once answered.
  const [challenger, setChallenger] = useState(null);

  const refresh = useCallback(async () => {
    const [standing, board, palBoard, palGhosts] = await Promise.all([
      loadSocial(), loadWeekly(), loadFriendsBoard(), loadFriendGhosts(),
    ]);
    setMine(standing);
    setWeek(board.rows || []);
    setFriendsWeek(palBoard.rows || []);
    setGhosts(palGhosts.rows || []);
    setWeekError(board.error || (board.unavailable ? reasonText({ reason: 'unavailable' }) : null));
    setLoading(false);
  }, []);

  useEffect(() => { refresh(); }, [refresh, receipt]);

  useEffect(() => () => clearTimeout(pullTimer.current), []);

  useEffect(() => {
    if (busy || !refocusPublish.current) return;
    refocusPublish.current = false;
    publishRef.current?.focus();
  }, [busy]);

  // What came of the last brawl: its receipt, or that it was over before it
  // was sat down to again.
  const receiptUp = !loading && Boolean(receipt?.ok || receipt?.reason === 'closed');
  // It is on screen, so closing the ladder may forget it
  // (useSocialDialog). Until the counting is done it is not.
  useEffect(() => {
    if (receiptUp) onReceiptShown?.(receipt);
  }, [receiptUp, receipt, onReceiptShown]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab, rival]);

  // The line above the panel takes its room off the panel's top. A player who
  // has scrolled is pressing something further down, and it stays where it is.
  useLayoutEffect(() => {
    const height = lineRef.current?.offsetHeight ?? 0;
    const moved = height - lineHeight.current;
    lineHeight.current = height;
    if (moved && bodyRef.current?.scrollTop > 0) bodyRef.current.scrollTop += moved;
  }, [notice, loading]);

  // A dare link fills in the code and opens on Brawls; a pasted code is typed
  // there. Either way the player is shown who they are about to fight. The
  // dare's card used to be fetched into `rival`, which only the week draws, so
  // nobody ever saw it, and a pasted code was never looked up at all. Asked
  // for once the code is whole, and only while Brawls is there to draw it.
  const wanted = tab === 'brawl' ? cleanCode(code) : '';
  useEffect(() => {
    if (!wanted) return undefined;
    let gone = false;
    loadCard(wanted).then((result) => {
      if (gone) return;
      const card = result.card || null;
      setChallenger({
        code: wanted,
        card,
        problem: card ? null : result.error || reasonText({ reason: result.unavailable ? 'unavailable' : 'missing' }),
      });
    });
    return () => { gone = true; };
  }, [wanted]);

  // What the card says, the file Share sends and the picture on screen are
  // made together, for the canvas that is there and the standing as it is
  // now. With no canvas nothing is kept, so nothing older can be sent: a
  // deck left on the bar from Brawls is drawn, with its dare, on the way back.
  useEffect(() => {
    specRef.current = null;
    blobRef.current = null;
    paintRef.current = null;
    if (!canvas || !mine || mine.ok === false) return undefined;
    // With a deck on the bar the card carries the dare to fight it;
    // without one, the front door (victorySpec).
    const spec = victorySpec({
      name: mine.username,
      won: receipt?.ok ? receipt.won : null,
      tier: receipt?.ok ? receipt.tier : mine.tier,
      rating: receipt?.ok ? receipt.rating : mine.rating,
      rivalName: receipt?.rival_name,
      code: mine.code,
    });
    specRef.current = spec;
    canvas.width = CARD_W;
    canvas.height = CARD_H;
    canvas.setAttribute('aria-label', spec.aria);
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    let dead = false;
    // The type and the bear first (shareFrame.js). A press that comes before
    // they do waits for the picture rather than sending an empty one.
    paintRef.current = shareInk(spec).then(async (bear) => {
      if (dead || !drawVictoryCard(ctx, spec, bear)) return null;
      const blob = await canvasBlob(canvas);
      if (!dead) blobRef.current = blob;
      return blob;
    }).catch(() => null);
    return () => { dead = true; };
  }, [canvas, mine, receipt]);

  const deal = (ticket) => {
    const cards = cardsFromIds(ticket.deck, collectiblePool(ALL_CARDS));
    if (cards.length < 8) {
      setNotice('That deck did not survive the night.');
      return;
    }
    onStartBrawl({
      matchId: ticket.matchId,
      rivalName: safeName(ticket.rivalName, 'A rival'),
      label: safeName(ticket.label, 'Saved deck'),
      cards,
    });
  };

  // The pull button is armed by its first press and by nothing else: any other
  // move the player makes puts it back, with its warning gone from the screen.
  const disarmPull = () => {
    clearTimeout(pullTimer.current);
    setPulling(false);
  };

  const openTab = (id) => {
    disarmPull();
    setNotice(null);
    setTab(id);
    setRival(null);
  };

  const run = async (work) => {
    if (busy) return;
    disarmPull();
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const onPublish = () => run(async () => {
    const ids = useGameStore.getState().currentDeck;
    const problem = deckProblem(ids, knownNow());
    if (problem) { setNotice(problem); return; }
    const stored = ids.map((id) => toLastOrders(toHenDo(id)));
    const result = await publishGhost(stored, 'Saved deck');
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    setNotice('On the bar. Try not to hover.');
    await refresh();
  });

  const onPull = () => {
    if (!pulling) {
      pullArmedAt.current = Date.now();
      setPulling(true);
      setNotice(PULL_ASK);
      clearTimeout(pullTimer.current);
      pullTimer.current = setTimeout(() => {
        setPulling(false);
        setNotice((now) => (now === PULL_ASK ? null : now));
      }, PULL_ARMED_MS);
      return;
    }
    // The second tap of the double-tap that armed it is not an answer.
    if (Date.now() - pullArmedAt.current < DOUBLE_PRESS_MS) return;
    run(async () => {
      const result = await unpublishGhost();
      if (result.reason === 'unavailable') { setNotice(PULL_UNAVAILABLE); return; }
      if (result.ok === false) { setNotice(reasonText(result)); return; }
      refocusPublish.current = true;
      setNotice(result.removed
        ? 'Off the bar. That dare is dead and nobody can pick the deck. Your rating stays on the board.'
        : 'Nothing of yours was on the bar.');
      await refresh();
    });
  };

  const onCopy = () => run(async () => {
    const absolute = challengeUrl(mine?.code);
    if (!absolute) { setNotice('Leave a deck on the bar first.'); return; }
    const ok = await copyText(absolute);
    setNotice(ok ? 'Dare copied. Send it to someone with terrible judgment.' : absolute);
  });

  const onFriendGhost = (row) => run(async () => {
    const result = await challengeFriend(row.user_id, 'ghost');
    const ticket = result.ticket || ticketFrom(result);
    if (!ticket) { setNotice(reasonText(result, 'ladder-challenge')); return; }
    deal(ticket);
  });

  const onDraw = () => run(async () => {
    const result = await drawGhost();
    const ticket = ticketFrom(result);
    if (!ticket) { setNotice(reasonText(result, 'ladder-queue')); return; }
    if (ticket.resume) setNotice('They kept it warm for you.');
    deal(ticket);
  });

  const onCode = () => run(async () => {
    const clean = cleanCode(code);
    if (!clean) { setNotice('That is not a challenge code.'); return; }
    const result = await openChallenge(clean);
    const ticket = ticketFrom(result);
    if (!ticket) { setNotice(reasonText(result, 'ladder-challenge')); return; }
    deal(ticket);
  });

  const onForfeit = () => run(async () => {
    const result = await forfeitOpen();
    if (result.ok === false) { setNotice(reasonText(result, 'forfeit')); return; }
    setNotice('You walked. Booked as a loss.');
    await refresh();
  });

  // The card as it stands, with its picture. A standing or a receipt that comes
  // in while a press waits draws the card again, and that one is waited for.
  const cardAsDrawn = async () => {
    let work;
    do {
      work = paintRef.current;
      await work;
    } while (work !== paintRef.current);
    return { spec: specRef.current, blob: blobRef.current };
  };

  // The sheet when the browser has one; without, the card's line and its
  // link are copied (shareOrCopy), and only when that fails too is the image
  // saved instead. Counted (with consent) as a ladder share: how it went,
  // never the words.
  const onShare = () => run(async () => {
    const { spec, blob } = await cardAsDrawn();
    if (!spec || !blob) { setNotice('The card could not be drawn.'); return; }
    const how = await shareOrCopy(blob, spec);
    trackProduct('share', { surface: 'ladder', outcome: how });
    if (how === 'download') saveBlob(blob, spec.fileName);
    if (how === 'shared' || how === 'shared-text') setNotice('Sent. Let them squirm.');
    else if (how === 'copied') {
      setNotice(spec.url === challengeUrl(mine?.code)
        ? 'Dare copied. Send it to someone with terrible judgment.'
        : SHARE_NOTES.copied);
    } else if (how === 'download') setNotice('Press and hold the card if it did not save.');
  });

  const onSave = () => run(async () => {
    const { spec, blob } = await cardAsDrawn();
    if (!spec || !blob) { setNotice('The card could not be drawn.'); return; }
    saveBlob(blob, spec.fileName);
    setNotice('Press and hold the card if it did not save.');
  });

  const openRival = (row) => run(async () => {
    if (!row.code) { setNotice('They have not left anything out.'); return; }
    const result = await loadCard(row.code);
    if (!result.card) { setNotice(result.error || reasonText({ reason: 'missing' })); return; }
    setRival(result.card);
    setCode(row.code);
  });

  const fightRival = () => run(async () => {
    const clean = cleanCode(code);
    if (!clean) return;
    const result = await openChallenge(clean);
    const ticket = ticketFrom(result);
    if (!ticket) { setNotice(reasonText(result, 'ladder-challenge')); return; }
    deal(ticket);
  });

  const standing = mine && mine.ok !== false ? mine : null;
  const aside = standing ? TIER_ASIDES[standing.tier] : null;
  const answer = challenger?.code === wanted ? challenger : null;
  // A dare's challenger leads the tab. A code typed since has its own beside
  // the field.
  const onDare = Boolean(wanted) && wanted === cleanCode(initialCode);
  // Why there is no fight to take from this card. With a brawl already open
  // the server hands that one back, whoever the code is for.
  let hitch = null;
  if (answer?.card?.is_me) hitch = 'self';
  else if (standing?.open_match?.match_id) hitch = 'open';
  const canTakeDare = onDare && Boolean(answer?.card) && !hitch;
  const unavailable = mine?.reason === 'unavailable' || weekError === reasonText({ reason: 'unavailable' });

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="The ladder"
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        className="relative my-auto flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl dialog-panel [@media(max-height:599px)]:overflow-clip [@media(min-height:600px)]:max-h-[calc(100dvh-1.5rem)] sm:[@media(min-height:600px)]:max-h-[calc(100dvh-3rem)]"
      >
        <div className="relative flex items-center gap-3 px-4 pb-3 pt-4 sm:px-6 sm:pt-5">
          <Medallion icon={Swords} />
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-2xl font-extrabold leading-none text-brass-gradient sm:text-3xl">
              The ladder
            </h2>
            <p className="label-caps mt-1.5 text-balance text-plush-300">Who finished. Who went&nbsp;home.</p>
          </div>
          <DialogClose label="Close the ladder" onClick={onClose} />
        </div>

        <div className="seg-well relative mx-4 mb-3 grid grid-cols-4 gap-1 sm:mx-6" role="tablist" aria-label="Ladder sections">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`ladder-tab-${item.id}`}
              aria-label={item.name}
              aria-selected={tab === item.id}
              aria-controls={`ladder-panel-${item.id}`}
              onClick={() => openTab(item.id)}
              className={`h-11 rounded-lg text-sm font-bold ${tab === item.id ? 'seg-on' : 'seg-off'} ${FOCUS_OUTLINE}`}
            >
              <span className="sm:hidden">{item.label}</span>
              <span className="hidden sm:inline">{item.name}</span>
            </button>
          ))}
        </div>

        {/* What the last press came to, on every tab. Not in the panel: up there
            it was at the top of three phones' worth of room, and each button
            below answered out of sight. On a screen too short for the panel to
            scroll by itself the whole dialog does, and the line stays with it. */}
        <div
          ref={lineRef}
          role="status"
          className="sticky top-[max(0.5rem,env(safe-area-inset-top))] z-10 px-4 text-sm sm:px-6"
        >
          {(loading || notice) && (
            <p className="mb-3 break-words rounded-xl border border-white/10 bg-night-950 px-3 py-2 text-plush-100">
              {loading ? 'Counting who went home.' : notice}
            </p>
          )}
        </div>

        <div
          ref={bodyRef}
          id={`ladder-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`ladder-tab-${tab}`}
          className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-6 sm:px-6"
        >
          <div role="status" className="mb-3 text-sm text-plush-200">
            {receiptUp && !receipt.ok && <p>{reasonText(receipt)}</p>}
            {receiptUp && receipt.ok && (
              <div>
                <p>
                  {receipt.won ? 'You finished.' : 'They finished.'}
                  {' '}
                  {receipt.delta > 0 ? `+${receipt.delta}` : receipt.delta} on the ladder.
                  {' '}
                  Now {receipt.tier}, {receipt.rating}.
                </p>
                {slipUrl(receipt.match_id) && (
                  <button
                    type="button"
                    onClick={() => run(async () => {
                      const url = slipUrl(receipt.match_id);
                      const ok = await copyText(url);
                      setNotice(ok ? 'Slip copied. The filthy version stays here.' : url);
                    })}
                    className={`${btn} btn-glass mt-2`}
                  >
                    Copy the slip
                  </button>
                )}
              </div>
            )}
          </div>

          {!loading && unavailable && (
            <p className="text-plush-200">The ladder is not open on this server yet.</p>
          )}

          {!loading && !unavailable && tab === 'card' && standing && (
            <div>
              <p className="font-display text-2xl font-extrabold text-white">{standing.tier}</p>
              <p className="mt-1 text-sm text-plush-200">{aside}</p>
              <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                <Stat label="Rating" value={standing.rating} />
                <Stat label="Week" value={`${standing.week_wins}-${standing.week_losses}`} />
                <Stat label="Peak" value={standing.peak_rating} />
              </dl>
              <p className="mt-3 text-xs text-plush-300">
                Nights {standing.wins}-{standing.losses}.
                {standing.day_room === 0 ? ' The bar has cut you off until tomorrow. Losses still count.' : ` ${standing.day_room} more to gain before the bar cuts you off.`}
              </p>
              <canvas
                ref={setCanvas}
                role="img"
                aria-label="Ladder card"
                className="mt-4 h-auto w-full max-w-xs rounded-xl"
              />
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={onShare} disabled={busy} className={`${btn} btn-brass`}>
                  <Share2 aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                  Show it off
                </button>
                <button type="button" onClick={onSave} disabled={busy} className={`${btn} btn-glass`}>
                  <Download aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                  Keep the picture
                </button>
              </div>
            </div>
          )}

          {!loading && !unavailable && tab === 'week' && !rival && (
            <div>
              <div className="seg-well mb-3 grid grid-cols-2 gap-1" role="tablist" aria-label="Whose week">
                <button
                  type="button"
                  role="tab"
                  aria-selected={weekOf === 'house'}
                  onClick={() => setWeekOf('house')}
                  className={`h-11 rounded-lg text-sm font-bold ${weekOf === 'house' ? 'seg-on' : 'seg-off'} ${FOCUS_OUTLINE}`}
                >
                  The house
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={weekOf === 'friends'}
                  onClick={() => setWeekOf('friends')}
                  className={`h-11 rounded-lg text-sm font-bold ${weekOf === 'friends' ? 'seg-on' : 'seg-off'} ${FOCUS_OUTLINE}`}
                >
                  Friends
                </button>
              </div>
              {weekOf === 'house' && weekError && <p className="text-plush-200">{weekError}</p>}
              {(weekOf === 'house' ? week : friendsWeek).length === 0 && !(weekOf === 'house' && weekError) && (
                <p className="text-plush-200">
                  {weekOf === 'friends'
                    ? 'Quiet among your pals. Drag one in.'
                    : 'Quiet week. Leave a deck out and ruin it.'}
                </p>
              )}
              <ol className="space-y-2">
                {(weekOf === 'house' ? week : friendsWeek).map((row) => (
                  <li key={`${row.place}-${row.username}`}>
                    <button
                      type="button"
                      onClick={() => openRival(row)}
                      className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left btn-glass ${row.is_me ? 'border-2 border-brass-300' : ''} ${FOCUS_OUTLINE}`}
                    >
                      <span className="w-8 shrink-0 font-display font-extrabold tabular-nums">{row.place}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-display font-bold text-white">
                          {row.username}
                          {row.is_me && <span className="sr-only"> (you)</span>}
                        </span>
                        <span className="block truncate text-xs text-plush-200">{row.tier}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-display font-extrabold tabular-nums text-white">{row.rating}</span>
                        <span className="block text-xs tabular-nums text-plush-200">
                          {row.week_delta > 0 ? `+${row.week_delta}` : row.week_delta} this week
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {!loading && rival && tab === 'week' && (
            <div>
              <button type="button" onClick={() => setRival(null)} className={`${btn} btn-glass mb-4`}>
                Back to the week
              </button>
              <Rival card={rival} aside="Have a go, if you are that sort." />
              {!rival.is_me && (
                <button type="button" onClick={fightRival} disabled={busy} className={`${btn} btn-brass mt-4 w-full`}>
                  <Swords aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                  Have a go
                </button>
              )}
            </div>
          )}

          {!loading && !unavailable && tab === 'room' && (
            <SocialRoom onStartBrawl={onStartBrawl} setNotice={setNotice} />
          )}

          {!loading && !unavailable && tab === 'brawl' && (
            <div className="space-y-3">
              {onDare && (
                <Challenger
                  answer={answer}
                  aside={hitch ? reasonText({ reason: hitch }) : 'They laid it on the bar and sent for you. Have a go, if you are that sort.'}
                  className={answer ? '' : 'min-h-[13.5rem]'}
                >
                  {canTakeDare && (
                    <button type="button" onClick={onCode} disabled={busy} className={`${btn} btn-brass mt-4 w-full`}>
                      <Swords aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                      Have a go
                    </button>
                  )}
                </Challenger>
              )}
              <p className="text-sm text-plush-200">
                Park the deck you came with. Strangers will have a go while you are out. One finish a ticket. The bar does the sums, and the till keeps its hands to itself.
              </p>
              {standing?.open_match?.match_id && (
                <div className="panel-glass rounded-xl p-3">
                  <p className="text-sm text-plush-100">
                    Half-finished against {safeName(standing.open_match.rival_name, 'a rival')}. Rude to leave it like that.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const ticket = ticketFrom(standing.open_match);
                        if (ticket) deal(ticket);
                      }}
                      className={`${btn} btn-brass`}
                    >
                      Finish it
                    </button>
                    <button type="button" onClick={onForfeit} disabled={busy} className={`${btn} btn-glass`}>
                      Call it a loss
                    </button>
                  </div>
                </div>
              )}
              <button ref={publishRef} type="button" onClick={onPublish} disabled={busy} className={`${btn} ${canTakeDare ? 'btn-glass' : 'btn-brass'} w-full`}>
                <Trophy aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                Leave it on the bar
              </button>
              {standing?.code && (
                <button
                  type="button"
                  onClick={onPull}
                  onKeyDown={ignoreKeyRepeat}
                  disabled={busy}
                  className={`${btn} btn-glass w-full`}
                >
                  <EyeOff aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                  {pulling ? 'Press again to pull it' : 'Take it off the bar'}
                </button>
              )}
              <button type="button" onClick={onCopy} disabled={busy || !standing?.code} className={`${btn} btn-glass w-full`}>
                <Link2 aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                Copy the dare
              </button>
              {standing?.code && (
                <p className="break-all text-xs text-plush-300">{standing.code}</p>
              )}
              {ghosts.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm text-plush-200">Pals left these out. Strangers can wait.</p>
                  {ghosts.map((row) => (
                    <button
                      key={row.user_id}
                      type="button"
                      onClick={() => onFriendGhost(row)}
                      disabled={busy}
                      className={`${btn} btn-glass w-full justify-between`}
                    >
                      <span className="truncate">{safeName(row.username, 'A pal')}</span>
                      <span className="shrink-0 text-xs">{row.tier}</span>
                    </button>
                  ))}
                </div>
              )}
              <button type="button" onClick={onDraw} disabled={busy} className={`${btn} btn-glass w-full`}>
                <Swords aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                A stranger
              </button>
              <label className="block text-sm text-plush-200" htmlFor="challenge-code">
                Their code
                <input
                  id="challenge-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="text"
                  maxLength={16}
                  className={`mt-1 h-11 w-full rounded-xl border border-white/10 bg-night-950/60 px-3 text-plush-100 ${FOCUS_OUTLINE}`}
                />
              </label>
              {wanted && !onDare && (
                <Challenger answer={answer} aside={hitch && reasonText({ reason: hitch })} />
              )}
              <button type="button" onClick={onCode} disabled={busy} className={`${btn} btn-glass w-full`}>
                Take this code
              </button>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
};

// Another player's standing, as public_card gives it. Never their deck, which
// comes only with the ticket.
const Rival = ({ card, aside }) => (
  <>
    <h3 className="break-words font-display text-2xl font-extrabold text-white">{safeName(card.username, 'A rival')}</h3>
    <p className="mt-1 text-plush-200">{card.tier} · {card.rating}</p>
    <p className="mt-2 text-sm text-plush-300">
      Nights {card.wins}-{card.losses}. This week {card.week_wins}-{card.week_losses}.{aside ? ` ${aside}` : ''}
    </p>
  </>
);

// Who a code in Brawls belongs to: being looked up, found, or why not. The
// words are announced as they come, since the answer lands after the code. On
// a dare the panel keeps its place while it waits (`className`, the height of
// one with a one-line name), so that nothing under it moves beneath a finger.
const Challenger = ({ answer, aside, className = '', children }) => (
  <section aria-label="The challenger" className={`panel-glass rounded-xl p-3 ${className}`}>
    <div aria-live="polite">
      {!answer && <p className="text-sm text-plush-200">Asking around about that code.</p>}
      {answer?.problem && <p className="text-sm text-plush-100">{answer.problem}</p>}
      {answer?.card && <Rival card={answer.card} aside={aside} />}
    </div>
    {children}
  </section>
);

const Stat = ({ label, value }) => (
  <div className="panel-glass rounded-xl px-2 py-3">
    <div className="font-display text-xl font-extrabold tabular-nums text-white">{value}</div>
    <div className="label-caps mt-1 text-plush-300">{label}</div>
  </div>
);

export default SocialHouse;
