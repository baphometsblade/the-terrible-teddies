import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronLeft, ChevronRight, Lock, Search, SearchX, Zap } from 'lucide-react';
import { Progress } from "@/components/ui/progress";
import { Medallion, DialogClose } from '@/components/ui/game-chrome';
import TeddyCard from './TeddyCard';
import FlavorLine from './FlavorLine';
import MoveNote from './MoveNote';
import { useGameStore, ALL_CARDS } from '../stores/gameStore';
import { pressable } from '@/lib/a11y';
import { FOCUS_OUTLINE, FOCUS_RING } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';
import { RARITY, RARITY_METAL, RARITY_ORDER as RARITY_ORDER_ASC } from '@/lib/rarity';
import { useDialog } from '@/hooks/useDialog';
import { buildVisibleOrder, staggerDelay } from '@/lib/collectionOrder';
import { CARD_ZOOM_QUERY, gridArtVariant } from '@/lib/cardZoom';
import { fullArtUrl, thumbUrl } from '@/lib/preloadArt';
import { abilityLabel, abilityRules } from '@/lib/abilities';
import { effectLabel, effectRules } from '@/lib/effects';
import { BUNDLED_SEASON_IDS } from '@/data/seasonsCatalog';
import { showInAlbum } from '@/lib/seasons';
import { useVisibleSeasons } from '@/hooks/useSeasonSnapshot';
import VaultMark from './VaultMark';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { CLEARANCE, isKeyboardFocus, revealBetween } from '@/lib/keepClear';
import CollectionBook from './CollectionBook';
import { pictureCaption } from '@/data/pictureCaptions';
import { cardMatchesQuery } from '@/lib/cardQuery';
import { moveFor } from '@/lib/moves';
import { moveFace } from '@/lib/moveWords';

// Collection sorts and lists rarest-first.
const RARITY_ORDER = [...RARITY_ORDER_ASC].reverse();

// Segmented filter controls (.seg-well / .seg-on / .seg-off): a recessed well
// with the selected segment raised out of it as a glass key with a lit brass
// lip. Each shrinks to its content: on a phone the groups share one row that
// scrolls sideways, and from sm up they wrap from the left. The raised key
// carries a material shadow, so its focus is an outline (a ring would replace
// the shadow); an unselected segment has none to lose and keeps the ring.
// 44px tall and at least 44px wide, the size every control is held to
// (they were 32px tall; the three-letter "All" keys were 43px wide).
const SEG =
  'inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold ' +
  'whitespace-nowrap transition-colors sm:px-2.5';
const seg = (on) => `${SEG} ${on ? `seg-on ${FOCUS_OUTLINE}` : `seg-off ${FOCUS_RING}`}`;

// A filter group: a small caption beside its keys, which also names the group
// for a screen reader. On a phone each group takes the strip's full width and
// its keys wrap, so nothing is cut off the right edge. From sm the groups
// share rows and a well too wide for the strip wraps inside it (the six
// rarity keys did, from 640 to 649px). From xl the captions go above, the
// only way the groups fit one line. `note` is said after the caption there.
const FilterGroup = ({ id, label, note, className = '', children }) => (
  <div className="flex shrink-0 items-center gap-2 sm:min-w-0 sm:max-w-full sm:shrink xl:shrink-0 xl:flex-col xl:items-start xl:gap-1.5">
    <span className="label-caps shrink-0 text-[10px] text-plush-300 xl:pl-1">
      <span id={id}>{label}</span>{note}
    </span>
    <div role="group" aria-labelledby={id} className={`seg-well flex gap-1 sm:min-w-0 sm:flex-wrap ${className}`}>
      {children}
    </div>
  </div>
);

// The metal dot that marks a rarity: the same gradient as that tier's card frame.
const RarityDot = ({ rarity, className = 'h-2 w-2' }) => (
  <span
    aria-hidden="true"
    data-rarity-metal={rarity}
    className={`shrink-0 rounded-full ring-1 ring-black/40 ${className}`}
    style={{ background: RARITY_METAL[rarity] }}
  />
);

// One fact about a card in the detail dialog: a caption over what it is, in a
// small recessed well.
const Fact = ({ label, children, className = '' }) => (
  <div className={`rounded-xl bg-night-950/50 px-3 py-2 ring-1 ring-inset ring-white/[0.06] ${className}`}>
    <dt className="label-caps text-[10px] text-plush-300">{label}</dt>
    <dd className="mt-0.5">{children}</dd>
  </div>
);

