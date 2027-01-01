import { useEffect, useId, useState } from 'react';
import { Swords } from 'lucide-react';
import { DialogClose, Medallion } from '@/components/ui/game-chrome';
import { useDialog } from '@/hooks/useDialog';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { hasAuthSession } from '@/lib/coinGrants';
import { cardsFromIds } from '@/lib/social/ghostDeck';
import { copyText } from '@/lib/social/victoryCard';
import { readThrowDown, sitThrowDown } from '@/lib/throwDownClient';
import { THROW_COPY, cleanThrowCode, throwLink } from '@/lib/throwDown';
import { rememberRewardKey, throwSitCoins } from '@/lib/rewardReplay';
import { rememberThrowSit, throwSitAlreadyPaid } from '@/lib/throwSitCredit';
import { withRewardLock } from '@/lib/rewardLock';
import { rehydrateSave } from '@/lib/saveBinding';
import { SCRIM_PAD } from '@/lib/safeArea';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';

const BUTTON =
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 font-display text-sm font-bold ${FOCUS_OUTLINE}`;

const ThrowDownDialog = ({ code, onSit, onClose }) => {
  const ref = useDialog(onClose);
  const titleId = useId();
  const owner = useGameStore((s) => s.ownerUserId);
  const clean = cleanThrowCode(code);
  const [dare, setDare] = useState(null);
  const [note, setNote] = useState(clean ? '' : THROW_COPY.missing);
  const [busy, setBusy] = useState(false);
  const signedIn = Boolean(owner) || hasAuthSession();

  useEffect(() => {
    if (!clean) return undefined;
    if (!signedIn) {
      setNote(THROW_COPY.signIn);
      return undefined;
    }
    let gone = false;
    setNote('');
    readThrowDown(clean, owner).then((row) => {
      if (gone) return;
      if (!row) setNote(hasAuthSession() ? THROW_COPY.unread : THROW_COPY.signIn);
      else setDare(row);
    });
    return () => { gone = true; };
  }, [clean, owner, signedIn]);

  const sit = async () => {
    if (!dare || dare.mine || busy) return;
    if (cardsFromIds(dare.deck, ALL_CARDS).length !== 10) {
      setNote(THROW_COPY.unknown);
      return;
    }
    setBusy(true);
    rememberThrowSit(owner, `pending:${clean}`);
    const receipt = await sitThrowDown(clean, owner);
    setBusy(false);
    if (useGameStore.getState().ownerUserId !== owner) return;
    if (!receipt || receipt.ok === false) {
      setNote(receipt?.reason === 'self' ? THROW_COPY.own : 'The house would not seat that.');
      return;
    }
    const cards = cardsFromIds(receipt.deck, ALL_CARDS);
    if (cards.length !== 10) {
      setNote(THROW_COPY.unknown);
      return;
    }
    await withRewardLock(`throw:${owner}:${clean}`, () => {
      rehydrateSave();
      const sitCoins = throwSitCoins(receipt);
      const saveKey = `throw:${clean}`;
      const state = useGameStore.getState();
      const held = state.appliedRewardKeys || [];
      const pending = throwSitAlreadyPaid(owner, `pending:${clean}`);
      if (
        state.ownerUserId === owner
        && sitCoins > 0
        && !throwSitAlreadyPaid(owner, clean)
        && !held.includes(saveKey)
        && (!receipt.replay || pending)
      ) {
        rememberThrowSit(owner, clean);
        useGameStore.setState({
          coins: state.coins + sitCoins,
          appliedRewardKeys: rememberRewardKey(held, saveKey, state.rewardSettledThrough),
        });
      }
    });
    onSit({
      cards,
      label: `${receipt.host}'s throw-down`,
      rivalName: receipt.host,
      greeting: null,
    });
  };

  const copy = async () => {
    const url = throwLink(clean);
    if (url && await copyText(url)) setNote('Link copied. They meet the door first.');
  };

  return (
    <div className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}>
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-throw-dialog=""
      className="dialog-panel relative my-auto w-full max-w-md rounded-2xl p-4 sm:p-6"
      onKeyDown={ignoreKeyRepeat}
    >
      <div className="flex items-center gap-3 pr-12">
        <Medallion icon={Swords} />
        <div className="min-w-0">
          <h2 id={titleId} className="font-display text-xl font-extrabold leading-tight text-white">{THROW_COPY.title}</h2>
          <p className="label-caps mt-1 text-[10px] text-brass-200">{THROW_COPY.kicker}</p>
        </div>
      </div>
      {dare && (
        <div className="mt-4">
          <p className="text-sm leading-snug text-plush-200">
            {dare.mine ? 'Your dare. Send the link.' : `${dare.host} posted a ten. Sit it if you like.`}
          </p>
          <p className="mt-2 text-xs leading-snug text-plush-300">{THROW_COPY.fight}</p>
          <div className="mt-3 flex flex-col gap-2">
            {!dare.mine && (
              <button type="button" data-autofocus="" onClick={sit} disabled={busy} className={`${BUTTON} btn-brass w-full`}>
                {THROW_COPY.sit}
              </button>
            )}
            <button type="button" onClick={copy} className={`${BUTTON} btn-glass w-full`}>
              Copy the link
            </button>
          </div>
        </div>
      )}
      {!dare && !note && <p className="mt-4 text-sm text-plush-200">{signedIn ? THROW_COPY.loading : THROW_COPY.signIn}</p>}
      <p role="status" className={note ? 'mt-3 text-sm leading-snug text-brass-200' : 'sr-only'}>{note}</p>
      <DialogClose label="Close throw-down" onClick={onClose} className="absolute right-4 top-4 sm:right-6 sm:top-6" />
    </div>
    </div>
  );
};

export default ThrowDownDialog;
