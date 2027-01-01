import { forwardRef, useState, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeftRight, ArrowUpDown, Check, ChevronDown, Eraser, FolderOpen, Layers, Save, Ticket, Trash2, TriangleAlert, Undo2, Wand2, X, Zap } from 'lucide-react';
import TeddyCard, { ArtOrEmoji } from './TeddyCard';
import FlavorLine from './FlavorLine';
import { MoveIcon } from './MoveMark';
import MoveNote from './MoveNote';
import { BrassCoin, Medallion, DialogClose } from '@/components/ui/game-chrome';
import { useToast } from "@/components/ui/use-toast";
import { useGameStore, ALL_CARDS } from '../stores/gameStore';
import { pressable } from '@/lib/a11y';
import { describeCard } from '@/lib/abilities';
import { FOCUS_OUTLINE, FOCUS_RING } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';
import { useDialog } from '@/hooks/useDialog';
import { bestOwnedBorder } from '@/lib/cosmetics';
import { CARD_ZOOM_QUERY, gridArtVariant } from '@/lib/cardZoom';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useSeasonSnapshot } from '@/hooks/useSeasonSnapshot';
import { cardMatchesQuery } from '@/lib/cardQuery';
import { deckKey, sameDeck } from '@/lib/deck';
import {
  DECK_SIZE, MAX_COPIES, SORT_ORDERS, dealDeck, dealablePool, deckShape, deckWarnings, sortCards,
} from '@/lib/deckTools';
import { CLEARANCE, isKeyboardFocus, revealBetween } from '@/lib/keepClear';
import { DOUBLE_PRESS_MS, ignoreKeyRepeat } from '@/lib/keyRepeat';
import { describeMove, moveFace } from '@/lib/moveWords';
import { isCardAvailable } from '@/lib/seasons';

import { RARITY, RARITY_METAL } from '@/lib/rarity';
import DealDialog from './deck/DealDialog';
import DeckCodeDialog from './deck/DeckCodeDialog';
import DeckShape from './deck/DeckShape';
import { NOTES, POOL_COPY, SORT_LABELS, STYLE_COPY, TOOL_LABELS, WARNINGS } from './deck/deckCopy';
import { readSort, writeSort } from './deck/deckSort';

// The "Two’s company" toast title is the unfinished proverb for a third copy:
// it only reads right while MAX_COPIES is 2.

// How many steps back Undo goes.
const HISTORY_MAX = 30;

// Every card in words: what a pool tile adds, which its own name ("Add X to
// deck") does not say. Worked out once, not for a shelf of cards on each
// keystroke of the search.
const IN_WORDS = new Map(ALL_CARDS.map((card) => [card.id, describeCard(card, { cost: card.cost, move: describeMove(card) })]));

// The editor's deck: the card objects for a list of ids, each with an id of
// its own so two copies are two rows.
const toEditorDeck = (ids) => ids.map((id, idx) => {
  const card = ALL_CARDS.find((c) => c.id === id);
  return card ? { ...card, deckId: `${id}-${idx}` } : null;
}).filter(Boolean);

// Smooth scrolling is motion, so it follows the Animations switch and the OS
// setting like everything else that moves.
const scrollBehavior = () => {
  const off = document.documentElement.dataset.motion === 'off'
    || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return off ? 'auto' : 'smooth';
};

// Shape of every full-size button here; the material (btn-brass / btn-glass)
// is added per button. Plain <button>s, not the shadcn Button: its bg-primary
// is a utility and would beat a component-layer material. Focus is an
// outline, because every one of them carries a material shadow.
const ACTION =
  'inline-flex h-11 items-center justify-center gap-2 rounded-xl px-4 font-display text-base font-bold ' +
  `whitespace-nowrap ${FOCUS_OUTLINE}`;
// The deck bar's narrower button: at 320 the bar holds its summary and
// "Set as Current Deck" on one line only at this size.
const COMPACT_ACTION =
  'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 font-display text-sm font-bold ' +
  `whitespace-nowrap ${FOCUS_OUTLINE}`;

// A button beside a line of words: Undo, and the two for a card that is waiting.
const SMALL_ACTION =
  'btn-glass inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-3 ' +
  `text-sm font-bold whitespace-nowrap text-plush-100 ${FOCUS_OUTLINE}`;

// The two tools under the title: a pair that shares one line at 320.
const TOOL =
  'inline-flex h-11 items-center justify-center gap-2 rounded-xl px-3 font-display text-sm font-bold sm:px-5 lg:px-3 xl:px-5 ' +
  `whitespace-nowrap ${FOCUS_OUTLINE}`;

// Segmented type filter — the same .seg-well / .seg-on / .seg-off control as
// the Collection's filters, with the same focus split: an outline on the
// raised key (a ring would replace its shadow), the ring on the others.
const SEG =
  'inline-flex h-11 min-w-11 items-center justify-center rounded-lg px-3 text-[13px] font-semibold whitespace-nowrap ' +
  'transition-colors';
const seg = (on) => `${SEG} ${on ? `seg-on ${FOCUS_OUTLINE}` : `seg-off ${FOCUS_RING}`}`;

// A small recessed well for counts and rows inside the deck panel.
const WELL = 'bg-night-950/45 ring-1 ring-inset ring-white/[0.06]';

// One segment per deck slot, lit as the deck fills. `pulse` names the slot the
// last added card filled ({ index, n }); keyed by the add count, it remounts
// on every add, which replays its one-shot glow (.deck-slot-new), so an add
// shows where the eye already is instead of only as a pip under the card.
// Anything else that changes the deck clears `pulse`: left set, the slot
// remounted and glowed again whenever the deck refilled past it without an
// add (a remove, then loading a saved deck).
const DeckSlots = ({ filled, pulse, className = '' }) => (
  <span aria-hidden="true" className={`grid grid-cols-10 gap-1 ${className}`}>
    {Array.from({ length: DECK_SIZE }, (_, i) => {
      const fresh = pulse && pulse.index === i && i < filled;
      return (
        <span
          key={fresh ? `${i}-${pulse.n}` : i}
          data-slot-new={fresh ? '' : undefined}
          className={`relative h-1.5 rounded-full transition-colors ${i < filled
            ? 'bg-gradient-to-r from-brass-200 to-brass-400 shadow-[0_0_6px_rgba(251,191,36,0.45)]'
            : 'bg-white/10'} ${fresh ? 'deck-slot-new' : ''}`}
        />
      );
    })}
  </span>
);

