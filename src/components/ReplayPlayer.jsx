import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SkipBack, SkipForward } from 'lucide-react';
import { useDialog } from '@/hooks/useDialog';
import TeddyCard from '@/components/TeddyCard';
import { DialogClose } from '@/components/ui/game-chrome';
import { newLines } from '@/components/pub/pubTable';
import { BEAR_MOVES } from '@/data/bearMoves';
import { comboLine } from '@/lib/comboTalk';
import { spokenBarLog } from '@/lib/barService';
import { describeCard } from '@/lib/abilities';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { describeMove, moveFace } from '@/lib/moveWords';
import { tauntLine } from '@/lib/social/taunts';
import { playLog } from '@/lib/replay/codec';
import { filmHouseLog } from '@/lib/replay/houseFilm';
import { loadReplay, shareReplay, starReplay, unshareReplay } from '@/lib/replay/client';
import { PUBLIC_ORIGIN } from '@/lib/social/ladder';
import { copyText } from '@/lib/social/victoryCard';
import { trackProduct } from '@/lib/productEvents';
import { attackAuraNote, effectiveAttack } from '@/utils/battleUtils';

const btn = `inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl px-3 font-display font-bold disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_OUTLINE}`;

// Who a shared night reaches is whoever follows its owner, which is what
// replay_allowed reads. Befriending someone makes each of you follow the other,
// so friends are in it, and a friend who has dropped you is not.
const FOLLOWERS_CAN_WATCH = 'Anyone who follows you can watch this from their feed. Your friends follow you, unless they have dropped you.';

// Why the bar will not star or share a night. A full shelf says what makes a
// place, since the player who meets it has every place taken: a night counts
// while it is starred or shared, and stops when it is neither. `missing` is
// what the bar answers about a night that is not the asker's; a database that
// does not say whose a night is (`mine`, below) leaves the row up for everybody,
// so that refusal is the only place they learn it.
const KEEP_REFUSALS = {
  full: 'The bar will not keep any more nights for you. A night stops counting once it is neither starred nor shared.',
  slow: 'The bar needs a minute.',
  auth: 'Sign in to star or share a night.',
  missing: 'Only the player whose night it is can star or share it.',
};
const LET_GO = 'The bar does not have this night any more.';

function refusalLine(result, mine) {
  if (!result || result.ok) return '';
  if (result.error === 'missing' && mine) return LET_GO;
  return KEEP_REFUSALS[result.error] || '';
}

const TOO_OLD = 'This night was dealt by an older engine. It will not play back.';
// Why a tape would not load. Only `private` means it is somebody else's:
// everything not named here is the bar out of reach.
const LOAD_REFUSALS = {
  incompatible: TOO_OLD,
  private: 'That night is not yours to watch.',
  missing: 'That night is gone, or it is not shared any more.',
  slow: 'The bar is busy. Try that tape again in a moment.',
};
const OUT_OF_REACH = 'Could not reach the bar for that tape. Try again in a moment.';

// Taking a share back is something the player asked for outright, and the
// control is gone once it has worked, so it answers every refusal. The link is
// dead for good (sharing again makes a new one). A night that is not starred
// is an ordinary one again, which the bar lets go once newer ones push it out.
const STOPPED = 'Not shared any more. The old link is dead.';
const STOPPED_UNSTARRED = `${STOPPED} The bar will let the night go once newer ones push it out. Star it to keep it.`;
const COULD_NOT_STOP = 'The bar could not stop that share.';

const ofAMove = (line) => Object.values(BEAR_MOVES).some(({ name }) => line.includes(`: ${name}. `));

// A Pub Brawl tape is one frame a press, and the line under it is the last
// thing the press did. With moves on the table that would be a bear's answer
// and never the swing it answered, so each move is a beat of its own, after
// whatever came before it. The table is the press's own on all of them: the
// tape keeps none in between. A tape with no moves in it comes back as it was.
function oneMoveABeat(frames) {
  return frames.flatMap((frame, index) => {
    const lines = index > 0 && frame.rules?.moves ? newLines(frames[index - 1].log, frame.log) : [];
    if (!lines.some(ofAMove)) return [frame];
    const said = lines.filter((line, at) => at === lines.length - 1 || ofAMove(line) || ofAMove(lines[at + 1]));
    return said.map((line) => ({ ...frame, caption: spokenBarLog(line) }));
  });
}

