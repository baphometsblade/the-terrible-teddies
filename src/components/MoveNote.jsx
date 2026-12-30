import { MoveIcon } from './MoveMark';
import { moveFor, moveKind } from '@/lib/moves';
import { moveRules, moveTag } from '@/lib/moveWords';

/**
 * A bear's own move, written out: its name, which of the three kinds it is and
 * what it costs, what it does, and (with `joke`) the line that goes with it.
 * Draws nothing for a card with no move. `move` can be handed in, for a screen
 * that already knows which one is meant.
 */
const MoveNote = ({ card, move = moveFor(card), joke = false, className = '', ...props }) => {
  if (!move) return null;
  return (
    <div data-move-note={moveKind(move)} className={className} {...props}>
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-tight">
        <MoveIcon kind={moveKind(move)} className="h-3.5 w-3.5 shrink-0 text-brass-300" />
        <span className="font-display font-extrabold text-white">{move.name}</span>
        <span className="text-[0.85em] font-semibold text-brass-200">{moveTag(move)}</span>
      </p>
      <p className="mt-0.5 leading-snug text-plush-100">{moveRules(move)}</p>
      {joke && move.line && <p className="mt-1 italic leading-snug text-plush-300">{move.line}</p>}
    </div>
  );
};

export default MoveNote;
