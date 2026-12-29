import { useRef, useState } from 'react';
import { ignoreKeyRepeat, useArmedAfterOpen } from '@/lib/keyRepeat';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { TAUNTS, tauntLine } from '@/lib/social/taunts';

export const LEAVE_LINE = {
  title: 'Leave them a line',
  ask: 'One a fight. The slip prints it with its clothes on.',
  going: 'Taking it over to them.',
  left: (id) => `Left them: “${tauntLine(id)}”`,
  lost: 'That did not get there. Pick it again in a moment.',
  closed: 'This fight has its line already.',
  noFight: 'The ladder did not take this fight, so there is nowhere to leave one.',
};

/**
 * What the player leaves the rival whose deck they fought: one line, sent as it
 * is picked, and said to have been left only once the server has it.
 * `onLeave(id)` answers `{ ok, reason }`: 'closed' for a fight that has its line,
 * 'fight' for one the ladder turned down.
 */
const LeaveLine = ({ onLeave }) => {
  // 'ask' | 'going' | 'left' | 'lost' | 'closed' | 'noFight'
  const [state, setState] = useState({ at: 'ask', id: null });
  const said = useRef(null);
  // The board was under the finger a moment ago, and a pick is final.
  const { armed, whenArmed } = useArmedAfterOpen(800);
  const over = ['left', 'closed', 'noFight'].includes(state.at);
  const words = LEAVE_LINE[state.at];

  const pick = whenArmed(async (id) => {
    if (state.at === 'going' || over) return;
    setState({ at: 'going', id });
    const answer = await Promise.resolve(onLeave(id)).catch(() => null);
    // The buttons go with the answer, and the one with the focus is among them.
    if (answer?.ok || ['closed', 'fight'].includes(answer?.reason)) said.current?.focus({ preventScroll: true });
    if (answer?.ok) setState({ at: 'left', id });
    else if (answer?.reason === 'closed') setState({ at: 'closed', id });
    else if (answer?.reason === 'fight') setState({ at: 'noFight', id });
    else setState({ at: 'lost', id: null });
  });

  return (
    <div data-leave-line={state.at}>
      <p className="label-caps mb-1 text-plush-300">{LEAVE_LINE.title}</p>
      <p ref={said} role="status" tabIndex={-1} className="mb-2 text-sm leading-snug text-plush-200 outline-none">
        {typeof words === 'function' ? words(state.id) : words}
      </p>
      {!over && (
        <ul className={`grid grid-cols-2 gap-2 ${armed ? '' : 'pointer-events-none'}`}>
          {TAUNTS.map((taunt) => (
            <li key={taunt.id}>
              <button
                type="button"
                aria-disabled={state.at === 'going' || undefined}
                onKeyDown={ignoreKeyRepeat}
                onClick={() => pick(taunt.id)}
                className={`tile-glass flex h-full min-h-11 w-full items-center rounded-xl px-2.5 py-1.5 text-left text-xs font-semibold leading-tight text-plush-100 sm:text-[13px] ${FOCUS_OUTLINE} ${state.id === taunt.id ? 'ring-2 ring-brass-300' : ''}`}
              >
                {taunt.line}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default LeaveLine;
