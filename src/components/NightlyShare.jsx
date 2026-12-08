import { useEffect, useMemo, useRef, useState } from 'react';
import { Share2 } from 'lucide-react';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { trackProduct } from '@/lib/productEvents';
import { canPaint, SHARE_NOTES } from '@/lib/social/victoryCard';
import {
  canvasBlob, drawNightlyCard, nightlySpecFor, shareNightly, NIGHTLY_H, NIGHTLY_SHARE, NIGHTLY_W,
} from '@/lib/social/nightlyShare';

// Share one sat Nightly: the result panel's and the briefing's control. What
// leaves is nightlySpecFor's and nothing else (lib/social/nightlyShare.js):
// the date, the result in numbers, the streak, a link to the front door. It
// renders nothing for a night with no result booked.
//
// The card is drawn as soon as the night is known, so the tap can call the
// share sheet while the browser still counts it as the player's gesture.
// With `onNote` the caller prints the confirmation (the result panel keeps it
// out of its row of buttons); without, it is printed under the button.
const NightlyShare = ({
  nightKey, dailyKey, dailyResult, dailyStreak, dailyBest, turn, health, className = '', onNote,
}) => {
  const spec = useMemo(
    () => nightlySpecFor({ dailyKey, dailyResult, dailyStreak, dailyBest }, nightKey, { turn, health }),
    [nightKey, dailyKey, dailyResult, dailyStreak, dailyBest, turn, health],
  );
  const [note, setNote] = useState('');
  const prepared = useRef(null);
  const busy = useRef(false);

  useEffect(() => {
    let dead = false;
    prepared.current = null;
    if (!spec || !canPaint()) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = NIGHTLY_W;
    canvas.height = NIGHTLY_H;
    const ctx = canvas.getContext('2d');
    if (ctx) drawNightlyCard(ctx, spec);
    canvasBlob(canvas).then((blob) => {
      if (!dead) prepared.current = blob;
    });
    return () => { dead = true; };
  }, [spec]);

  if (!spec) return null;

  const onShare = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const how = await shareNightly(spec, prepared.current);
      const said = SHARE_NOTES[how] || '';
      if (onNote) onNote(said);
      else setNote(said);
      // Counted (with consent): whether players share a night, and how it
      // went. The night's words never are.
      trackProduct('share', { surface: 'nightly', outcome: how });
    } finally {
      busy.current = false;
    }
  };

  return (
    <>
      <button
        type="button"
        data-share-nightly=""
        onClick={onShare}
        onKeyDown={ignoreKeyRepeat}
        aria-label={spec.aria}
        className={className}
      >
        <Share2 aria-hidden="true" className="hidden min-[360px]:block h-5 w-5" strokeWidth={2.2} />
        {NIGHTLY_SHARE.button}
      </button>
      {!onNote && (
        <p role="status" data-share-note="" className={note ? 'mt-2 text-center text-xs leading-snug text-plush-300' : 'sr-only'}>
          {note}
        </p>
      )}
    </>
  );
};

export default NightlyShare;
