import { useEffect, useState } from 'react';
import { Coins } from 'lucide-react';
import { Progress } from '@/components/ui/progress';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { claimHouseSpecial, fetchSpecialBoard } from '@/lib/houseSpecialClient';
import { rehydrateSave } from '@/lib/saveBinding';
import { useGameStore } from '@/stores/gameStore';
import { celebrate } from '@/lib/celebrate';

// The week's House Specials, counted from fights the server replayed.
// Unsigned, or a server that does not have the board yet, says so and
// offers nothing to claim.
const HouseSpecials = () => {
  const owner = useGameStore((s) => s.ownerUserId);
  const [board, setBoard] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let gone = false;
    fetchSpecialBoard(owner).then((next) => {
      if (!gone) setBoard(next);
    });
    return () => { gone = true; };
  }, [owner]);

  const claim = async (id) => {
    if (busy) return;
    setBusy(id);
    setNote('');
    const receipt = await claimHouseSpecial(id, owner);
    setBusy('');
    if (!receipt) {
      setNote('The house did not pay that. Try again in a moment.');
      return;
    }
    rehydrateSave();
    if (receipt.coins > 0 && !receipt.replay) {
      useGameStore.getState().addCoins(receipt.coins);
      celebrate({ particleCount: 80, spread: 70, origin: { y: 0.55 }, colors: ['#fbbf24', '#f7f1e8'] });
    }
    const next = await fetchSpecialBoard(owner);
    if (next) setBoard(next);
    setNote(receipt.replay ? 'Already paid this week.' : `Paid ${receipt.coins} coins.`);
  };

  return (
    <section data-house-specials="" aria-labelledby="house-specials-title" className="relative px-4 pt-3 sm:px-6">
      <p id="house-specials-title" className="label-caps text-plush-300">House Specials</p>
      <p className="mt-1 text-xs leading-snug text-plush-300">
        Three jobs this week. The house counts the fights it dealt. Coins, once.
      </p>
      {!board && (
        <p className="mt-2 text-sm text-plush-200">The house puts this week’s board up once it can count the fights it dealt.</p>
      )}
      {board && (
        <ul className="mt-2 space-y-2">
          {board.rows.map((row) => (
            <li key={row.id} className="rounded-xl bg-night-950/50 px-3 py-2 ring-1 ring-inset ring-white/10">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-brass-200">{row.name}</p>
                  <p className="text-xs leading-snug text-plush-300">{row.description}</p>
                </div>
                <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-night-950/60 px-2 font-display text-sm font-bold tabular-nums text-white ring-1 ring-inset ring-white/10">
                  <Coins aria-hidden="true" className="h-4 w-4 text-brass-300" strokeWidth={2.2} />
                  {row.coins}
                  <span className="sr-only"> coins</span>
                </span>
              </div>
              <div className="mt-2 flex min-h-11 items-center gap-3">
                <Progress
                  value={Math.round((row.progress / row.target) * 100)}
                  className="h-2 flex-1 bg-night-950/70"
                  aria-label={`${row.name} progress: ${row.progress} of ${row.target}`}
                />
                {row.claimed ? (
                  <span className="text-xs font-semibold text-plush-300">Claimed</span>
                ) : row.ready ? (
                  <button
                    type="button"
                    onClick={() => claim(row.id)}
                    onKeyDown={ignoreKeyRepeat}
                    disabled={busy === row.id}
                    className={`btn-brass h-11 rounded-lg px-4 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
                  >
                    Claim
                  </button>
                ) : (
                  <span className="whitespace-nowrap font-display text-sm font-bold tabular-nums text-plush-100">
                    {row.progress}<span className="text-plush-300"> / {row.target}</span>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p aria-live="polite" className={note ? 'mt-2 text-xs text-brass-200' : 'sr-only'}>{note}</p>
    </section>
  );
};

export default HouseSpecials;
