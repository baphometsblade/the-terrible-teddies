import { Flag } from 'lucide-react';
import { motion } from 'framer-motion';
import { useDialog } from '@/hooks/useDialog';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat, useArmedAfterOpen } from '@/lib/keyRepeat';
import { SCRIM_PAD } from '@/lib/safeArea';
import { Medallion } from '@/components/ui/game-chrome';
import { FORFEIT } from './pubLines';

const BUTTON = `h-11 w-full rounded-xl px-4 font-display font-bold ${FOCUS_OUTLINE}`;

/**
 * The one question before a live brawl is given up, whichever way it was asked:
 * the flag on the table, "← Menu" or the system Back. Staying is first, takes
 * the focus and is what Escape means, and the way out is dead for its first
 * moment, so the second tap of a double tap on the flag cannot forfeit.
 */
export default function PubForfeit({ leaving = false, busy = false, notice = '', onStay, onGo }) {
  const ref = useDialog(onStay);
  const { armed, whenArmed } = useArmedAfterOpen();
  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby="pub-forfeit-title"
      aria-describedby="pub-forfeit-body"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.15 }}
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      <div className="dialog-panel relative my-auto w-full max-w-sm rounded-2xl px-6 py-6 text-center">
        <Medallion icon={Flag} size="md" className="mx-auto mb-3 flex" />
        <h2 id="pub-forfeit-title" className="font-display text-2xl font-extrabold text-white">
          {leaving ? FORFEIT.leaveTitle : FORFEIT.title}
        </h2>
        <p id="pub-forfeit-body" className="mt-2 text-plush-200">{FORFEIT.body}</p>
        <p aria-hidden="true" className="mt-2 text-sm italic text-plush-300">{FORFEIT.aside}</p>
        <p role="status" className={notice ? 'mt-3 text-sm font-semibold text-orange-200' : 'sr-only'}>{notice}</p>
        <div className="mt-6 flex flex-col gap-2.5">
          <button type="button" onKeyDown={ignoreKeyRepeat} onClick={onStay} className={`btn-brass ${BUTTON}`}>
            {FORFEIT.stay}
          </button>
          <button
            type="button"
            onKeyDown={ignoreKeyRepeat}
            aria-disabled={busy || undefined}
            onClick={busy ? undefined : whenArmed(onGo)}
            className={`btn-glass ${BUTTON} ${armed ? '' : 'pointer-events-none'}`}
          >
            {FORFEIT.go}
          </button>
        </div>
      </div>
    </motion.div>
  );
}