// A fact that is one value. `note` is a line of plain rules text under it (what
// an ability or an effect actually does).
const Stat = ({ label, children, note, className }) => (
  <Fact label={label} className={className}>
    <span className="flex items-center gap-1 font-display text-lg font-extrabold leading-tight">{children}</span>
    {note && <p className="mt-1 text-sm leading-snug text-plush-200">{note}</p>}
  </Fact>
);

// How much larger than hand size the detail view draws the card: 158x238,
// the size of the art frame it replaced.
const HERO_ZOOM = 1.65;

// Whether the full-size art for this card has arrived. The detail view opens
// on the thumbnail the grid behind it has already loaded, and switches to the
// 768px original only once that is downloaded and decoded, so the card is
// never an empty frame while it downloads; an <img> whose source changes keeps
// painting the old picture until the new one is ready, so the switch sharpens
// in place. A missing original leaves the thumbnail, which is a fine card.
const useFullArtReady = (id) => {
  const [readyId, setReadyId] = useState(null);
  useEffect(() => {
    const src = id && fullArtUrl(id);
    if (!src || typeof Image === 'undefined') return undefined;
    let live = true;
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
    const done = () => { if (live) setReadyId(id); };
    if (typeof img.decode === 'function') img.decode().then(done, () => {});
    else img.onload = done;
    return () => { live = false; };
  }, [id]);
  return readyId === id;
};

// Thumbnails for the cards either side, so paging lands on art rather than an
// empty face when the neighbour is further down the album than the grid has
// loaded. Held in a ref so the requests are not collected before they finish.
const usePreloadThumbs = (cards) => {
  const held = useRef([]);
  const key = cards.map((c) => c.id).join(',');
  useEffect(() => {
    if (typeof Image === 'undefined') return;
    held.current = key.split(',').filter((id) => thumbUrl(id)).map((id) => {
      const img = new Image();
      // The format the grid's <picture> chose, so this is the same request.
      img.src = thumbUrl(id);
      return img;
    });
  }, [key]);
};

const PAGE_BUTTON =
  `btn-glass inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold ${FOCUS_OUTLINE}`;

