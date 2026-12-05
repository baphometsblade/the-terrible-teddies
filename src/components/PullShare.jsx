import { useState } from 'react';
import { Share2 } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { canvasBlob, drawPullCard, pullSpec, sharePull, PULL_W, PULL_H } from '@/lib/social/pullShare';

const ACTION = `inline-flex items-center justify-center gap-2 h-11 rounded-xl px-4 font-display text-base font-bold whitespace-nowrap ${FOCUS_OUTLINE}`;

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

  const onShare = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = PULL_W;
    canvas.height = PULL_H;
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (ctx) drawPullCard(ctx, spec);
    const blob = await canvasBlob(canvas);
    const how = await sharePull(spec, blob);
    setNote(NOTE[how] || '');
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
