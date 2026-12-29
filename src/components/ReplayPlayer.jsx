import { useEffect, useState } from 'react';
import { useDialog } from '@/hooks/useDialog';
import TeddyCard from '@/components/TeddyCard';
import { comboLine } from '@/lib/comboTalk';
import { spokenBarLog } from '@/lib/barService';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { tauntLine } from '@/lib/social/taunts';
import { playLog } from '@/lib/replay/codec';
import { loadReplay, shareReplay, starReplay, unshareReplay } from '@/lib/replay/client';
import { PUBLIC_ORIGIN } from '@/lib/social/ladder';
import { copyText } from '@/lib/social/victoryCard';
import { trackProduct } from '@/lib/productEvents';

const btn = `inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl px-3 font-display font-bold ${FOCUS_OUTLINE}`;

// Who a shared night reaches is whoever follows its owner, which is what
// replay_allowed reads. Befriending someone makes each of you follow the other,
// so friends are in it, and a friend who has dropped you is not.
const FOLLOWERS_CAN_WATCH = 'Anyone who follows you can watch this from their feed. Your friends follow you, unless they have dropped you.';

// The two refusals the bar can give a night worth keeping. A full shelf says
// what makes a place, since the player who meets it has every place taken: a
// night counts while it is starred or shared, and stops when it is neither.
// Anything else that goes wrong while keeping stays as quiet as it was.
const KEEP_REFUSALS = {
  full: 'The bar will not keep any more nights for you. A night stops counting once it is neither starred nor shared.',
  slow: 'The bar needs a minute.',
};

const refusalLine = (result) => (
  result && !result.ok && (result.error === 'full' || result.error === 'slow') ? KEEP_REFUSALS[result.error] : ''
);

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
    <ul className="flex flex-wrap justify-center gap-2">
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

  useEffect(() => {
    let live = true;
    if (target?.log) {
      setLog(target.log);
      return undefined;
    }
    loadReplay({ id: target?.id, code: target?.code }).then((result) => {
      if (!live) return;
      if (result?.log) {
        setLog(result.log);
        setMeta(result);
      } else setNotice(result?.error === 'incompatible'
        ? 'This night was dealt by an older engine. It will not play back.'
        : 'That night is not yours to watch.');
    }).catch(() => {
      if (live) setNotice('Could not reach the bar for that tape. Try again in a moment.');
    });
    return () => { live = false; };
  }, [target]);

  const walked = log ? playLog(log) : null;
  const frames = walked?.ok ? walked.frames : [];
  const frame = frames[index];

  useEffect(() => {
    if (!playing || frames.length < 2) return undefined;
    const timer = setInterval(() => {
      setIndex((current) => {
        if (current >= frames.length - 1) {
          setPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, 700 / speed);
    return () => clearInterval(timer);
  }, [playing, speed, frames.length]);

  useEffect(() => {
    const onKey = (event) => {
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.key === ' ' && tag !== 'BUTTON') {
        event.preventDefault();
        setPlaying((on) => !on);
      } else if (event.key === 'ArrowRight') {
        setPlaying(false);
        setIndex((current) => Math.min(frames.length - 1, current + 1));
      } else if (event.key === 'ArrowLeft') {
        setPlaying(false);
        setIndex((current) => Math.max(0, current - 1));
      } else if (event.key === '1') setSpeed(1);
      else if (event.key === '2') setSpeed(2);
      else if (event.key === '4') setSpeed(4);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [frames.length]);

  const step = (by) => {
    setPlaying(false);
    setIndex((current) => Math.max(0, Math.min(frames.length - 1, current + by)));
  };

  return (
    <div ref={dialogRef} className="game-surface text-white" data-replay-root="" data-frame={index} role="dialog" aria-modal="true" aria-label="Watch it back">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-extrabold text-brass-200">
          {log?.walk === 'house' ? 'Watch the house night' : 'Watch it back'}
        </h2>
        <button type="button" className={`${btn} btn-glass`} onClick={onClose}>Close</button>
      </div>
      {notice && <p className="mt-3 text-sm text-orange-200" role="status">{notice}</p>}
      {walked && !walked.ok && !notice && (
        <p className="mt-3 text-sm text-orange-200" role="status">
          {walked.error === 'incompatible'
            ? 'This night was dealt by an older engine. It will not play back.'
            : 'The log does not walk. Nothing was invented in its place.'}
        </p>
      )}
      {frame && (
        <div className="felt-table mt-4 rounded-2xl p-4">
          <p className="text-center text-sm text-plush-100">{frame.seats.b.name} · {frame.seats.b.health}</p>
          {Number.isInteger(frame.seats.b.deckCount) && (
            <p className="text-center text-xs text-plush-300">{frame.seats.b.deckCount} left in the deck</p>
          )}
          <Row cards={frame.seats.b.field} />
          <p className="my-3 text-center text-sm text-brass-200" role="status">{calloutFor(frames, index)}</p>
          <Row cards={frame.seats.a.field} />
          <p className="text-center text-sm text-plush-100">{frame.seats.a.name} · {frame.seats.a.health}</p>
          <div className="mt-3">
            <Row cards={frame.seats.a.hand} />
          </div>
          <p className="mt-3 text-center text-xs text-plush-300" aria-live="polite">
            Beat {index + 1} of {frames.length}
          </p>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className={`${btn} btn-brass`} onClick={() => setPlaying((on) => !on)}>
          {playing ? 'Pause' : 'Play the night'}
        </button>
        <button type="button" className={`${btn} btn-glass`} onClick={() => { setPlaying(false); setIndex(0); }}>First beat</button>
        <button type="button" className={`${btn} btn-glass`} onClick={() => step(-1)}>Back a beat</button>
        <button type="button" className={`${btn} btn-glass`} onClick={() => step(1)}>On a beat</button>
        <button type="button" className={`${btn} btn-glass`} onClick={() => { setPlaying(false); setIndex(Math.max(0, frames.length - 1)); }}>Last beat</button>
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
          max={Math.max(0, frames.length - 1)}
          value={Math.min(index, Math.max(0, frames.length - 1))}
          onChange={(event) => { setPlaying(false); setIndex(Number(event.target.value)); }}
        />
      </label>
      {meta?.id && (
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
                    setNotice(refusalLine(result) || 'Could not update star right now.');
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
                } else setNotice(refusalLine(result) || 'Could not share this night right now.');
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
                  setNotice(refusalLine(result) || 'Could not create a share link right now.');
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
