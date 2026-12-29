import { Flag } from 'lucide-react';
import { motion } from 'framer-motion';
import { useDialog } from '@/hooks/useDialog';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';
import { Medallion } from '@/components/ui/game-chrome';
import { LEAVE_ASIDE, RIVAL_LEAVE_ASIDE, leaveBody } from '@/lib/houseLines';

const BUTTON = 'h-11 w-full rounded-xl px-4 font-display font-bold';

const wayOut = (stranded, won) => {
  if (stranded) return 'Leave — costs nothing';
  return won ? 'Leave — counts as a win' : 'Concede — counts as a loss';
};

/**
 * The one question before a live battle is given up. Both ways out of it,
 * the board's own ("← Menu", or "← Sign in" in a practice hand) and Concede,
 * book a loss, so both ask here first, in the board's own materials. Concede
 * used to ask through window.confirm (an unstyled browser box carrying the
 * page's address, and suppressed outright in some in-app webviews) and
 * "← Menu" did not ask at all, so a tap meant as "back" silently cost a
 * streak.
 *
 * Keep playing is first, so it takes the focus, and Escape means it too: the
 * safe answer is the one a stray key gives.
 *
 * The body (houseLines.js's leaveBody) names every streak the loss ends, and
 * only those: the win streak, except in a ladder brawl, whose loss is settled
 * on the ladder and leaves it alone; and in a Nightly the nightly streak,
 * which pays card packs, so the run the menu said was on the line is never
 * left out of the question. Leaving, it says where the player goes.
 *
 * A stranded battle, one whose save another account has taken over since the
 * deal, is booked for nobody: conceding it only leaves the board. Whichever
 * control asked, the question is then the leaving one, and says it is free.
 *
 * A fight the server dealt can be won before Chuck's last turn has finished
 * being shown. Leaving books the win then, and the question says so.
 *
 * @param {'leave'|'concede'} mode which control asked: the way out, or Concede
 * @param {boolean} practice a practice hand, whose way out goes back to the
 *   sign-in screen rather than the menu
 * @param {boolean} ladder a rival's saved deck is across the table, not Chuck
 * @param {boolean} stranded another account has the save this battle was dealt from
 * @param {boolean} won the fight is won already, and the end of it is still
 *   being shown
 * @param {number} streak the win streak a loss would end (0 for none, and in
 *   a ladder brawl)
 * @param {number} nightlyStreak the nightly streak a loss would end (0 for
 *   none, and outside a Nightly)
 */
export default function LeaveBattleDialog({
  mode, practice = false, ladder = false, stranded = false, won = false, streak, nightlyStreak = 0, onKeepPlaying, onConcede,
}) {
  const ref = useDialog(onKeepPlaying);
  const leaving = stranded || mode === 'leave';
  const asides = ladder ? RIVAL_LEAVE_ASIDE : LEAVE_ASIDE;
  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby="leave-battle-title"
      aria-describedby="leave-battle-body"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      // Fixed rather than absolute: with a mouse the board can be taller than
      // the window and scroll, and the question must be on screen whatever
      // part of it is. Above the rotate-phone card (z-30), like the menu
      // control that opens it.
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      <div className="relative my-auto w-full max-w-sm rounded-2xl dialog-panel px-6 py-6 text-center">
        <Medallion icon={Flag} size="md" className="mx-auto mb-3 flex" />
        <h2 id="leave-battle-title" className="font-display text-2xl font-extrabold text-white">
          {leaving ? 'Leave this battle?' : 'Concede this battle?'}
        </h2>
        <p id="leave-battle-body" className="mt-2 text-plush-200">
          {leaveBody({ leaving, practice, stranded, won, winStreak: streak, nightlyStreak }).map((part, i) => (part.streak
            ? <span key={i} className="font-bold text-brass-200">{part.text}</span>
            : part.text))}
        </p>
        <p aria-hidden="true" data-leave-aside="" className="mt-2 text-sm italic text-plush-300">
          {leaving ? asides.leave : asides.concede}
        </p>
        <div className="mt-6 flex flex-col gap-2.5">
          <button type="button" onClick={onKeepPlaying} className={`btn-brass ${BUTTON} ${FOCUS_OUTLINE}`}>
            Keep playing
          </button>
          <button type="button" onClick={onConcede} className={`btn-glass ${BUTTON} ${FOCUS_OUTLINE}`}>
            {wayOut(stranded, won)}
          </button>
        </div>
      </div>
    </motion.div>
  );
}