// The question before "← Menu" drops edits that are kept nowhere else (not
// the battle deck, not a saved deck): they live only in this screen's state,
// so leaving used to discard them without a word. Keep editing is first, so
// it takes the focus, and Escape (or a tap on the scrim) means it too: the
// safe answer is the one a stray key gives. A deck of ten can also be set on
// the way out (`onSet`, null for any other). Mirrors the board's
// LeaveBattleDialog.
const DiscardChangesDialog = ({ onKeepEditing, onSet, onDiscard }) => {
  const ref = useDialog(onKeepEditing);
  const titleId = useId();
  const bodyId = useId();
  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      initial={{ scale: 0.94, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.96, opacity: 0 }}
      className="dialog-panel relative my-auto w-full max-w-sm rounded-2xl px-6 py-6 text-center"
      onClick={(e) => e.stopPropagation()}
    >
      <Medallion icon={Layers} size="md" className="mx-auto mb-3 flex" />
      <h2 id={titleId} className="font-display text-2xl font-extrabold text-white">Leave without saving?</h2>
      <p id={bodyId} className="mt-2 text-plush-200">
        These changes aren&apos;t your battle deck yet. Leave now and they&apos;re lost.
      </p>
      <div className="mt-6 flex flex-col gap-2.5">
        <button type="button" onClick={onKeepEditing} className={`${ACTION} btn-brass w-full`}>
          Keep editing
        </button>
        {onSet && (
          <button type="button" onClick={onSet} className={`${ACTION} btn-glass w-full`}>
            Set as battle deck
          </button>
        )}
        <button type="button" onClick={onDiscard} className={`${ACTION} btn-glass w-full`}>
          Discard changes
        </button>
      </div>
    </motion.div>
  );
};

// Save-Deck modal. Hosts its own useDialog (the hook must mount with the
// overlay) for dialog semantics, Escape, and a focus trap — otherwise the deck
// tiles behind it stay tab-reachable. The hook focuses the first control (the
// name input), so no manual autoFocus is needed — which is also why the
// header's Close button comes LAST in the markup and is positioned into the
// corner: first in the DOM, it would take the focus the name field needs.
// Mirrors GameBoard's GameOverDialog / TeddyCollection's CardDetailDialog.
const SaveDeckDialog = ({ deckName, setDeckName, onSave, onClose }) => {
  const ref = useDialog(onClose);
  const inputId = useId();
  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label="Save deck"
      initial={{ scale: 0.94, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.96, opacity: 0 }}
      className="dialog-panel relative my-auto w-full max-w-sm rounded-2xl p-5 sm:p-6"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-3 pr-12">
        <Medallion icon={Save} />
        <h3 className="font-display text-xl font-extrabold leading-tight text-white">Save Deck</h3>
      </div>

      <div className="mb-2 mt-5 flex items-baseline justify-between gap-3">
        <label htmlFor={inputId} className="label-caps text-plush-300">Deck name</label>
        <span aria-hidden="true" className="text-xs tabular-nums text-plush-300">{deckName.length}/20</span>
      </div>
      <input
        id={inputId}
        type="text"
        value={deckName}
        onChange={(e) => setDeckName(e.target.value)}
        placeholder="Name this bad idea..."
        aria-label="Deck name"
        className={`h-11 w-full rounded-xl border border-white/10 bg-night-950/60 px-4 text-plush-100 shadow-[inset_0_2px_4px_rgba(0,0,0,0.4)] placeholder:text-plush-400 ${FOCUS_RING}`}
        maxLength={20}
      />

      <div className="mt-5 flex gap-2">
        <button
          type="button"
          onClick={onSave}
          disabled={!deckName.trim()}
          className={`${ACTION} btn-brass flex-1 disabled:cursor-not-allowed disabled:opacity-50 disabled:filter-none`}
        >
          Save
        </button>
        <button type="button" onClick={onClose} className={`${ACTION} btn-glass flex-1`}>Cancel</button>
      </div>

      {/* On the 44px medallion row, which is the button's own height: set in
          by just the panel's padding. */}
      <DialogClose label="Close" onClick={onClose} className="absolute right-5 top-5 sm:right-6 sm:top-6" />
    </motion.div>
  );
};

/**
 * The Deck Builder screen. The ref exposes `requestLeave()`, which App's
 * "← Menu" calls: with edits kept nowhere else (neither the battle deck nor a
 * saved deck) it asks first (DiscardChangesDialog), otherwise it leaves
 * through `onBackToMenu` at once.
 */
