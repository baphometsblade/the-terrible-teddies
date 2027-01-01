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
import { withRewardLock } from '@/lib/rewardLock';

const credited = new Set();
let hostTurn = Promise.resolve();

const stillOwner = (owner) => useGameStore.getState().ownerUserId === owner;

const markKey = (owner, key) => `terrible-teddies-paid:${owner || 'none'}:${key}`;

const alreadyPaid = (owner, key) => {
  if (credited.has(`${owner}:${key}`)) return true;
  try {
    return localStorage.getItem(markKey(owner, key)) === '1';
  } catch {
    return false;
  }
};

const rememberPaid = (owner, key) => {
  credited.add(`${owner}:${key}`);
  try {
    localStorage.setItem(markKey(owner, key), '1');
  } catch {
    // The in-memory mark still stops this page paying twice.
  }
};

const creditOnce = (owner, key, coins) => {
  rehydrateSave();
  const saveKey = `special:${key}`;
  const state = useGameStore.getState();
  const held = state.appliedRewardKeys || [];
  if (!stillOwner(owner) || !(coins > 0) || alreadyPaid(owner, key) || held.includes(saveKey)) return false;
  useGameStore.setState({
    coins: state.coins + coins,
    appliedRewardKeys: [...held, saveKey].slice(-400),
  });
  rememberPaid(owner, key);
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
      // A claim whose answer never arrived leaves the row marked claimed and
      // the coins off the save. The pending mark is this device's lost answer.
      if (next?.week && Array.isArray(next.rows)) {
        next.rows.forEach((row) => {
          if (row.claimed && alreadyPaid(owner, `pending:${next.week}:${row.id}`)) {
            creditOnce(owner, `${next.week}:${row.id}`, row.coins);
          }
        });
      }
    });
    hostTurn = hostTurn.then(async () => {
      const pay = await collectThrowHostPay(owner);
      if (!pay || pay.coins <= 0 || !pay.sits.length) return;
      rehydrateSave();
      if (!stillOwner(owner)) return;
      const fresh = pay.sits.filter((id) => !alreadyPaid(owner, `host:${id}`));
      if (!fresh.length) {
        await ackThrowHostPay(pay.sits, owner);
        return;
      }
      const coins = Math.min(pay.coins, fresh.length * 25);
      let paid = 0;
      fresh.forEach((id) => {
        if (creditOnce(owner, `host:${id}`, 25)) paid += 25;
      });
      if (paid > 0 && !gone) setNote(THROW_COPY.hostPaid(Math.min(coins, paid)));
      await ackThrowHostPay(pay.sits, owner);
    }, () => {});
    return () => { gone = true; };
  }, [owner]);

  const claim = async (id) => {
    if (busy) return;
    setBusy(id);
    setNote('');
    const wasClaimed = board?.rows.find((item) => item.id === id)?.claimed === true;
    const week = board?.week;
    if (week) rememberPaid(owner, `pending:${week}:${id}`);
    const receipt = await claimHouseSpecial(id, owner);
    setBusy('');
    if (!stillOwner(owner)) return;
    if (!receipt) {
      const next = await fetchSpecialBoard(owner);
      if (!stillOwner(owner)) return;
      const row = next && !next.failed ? next.rows.find((item) => item.id === id) : null;
      if (!wasClaimed && row?.claimed && next) {
        await withRewardLock(`special:${owner}:${next.week}:${id}`, () => {
          creditOnce(owner, `${next.week}:${id}`, row.coins);
        });
        setBoard(next);
        setNote(`Paid ${row.coins} coins.`);
        return;
      }
      if (next && !next.failed) setBoard(next);
      setNote('The house did not pay that. Try again in a moment.');
      return;
    }
    const pending = alreadyPaid(owner, `pending:${receipt.week}:${receipt.id}`);
    if (!receipt.replay || pending) {
      await withRewardLock(`special:${owner}:${receipt.week}:${receipt.id}`, () => {
        if (creditOnce(owner, `${receipt.week}:${receipt.id}`, receipt.coins) && !receipt.replay) {
          celebrate({ particleCount: 80, spread: 70, origin: { y: 0.55 }, colors: ['#fbbf24', '#f7f1e8'] });
        }
      });
    }
    const next = await fetchSpecialBoard(owner);
    if (next && !next.failed) setBoard(next);
    setNote(receipt.replay ? 'Already paid this week.' : `Paid ${receipt.coins} coins.`);
  };

  return (
    <section data-house-specials="" aria-labelledby="house-specials-title" className="relative pt-1 pb-3">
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