function calloutFor(frames, index) {
  const frame = frames[index];
  if (!frame) return '';
  // A house night says its own (houseFilm.js), one line a beat, and so does a
  // press that set off a move (above).
  if (typeof frame.caption === 'string') return frame.caption;
  // Either seat can have poured, so the line may not say "for you".
  const line = spokenBarLog(frame.log?.[frame.log.length - 1]);
  const prev = frames[index - 1];
  if (prev) {
    const added = frame.log.slice(prev.log.length);
    const plays = added.filter((row) => row.includes(' plays ')).length;
    const hits = added.filter((row) => row.includes(' hits ') || row.includes(' unstuffs ')).length;
    if (plays >= 2) return comboLine('play');
    if (hits >= 2) return comboLine('swing');
    const taunt = frame.seats.a.taunt !== prev.seats.a.taunt
      ? tauntLine(frame.seats.a.taunt)
      : frame.seats.b.taunt !== prev.seats.b.taunt
        ? tauntLine(frame.seats.b.taunt)
        : null;
    if (taunt) return taunt;
  }
  return line;
}

// The line has the height of three rows of text on a phone, filled or not. A
// move that takes the whole table names every bear it hit, so a long line is set
// smaller, four or five rows in the same height, rather than push the cards
// apart. The steps are from wrapping every line of 500 fights at 320.
const lineSize = (line) => {
  if (line.length > 150) return 'text-[0.6875rem] leading-[0.75rem] md:text-xs';
  return line.length > 90 ? 'text-xs leading-[0.9375rem] md:text-sm' : 'text-sm';
};

// The three rows of cards share the height the screen has left once the heading,
// the names, the line and the controls have theirs, so a night is watched with
// both sides of the table and the controls in view. In rem, as all of it grows
// with Settings' text size: `rest` is what is not cards, `side` what is not a
// row's width, and `least` the smallest a card is drawn. On a phone that is the
// size of the battle board's on a short one; from sm a card keeps its name, and
// the hand may pass under the controls instead.
const FIT = {
  phone: { rest: 24.4, side: 4.7, gap: 0.375, least: 0.6 },
  wide: { rest: 20.6, side: 7.2, gap: 0.5, least: 0.8 },
};
const CARD_REM = { w: 6, h: 9 };
// The most cards a side can have down (MAX_FIELD_SIZE), which is what a row has
// to hold side by side. A hand is longer, and overlaps.
const ROW_CARDS = 3;
// Below this a card's 10px name is under 8px, and the card drops it: its words,
// beside it, still name it (as on the battle board).
const NAMELESS_BELOW = 0.8;

function rowZoom(root) {
  const px = (style, side) => parseFloat(style?.[side]) || 0;
  const rem = px(getComputedStyle(document.documentElement), 'fontSize') || 16;
  // The scrim's own padding, which is where an installed phone's status bar and
  // home indicator are.
  const scrim = root?.closest('.dialog-scrim');
  const pads = scrim ? getComputedStyle(scrim) : null;
  const high = (window.innerHeight - px(pads, 'paddingTop') - px(pads, 'paddingBottom')) / rem;
  const { rest, side, gap, least } = window.innerWidth < 640 ? FIT.phone : FIT.wide;
  const tall = (high - rest) / (3 * CARD_REM.h);
  const across = (window.innerWidth / rem - side) / (ROW_CARDS * CARD_REM.w + (ROW_CARDS - 1) * gap);
  return Math.max(least, Math.floor(Math.min(1, tall, across) * 100) / 100);
}

