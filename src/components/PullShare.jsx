import { useEffect, useRef, useState } from 'react';
import { Share2 } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { canvasBlob, drawPullCard, pullSpec, sharePull, PULL_W, PULL_H } from '@/lib/social/pullShare';
import { trackProduct } from '@/lib/productEvents';

const ACTION = `inline-flex items-center justify-center gap-2 h-11 rounded-xl px-4 font-display text-base font-bold whitespace-nowrap ${FOCUS_OUTLINE}`;

// jsdom's getContext logs "Not implemented" and returns null. Ask once.
let paint = null;
const canPaint = () => {
  if (paint !== null) return paint;
  // jsdom logs "Not implemented" from getContext and returns null.
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) {
    paint = false;
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    paint = Boolean(ctx && typeof ctx.fillRect === 'function');
  } catch {
    paint = false;
  }
  return paint;
};

const NOTE = {
  shared: 'Sent. They meet the door first.',
  'shared-text': 'Sent. They meet the door first.',
  copied: 'Link copied. They meet the door first.',
  download: 'Could not share that. The link is the front door.',
};

// One control on the finished pull. The image is drawn here, in the pack
// chunk, and carries no card. A short phone already spends its height on
// Done, so the confirmation is spoken and only printed when there is room.
const PullShare = ({ cards }) => {
  const [note, setNote] = useState('');
  const spec = pullSpec(cards);
  // Drawn as soon as the pull is known, so the tap can call the share sheet
  // while the browser still counts it as the player's gesture. Waiting on
  // toBlob inside the click is long enough for that gesture to expire.
  const prepared = useRef(null);
  const busy = useRef(false);

  useEffect(() => {
    let dead = false;
    prepared.current = null;
    if (!canPaint()) return undefined;
    const drawn = pullSpec(cards);
    const canvas = document.createElement('canvas');
    canvas.width = PULL_W;
    canvas.height = PULL_H;
    const ctx = canvas.getContext('2d');
    if (ctx) drawPullCard(ctx, drawn);
    canvasBlob(canvas).then((blob) => {
      if (!dead) prepared.current = blob;
    });
    return () => { dead = true; };
  }, [cards]);

  const onShare = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const how = await sharePull(spec, prepared.current);
      setNote(NOTE[how] || '');
      // Counted (with consent): whether players share a pull, and whether
      // the sheet went out or was dismissed. The words and cards never are.
      trackProduct('share', { surface: 'pull', outcome: how });
    } finally {
      busy.current = false;
    }
  };

  return (
    <>
      <button
        type="button"
        data-share-pull=""
        onClick={onShare}
        onKeyDown={ignoreKeyRepeat}
        aria-label={spec.aria}
        className={`${ACTION} btn-glass`}
      >
        <Share2 aria-hidden="true" className="hidden min-[360px]:block h-5 w-5" strokeWidth={2.2} />
        Share
      </button>
      <p
        role="status"
        className={note
          ? 'basis-full text-center text-xs leading-snug text-plush-300 [@media(max-height:620px)]:sr-only'
          : 'sr-only'}
      >
        {note}
      </p>
    </>
  );
};

export default PullShare;
