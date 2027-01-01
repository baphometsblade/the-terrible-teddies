import { useEffect, useState } from 'react';
import { Coins } from 'lucide-react';
import { Progress } from '@/components/ui/progress';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { claimHouseSpecial, fetchSpecialBoard } from '@/lib/houseSpecialClient';
import { ackThrowHostPay, collectThrowHostPay } from '@/lib/throwDownClient';
import { THROW_COPY } from '@/lib/throwDown';
import { rehydrateSave } from '@/lib/saveBinding';
import { useGameStore } from '@/stores/gameStore';
import { celebrate } from '@/lib/celebrate';

const credited = new Set();

const stillOwner = (owner) => useGameStore.getState().ownerUserId === owner;

const hostKey = (owner) => `terrible-teddies-throw-host:${owner || 'none'}`;

const readHostSits = (owner) => {
  try {
    const raw = JSON.parse(localStorage.getItem(hostKey(owner)) || '[]');
    return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
};

const writeHostSits = (owner, sits) => {
  try {
    localStorage.setItem(hostKey(owner), JSON.stringify([...sits].slice(-40)));
  } catch {
    // A blocked store still lets this page credit once.
  }
};

const creditOnce = (owner, key, coins) => {
  if (!stillOwner(owner) || !(coins > 0) || credited.has(key)) return false;
  credited.add(key);
  useGameStore.getState().addCoins(coins);
  return true;
};

// The week's House Specials, counted from fights the server replayed.
// Unsigned, or a server that does not have the board yet, says so and
// offers nothing to claim.
const HouseSpecials = () => {
  const owner = useGameStore((s) => s.ownerUserId);
  const [board, setBoard] = useState(null);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let gone = false;
    fetchSpecialBoard(owner).then((next) => {
      if (gone) return;
      if (next?.failed) {
        setFailed(true);
        setBoard(null);
        return;
      }
      setFailed(false);
      setBoard(next);
    });
    collectThrowHostPay(owner).then(async (pay) => {
      if (!pay || pay.coins <= 0 || !pay.sits.length) return;
      rehydrateSave();
      if (!stillOwner(owner)) return;
      const kept = readHostSits(owner);
      const fresh = pay.sits.filter((id) => !kept.has(id));
      if (!fresh.length) {
        await ackThrowHostPay(pay.sits, owner);
        return;
      }
      const coins = Math.min(pay.coins, fresh.length * 25);
      if (coins > 0 && stillOwner(owner)) {
        useGameStore.getState().addCoins(coins);
        fresh.forEach((id) => kept.add(id));
        writeHostSits(owner, kept);
        if (!gone) setNote(THROW_COPY.hostPaid(coins));
      }
      await ackThrowHostPay(pay.sits, owner);
    });
    return () => { gone = true; };
  }, [owner]);

  const claim = async (id) => {
    if (busy) return;
    setBusy(id);
    setNote('');
    const receipt = await claimHouseSpecial(id, owner);
    setBusy('');
    if (!stillOwner(owner)) return;
    if (!receipt) {
      setNote('The house did not pay that. Try again in a moment.');
      return;
    }
    rehydrateSave();
    if (!receipt.replay) {
      if (creditOnce(owner, `${owner}:${receipt.week}:${receipt.id}`, receipt.coins)) {
        celebrate({ particleCount: 80, spread: 70, origin: { y: 0.55 }, colors: ['#fbbf24', '#f7f1e8'] });
      }
    }
    const next = await fetchSpecialBoard(owner);
    if (next && !next.failed) setBoard(next);
    setNote(receipt.replay ? 'Already paid this week.' : `Paid ${receipt.coins} coins.`);
  };

  return (
    <section data-house-specials="" aria-labelledby="house-specials-title" className="relative px-4 pt-3 sm:px-6">
      <p id="house-specials-title" className="label-caps text-plush-300">House Specials</p>
      <p className="mt-1 text-xs leading-snug text-plush-300">
        Three jobs this week. The house counts the fights it dealt. Coins, once.
      </p>
      {!board && !failed && (
        <p className="mt-2 text-sm text-plush-200">The house puts this week’s board up once it can count the fights it dealt.</p>
      )}
      {failed && (
        <p className="mt-2 text-sm text-plush-200">The house could not read this week’s board. Try again in a moment.</p>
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
