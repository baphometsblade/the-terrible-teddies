import { useState } from 'react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { highlightSpec } from '@/lib/fightHighlight';
import { SHARE_NOTES, shareOrCopy } from '@/lib/social/victoryCard';
import { trackProduct } from '@/lib/productEvents';

// Share of an ordinary fight. Nightly sittings keep their own card.
const FightShare = ({ won, turn, health, className = '' }) => {
  const [note, setNote] = useState('');
  const spec = highlightSpec({ won, turn, health });

  const share = async () => {
    const how = await shareOrCopy(null, spec);
    trackProduct('share', { surface: 'recap', outcome: how });
    setNote(SHARE_NOTES[how] || '');
  };

  return (
    <>
      <button
        type="button"
        data-share-fight=""
        aria-label={spec.aria}
        onClick={share}
        className={className || `btn-glass h-11 rounded-xl px-4 text-sm font-bold ${FOCUS_OUTLINE}`}
      >
        Share
      </button>
      {note ? <span className="sr-only">{note}</span> : null}
    </>
  );
};

export default FightShare;