const DeckBuilder = forwardRef(function DeckBuilder({ onBackToMenu }, ref) {
  const { ownedCards, currentDeck, setCurrentDeck, savedDecks, saveDeck, deleteDeck, unlockedCosmetics } = useGameStore();
  // Show the Battle Pass border cosmetic on the player's own cards here too,
  // so the paid frame is visible while building, not only mid-battle.
  const cosmeticBorder = bestOwnedBorder(unlockedCosmetics);
  // Seeded from the battle deck on the first render, so the screen never
  // draws an empty deck (and a spurious "Unsaved changes") for a frame.
  const [deck, setDeck] = useState(() => toEditorDeck(currentDeck));
  const deckNow = useRef(deck);
  useLayoutEffect(() => { deckNow.current = deck; }, [deck]);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [deckName, setDeckName] = useState('');
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [showDiscard, setShowDiscard] = useState(false);
  // The slot the last added card filled, and a count that replays its glow
  // (never reused, so every add is a fresh key).
  const [pulse, setPulse] = useState(null);
  // The deck rows whose move and flavor line are open (by deckId: each row its
  // own disclosure). A row that leaves takes its flag with it, and a deck loaded
  // over it names its rows by card and place, so a flag left behind could only
  // open the same card in the same place.
  const [inspected, setInspected] = useState(() => new Set());
  const toggleInspected = (deckId) => setInspected((open) => {
    const next = new Set(open);
    if (!next.delete(deckId)) next.add(deckId);
    return next;
  });
  const addCount = useRef(0);
  // Every deck the editor has held on the way here, newest last. Clear, a deal,
  // a fill, a pasted code and a loaded deck each throw the whole deck away, so
  // each of them, and each single card, can be taken back.
  const [history, setHistory] = useState([]);
  // What the last of those did, in words beside its Undo. The next edit takes
  // the words down; Undo itself goes on going back.
  const [note, setNote] = useState(null);
  // The card turned away by a full deck. While there is one, taking a card out
  // puts it in that card's place.
  const [waiting, setWaiting] = useState(null);
  const [sort, setSort] = useState(readSort);
  // Which of the two tools' dialogs is open: 'deal', 'code' or neither.
  const [tool, setTool] = useState(null);
  const rowCount = useRef(0);
  const quietUntil = useRef(0);
  // The row whose card was just taken out with the focus on it.
  const refocusRow = useRef(null);
  const seasons = useSeasonSnapshot();
  const { toast, dismiss } = useToast();
  const copiesIdBase = useId();
  const artVariant = gridArtVariant(useMediaQuery(CARD_ZOOM_QUERY));
  const deckPanelRef = useRef(null);
  const deckHeadingRef = useRef(null);
  const deckBarRef = useRef(null);

  const ownedCardObjects = ALL_CARDS.filter(card => ownedCards.includes(card.id));

  // Follow the battle deck when it changes underneath the editor, but never
  // over the player's edits. This used to re-seed on every new currentDeck
  // array, and the save is re-read whenever the window regains focus
  // (useRehydrateOnFocus), which hands back an equal but new array: switching
  // to another app and back silently threw the edits away. Now the same deck
  // re-read is ignored, and a genuinely different one (set from another tab)
  // replaces the editor only if the editor still held the old one untouched.
  const seededKey = useRef(deckKey(currentDeck));
  useEffect(() => {
    const key = deckKey(currentDeck);
    const previous = seededKey.current;
    if (key === previous) return;
    seededKey.current = key;
    setPulse(null);
    if (deckKey(deck.map((c) => c.id)) !== previous) return;
    setDeck(toEditorDeck(currentDeck));
    // The way back led to a battle deck that is gone.
    setHistory([]);
    setNote(null);
    setWaiting(null);
    // `deck` is the editor's at the moment the battle deck changed, which is
    // the only moment this asks about; an edit is not a reason to run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDeck]);

  const deckIds = deck.map((c) => c.id);
  // The editor holds something that is not the battle deck yet. Order does
  // not count (sameDeck).
  const dirty = !sameDeck(deckIds, currentDeck);
  // ...and that is kept nowhere else either: not the battle deck and none of
  // the saved decks. Only this is lost by leaving, so only this is "Unsaved
  // changes" and makes "← Menu" ask. A saved deck loaded and not set yet is
  // still on the shelf; warning that leaving would lose it was untrue.
  const unsaved = dirty && !savedDecks.some((d) => sameDeck(d.cards, deckIds));

  const requestLeave = () => {
    if (unsaved) setShowDiscard(true);
    else onBackToMenu?.();
  };
  useImperativeHandle(ref, () => ({ requestLeave }));

  // Battle-style toast placement while this screen is open: from sm to lg the
  // toasts sit bottom-right, over the deck bar's Set button (see index.css).
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.screen = 'deck';
    return () => { if (root.dataset.screen === 'deck') delete root.dataset.screen; };
  }, []);

  // ...and the bar is a line taller while it holds one, which those toasts have
  // to clear too: there is a button in that line.
  const strip = !!(waiting || note);
  useEffect(() => {
    document.documentElement.toggleAttribute('data-deck-undo', strip);
    return () => document.documentElement.removeAttribute('data-deck-undo');
  }, [strip]);

  // Taking a card out takes its button with it, and the focus went back to the
  // top of the page. It goes to the row in that place now, or the last one, or
  // the heading once there are none.
  useLayoutEffect(() => {
    if (refocusRow.current === null) return;
    const next = deck[Math.min(refocusRow.current, deck.length - 1)];
    refocusRow.current = null;
    const row = [...deckPanelRef.current.querySelectorAll('[data-take-out]')].find((b) => b.dataset.takeOut === next?.deckId);
    (row ?? deckHeadingRef.current).focus({ preventScroll: true });
  }, [deck]);

  const filteredCards = sortCards(ownedCardObjects.filter(card => {
    if (filter !== 'all' && card.type !== filter) return false;
    return cardMatchesQuery(card, query);
  }), sort, ownedCards);
  const changeSort = (order) => {
    setSort(order);
    writeSort(order);
  };

  // What the dealer may deal from: owned, and in season by the server's word.
  const dealPool = useMemo(
    () => dealablePool(ALL_CARDS, ownedCards, (id) => isCardAvailable(id, seasons)),
    [ownedCards, seasons],
  );

  // The one way the editor's deck changes, so that every change can be undone.
  // What it goes back to is the deck as it stands, not as this render had it: a
  // dialog on its way out still takes the second press of a double click, from
  // the render before the first. And the same ten over themselves (that press,
  // or a saved deck loaded twice) is no change, so no step for Undo to spend a
  // press on.
  const changeDeck = (next, words = null) => {
    const now = deckNow.current;
    if (!sameDeck(next.map((c) => c.id), now.map((c) => c.id))) {
      setHistory((past) => [...past.slice(1 - HISTORY_MAX), now]);
    }
    setDeck(next);
    setPulse(null);
    setNote(words);
    setWaiting(null);
  };
  const undo = () => {
    if (history.length === 0) return;
    setDeck(history[history.length - 1]);
    setHistory(history.slice(0, -1));
    setPulse(null);
    setNote(NOTES.undone);
    setWaiting(null);
  };
  // Rows for dealt or pasted cards. A card already in the editor keeps its row.
  const asRows = (cards) => cards.map((card) => {
    if (card.deckId) return card;
    rowCount.current += 1;
    return { ...card, deckId: `${card.id}-dealt-${rowCount.current}` };
  });

  const addToDeck = (card) => {
    if (deck.length >= DECK_SIZE) {
      setWaiting(card);
      toast({ title: "Fire code violation", description: `${DECK_SIZE} is the limit. Take one out first.`, variant: "destructive" });
      return;
    }
    const copies = deck.filter(c => c.id === card.id).length;
    if (copies >= MAX_COPIES) {
      toast({ title: "Two’s company", description: `Max ${MAX_COPIES} copies per card.`, variant: "destructive" });
      return;
    }
    changeDeck([...deck, { ...card, deckId: `${card.id}-${Date.now()}` }]);
    addCount.current += 1;
    setPulse({ index: deck.length, n: addCount.current });
  };

  // The deck bar sits over the bottom of the screen below lg, so a pool card
  // the keyboard focuses is kept above it, its copy pips included (see
  // src/lib/keepClear.js for why this is a focus handler).
  const keepCardClear = (e) => {
    if (!isKeyboardFocus(e.target)) return;
    const cell = e.target.closest('[data-pool-cell]') ?? e.target;
    const bar = deckBarRef.current;
    const bottom = bar && bar.offsetHeight > 0 ? bar.getBoundingClientRect().top - CLEARANCE : window.innerHeight;
    revealBetween(cell.getBoundingClientRect(), CLEARANCE, bottom);
  };

  // The deck bar's way to the full list below the pool: scroll the deck panel
  // up, and move the focus to its heading so a keyboard or screen-reader user
  // carries on from the deck rather than from the bottom of the pool.
  const showDeck = () => {
    deckPanelRef.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    deckHeadingRef.current?.focus({ preventScroll: true });
  };

  // From the bar, with a card waiting: on a phone the refusal is still up, over
  // the panel's own line about it.
  const showWaiting = () => {
    dismiss();
    showDeck();
  };

  const removeFromDeck = (deckCard, button) => {
    // A row on its way out can still be pressed, and it is drawn from the
    // render it was last in: the deck it would hand back is that one, with
    // whatever has been taken out since put back in it.
    if (!deckNow.current.some((c) => c.deckId === deckCard.deckId)) return;
    if (button.contains(document.activeElement)) refocusRow.current = deck.indexOf(deckCard);
    if (waiting) {
      const [row] = asRows([waiting]);
      changeDeck(deck.map((c) => (c.deckId === deckCard.deckId ? row : c)), NOTES.swapped(waiting.name));
    } else {
      changeDeck(deck.filter(c => c.deckId !== deckCard.deckId));
    }
    setInspected((open) => {
      const next = new Set(open);
      next.delete(deckCard.deckId);
      return next;
    });
  };

  // Dismiss the Save-As dialog AND clear the typed name. Leaving deckName
  // populated after a cancel was the bug: handleSaveDeck is shared with the
  // "Set as Current Deck" button, and it took the named-save branch
  // whenever deckName was non-empty — so cancelling the dialog with a name
  // typed, then clicking "Set as Current Deck", silently saved/overwrote a
  // named deck the player never confirmed.
  const closeSaveDialog = () => {
    setShowSaveDialog(false);
    setDeckName('');
  };

  const handleSaveDeck = () => {
    if (deck.length !== DECK_SIZE) {
      toast({ title: "Not enough bodies", description: `Need ${DECK_SIZE} cards.`, variant: "destructive" });
      return;
    }
    const cardIds = deck.map(c => c.id);

    // Only save a *named* deck when the request came from the Save-As dialog.
    // The "Set as Current Deck" button calls this too, and must never
    // perform a named save just because a stale name lingers in state.
    const name = showSaveDialog ? deckName.trim() : '';
    // First, and nothing else if there is no slot for it: the refusal says the
    // battle deck is unchanged.
    if (name && saveDeck(name, cardIds) === false) {
      closeSaveDialog();
      toast({ title: "The shelf is full", description: "Win a few more, or buy the extra slots. The battle deck is unchanged.", variant: "destructive" });
      return;
    }
    setCurrentDeck(cardIds);
    setNote(null);
    setWaiting(null);
    if (name) {
      closeSaveDialog();
      toast({ title: "Got their number", description: `"${name}" saved.` });
    } else {
      toast({ title: "Stories straight", description: "Current deck updated." });
    }
  };

  // Loading a saved deck fills the editor only; the battle deck changes when
  // the player sets it. "Deck Loaded" used to read as if it were done.
  const loadSavedDeck = (savedDeckData) => {
    const loadedDeck = toEditorDeck(savedDeckData.cards);
    changeDeck(loadedDeck, NOTES.loaded(savedDeckData.name));
    setInspected(new Set());
    const already = sameDeck(loadedDeck.map((c) => c.id), currentDeck);
    toast({
      title: `"${savedDeckData.name}" loaded`,
      description: already
        ? "It's already your battle deck."
        : "It isn't your battle deck yet: Set as Current Deck to battle with it.",
    });
  };

  const clearDeck = () => {
    if (deck.length === 0) return;
    changeDeck([], NOTES.cleared);
    setInspected(new Set());
  };

  // A tile of the deal dialog: the ten it showed, into the editor.
  const deal = ({ style, cards, round }) => {
    setTool(null);
    if (sameDeck(cards.map((c) => c.id), deckIds)) {
      setNote(round ? NOTES.noneLeft : NOTES.same);
      return;
    }
    const kept = round ? deck.length : 0;
    changeDeck(asRows(cards), cards.length < DECK_SIZE ? NOTES.dealtShort(cards.length - kept)
      : kept > 0 ? NOTES.dealtRound(kept, cards.length - kept)
        : NOTES.dealt(STYLE_COPY[style].name));
    if (kept === 0) setInspected(new Set());
  };

  const fillGaps = () => {
    if (deckFull) return;
    const cards = dealDeck({ pool: dealPool, keep: deck });
    if (cards.length === deck.length) {
      setNote(NOTES.noneLeft);
      return;
    }
    changeDeck(asRows(cards), NOTES.filled(cards.length - deck.length));
    // On the deck bar, "Set as Current Deck" comes up under the finger that
    // pressed this: the second tap of a double tap is not an answer to it.
    quietUntil.current = Date.now() + DOUBLE_PRESS_MS;
  };

  // A friend's deck out of its code: the cards of it the player owns, and the
  // dealer's own round them only when they asked for that.
  const loadCode = (ids, { fill }) => {
    setTool(null);
    const theirs = ids.map((id) => ALL_CARDS.find((c) => c.id === id));
    const cards = fill ? dealDeck({ pool: dealPool, keep: theirs }) : theirs;
    changeDeck(asRows(cards), fill ? NOTES.pastedFilled(theirs.length, cards.length - theirs.length) : NOTES.pasted(cards.length));
    setInspected(new Set());
  };

  const shape = deckShape(deck);
  const avgCost = deck.length > 0 ? shape.average.toFixed(1) : 0;
  const warnings = deckWarnings(deck, {
    outOfSeason: seasons.loaded ? deck.filter((c) => !isCardAvailable(c.id, seasons)) : [],
  });
  const deckFull = deck.length === DECK_SIZE;

  // The screen's one brass action, in the deck panel and (below lg) the deck
  // bar, lit only when there is something to do: a full deck that is not the
  // battle deck yet. Brass is "do this now" here as on the board (End Turn
  // turns brass once no move is left); lit on an untouched deck, it asked the
  // player to re-set the deck they already fight with, and pressing it
  // toasted "Stories straight" for a change that had not happened. Otherwise it is a
  // readable, recessed slot saying where the deck stands: how many cards are
  // missing, or that this is the battle deck. `compact` is the bar's: a
  // smaller face, and no icon but the battle deck's tick.
  // aria-disabled, not disabled: pressing it makes the deck the battle deck,
  // which turns it off under the player's finger, and a disabled button
  // drops the keyboard focus to the page (as Tutorial's Previous did). It
  // stays focusable, says it is unavailable, and does nothing when pressed.
  const canSet = deckFull && dirty;
  const setAsCurrent = () => { if (canSet && Date.now() >= quietUntil.current) handleSaveDeck(); };
  const primaryAction = (compact = false) => (
    <button
      type="button"
      onClick={setAsCurrent}
      // On the bar this is what "Fill the gaps" and "Deal me a deck" turn into
      // under the focus: a held Enter that pressed either goes on to press it.
      onKeyDown={ignoreKeyRepeat}
      aria-disabled={!canSet || undefined}
      data-deck-primary=""
      className={`${compact ? COMPACT_ACTION : `${ACTION} w-full`} ${canSet ? 'btn-brass' : `cursor-not-allowed text-plush-300 ${WELL}`}`}
    >
      {canSet && !compact && <Check aria-hidden="true" className="h-5 w-5" strokeWidth={2.6} />}
      {deckFull && !dirty && <Check aria-hidden="true" className={`text-emerald-300 ${compact ? 'h-4 w-4' : 'h-5 w-5'}`} strokeWidth={2.6} />}
      {canSet ? 'Set as Current Deck' : deckFull ? 'Battle deck' : `Need ${DECK_SIZE - deck.length} more`}
    </button>
  );
  // The deck bar has room for one button, so while the deck is short of ten it
  // is the one that helps: the count beside it already says how many are
  // missing. Always a <button> in the same place, so the focus of whoever
  // pressed it stays put as it turns into the next one.
  const barAction = () => (deckFull ? primaryAction(true) : (
    <button
      type="button"
      onClick={deck.length === 0 ? () => setTool('deal') : fillGaps}
      onKeyDown={ignoreKeyRepeat}
      className={`${COMPACT_ACTION} btn-glass`}
    >
      {deck.length === 0 ? TOOL_LABELS.deal : TOOL_LABELS.fill}
    </button>
  ));

  // Undo, in the deck panel and in the bar's strip: `label` is how each shows
  // its word. aria-disabled at the end of the road, so the focus of whoever is
  // stepping back stays on it. One step a press: there is no way forward again,
  // and a held Enter walked a whole deck away.
  const undoButton = (label) => (
    <button
      type="button"
      onClick={undo}
      onKeyDown={ignoreKeyRepeat}
      aria-disabled={history.length === 0 || undefined}
      data-undo=""
      className={`${SMALL_ACTION} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
    >
      <Undo2 aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
      <span className={label}>{TOOL_LABELS.undo}</span>
    </button>
  );

  return (
    <div className="max-w-7xl mx-auto">
      <div className="relative mb-6 text-center">
        <h1 className="font-display text-4xl font-extrabold leading-none tracking-tight text-brass-gradient md:text-5xl">Deck Builder</h1>
        <p className="label-caps mt-3 text-plush-300">Your crew. No witnesses.</p>
        {/* From lg beside the title, so the deck panel keeps its actions
            above the fold of a laptop. */}
        <div className="mt-4 flex flex-wrap justify-center gap-2 sm:gap-3 lg:absolute lg:bottom-0 lg:right-0 lg:mt-0 lg:gap-2 xl:gap-3">
          <button type="button" onClick={() => setTool('deal')} onKeyDown={ignoreKeyRepeat} className={`${TOOL} btn-glass`}>
            <Wand2 aria-hidden="true" className="h-4 w-4 text-brass-300" strokeWidth={2.2} />
            {TOOL_LABELS.deal}
          </button>
          <button type="button" onClick={() => setTool('code')} className={`${TOOL} btn-glass`}>
            <Ticket aria-hidden="true" className="h-4 w-4 text-brass-300" strokeWidth={2.2} />
            {TOOL_LABELS.code}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3 lg:gap-6">
        <div className="lg:col-span-2">
          <section className="panel-glass rounded-2xl p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-xl font-extrabold leading-tight text-white">
                Your Cards <span className="font-bold text-plush-300">({ownedCardObjects.length})</span>
              </h2>

              <div className="flex w-full gap-2 sm:w-auto">
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search"
                  aria-label="Search cards"
                  className="h-11 min-w-0 flex-1 rounded-lg bg-night-950/60 px-3 text-sm text-white ring-1 ring-inset ring-white/10 placeholder:text-plush-400 sm:w-40 sm:flex-none"
                />
                <span className={`relative inline-flex h-11 shrink-0 items-center rounded-lg text-plush-200 transition-colors hover:text-white ${WELL}`}>
                  <ArrowUpDown aria-hidden="true" className="pointer-events-none absolute left-2.5 h-4 w-4 text-plush-300" strokeWidth={2.2} />
                  <select
                    value={sort}
                    onChange={(e) => changeSort(e.target.value)}
                    aria-label="Sort cards"
                    className={`h-11 cursor-pointer appearance-none rounded-lg bg-transparent pl-8 pr-8 text-[13px] font-semibold ${FOCUS_RING}`}
                  >
                    {SORT_ORDERS.map((order) => (
                      <option key={order} value={order} className="bg-night-900 text-white">{SORT_LABELS[order]}</option>
                    ))}
                  </select>
                  <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2.5 h-4 w-4 text-plush-300" strokeWidth={2.4} />
                </span>
              </div>
              <div
                role="group"
                aria-label="Filter by type"
                className="seg-well grid w-full grid-cols-4 gap-1 sm:inline-flex sm:w-auto"
              >
                {['all', 'action', 'trap', 'special'].map(type => (
                  <button
                    type="button"
                    key={type}
                    onClick={() => setFilter(type)}
                    aria-pressed={filter === type}
                    className={seg(filter === type)}
                  >
                    {type.charAt(0).toUpperCase() + type.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            {/* Fixed card-width tracks, as in the Collection: centred on a
                phone, spread to the panel's edges from sm up so the grid
                lines up with the heading, and drawn larger from md up
                (.card-zoom). Below 390px the grid takes half the panel's
                padding back and closes its gaps, or the third column missed by
                three pixels at 375 and the shelf ran half as long again. No scroller of its own: the pool used to be a
                500px box scrolling inside the scrolling page, which on a phone
                cut the third row mid-card and hid the fourth inside it, and
                zoomed it would have shown two and a half rows. The page
                scrolls instead; the deck stays reachable beside it from lg
                (a sticky panel) and below it on smaller screens (the bar). */}
            <div className="pt-1">
              <div onFocus={keepCardClear} className="game-surface card-zoom grid grid-cols-[repeat(auto-fill,6rem)] justify-center gap-x-3 gap-y-3 max-[389px]:-mx-2 max-[389px]:gap-x-1.5 sm:justify-between sm:gap-x-4">
                {filteredCards.map((card) => {
                  const copiesInDeck = deck.filter(c => c.id === card.id).length;
                  const isMaxed = copiesInDeck >= MAX_COPIES;
                  const copiesId = `${copiesIdBase}-copies-${card.id}`;
                  const wordsId = `${copiesIdBase}-words-${card.id}`;
                  return (
                    <div key={card.id} data-pool-cell="" className="flex flex-col items-center">
                      {/* The copy count and the card's words describe the
                          tile, so a screen reader tabbing the grid hears "Add X
                          to deck, 1 of 2 copies in deck" and then what X does,
                          rather than a bare "Add X to deck". */}
                      <div
                        className={`relative rounded-[10px] ${isMaxed ? '' : 'cursor-pointer'} ${FOCUS_RING}`}
                        {...pressable(addToDeck.bind(null, card), `Add ${card.name} to deck`, !isMaxed)}
                        aria-describedby={isMaxed ? undefined : copiesInDeck > 0 ? `${copiesId} ${wordsId}` : wordsId}
                      >
                        <TeddyCard teddy={card} isDisabled={isMaxed} cosmeticBorder={cosmeticBorder} artVariant={artVariant} move={moveFace(card)} />
                      </div>
                      <span id={wordsId} hidden>{IN_WORDS.get(card.id)}</span>
                      {/* Copies in the deck, one lit segment per copy — under
                          the card, where it can never cover the cost coin. */}
                      <div className="mt-2 flex h-3 items-center gap-1">
                        {Array.from({ length: MAX_COPIES }, (_, i) => (
                          <span
                            key={i}
                            aria-hidden="true"
                            className={`h-1.5 w-5 rounded-full transition-colors ${i < copiesInDeck
                              ? 'bg-gradient-to-r from-brass-200 to-brass-400 shadow-[0_0_6px_rgba(251,191,36,0.55)]'
                              : 'bg-white/10'}`}
                          />
                        ))}
                        {copiesInDeck > 0 && (
                          <span id={copiesId} className="sr-only">{copiesInDeck} of {MAX_COPIES} copies in deck</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {filteredCards.length === 0 && (
              <div className="py-8 text-center text-plush-300">
                {ownedCardObjects.length > 0 ? POOL_COPY.nobody : 'No cards available. Open a pack and find out what you’re into.'}
              </div>
            )}
          </section>

          {/* Below lg the deck panel is under the pool, a long scroll away, so
              this bar keeps the deck in view while cards are picked: the slot
              count (each add lights its slot), the average cost, and the
              primary action. Sticky inside the pool's column, so it rides the
              bottom of the screen while the pool is on it and comes to rest
              just above the deck panel when the player scrolls down to it.
              Tapping the summary takes the player to the full list. The note
              on it is a line that comes and goes, and it takes no room in the
              page: with one up, the bar's margin gives back the line's height
              (3.5rem and its rule), so it lies over the end of the pool. Given
              room of its own it pushed the deck panel down under the finger,
              and the second tap on the panel's Undo missed it. */}
          <div
            ref={deckBarRef}
            data-deck-bar=""
            className={`sticky bottom-[calc(0.5rem+env(safe-area-inset-bottom))] z-20 lg:hidden ${strip ? '-mt-[calc(2.75rem+1px)]' : 'mt-3'}`}
          >
            <div className="dialog-panel rounded-2xl p-2">
              {/* The card a full deck has no room for, and the way to the
                  deck; or what a deal, a fill, a clear or a load just did, and
                  the way back. Where the thumb is. The panel's status line reads the
                  same words out, so these are not a second announcement. A
                  saved deck's name is in some of them, and can be one long
                  word: it breaks rather than run on under Undo. */}
              {strip && (
                <div data-deck-strip="" className="mb-1.5 flex items-center gap-2 border-b border-white/[0.08] pb-1.5 pl-2.5">
                  <p className="min-w-0 flex-1 break-words text-[13px] font-semibold leading-snug text-plush-100">
                    {waiting ? NOTES.waiting(waiting.name) : note}
                  </p>
                  {/* "Open" alone below 360px: any wider and the longest names
                      take a third row there, which moves the page. */}
                  {waiting ? (
                    <button type="button" onClick={showWaiting} className={SMALL_ACTION}>
                      <span>{TOOL_LABELS.open}<span className="max-[359px]:sr-only"> {TOOL_LABELS.deck}</span></span>
                    </button>
                  ) : undoButton('text-sm')}
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={showDeck}
                  className={`min-h-11 min-w-0 flex-1 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-white/5 ${FOCUS_RING}`}
                >
                  <span className="sr-only">View deck: </span>
                  <DeckSlots filled={deck.length} pulse={pulse} />
                  <span className="mt-1.5 flex items-center justify-between gap-2 font-display text-sm font-extrabold leading-none tabular-nums">
                    <span className={`flex items-center gap-1.5 ${deckFull ? 'text-brass-300' : 'text-white'}`}>
                      {deck.length}/{DECK_SIZE}
                      {dirty && <span aria-hidden="true" data-unsaved-dot="" className="h-1.5 w-1.5 rounded-full bg-brass-300" />}
                      {dirty && <span className="sr-only">{unsaved ? ', unsaved changes' : ', not your battle deck yet'}</span>}
                    </span>
                    <span className="flex items-center gap-1 text-brass-300">
                      <Zap aria-hidden="true" className="h-3.5 w-3.5" fill="currentColor" strokeWidth={1.5} />
                      {avgCost}
                      <span className="sr-only"> average cost</span>
                      <ChevronDown aria-hidden="true" className="ml-0.5 h-3.5 w-3.5 text-plush-300 max-[359px]:hidden" strokeWidth={2.6} />
                    </span>
                  </span>
                </button>
                {barAction()}
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-1">
          {/* From lg a sticky sidebar, never taller than the screen: with the
              pool now scrolling the page, a panel taller than the window kept
              its Save As and saved decks out of sight until the very end of
              the page. A column whose card list is the part that gives way
              (and scrolls), so the stats and the actions always show. */}
          <section
            ref={deckPanelRef}
            data-deck-panel=""
            className="panel-glass scroll-mt-4 rounded-2xl p-4 sm:p-5 lg:sticky lg:top-4 lg:flex lg:max-h-[calc(100vh-2rem)] lg:flex-col"
          >
            {/* Undo and Clear drop under the heading where the row cannot hold
                all three: a phone at the larger text sizes. The heading keeps
                room for a full deck's count at any count, so the row does not
                break, and move Undo, as the tenth card comes back. */}
            <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-2">
              <h2 ref={deckHeadingRef} tabIndex={-1} className="min-w-[7.375rem] whitespace-nowrap font-display text-xl font-extrabold leading-tight text-white outline-none">
                Deck <span className={`font-bold tabular-nums ${deckFull ? 'text-brass-300' : 'text-plush-300'}`}>({deck.length}/{DECK_SIZE})</span>
              </h2>
              <div className="flex items-center gap-1.5 min-[375px]:gap-2 lg:gap-1.5 xl:gap-2">
                {undoButton('sr-only min-[375px]:not-sr-only lg:sr-only xl:not-sr-only')}
                <button
                  type="button"
                  onClick={clearDeck}
                  className={`btn-glass inline-flex h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-bold text-red-300 min-[375px]:px-3.5 lg:px-2.5 xl:px-3.5 ${FOCUS_OUTLINE}`}
                >
                  <Eraser aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                  {TOOL_LABELS.clear}
                </button>
              </div>
            </div>

            {/* What the editor holds, when it is not the battle deck: edits
                kept nowhere else (lost on leaving), or a saved deck that has
                not been set. A status region that is always there, so a screen
                reader hears the line appear. */}
            <div role="status">
              {dirty && (
                <p
                  {...(unsaved ? { 'data-unsaved': '' } : { 'data-unset': '' })}
                  className="label-caps mt-2 flex items-center gap-1.5 text-[10px] text-brass-200"
                >
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-brass-300" />
                  {unsaved ? 'Unsaved changes' : 'Not your battle deck yet'}
                </p>
              )}
              {note && <p data-deck-note="" className="mt-1.5 break-words text-[13px] font-semibold leading-snug text-plush-100">{note}</p>}
            </div>
            {/* The card a full deck turned away. Every X below is a swap for as
                long as this is up, and says so. */}
            <div className="flex items-center gap-2">
              <div role="status" className="min-w-0 flex-1">
                {waiting && <p data-deck-waiting="" className="mt-1.5 break-words text-[13px] font-semibold leading-snug text-brass-200">{NOTES.waiting(waiting.name)}</p>}
              </div>
              {waiting && (
                <button
                  type="button"
                  onClick={() => { setWaiting(null); deckHeadingRef.current?.focus({ preventScroll: true }); }}
                  className={`mt-1.5 ${SMALL_ACTION}`}
                >
                  {TOOL_LABELS.never}
                </button>
              )}
            </div>
            <p role="status" className="sr-only">{deck.length} of {DECK_SIZE} cards in the deck</p>

            <DeckSlots filled={deck.length} pulse={pulse} className="mt-3" />

            <DeckShape shape={shape} className={`mt-3 rounded-xl px-3 py-2.5 ${WELL}`} />

            {/* Only what is true of the deck as it stands (deckWarnings). A
                status region that is always there, for the same reason as the
                one above. */}
            <div role="status">
              {warnings.length > 0 && (
                <ul data-deck-warnings="" className="mt-2 space-y-1.5">
                  {warnings.map((row) => (
                    <li key={row.id} data-warning={row.id} className="flex items-start gap-2 text-[13px] font-semibold leading-snug text-orange-200">
                      <TriangleAlert aria-hidden="true" className="mt-px h-4 w-4 shrink-0 text-orange-300" strokeWidth={2.2} />
                      {WARNINGS[row.id](row)}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Its own scroller only from lg, where the panel is a sticky
                sidebar that has to fit the screen: there it shrinks to the
                room left (never below two and a half rows). Below lg the
                panel is in the page, and a box scrolling inside the
                scrolling page hid half the deck in it. */}
            <div data-deck-list="" className="-mx-1 mb-4 mt-4 space-y-1.5 overflow-x-hidden px-1 [scrollbar-color:rgba(255,255,255,0.18)_transparent] [scrollbar-width:thin] lg:min-h-[7.5rem] lg:overflow-y-auto">
              <AnimatePresence>
                {deck.map((card) => {
                  const open = inspected.has(card.deckId);
                  const flavorId = `${copiesIdBase}-flavor-${card.deckId}`;
                  const moveId = `${copiesIdBase}-move-${card.deckId}`;
                  const move = moveFace(card);
                  return (
                    <motion.div
                      key={card.deckId}
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -20 }}
                      className={`relative overflow-hidden rounded-xl ${WELL}`}
                    >
                      {/* The card's tier, as a sliver of its frame metal. */}
                      <span aria-hidden="true" data-rarity-metal={card.rarity} className="absolute inset-y-0 left-0 w-[3px]" style={{ background: RARITY_METAL[card.rarity] }} />
                      <div className="flex items-center gap-2.5 py-0.5 pl-3 pr-0.5 max-[359px]:gap-2 max-[359px]:pl-2.5">
                        {/* The brass coin a card's cost is struck on — TeddyCard's, at list size. */}
                        <BrassCoin size="sm">{card.cost}</BrassCoin>
                        <span
                          aria-hidden="true"
                          className={`relative grid h-9 w-7 shrink-0 place-items-center overflow-hidden rounded-[5px] bg-gradient-to-b ring-1 ring-white/10 ${RARITY[card.rarity].bg}`}
                        >
                          <ArtOrEmoji teddy={card} emojiClassName="text-sm" imgClassName="absolute inset-0 h-full w-full object-cover" />
                        </span>
                        {/* The Deck Builder has no card page, so a deck card's
                            name opens its move and its flavor line under it, as
                            the Collection and the pack reveal draw them. A
                            bear's move is named under its own name, in the room
                            the 44px left, and described in full to a screen
                            reader. 44px tall like the row's X, with the same
                            inset ring (the row clips); the chevron says it
                            opens. */}
                        <button
                          type="button"
                          onClick={() => toggleInspected(card.deckId)}
                          aria-expanded={open}
                          aria-controls={open ? flavorId : undefined}
                          aria-label={`${move ? 'Move and flavor line' : 'Flavor line'} for ${card.name}`}
                          aria-describedby={move ? moveId : undefined}
                          data-flavor-toggle=""
                          className="flex h-11 min-w-0 flex-1 items-center gap-1.5 rounded-lg text-left max-[359px]:gap-1 text-sm font-semibold text-plush-100 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brass-300"
                        >
                          <span className="min-w-0">
                            <span data-row-name="" className="block truncate leading-tight">{card.name}</span>
                            {move && (
                              <span data-row-move={move.kind} className="mt-px flex items-center gap-1 text-[0.6875rem] leading-tight text-brass-200">
                                <MoveIcon kind={move.kind} className="h-[1em] w-[1em] shrink-0" />
                                <span className="truncate">{move.name}</span>
                              </span>
                            )}
                          </span>
                          <ChevronDown
                            aria-hidden="true"
                            className={`h-5 w-5 shrink-0 text-plush-200 transition-transform motion-reduce:transition-none [[data-motion=off]_&]:transition-none ${open ? 'rotate-180' : ''}`}
                            strokeWidth={2.4}
                          />
                        </button>
                        {/* 44px, filling the row's height bar 2px each side, so
                            the row stays 48px. Its focus ring is inset: the row
                            clips (overflow-hidden), and a ring drawn outside the
                            button would be cut off. A plain button, so a ring. */}
                        <button
                          type="button"
                          onClick={(e) => removeFromDeck(card, e.currentTarget)}
                          onKeyDown={ignoreKeyRepeat}
                          data-take-out={card.deckId}
                          className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-plush-300 transition-colors hover:bg-red-500/15 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brass-300"
                          aria-label={waiting ? `Take ${card.name} out for ${waiting.name}` : `Remove ${card.name} from deck`}
                        >
                          {waiting
                            ? <ArrowLeftRight aria-hidden="true" className="h-4 w-4 text-brass-300" strokeWidth={2.4} />
                            : <X aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />}
                        </button>
                      </div>
                      {move && <span id={moveId} hidden>{describeMove(card)}</span>}
                      {open && (
                        <div id={flavorId} className="mb-2.5 ml-3.5 mr-3 mt-0.5 space-y-2">
                          <MoveNote card={card} className="text-sm" />
                          <div data-flavor-panel="" className="border-l-2 border-brass-400/60 py-0.5 pl-2.5">
                            <FlavorLine card={card} />
                          </div>
                        </div>
                      )}
                    </motion.div>
                  );
                })}
              </AnimatePresence>

              {deck.length === 0 && (
                <div className="rounded-xl border border-dashed border-white/10 py-6 text-center text-sm text-plush-300">Empty. Click cards to start stuffing.</div>
              )}
            </div>

            <div className="space-y-2">
              {primaryAction()}
              <div className="grid grid-cols-2 gap-2">
                {/* aria-disabled for the primary's reason: it fills the deck,
                    which is what turns it off. */}
                <button
                  type="button"
                  onClick={fillGaps}
                  onKeyDown={ignoreKeyRepeat}
                  aria-disabled={deckFull || undefined}
                  className={`${COMPACT_ACTION} btn-glass aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
                >
                  <Wand2 aria-hidden="true" className="h-4 w-4 max-[359px]:hidden" strokeWidth={2.2} />
                  {TOOL_LABELS.fill}
                </button>
                <button
                  type="button"
                  onClick={() => setShowSaveDialog(true)}
                  disabled={!deckFull}
                  className={`${COMPACT_ACTION} btn-glass disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  <Save aria-hidden="true" className="h-4 w-4 max-[359px]:hidden" strokeWidth={2.2} />
                  Save As...
                </button>
              </div>
            </div>

            {/* From lg this gives way too, once the card list is down to its
                floor, so a long shelf of saved decks scrolls in place. */}
            {savedDecks.length > 0 && (
              <div className="mt-5 border-t border-white/[0.06] pt-4 lg:flex lg:min-h-[6rem] lg:flex-col">
                <h3 className="label-caps mb-2 text-plush-300">Saved Decks</h3>
                <ul className="-mx-1 space-y-1.5 px-1 [scrollbar-color:rgba(255,255,255,0.18)_transparent] [scrollbar-width:thin] lg:min-h-0 lg:overflow-y-auto">

                  {savedDecks.map((savedDeck) => (
                    <li key={savedDeck.name} className={`flex items-center gap-1 rounded-xl px-1 ${WELL}`}>
                      <button
                        type="button"
                        onClick={() => loadSavedDeck(savedDeck)}
                        className={`flex h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 text-left text-sm font-semibold text-plush-100 transition-colors hover:bg-white/5 ${FOCUS_RING}`}
                      >
                        <FolderOpen aria-hidden="true" className="h-4 w-4 shrink-0 text-brass-300" strokeWidth={2.2} />
                        <span className="truncate">{savedDeck.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteDeck(savedDeck.name)}
                        aria-label={`Delete deck ${savedDeck.name}`}
                        className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg text-plush-300 transition-colors hover:bg-red-500/15 hover:text-red-300 ${FOCUS_RING}`}
                      >
                        <Trash2 aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      </div>

      <AnimatePresence>
        {showSaveDialog && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
            onClick={closeSaveDialog}
          >
            <SaveDeckDialog
              deckName={deckName}
              setDeckName={setDeckName}
              onSave={handleSaveDeck}
              onClose={closeSaveDialog}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {tool && (
          <motion.div
            key={tool}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
            onClick={() => setTool(null)}
          >
            {tool === 'deal' ? (
              <DealDialog deck={deck} pool={dealPool} onDeal={deal} onClose={() => setTool(null)} />
            ) : (
              <DeckCodeDialog deckIds={deckIds} ownedIds={ownedCards} catalog={ALL_CARDS} onLoad={loadCode} onClose={() => setTool(null)} />
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showDiscard && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
            onClick={() => setShowDiscard(false)}
          >
            <DiscardChangesDialog
              onKeepEditing={() => setShowDiscard(false)}
              onSet={deckFull ? () => {
                setShowDiscard(false);
                handleSaveDeck();
                onBackToMenu?.();
              } : null}
              onDiscard={() => {
                setShowDiscard(false);
                onBackToMenu?.();
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

export default DeckBuilder;