// One line of cards, always: they overlap when there are more than fit (the
// last one whole), so a beat that deals or plays a card never makes the table
// taller. Each card is said once, in words, and its face is for the eye. A bear
// on the table has the attack it hits for there, as on the battle board, or a
// line would say 5 beside a badge that says 3. Its move shows where the night
// was dealt with them, and nowhere else.
function Row({ cards, zoom, side, health }) {
  return (
    <ul data-row={side} className="flex h-36 justify-center gap-1.5 sm:gap-2" style={{ zoom }}>
      {cards.map((card) => {
        const stands = side !== 'hand' && card.type === 'action';
        const attack = stands ? effectiveAttack(card, cards, { health }) : card.attack;
        const aura = stands ? attackAuraNote(card, cards, { health }) : '';
        const move = moveFace(card, { playing: true });
        return (
          <li key={card.instanceId} className="isolate w-24 min-w-0 last:shrink-0">
            <span className="sr-only">
              {`${card.name}. ${describeCard(card, { attack, aura, move: describeMove(card, { playing: true }) })}`}
            </span>
            <div aria-hidden="true" className="w-24">
              <TeddyCard
                teddy={{ ...card, rarity: card.rarity || 'common' }}
                variant="board"
                attackDelta={stands ? attack - card.attack : 0}
                raisedNote={aura || undefined}
                move={move && { ...move, state: card.moveUsed ? 'spent' : null }}
                zoom={zoom}
                nameless={zoom < NAMELESS_BELOW}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// One line, always, or a long name would push a row of cards under the
// controls: the name gives way, never the figures.
function SeatLine({ seat }) {
  return (
    <p className="flex justify-center whitespace-pre text-sm text-plush-100">
      <span className="truncate">{seat.name}</span>
      <span className="shrink-0">
        {` · ${seat.health}`}
        {Number.isInteger(seat.deckCount) && ` · ${seat.deckCount} left in the deck`}
      </span>
    </p>
  );
}

const ReplayPlayer = ({ target, onClose }) => {
  const dialogRef = useDialog(onClose);
  const [log, setLog] = useState(target?.log || null);
  const [meta, setMeta] = useState(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [notice, setNotice] = useState('');
  const [zoom, setZoom] = useState(1);

  useLayoutEffect(() => {
    const fit = () => setZoom(rowZoom(dialogRef.current));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [dialogRef]);

  // An answer lands on the night it was asked about and on nothing else, and on
  // what the view holds by the time it arrives: a star can come back while a
  // share is still out.
  const settleMeta = (id, patch) => setMeta((current) => (current?.id === id ? { ...current, ...patch } : current));

  // A target that brings its log (the board's result slip) plays at once, and
  // the bar is asked only for the row under it: whose night this is, and
  // whether it is starred or shared. So a bar out of reach costs that row and
  // never the tape. A night whose save is still out is asked about once that
  // has said which row it went to.
  useEffect(() => {
    let live = true;
    const inHand = target?.log || null;
    setLog(inHand);
    setMeta(null);
    setIndex(0);
    setPlaying(false);
    setNotice('');
    if (inHand && !target.id && !target.code && !target.saving) return undefined;
    const settle = (result) => {
      if (!live) return;
      if (result?.log) {
        setMeta(result);
        if (!inHand) setLog(result.log);
      } else if (!inHand) setNotice(LOAD_REFUSALS[result?.error] || OUT_OF_REACH);
    };
    const asked = target?.saving
      ? target.saving.then((id) => (live && id ? loadReplay({ id }) : null))
      : loadReplay({ id: target?.id, code: target?.code });
    asked.then(settle, () => settle(null));
    return () => { live = false; };
  }, [target]);

  const walked = useMemo(() => {
    if (!log) return null;
    if (log.walk === 'house') return filmHouseLog(log);
    const played = playLog(log);
    return played.ok ? { ...played, frames: oneMoveABeat(played.frames) } : played;
  }, [log]);
  const frames = walked?.ok ? walked.frames : [];
  const frame = frames[index];
  const last = Math.max(0, frames.length - 1);
  // No tape, or none with a second beat: nothing for the controls to do.
  const still = last === 0;
  const beats = last + 1;
  const beat = Math.min(index, last) + 1;
  const line = calloutFor(frames, index);

  useEffect(() => {
    if (!playing || still) return undefined;
    const timer = setInterval(() => {
      setIndex((current) => {
        if (current >= last) {
          setPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, 700 / speed);
    return () => clearInterval(timer);
  }, [playing, speed, still, last]);

  const goTo = (at) => {
    setPlaying(false);
    setIndex(Math.max(0, Math.min(last, at)));
  };
  const togglePlay = () => {
    if (still) return;
    // Played from the last beat, the night starts over.
    if (!playing && index >= last) setIndex(0);
    setPlaying(!playing);
  };

  const onKeyRef = useRef(null);
  onKeyRef.current = (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.key === ' ' && tag !== 'BUTTON') {
      event.preventDefault();
      togglePlay();
    } else if (event.key === 'ArrowRight') goTo(index + 1);
    else if (event.key === 'ArrowLeft') goTo(index - 1);
    else if (event.key === '1') setSpeed(1);
    else if (event.key === '2') setSpeed(2);
    else if (event.key === '4') setSpeed(4);
  };
  useEffect(() => {
    const onKey = (event) => onKeyRef.current(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const word = notice && <p className="mt-3 text-sm text-orange-200" role="status">{notice}</p>;

  return (
    <div ref={dialogRef} className="game-surface text-white" data-replay-root="" data-frame={index} role="dialog" aria-modal="true" aria-label="Watch it back">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-lg font-extrabold leading-tight text-brass-200 sm:text-2xl">
          {log?.walk === 'house' ? 'Watch the house night' : 'Watch it back'}
        </h2>
        <DialogClose label="Close" onClick={onClose} />
      </div>
      {!frame && word}
      {walked && !walked.ok && !notice && (
        <p className="mt-3 text-sm text-orange-200" role="status">
          {walked.error === 'incompatible' ? TOO_OLD : 'The log does not walk. Nothing was invented in its place.'}
        </p>
      )}
      {frame && (
        <div className="felt-table mt-4 rounded-2xl p-2 sm:p-4">
          <SeatLine seat={frame.seats.b} />
          <Row cards={frame.seats.b.field} zoom={zoom} side="b" health={frame.seats.b.health} />
          {/* The longest line's room on a phone, whether or not it is filled: a
              beat that says nothing does not fold the table up. */}
          <p data-caption="" className={`my-2 grid min-h-[3.75rem] place-items-center text-center text-brass-200 sm:min-h-10 ${lineSize(line)}`} role="status">{line}</p>
          <Row cards={frame.seats.a.field} zoom={zoom} side="a" health={frame.seats.a.health} />
          <SeatLine seat={frame.seats.a} />
          <div className="mt-3">
            <Row cards={frame.seats.a.hand} zoom={zoom} side="hand" />
          </div>
        </div>
      )}
      {/* At the foot of the screen for as long as the table runs under it, over
          the scrim's own padding there. Not on a screen so short that it would
          leave no table to see (a phone on its side, a page zoomed right in). */}
      <div
        data-transport=""
        className="z-20 mt-2 bg-[var(--bar-panel)] pt-2 pb-2 [@media(min-height:480px)]:sticky [@media(min-height:480px)]:bottom-[calc(-0.75rem-env(safe-area-inset-bottom))] [@media(min-height:480px)]:pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:[@media(min-height:480px)]:bottom-[calc(-1.5rem-env(safe-area-inset-bottom))]"
      >
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" data-play="" className={`${btn} btn-brass`} disabled={still} onClick={togglePlay}>
            {playing ? 'Pause' : 'Play the night'}
          </button>
          <button type="button" className={`${btn} btn-glass`} disabled={still} onClick={() => goTo(index - 1)}>Back a beat</button>
          <button type="button" className={`${btn} btn-glass`} disabled={still} onClick={() => goTo(index + 1)}>On a beat</button>
          {[1, 2, 4].map((rate) => (
            <button
              key={rate}
              type="button"
              aria-pressed={speed === rate}
              className={`${btn} ${speed === rate ? 'btn-brass' : 'btn-glass'}`}
              onClick={() => setSpeed(rate)}
            >
              {rate}x
            </button>
          ))}
        </div>
        <div className="mt-1 flex items-center gap-2 text-sm text-plush-200">
          <button type="button" aria-label="First beat" className={`${btn} btn-glass shrink-0`} disabled={still} onClick={() => goTo(0)}>
            <SkipBack className="h-4 w-4" aria-hidden="true" />
          </button>
          <input
            id="replay-scrub"
            aria-label="Scrub the night"
            aria-valuetext={`Beat ${beat} of ${beats}`}
            className="block min-h-11 min-w-0 flex-1"
            type="range"
            min="0"
            max={last}
            value={Math.min(index, last)}
            disabled={still}
            onChange={(event) => goTo(Number(event.target.value))}
          />
          <button type="button" aria-label="Last beat" className={`${btn} btn-glass shrink-0`} disabled={still} onClick={() => goTo(last)}>
            <SkipForward className="h-4 w-4" aria-hidden="true" />
          </button>
          {/* The slider says it in words; a phone has room for the figures. */}
          <span aria-hidden="true" className="shrink-0 whitespace-pre tabular-nums">
            <span className="hidden sm:inline">Beat </span>
            {beat}
            <span className="hidden sm:inline"> of </span>
            <span className="sm:hidden">/</span>
            {beats}
          </span>
        </div>
      </div>
      {/* Beside what was pressed: over the table it was off the top of a phone. */}
      {frame && word}
      {/* Only the player whose night it is can use these. A database that does
          not say (no `mine` in its answer) leaves them up, as they were. */}
      {meta?.id && meta.mine !== false && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={Boolean(meta.starred)}
            className={`${btn} btn-glass`}
            onClick={() => {
              const on = !meta.starred;
              starReplay(meta.id, on)
                .then((result) => {
                  // The star is only drawn once the bar has it: a refusal (the
                  // shelf is full, or the pace) leaves the night as it was, and
                  // says why when it can.
                  // Anything but a plain yes is no star: a gateway's own answer
                  // (an expired token, a platform error) has no ok field at all.
                  if (!result?.ok) {
                    setNotice(refusalLine(result, meta.mine) || 'Could not update star right now.');
                    return;
                  }
                  settleMeta(meta.id, { starred: on });
                })
                .catch(() => setNotice('Could not update star right now.'));
            }}
          >
            {meta.starred ? 'Starred' : 'Star it'}
          </button>
          <button
            type="button"
            className={`${btn} btn-glass`}
            onClick={() => shareReplay(meta.id, 'friends')
              .then((result) => {
                // Counted (with consent), as every share control is: which one,
                // and what became of it. Never the replay or who is in it.
                trackProduct('share', { surface: 'replay', outcome: result?.ok ? 'friends' : 'failed' });
                if (result?.ok) {
                  // The night now has a link, which is what Stop sharing is for.
                  settleMeta(meta.id, { privacy: 'friends', ...(result.code ? { share_code: result.code } : {}) });
                  setNotice(FOLLOWERS_CAN_WATCH);
                } else setNotice(refusalLine(result, meta.mine) || 'Could not share this night right now.');
              })
              .catch(() => {
                trackProduct('share', { surface: 'replay', outcome: 'failed' });
                setNotice('Could not share this night right now.');
              })}
          >
            Followers can watch
          </button>
          <button
            type="button"
            className={`${btn} btn-glass`}
            onClick={() => shareReplay(meta.id, 'public')
              .then(async (result) => {
                if (!result?.code) {
                  trackProduct('share', { surface: 'replay', outcome: 'failed' });
                  setNotice(refusalLine(result, meta.mine) || 'Could not create a share link right now.');
                  return;
                }
                settleMeta(meta.id, { privacy: 'public', share_code: result.code });
                const url = `${PUBLIC_ORIGIN}/?replay=${result.code}`;
                const copied = await copyText(url);
                trackProduct('share', { surface: 'replay', outcome: copied ? 'copied' : 'shown' });
                setNotice(copied ? `Link copied. ${url}` : url);
              })
              .catch(() => {
                trackProduct('share', { surface: 'replay', outcome: 'failed' });
                setNotice('Could not create a share link right now.');
              })}
          >
            Share the night
          </button>
          {/* Only the owner is told a night's link, so this is theirs alone. */}
          {meta.share_code && (
            <button type="button" className={`${btn} btn-glass`} onClick={() => unshareReplay(meta.id).then((result) => {
              if (result?.ok) {
                settleMeta(meta.id, { privacy: 'participants', share_code: null });
                setNotice(meta.starred ? STOPPED : STOPPED_UNSTARRED);
              } else setNotice(result?.error === 'slow' ? KEEP_REFUSALS.slow : COULD_NOT_STOP);
            }).catch(() => setNotice(COULD_NOT_STOP))}>
              Stop sharing
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default ReplayPlayer;
