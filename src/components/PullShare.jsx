import { useEffect, useRef, useState } from 'react';
import { Share2 } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { drawPullCard, pullSpec, sharePull } from '@/lib/social/pullShare';
import { inTime, paintedCard, SHARE_NOTES as NOTE } from '@/lib/social/victoryCard';
import { trackProduct } from '@/lib/productEvents';

const ACTION = `inline-flex items-center justify-center gap-2 h-11 rounded-xl px-4 font-display text-base font-bold whitespace-nowrap ${FOCUS_OUTLINE}`;

// One control on the finished pull. The image is drawn here, in the pack
// chunk, and carries no card. A short phone already spends its height on
// Done, so the confirmation is spoken and only printed when there is room.
const PullShare = ({ cards }) => {
  const [note, setNote] = useState('');
  const spec = pullSpec(cards);
  // Drawn as soon as the pull is known, so the tap can call the share sheet
  // while the browser still counts it as the player's gesture. A tap that
  // beats the drawing waits for it only a moment (inTime).
  const painting = useRef(null);
  const busy = useRef(false);

  useEffect(() => {
    painting.current = paintedCard(drawPullCard, pullSpec(cards));
  }, [cards]);

  const onShare = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const how = await sharePull(spec, await inTime(painting.current));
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
