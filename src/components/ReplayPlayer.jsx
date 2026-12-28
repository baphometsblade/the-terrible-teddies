import { useEffect, useMemo, useRef, useState } from 'react';
import { useDialog } from '@/hooks/useDialog';
import TeddyCard from '@/components/TeddyCard';
import { DialogClose } from '@/components/ui/game-chrome';
import { comboLine } from '@/lib/comboTalk';
import { spokenBarLog } from '@/lib/barService';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { tauntLine } from '@/lib/social/taunts';
import { playLog } from '@/lib/replay/codec';
import { filmHouseLog } from '@/lib/replay/houseFilm';
import { loadReplay, shareReplay, starReplay, unshareReplay } from '@/lib/replay/client';
import { PUBLIC_ORIGIN } from '@/lib/social/ladder';
import { copyText } from '@/lib/social/victoryCard';
import { trackProduct } from '@/lib/productEvents';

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
};
const OUT_OF_REACH = 'Could not reach the bar for that tape. Try again in a moment.';

// Taking a share back is something the player asked for outright, and the
// control is gone once it has worked, so it answers every refusal. The link is
// dead for good (sharing again makes a new one). A night that is not starred
// is an ordinary one again, which the bar lets go once newer ones push it out.
const STOPPED = 'Not shared any more. The old link is dead.';
const STOPPED_UNSTARRED = `${STOPPED} The bar will let the night go once newer ones push it out. Star it to keep it.`;
const COULD_NOT_STOP = 'The bar could not stop that share.';

function calloutFor(frames, index) {
  const frame = frames[index];
  if (!frame) return '';
  // A house night says its own (houseFilm.js), one line a beat.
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

function Row({ cards }) {
  return (
    <ul className="flex min-h-36 flex-wrap justify-center gap-1.5 sm:gap-2">
      {cards.map((card) => (
        <li key={card.instanceId} className="w-24">
          <TeddyCard teddy={{ ...card, rarity: card.rarity || 'common' }} variant="board" />
        </li>
      ))}
    </ul>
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

  // An answer lands on the night it was asked about and on nothing else, and on
  // what the view holds by the time it arrives: a star can come back while a
  // share is still out.
  const settleMeta = (id, patch) => setMeta((current) => (current?.id === id ? { ...current, ...patch } : current));

  // A target that brings its log (the board's result slip) plays at once, and
  // the bar is asked only for the row under it: whose night this is, and
  // whether it is starred or shared. So a bar out of reach costs that row and
  // never the tape.
  useEffect(() => {
    let live = true;
    const inHand = target?.log || null;
    setLog(inHand);
    setMeta(null);
    setIndex(0);
    setPlaying(false);
    setNotice('');
    if (inHand && !target.id && !target.code) return undefined;
    const settle = (result) => {
      if (!live) return;
      if (result?.log) {
        setMeta(result);
        if (!inHand) setLog(result.log);
      } else if (!inHand) setNotice(LOAD_REFUSALS[result?.error] || OUT_OF_REACH);
    };
    loadReplay({ id: target?.id, code: target?.code }).then(settle, () => settle(null));
    return () => { live = false; };
  }, [target]);

  const walked = useMemo(() => {
    if (!log) return null;
    return log.walk === 'house' ? filmHouseLog(log) : playLog(log);
  }, [log]);
  const frames = walked?.ok ? walked.frames : [];
  const frame = frames[index];
  const last = Math.max(0, frames.length - 1);
  // No tape, or none with a second beat: nothing for the controls to do.
  const still = last === 0;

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

  const goTo = (beat) => {
    setPlaying(false);
    setIndex(Math.max(0, Math.min(last, beat)));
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

  return (
    <div ref={dialogRef} className="game-surface text-white" data-replay-root="" data-frame={index} role="dialog" aria-modal="true" aria-label="Watch it back">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-extrabold text-brass-200">Watch it back</h2>
        <DialogClose label="Close" onClick={onClose} />
      </div>
      {notice && <p className="mt-3 text-sm text-orange-200" role="status">{notice}</p>}
      {walked && !walked.ok && !notice && (
        <p className="mt-3 text-sm text-orange-200" role="status">
          {walked.error === 'incompatible' ? TOO_OLD : 'The log does not walk. Nothing was invented in its place.'}
        </p>
      )}
      {frame && (
        <div className="felt-table mt-4 rounded-2xl p-2 sm:p-4">
          <p className="text-center text-sm text-plush-100">{frame.seats.b.name} · {frame.seats.b.health}</p>
          <Row cards={frame.seats.b.field} />
          {/* The longest line's room on a phone, and a row's for each side's
              cards, whether or not they are filled: a beat that says nothing
              or clears a side does not fold the table up. */}
          <p data-caption="" className="my-2 grid min-h-[3.75rem] place-items-center text-center text-sm text-brass-200 sm:min-h-10" role="status">{calloutFor(frames, index)}</p>
          <Row cards={frame.seats.a.field} />
          <p className="text-center text-sm text-plush-100">{frame.seats.a.name} · {frame.seats.a.health}</p>
          <div className="mt-3">
            <Row cards={frame.seats.a.hand} />
          </div>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className={`${btn} btn-brass`} disabled={still} onClick={togglePlay}>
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
      <label className="mt-3 block text-sm text-plush-200" htmlFor="replay-scrub">
        Scrub the night
        <input
          id="replay-scrub"
          className="mt-1 block w-full min-h-11"
          type="range"
          min="0"
          max={last}
          value={Math.min(index, last)}
          disabled={still}
          onChange={(event) => goTo(Number(event.target.value))}
        />
      </label>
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