// The card-detail panel mounts conditionally, so it hosts its own useDialog
// (the hook must live in a component that mounts with the overlay). Gives the
// panel dialog semantics + focus containment + Escape, so keyboard users can't
// tab into the 40+ card tiles behind it. Mirrors GameBoard's GameOverDialog.
// The header's Close button is the first control, so it is what the hook
// focuses on open.
//
// `cards` is the album as it is showing (filters applied, in grid order) and
// `index` this card's place in it: Previous / Next, and the arrow keys, page
// through it without closing, wrapping at either end.
export const CardDetailDialog = ({ cards, index, onIndex, onClose }) => {
  const ref = useDialog(onClose);
  const card = cards[index];
  const count = cards.length;
  const rarity = RARITY[card.rarity];
  const fullArt = useFullArtReady(card.id);
  usePreloadThumbs(count > 1 ? [cards[(index + 1) % count], cards[(index - 1 + count) % count]] : []);
  // Said once a page turns, not on open: the dialog's own name covers that.
  const [announcement, setAnnouncement] = useState('');

  const page = (step) => {
    if (count < 2) return;
    const next = (index + step + count) % count;
    onIndex(next);
    setAnnouncement(`${cards[next].name}, ${next + 1} of ${count}`);
  };
  const onKeyDown = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); page(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); page(-1); }
  };

  const ability = card.ability && card.ability !== 'none' ? card.ability : null;
  const effect = effectLabel(card);
  const move = moveFor(card);
  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={`${card.name} details`}
      initial={{ scale: 0.92, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.95, opacity: 0 }}
      // Focusable by script and click only (never a tab stop), so a click on
      // the description or the stats keeps the focus in the panel, where the
      // arrow keys are heard; it used to fall to <body>, and paging stopped.
      tabIndex={-1}
      className="dialog-panel relative my-auto w-full max-w-lg overflow-hidden rounded-2xl outline-none"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {/* The tier's light, pooling from the top of the panel behind the card. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-64"
        style={{ background: `radial-gradient(ellipse 70% 80% at 25% 0%, ${rarity.borderHex}38, transparent 70%)` }}
      />
      <p className="sr-only" aria-live="polite">{announcement}</p>

      <div className="relative flex items-start justify-between gap-3 px-5 pt-5 sm:px-6 sm:pt-6">
        <div className="min-w-0">
          <div className={`label-caps flex items-center gap-1.5 ${rarity.text}`}>
            <RarityDot rarity={card.rarity} />
            {card.rarity}
          </div>
          <h2 className="mt-1 font-display text-2xl font-extrabold leading-tight text-white sm:text-[1.75rem]">{card.name}</h2>
        </div>
        <DialogClose label="Close" onClick={onClose} />
      </div>

      {/* Keyed by card, so a page turn starts the new card from its own art
          (an <img> handed a new source keeps painting the old picture until
          the new one loads, which put the last card's art under this one's
          name) and fades the page in. */}
      <motion.div
        key={card.id}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.15 }}
        className="relative flex flex-col items-center gap-5 px-5 pb-6 pt-4 sm:flex-row sm:items-start sm:px-6"
      >
        {/* The card itself at gallery size: the frame, foil, cost coin, stats
            and rules line the player will see in a hand, not just its art.
            Missing cards are drawn as in the album, art drained under a lock.
            Decorative here (the list beside it says all of it), and not a
            control, so no hover lift and no pointer. No drop-shadow filter:
            the foil sweeps under it, and a filter over moving content is
            redrawn every frame; the card's own shadow seats it. */}
        <figure className="flex w-full shrink-0 flex-col items-center sm:w-auto">
          <div
            aria-hidden="true"
            data-card-hero=""
            className="pointer-events-none relative shrink-0"
            style={{ zoom: HERO_ZOOM }}
          >
            <TeddyCard
              teddy={card}
              dimmed={!card.owned}
              lift={false}
              artVariant={fullArt ? 'full' : 'thumb'}
              artLoading="eager"
              move={moveFace(card)}
            />
            {!card.owned && (
              <div className="absolute inset-0 grid place-items-center">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-night-950/85 ring-1 ring-white/15 shadow-[0_6px_14px_-4px_rgba(0,0,0,0.8)]">
                  <Lock className="h-4 w-4 text-plush-200" strokeWidth={2.4} />
                </span>
              </div>
            )}
          </div>
          {/* The gallery label: a joke about the picture, where the line beside
              it is about the bear. Real text, so a screen reader gets it too.
              Beside the stats (sm up) it is zero wide and stretched to the
              card, so a long one wraps under the picture rather than widening
              the column. */}
          <figcaption
            data-picture-caption=""
            className="mt-3 max-w-[18rem] text-balance text-center sm:w-0 sm:min-w-full sm:max-w-none text-[13px] italic leading-snug text-plush-300"
          >
            {pictureCaption(card)}
          </figcaption>
        </figure>

        {/* What the card does first, and the joke about the bear after it. */}
        <div className="w-full min-w-0 flex-1">
          <dl className="grid grid-cols-2 gap-2">
            <Stat label="Type"><span className="capitalize text-white">{card.type}</span></Stat>
            <Stat label="Cost">
              <Zap aria-hidden="true" className="h-4 w-4 text-brass-300" fill="currentColor" strokeWidth={1.5} />
              <span className="tabular-nums text-brass-300">{card.cost}</span>
            </Stat>
            {card.type === 'action' && (
              <>
                <Stat label="Attack"><span className="tabular-nums text-red-300">{card.attack}</span></Stat>
                {/* HP, as the card's own badge, the tutorial and the battle
                    log call it. (`defense` is only the data field's name.) */}
                <Stat label="HP"><span className="tabular-nums text-sky-300">{card.defense}</span></Stat>
              </>
            )}
            {ability && (
              <Stat label="Ability" className="col-span-2" note={abilityRules(ability)}>
                <span className="text-purple-300">{abilityLabel(ability)}</span>
              </Stat>
            )}
            {effect && (
              <Stat label="Effect" className="col-span-2" note={effectRules(card)}>
                <span className="text-cyan-300">{effect}</span>
              </Stat>
            )}
            {/* The bear's own move, its name a step up from the rules under it,
                as the ability's is. */}
            {move && (
              <Fact label="Move" className="col-span-2">
                <MoveNote card={card} move={move} joke className="text-sm [&>p:first-child]:text-[1rem]" />
              </Fact>
            )}
          </dl>

          <FlavorLine card={card} className="mt-4" />
          <div className="mt-2"><VaultMark cardId={card.id} seasons={card.seasons} /></div>

          {!card.owned && (
            <div className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-night-950/50 px-3 py-2.5 text-sm font-semibold text-plush-200 ring-1 ring-inset ring-white/10">
              <Lock aria-hidden="true" className="h-4 w-4 text-plush-300" strokeWidth={2.4} />
              <span className="text-balance">Not yet collected. Last seen leaving.</span>
            </div>
          )}
        </div>
      </motion.div>

      {/* Paging through the album as it is filtered. Wraps at either end, so
          neither button is ever disabled under the focus. */}
      {count > 1 && (
        <div className="relative flex items-center justify-between gap-3 border-t border-white/[0.06] px-5 py-3 sm:px-6">
          <button type="button" onClick={() => page(-1)} className={PAGE_BUTTON}>
            <ChevronLeft aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
            Previous<span className="sr-only"> card</span>
          </button>
          <span aria-hidden="true" data-card-position="" className="font-display text-sm font-bold tabular-nums text-plush-300">
            {index + 1} <span className="text-plush-400">/</span> {count}
          </span>
          <button type="button" onClick={() => page(1)} className={PAGE_BUTTON}>
            Next<span className="sr-only"> card</span>
            <ChevronRight aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
          </button>
        </div>
      )}
    </motion.div>
  );
};

