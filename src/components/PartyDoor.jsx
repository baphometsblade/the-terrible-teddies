import { Check } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import {
  PARTY_BUTTON, PARTY_DONE, PARTY_KICKER, PARTY_PENDING,
  cellLabel, doorWindow, partyNight, partyOffer,
} from '@/lib/partyDoor';

const CELL = {
  ready: 'bg-brass-300 text-night-950',
  opened: 'bg-night-950/80 text-white ring-1 ring-inset ring-white/20',
  missed: 'bg-night-950/50 text-plush-300',
  later: 'bg-night-950/30 text-plush-300',
};

/**
 * Tonight's door. `door` is the parsed server payload. The button is the
 * only control; the week is a list a screen reader hears in words.
 */
const PartyDoor = ({ door, pending, said, onClaim }) => {
  if (!door?.open) return null;
  const cells = doorWindow(door);
  return (
    <section className="mt-4 border-t border-white/10 pt-4" data-party-door="" aria-labelledby="party-door-title">
      <p className="label-caps text-brass-200">{PARTY_KICKER}</p>
      <h4 id="party-door-title" className="mt-1 font-display text-lg font-extrabold text-white">
        {partyNight(door.night, door.nights)}
      </h4>
      <p className="mt-1 text-sm text-plush-200">{door.claimed ? PARTY_DONE : partyOffer(door.coins)}</p>
      <ol className="mt-3 grid grid-cols-7 gap-1" aria-label="This week of the party">
        {cells.map((cell) => (
          <li
            key={cell.night}
            className={`relative grid h-10 place-items-center rounded-lg text-xs font-bold ${CELL[cell.state]}`}
            aria-current={cell.state === 'ready' ? 'date' : undefined}
          >
            <span className="sr-only">{cellLabel(cell)}</span>
            <span aria-hidden="true">{cell.night}</span>
            {cell.state === 'opened' && (
              <Check aria-hidden="true" className="absolute right-0.5 top-0.5 h-3 w-3" strokeWidth={3} />
            )}
          </li>
        ))}
      </ol>
      <div role="status" className="sr-only">{said}</div>
      {!door.claimed && (
        <button
          type="button"
          onClick={onClaim}
          onKeyDown={ignoreKeyRepeat}
          disabled={pending}
          aria-busy={pending || undefined}
          className={`btn-brass mt-3 flex h-11 w-full items-center justify-center rounded-xl px-4 font-display text-sm font-bold sm:w-auto ${FOCUS_OUTLINE}`}
        >
          {pending ? PARTY_PENDING : PARTY_BUTTON}
        </button>
      )}
      {said ? <p className="mt-2 text-sm text-plush-200">{said}</p> : null}
    </section>
  );
};

export default PartyDoor;
