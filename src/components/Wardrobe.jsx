import { useState } from 'react';
import { motion } from 'framer-motion';
import { Coins, Gem, Palette } from 'lucide-react';
import { useGameStore } from '@/stores/gameStore';
import { useDialog } from '@/hooks/useDialog';
import { useToast } from '@/components/ui/use-toast';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { Medallion, DialogClose, WalletChips } from '@/components/ui/game-chrome';
import { CardBack } from '@/components/TeddyCard';
import { useGemConfirm } from '@/components/StoreTile';
import { WARDROBE, ownsWardrobe, wardrobeLong } from '@/lib/wardrobe';
import { pulse } from '@/lib/haptics';

const ACTION = `inline-flex h-11 shrink-0 items-center justify-center rounded-xl px-3 font-display text-sm font-bold ${FOCUS_OUTLINE}`;

const BoardSwatch = ({ item, className = 'h-11 w-8' }) => (
  <span
    aria-hidden="true"
    className={`block ${className} rounded-md ring-1 ring-white/20`}
    style={{
      backgroundColor: item.swatch,
      boxShadow: 'inset 0 0 10px rgba(0,0,0,0.45)',
    }}
  />
);

// A look's price is on its own button, in its currency's colour: glass, because
// the one press that spends gems is the confirm's.
const Price = ({ item }) => {
  const Icon = item.currency === 'gems' ? Gem : Coins;
  return (
    <span className={`inline-flex items-center gap-1.5 tabular-nums ${item.currency === 'gems' ? 'text-fuchsia-200' : 'text-brass-200'}`}>
      <Icon aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
      {item.price.toLocaleString()}
    </span>
  );
};

const LookRow = ({ item, owned, equipped, onChoose }) => (
  <div className="flex items-center gap-3 border-t border-white/[0.06] px-3 py-3 first:border-t-0">
    <span aria-hidden="true" className="shrink-0">
      {item.slot === 'back'
        ? <CardBack look={item.id} mini className="h-11 w-8" />
        : <BoardSwatch item={item} />}
    </span>
    <div className="min-w-0 flex-1">
      <div className="font-display font-bold leading-tight text-plush-100">{item.label}</div>
      <div className="mt-0.5 text-[13px] leading-snug text-plush-300">{item.blurb}</div>
    </div>
    <button
      type="button"
      onClick={() => onChoose(item)}
      aria-pressed={equipped}
      aria-label={equipped
        ? `${item.label}, wearing`
        : owned ? `Wear ${wardrobeLong(item)}` : `Buy ${wardrobeLong(item)} for ${item.price} ${item.currency}`}
      className={`${ACTION} btn-glass min-w-[5.5rem]`}
    >
      {equipped ? 'Wearing' : owned ? 'Wear' : <Price item={item} />}
    </button>
  </div>
);

const Wardrobe = ({ onClose }) => {
  const coins = useGameStore((s) => s.coins);
  const gems = useGameStore((s) => s.gems);
  const gemDebt = useGameStore((s) => s.gemDebt);
  const unlocked = useGameStore((s) => s.unlockedCosmetics);
  const equippedBack = useGameStore((s) => s.equippedCardBack);
  const equippedBoard = useGameStore((s) => s.equippedBoard);
  const equippedFinish = useGameStore((s) => s.equippedFinish);
  const equippedAvatar = useGameStore((s) => s.equippedAvatar);
  const equippedLine = useGameStore((s) => s.equippedLine);
  const hapticsEnabled = useGameStore((s) => s.hapticsEnabled);
  const purchaseWardrobe = useGameStore((s) => s.purchaseWardrobe);
  const [status, setStatus] = useState('');
  const dialogRef = useDialog(onClose);
  const { toast } = useToast();
  // The list is several screens long on a phone, so a question and an answer
  // both come to the player: the shared gem confirm, and a toast.
  const { request, confirmNode } = useGemConfirm();

  const equippedFor = (item) => {
    if (item.slot === 'back') return equippedBack;
    if (item.slot === 'board') return equippedBoard;
    if (item.slot === 'finish') return equippedFinish;
    if (item.slot === 'avatar') return equippedAvatar;
    return equippedLine;
  };
  const take = (item) => {
    const reason = purchaseWardrobe(item.id);
    if (reason === 'short') {
      const held = useGameStore.getState()[item.currency];
      toast({
        title: `Not enough ${item.currency}`,
        description: `${item.label} is ${item.price.toLocaleString()} ${item.currency}. You have ${held.toLocaleString()}.`,
        variant: 'destructive',
      });
      return;
    }
    const wearing = `${item.label} is what you're wearing.`;
    if (reason === 'bought') {
      pulse('buy', hapticsEnabled);
      toast({ title: 'Bought', description: wearing });
    } else if (reason === 'owned') {
      pulse('tap', hapticsEnabled);
      setStatus(wearing);
    }
  };
  const choose = (item) => {
    if (equippedFor(item) === item.id) return;
    // Their own look goes straight on, and is no buy to wait out a double press of.
    if (ownsWardrobe(unlocked, item)) { take(item); return; }
    request({
      item: {
        name: wardrobeLong(item),
        description: "It goes on at once and stays yours. This can't be undone.",
        price: item.price,
        art: item.slot === 'back'
          ? <CardBack look={item.id} className="h-24 w-16" />
          : <BoardSwatch item={item} className="h-20 w-14" />,
      },
      ask: item.currency === 'gems' && gems >= item.price,
      perform: () => take(item),
    });
  };

  const groups = [
    { id: 'backs', title: 'From behind', items: WARDROBE.filter((item) => item.slot === 'back') },
    { id: 'boards', title: 'The sheet', items: WARDROBE.filter((item) => item.slot === 'board') },
    { id: 'finish', title: 'The shine', items: WARDROBE.filter((item) => item.slot === 'finish') },
    { id: 'avatar', title: 'The ring', items: WARDROBE.filter((item) => item.slot === 'avatar') },
    { id: 'line', title: 'The line', items: WARDROBE.filter((item) => item.slot === 'line') },
  ];

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Wardrobe"
      onKeyDown={ignoreKeyRepeat}
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        className="relative my-auto flex max-h-[calc(100dvh-1.5rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl dialog-panel sm:max-h-[calc(100dvh-3rem)]"
      >
        <div className="relative flex items-center gap-3 border-b border-white/[0.06] px-4 pb-4 pt-4 sm:px-6 sm:pt-5">
          <Medallion icon={Palette} />
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-2xl font-extrabold leading-none text-brass-gradient sm:text-3xl">
              Wardrobe
            </h2>
            <WalletChips coins={coins} gems={gems} gemDebt={gemDebt} className="mt-2" />
          </div>
          <DialogClose label="Close wardrobe" onClick={onClose} />
        </div>

        <div className="relative min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6">
          <p className="text-sm leading-snug text-plush-300">
            Backs are what the table sees when you are not showing. Cloths are the sheet. Coins, or gems you already hold. No checkout.
          </p>
          <p role="status" className="sr-only">{status}</p>
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={`wardrobe-${group.id}`}>
              <h3 id={`wardrobe-${group.id}`} className="label-caps mb-2 text-plush-300">{group.title}</h3>
              <div className="panel-glass rounded-xl">
                {group.items.map((item) => (
                  <LookRow
                    key={item.id}
                    item={item}
                    owned={ownsWardrobe(unlocked, item)}
                    equipped={equippedFor(item) === item.id}
                    onChoose={choose}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </motion.div>
      {confirmNode}
    </div>
  );
};

export default Wardrobe;