// `openBook` opens it at the sets, for a visit that is about one (the menu's
// Tonight strip).
const TeddyCollection = ({ openBook = false }) => {
  const { ownedCards } = useGameStore();
  // The tiles' entrance is CSS (.collection-tile in index.css), not one
  // Framer Motion component per tile: opening the album mounted ~140 of
  // them on top of the ~140 inside the cards. Measured at 4x CPU throttle,
  // that halved the long tasks of the open (8 to 4) and cut its blocking time
  // by about a third. The stagger plays once: when it has finished the grid
  // is marked, which drops the animation, so a filter that un-hides a tile
  // (display:none restarts a CSS animation) shows it at rest, as before.
  // Marked on the element, not in state, so it costs no re-render.
  const gridRef = useRef(null);
  useEffect(() => {
    const t = setTimeout(() => {
      if (gridRef.current) gridRef.current.dataset.intro = 'done';
    }, 1000);
    return () => clearTimeout(t);
  }, []);
  // The id of the card open in the detail view. An id, not the card object,
  // so the view pages through the live album and reads current ownership.
  const [selectedId, setSelectedId] = useState(null);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [rarityFilter, setRarityFilter] = useState('all');
  const [showOwned, setShowOwned] = useState(true);
  const [party, setParty] = useState('all');
  const [bookOpen, setBookOpen] = useState(openBook);
  const artVariant = gridArtVariant(useMediaQuery(CARD_ZOOM_QUERY));

  // The filter strip sticks over the top of the page, so a card the keyboard
  // focuses must come to rest below it, not under it (shift-tabbing up the
  // grid put the focused card behind the strip). See src/lib/keepClear.js for
  // why this is a focus handler rather than scroll-padding on the page.
  const filtersRef = useRef(null);
  const filterRowRef = useRef(null);
  const [filterOverflow, setFilterOverflow] = useState(false);
  const scrollFilters = () => {
    const el = filterRowRef.current;
    if (!el) return;
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 8;
    el.scrollTo({ left: atEnd ? 0 : el.scrollLeft + Math.max(120, el.clientWidth * 0.75), behavior: 'smooth' });
  };
  const keepCardClear = (e) => {
    const strip = filtersRef.current;
    if (!strip || !isKeyboardFocus(e.target)) return;
    revealBetween(e.target.getBoundingClientRect(), strip.getBoundingClientRect().bottom + CLEARANCE, window.innerHeight);
  };

  // A key the keyboard reaches in the phone's sideways-scrolling filter row
  // is scrolled fully into the row, clear of its right-hand fade (the row's
  // scroll-px-6). Keyboard focus only (:focus-visible): a tap on a half-shown
  // key that scrolled the row between press and release would land on its
  // neighbour, or on nothing.
  const revealFilterKey = (e) => {
    if (!isKeyboardFocus(e.target)) return;
    const row = e.target.closest('[data-filter-row]');
    if (!row) return;
    const rowBox = row.getBoundingClientRect();
    const box = e.target.getBoundingClientRect();
    if (box.left < rowBox.left + 1) row.scrollLeft -= rowBox.left - box.left + 8;
    else if (box.right > rowBox.right - 1) row.scrollLeft += box.right - rowBox.right + 8;
  };

  const seasons = useVisibleSeasons();
  const allCardsWithOwnership = ALL_CARDS.map(card => ({
    ...card,
    owned: ownedCards.includes(card.id),
    seasons,
  }));

  // The full catalog, sorted once. Filtering hides tiles rather than removing
  // them — see the grid below for why.
  const sortedCards = [...allCardsWithOwnership].sort((a, b) => {
    return RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity);
  });

  // Seasonal cards the album is allowed to show. The filter exists only then,
  // so a night with no party does not add a key the strip was not measured for.
  const partyIds = new Set(
    allCardsWithOwnership
      .filter((card) => BUNDLED_SEASON_IDS.has(card.id) && showInAlbum(card.id, card.owned, seasons, BUNDLED_SEASON_IDS))
      .map((card) => card.id),
  );
  const partyOn = partyIds.size > 0;
  useEffect(() => {
    const el = filterRowRef.current;
    if (!el) return undefined;
    const measure = () => setFilterOverflow(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [partyOn, showOwned]);

  const matchesFilters = (card) => {
    if (!showInAlbum(card.id, card.owned, seasons, BUNDLED_SEASON_IDS)) return false;
    if (showOwned && !card.owned) return false;
    if (!showOwned && card.owned) return false;
    if (filter !== 'all' && card.type !== filter) return false;
    if (rarityFilter !== 'all' && card.rarity !== rarityFilter) return false;
    if (partyOn && party === 'list' && !partyIds.has(card.id)) return false;
    if (!cardMatchesQuery(card, query)) return false;
    return true;
  };

  // Ordinal among the tiles that are actually SHOWING, not position in the
  // catalog — the grid hides non-matching tiles rather than unmounting them, so
  // the two differ under every filter but "all". `size` is the visible count.
  const visibleOrder = buildVisibleOrder(sortedCards, matchesFilters);
  const visibleCount = visibleOrder.size;
  // The album as it is showing, in grid order: what the detail view pages
  // through. -1 when nothing is open.
  const visibleCards = sortedCards.filter((c) => visibleOrder.has(c.id));
  const selectedIndex = visibleCards.findIndex((c) => c.id === selectedId);

  const album = allCardsWithOwnership.filter((card) => showInAlbum(card.id, card.owned, seasons, BUNDLED_SEASON_IDS));
  const totalOwned = album.filter((card) => card.owned).length;
  const totalCards = album.length;
  const completion = (totalOwned / totalCards) * 100;
  const completionPercent = completion.toFixed(1);

  const rarityStats = RARITY_ORDER.map(rarity => {
    const inTier = album.filter(c => c.rarity === rarity);
    const total = inTier.length;
    const owned = inTier.filter(c => c.owned).length;
    return { rarity, total, owned };
  });

  return (
    <div className="max-w-7xl mx-auto">
      <div className="mb-4 text-center sm:mb-6 [@media(max-height:700px)]:mb-2">
        <h1 className="font-display text-4xl font-extrabold leading-none tracking-tight text-brass-gradient md:text-5xl [@media(max-height:700px)]:text-3xl">Card Collection</h1>
        <p className="label-caps mt-3 text-plush-300 collection-kicker">Regulars and one-night stands</p>
      </div>

      {/* The album's cover sheet: how far along the set is, and by tier. On a
          phone it used to hold the filters too, three rows of them under a
          row of medallions, and at 320x640 it ran to the bottom of the screen
          so the collection opened on no card at all. Below sm the tiers are
          one line of dots, and the filters wrap under them (below). */}
      <div className="panel-glass mb-3 rounded-2xl p-4 sm:mb-4 sm:p-5 [@media(max-height:700px)]:mb-1 [@media(max-height:700px)]:p-3">
        {/* From md the tally and the medallions share a row. Between md and
            lg the tally is narrower and the gaps tighter, or the medallion
            strip got 52px columns at 768: narrower than the 56px medallions,
            with UNCOMMON's caption running into COMMON's. */}
        <div className="flex flex-col gap-2 sm:gap-5 md:flex-row md:items-center md:gap-6 lg:gap-8">
          <div className="md:w-56 md:shrink-0 lg:w-72">
            <div className="flex items-end justify-between gap-4">
              <div>
                <div className="label-caps text-plush-300">Collected</div>
                <div className="mt-1 font-display text-3xl font-extrabold leading-none text-white tabular-nums">
                  {totalOwned}<span className="text-xl font-bold text-plush-300"> / {totalCards}</span>
                </div>
              </div>
              <div className="text-right">
                <div className="label-caps text-plush-300">Complete</div>
                <div className="mt-1 font-display text-3xl font-extrabold leading-none text-brass-gradient tabular-nums">{completionPercent}%</div>
              </div>
            </div>
            <Progress
              value={completion}
              aria-label={`Collection progress: ${totalOwned} of ${totalCards} cards`}
              className="mt-3 h-2 bg-night-950/70 ring-1 ring-inset ring-white/[0.06] [&>div]:bg-gradient-to-r [&>div]:from-brass-200 [&>div]:to-brass-500"
            />
            <button
              type="button"
              aria-pressed={bookOpen}
              onClick={() => { setSelectedId(null); setBookOpen((open) => !open); }}
              className={`btn-glass mt-3 h-11 w-full rounded-xl font-display text-sm font-bold [@media(max-height:700px)]:mt-2 ${FOCUS_OUTLINE}`}
            >
              {bookOpen ? 'Back to the cards' : 'The notches'}
            </button>
          </div>

          <div aria-hidden="true" className="hidden w-px self-stretch bg-white/[0.06] md:block" />

          {/* Phones: each tier as its metal dot and a count, on one line. The
              dot is the same one the rarity filter keys carry just below,
              where each is named; the name is here for a screen reader. */}
          <ul data-tier-tally="" className="flex items-center justify-between gap-1 sm:hidden">
            {rarityStats.map(({ rarity, total, owned }) => (
              <li key={rarity} className="flex items-center gap-1">
                <RarityDot rarity={rarity} className="h-2.5 w-2.5" />
                <span aria-hidden="true" className="font-display text-[13px] font-extrabold leading-none text-white tabular-nums">
                  {owned}<span className="text-plush-300">/{total}</span>
                </span>
                <span className="sr-only">{rarity}: {owned} of {total}</span>
              </li>
            ))}
          </ul>

          {/* From sm: one medallion per tier, rimmed in that tier's card
              metal. The medallion is decorative (aria-hidden), so the count
              is restated for a screen reader beside the caption. The captions
              are in the display face, as on the card itself: it is bundled,
              so the width is the same everywhere, and in the system sans
              UNCOMMON ran into COMMON at 320. */}
          <ul className="hidden flex-1 grid-cols-5 gap-2 sm:grid sm:gap-3">
            {rarityStats.map(({ rarity, total, owned }) => (
              <li key={rarity} className="flex min-w-0 flex-col items-center gap-1.5">
                <Medallion
                  metal={RARITY_METAL[rarity]}
                  className="shadow-[0_6px_14px_-6px_rgba(0,0,0,0.8)] sm:h-14 sm:w-14"
                  discClassName="shadow-[inset_0_2px_6px_rgba(0,0,0,0.6)]"
                >
                  <span className="font-display text-[13px] font-extrabold leading-none text-white tabular-nums sm:text-[15px]">
                    {owned}<span className="text-plush-300">/{total}</span>
                  </span>
                </Medallion>
                <span className="sr-only">{owned} of {total}</span>
                <div data-rarity-ink={rarity} className={`label-caps font-display text-[9px] tracking-[0.04em] sm:text-[10px] sm:tracking-[0.12em] ${RARITY[rarity].text}`}>{rarity}</div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {bookOpen && <CollectionBook />}

      {!bookOpen && <>
      {/* The filters, on a strip that sticks to the top of the screen, so
          they are in reach from anywhere in a 64-card album instead of only
          from its top. Opaque (dialog-panel), because cards scroll under it
          and there is no blur to separate them (see .dialog-scrim). On a
          phone the search has a line to itself over the groups, which are one
          row that scrolls, with a More control when a chip would otherwise be
          cut off the edge. From sm the box and the groups wrap together from
          the left (their two wrappers are display: contents), the box taking
          up what its line has left; from xl they are one line. What sticks
          comes off every screenful of cards, so the strip is held under 110px
          there (e2e/collection-deck.spec.js). */}
      <div
        ref={filtersRef}
        data-collection-filters=""
        className="dialog-panel sticky top-[env(safe-area-inset-top)] z-20 mb-4 rounded-2xl px-2 py-1.5 sm:mb-6 sm:px-4 sm:py-3"
      >
        <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-2 xl:flex-nowrap xl:items-end">
        <label data-search="" className="seg-well flex items-center gap-2 p-0 pl-3 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brass-300 sm:min-w-36 sm:flex-1 sm:p-1 sm:pl-3">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-plush-300" strokeWidth={2.2} />
          {/* 16px on a phone: iOS zooms the page in on anything smaller. */}
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            aria-label="Search cards"
            className="h-11 w-full min-w-0 bg-transparent text-base text-white placeholder:text-plush-300 focus:outline-none sm:text-sm"
          />
        </label>
        <div className="flex min-w-0 items-center gap-1 sm:contents">
        <div
          ref={filterRowRef}
          data-filter-row=""
          onFocus={revealFilterKey}
          className={`flex min-w-0 flex-1 scroll-px-6 gap-4 overflow-x-auto [scrollbar-color:rgba(251,191,36,0.9)_transparent] [scrollbar-width:thin] sm:contents${filterOverflow ? ' max-sm:[mask-image:linear-gradient(90deg,#000_calc(100%-36px),transparent_calc(100%-8px))]' : ''}`}
        >
          <FilterGroup id="collection-filter-show" label="Show">
            <button
              type="button"
              onClick={() => setShowOwned(true)}
              aria-pressed={showOwned}
              className={seg(showOwned)}
            >
              Owned <span className={`tabular-nums ${showOwned ? 'text-brass-200' : 'text-plush-300'}`}>({totalOwned})</span>
            </button>
            <button
              type="button"
              onClick={() => setShowOwned(false)}
              aria-pressed={!showOwned}
              className={seg(!showOwned)}
            >
              Missing <span className={`tabular-nums ${!showOwned ? 'text-brass-200' : 'text-plush-300'}`}>({totalCards - totalOwned})</span>
            </button>
          </FilterGroup>

          <FilterGroup id="collection-filter-type" label="Type">
            {['all', 'action', 'trap', 'special'].map(type => (
              <button
                type="button"
                key={type}
                onClick={() => setFilter(type)}
                aria-pressed={filter === type}
                className={seg(filter === type)}
              >
                {type === 'all' ? 'All' : type.charAt(0).toUpperCase() + type.slice(1)}
              </button>
            ))}
          </FilterGroup>

          {/* Six segments never fit one phone line, and a row that does not
              fit once pushed the whole document 52px sideways at 390px. Here
              it scrolls inside its strip on a phone, and from sm the well
              wraps when the strip is narrower than it (see FilterGroup). */}
          {partyOn && (
            <FilterGroup id="collection-filter-party" label="Party">
              <button
                type="button"
                onClick={() => setParty('all')}
                aria-pressed={party !== 'list'}
                className={seg(party !== 'list')}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setParty('list')}
                aria-pressed={party === 'list'}
                className={seg(party === 'list')}
              >
                The List
              </button>
            </FilterGroup>
          )}

          {/* From xl a tier is its metal alone, the rim it has on the tally
              above and on the card: with the names written out the row broke
              in two. The name is still the key's, and its tooltip, and the
              one that is on is written beside the caption. */}
          <FilterGroup
            id="collection-filter-rarity"
            label="Rarity"
            note={rarityFilter !== 'all' && (
              <span data-rarity-on="" aria-hidden="true" data-rarity-ink={rarityFilter} className={`ml-1.5 hidden xl:inline ${RARITY[rarityFilter].text}`}>{rarityFilter}</span>
            )}
          >
            {['all', ...RARITY_ORDER].map(rarity => (
              <button
                type="button"
                key={rarity}
                onClick={() => setRarityFilter(rarity)}
                aria-pressed={rarityFilter === rarity}
                title={rarity === 'all' ? undefined : rarity}
                className={`${seg(rarityFilter === rarity)} capitalize`}
              >
                {rarity !== 'all' && <RarityDot rarity={rarity} className="h-2 w-2 xl:h-4 xl:w-4" />}
                <span className={rarity === 'all' ? undefined : 'xl:sr-only'}>{rarity}</span>
              </button>
            ))}
          </FilterGroup>
        </div>
        {filterOverflow && (
          <button
            type="button"
            aria-label="More filters"
            onClick={scrollFilters}
            className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl text-brass-200 sm:hidden ${FOCUS_RING}`}
          >
            <ChevronRight className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
        </div>
        </div>
      </div>

      {/* Fixed 6rem tracks — the card's own width — so the cards read as one
          collection rather than a few cards adrift in wide columns. On a
          phone the three tracks sit centred at a tight gap; from sm up the
          tracks spread to the panel's edges, so the first and last columns
          line up with it and the gap only grows by a fraction of a card.
          From md up .card-zoom draws the whole grid larger, tracks and all. */}
      <div ref={gridRef} onFocus={keepCardClear} className={`game-surface card-zoom grid grid-cols-[repeat(auto-fill,6rem)] justify-center gap-x-3 gap-y-4 sm:justify-between sm:gap-x-4 sm:gap-y-5 ${visibleCount > 0 ? 'mb-8' : ''}`}>
        {/* Every tile stays mounted; a filter change toggles `hidden` on the
            ones that don't match.

            It used to be an AnimatePresence over the FILTERED list, so each
            filter tap unmounted and remounted up to 64 tiles — 128 Framer
            Motion components (each tile wraps a TeddyCard that is itself a
            motion.div) torn down and rebuilt with staggered enter and exit
            animations. Measured at 6x CPU throttle with card images blocked, so
            this was pure JS and not image decode: 1372ms of blocked main thread
            per filter tap, 98% saturated across ten taps. Hiding instead of
            unmounting makes it an ordinary re-render, and the entrance stagger
            now plays once on mount instead of on every tap.

            `hidden` is display:none, so hidden tiles also leave the
            accessibility tree and the tab order — which is what we want. */}
        {sortedCards.map((card) => (
          <div
            key={card.id}
            style={{ animationDelay: `${staggerDelay(visibleOrder.get(card.id))}s` }}
            {...pressable(() => setSelectedId(card.id), `View ${card.name}`)}
            className={`collection-tile relative cursor-pointer rounded-[10px] ${FOCUS_RING} ${visibleOrder.has(card.id) ? '' : 'hidden'}`}
          >
            {/* Missing cards: the art drained of most colour and light, under
                a lock — still recognisably the card you are hunting for. Only
                the art: filtering the whole card took its name, cost, stats
                and rules line below AA, on a tile that is still a control. */}
            <TeddyCard teddy={card} dimmed={!card.owned} artVariant={artVariant} move={moveFace(card)} />
            {!card.owned && (
              <div className="pointer-events-none absolute inset-0 grid place-items-center">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-night-950/85 ring-1 ring-white/15 shadow-[0_6px_14px_-4px_rgba(0,0,0,0.8)]">
                  <Lock aria-hidden="true" className="h-4 w-4 text-plush-200" strokeWidth={2.4} />
                </span>
              </div>
            )}
          </div>
        ))}
      </div>

      {visibleCount === 0 && (
        <div className="panel-glass mx-auto mb-8 flex max-w-sm flex-col items-center gap-3 rounded-2xl px-6 py-10 text-center">
          <span aria-hidden="true" className="grid h-12 w-12 place-items-center rounded-full bg-white/5 ring-1 ring-white/10">
            <SearchX className="h-6 w-6 text-plush-300" strokeWidth={2} />
          </span>
          <p className="text-balance text-plush-200">
            {/* Everything owned with the Missing view open: the empty table
                is the completionist's, not a filter that found nothing. */}
            {filter === 'all' && rarityFilter === 'all' && !showOwned && totalOwned === totalCards
              ? 'Nothing missing. Impressive. Concerning.'
              : 'No cards match your filters. Even this shithole has lower standards.'}
          </p>
        </div>
      )}
      </>}

      <AnimatePresence>
        {selectedIndex >= 0 && (
          // Scrolls, with the panel centred by my-auto rather than
          // items-center: a centred flex item taller than its box overflows
          // at both ends, which on a short phone cut off the panel's top.
          <motion.div
            key="card-detail"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
            onClick={() => setSelectedId(null)}
          >
            <CardDetailDialog
              cards={visibleCards}
              index={selectedIndex}
              onIndex={(i) => setSelectedId(visibleCards[i].id)}
              onClose={() => setSelectedId(null)}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default TeddyCollection;
