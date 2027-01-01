import { useState, useRef, useEffect, useLayoutEffect, useId } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Package, PackageOpen, Crown, Coins, Gem, Sparkles, PartyPopper, Trophy, CalendarDays, Moon } from 'lucide-react';
import TeddyCard, { CardBack } from './TeddyCard';
import FlavorLine from './FlavorLine';
import { useGameStore } from '../stores/gameStore';
import { useDialog } from '@/hooks/useDialog';
import { celebrate } from '@/lib/celebrate';
import { playSound } from '@/utils/sounds';
import { raritySound } from '@/lib/audioCatalog';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { SCRIM_PAD, SCRIM_PAD_NARROW } from '@/lib/safeArea';
import { Medallion, SectionHeading, WalletChips, BrassCoin, DialogClose } from '@/components/ui/game-chrome';
import { Progress } from '@/components/ui/progress';
import { PACK_LOOK, HeroPack, packPrint } from './PackArt';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { thumbUrl } from '@/lib/preloadArt';
import { StoreTile, storeItems, bestValuePackId, useStoreBuy } from './StoreTile';
import { PackOddsGuide } from './PackOdds';
import {
  pickRevealLines, freshLine, dupesLine, bonusLine, streakLine,
  OPENS_CAP_TITLE, opensCapRule, opensCapBack, opensCapSkip, opensCapAfter, opensPaceLine, nightlySource, DAILY_COMEBACK_LINE,
} from '@/lib/packLines';
import { packCeremonyLine } from '@/lib/packCeremony';
import PullShare from './PullShare';
import { RARITY, RARITY_ORDER } from '@/lib/rarity';
import { describeMove, moveFace } from '@/lib/moveWords';
import { revealOrder, waveRanges, tableLayout } from '@/lib/packReveal';
import { nextCoinPack, nextGemPack, nextPassPack, nextDailyPack, nextNightlyPack } from '@/lib/packSources';
import { openAllowed } from '@/lib/packEconomy';
import { INSTANT_OPEN_GEMS } from '@/lib/convenience';
import { getTimeUntilReset } from '@/lib/resetTimer';
import { localDateKey } from '@/lib/dailyFight';
import { BATTLE_PASS_REWARDS } from '@/lib/battlePass';

// Plain <button>s rather than the shadcn Button: its bg-primary is a utility
// and would beat the component-layer btn-brass / btn-glass materials.
const ACTION = `inline-flex items-center justify-center gap-2 h-11 rounded-xl font-display font-bold whitespace-nowrap ${FOCUS_OUTLINE}`;

// The reveal's pacing. The player turns the cards (each face-down card is a
// button); the timers are only the fallback for a player who just watches.
const TEAR_MS = 1200;      // the pack straining and tearing open
const DEAL_MS = 450;       // the deal, before a wave can be turned
const ART_HOLD_MS = 700;   // the most the first turn waits for its art to decode
const IDLE_MS = 900;       // untouched, the next card turns itself after this
const BEAT_MS = 800;       // the held beat before an epic or legendary turns
const WAVE_IDLE_MS = 1800; // untouched, the next wave is dealt after this
const END_MS = 500;        // the last card settling before the summary

const RARE = RARITY_ORDER.indexOf('rare');
const EPIC = RARITY_ORDER.indexOf('epic');
const rankOf = (card) => RARITY_ORDER.indexOf(card.rarity);
// The stage light a rarity earns: the pack tier that wears its metal.
const LOOK_RANK = { regular: 0, premium: 1, legendary: 2 };
const lookFor = (rarity) => (rarity === 'legendary' ? 'legendary' : rarity === 'epic' ? 'premium' : 'regular');

/**
 * The open button's words: the tier of the pack it opens and how many of that
 * tier are held. "Open Legendary Pack" over one legendary, "Open Pack (3)" over
 * three standard. It used to count every tier, so a player holding two
 * standard, a Premium and a Legendary read "Open Legendary Pack (4)", four
 * legendaries; the wallet chip beside it carries the all-tier total.
 */
export const openPackLabel = (tier, count) => {
  const name = { legendary: 'Legendary ', premium: 'Premium ' }[tier] ?? '';
  return `Open ${name}Pack${count > 1 ? ` (${count.toLocaleString()})` : ''}`;
};

// The quick shop under the table sells what the Shop sells, from the same table.
const QUICK_SHOP = storeItems(['pack', 'premium', 'legendary', 'coins']);
const BEST_VALUE = bestValuePackId();

const reducedMotion = () => !useGameStore.getState().animationsEnabled
  || (typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

// What one or more opened packs paid, by reason. Only a card sold back is a
// duplicate's coin; the sixth pack's bonus and the day's first open say so for
// themselves.
const NO_COINS = { dupes: 0, bonus: 0, streak: 0 };
const coinsOf = (packs) => packs.reduce((sum, pack) => ({
  dupes: sum.dupes + (pack.dupeCoins || 0),
  bonus: sum.bonus + (pack.bonusCoins || 0),
  streak: sum.streak + (pack.streakCoins || 0),
}), NO_COINS);

// onGetGems / onBattlePass / onDailyRewards / onNightly (from App) are the
// empty table's routes to where packs come from; each closes this dialog and
// opens that one.
const CardPackOpening = ({ onClose, onGetGems, onBattlePass, onDailyRewards, onNightly }) => {
  const {
    cardPacks, premiumPacks, legendaryPacks, openCardPackFromServer, openAllPacks, coins, gems, gemDebt, getNextPackType, instantOpen,
    earnedOpensToday, earnedOpensDay,
  } = useGameStore();
  // A gem-priced buy waits for its confirm (confirmNode, rendered last).
  const { requestBuy, confirmNode } = useStoreBuy();
  const [isOpening, setIsOpening] = useState(false);
  const [ceremony, setCeremony] = useState('');
  // The pull in display order (revealOrder: the best card last). The store's
  // own order is untouched; this is only the order the cards are shown in.
  const [pulledCards, setPulledCards] = useState(null);
  // Open all shows ten cards and shares every card those packs held.
  const [shareCards, setShareCards] = useState(null);
  // The pull's coins by what they were for: see coinsOf.
  const [paid, setPaid] = useState(NO_COINS);
  const [revealed, setRevealed] = useState([]);
  // Cards in the held beat before an epic or legendary turns.
  const [charging, setCharging] = useState([]);
  // Which wave of (at most five) cards is on the table, whether it has been
  // dealt and can be turned, and whether it is all face up with more to come.
  const [wave, setWave] = useState(0);
  // The card whose flavor line is under the table: the one turned last, or the
  // last of the pull (a best card) once everything turns at once or the pack
  // opens face up; the best of the wave put back on the table after. An index
  // into pulledCards.
  const [spotlight, setSpotlight] = useState(null);
  const [ready, setReady] = useState(false);
  const [waveDone, setWaveDone] = useState(false);
  const [pullId, setPullId] = useState(0);
  const [showPack, setShowPack] = useState(true);
  const [packAnimation, setPackAnimation] = useState(false);
  // The tier being opened. The store consumes the pack 1.2s in, after which
  // getNextPackType() already names the NEXT pack, so the stage light used to
  // switch tiers for the whole reveal of the last premium or legendary pack.
  const [openedType, setOpenedType] = useState(null);
  // What a screen reader hears: the tear, each card as it turns, the summary.
  // Always mounted, so a change to its text is announced.
  const [announcement, setAnnouncement] = useState('');
  // The day's free opens are counted per local day (packEconomy's
  // openAllowed), so the table keeps a clock of its own: a 30 s tick, paused
  // mid-reveal and refreshed as one ends, moves the limit panel's countdown
  // and brings the Open button back at midnight without a reopen.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (isOpening) return undefined;
    setNow(new Date());
    const tick = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(tick);
  }, [isOpening]);
  const capRef = useRef(null);
  const capTitleId = useId();

  const totalPacks = cardPacks + premiumPacks + legendaryPacks;
  const nextPackType = getNextPackType();

  // Track the reveal-animation timers so closing the dialog mid-open cancels
  // them. Otherwise the pending 1.2s timer still fires openCardPack() after
  // unmount — silently consuming a pack with no reveal — and the reveal timers
  // burst confetti over whatever screen the player navigated to. Every reveal
  // step also carries the generation it was scheduled in, so one left over
  // from an earlier pack (or a decode that settles after close) does nothing.
  const timeoutsRef = useRef([]);
  const genRef = useRef(0);
  const track = (id) => { timeoutsRef.current.push(id); return id; };
  const later = (fn, ms) => {
    const gen = genRef.current;
    return track(setTimeout(() => { if (genRef.current === gen) fn(); }, ms));
  };
  useEffect(() => {
    const timeouts = timeoutsRef.current;
    const gen = genRef;
    return () => { gen.current += 1; timeouts.forEach(clearTimeout); };
  }, []);

  // The reveal runs on timers and taps, so its live state is mirrored in refs
  // the callbacks read (state in a timer's closure is a stale snapshot).
  const pullRef = useRef(null);
  // Which summary lines this reveal wears (packLines.js): picked with the
  // pull, never on render, and remembered so the next reveal differs.
  const linesRef = useRef({ fresh: 0, dupes: 0 });
  const revealedRef = useRef([]);
  const chargingRef = useRef(new Set());
  const waveRef = useRef(0);
  const idleRef = useRef(null);
  const announcedRef = useRef(new Set());
  // The pull's art, fetched off-DOM the moment the pull is known: Image
  // objects never enter the document, so nothing about a card is on the page
  // before it turns, and holding them keeps the files in the image cache.
  const preloadRef = useRef(new Map());
  const cardEls = useRef({});
  const pendingFocusRef = useRef(false);

  const stageRef = useRef(null);
  const closeRef = useRef(null);
  const openRef = useRef(null);
  const openAnotherRef = useRef(null);
  const doneRef = useRef(null);
  const nextWaveRef = useRef(null);
  const actionsRef = useRef(null);

  // The card table's width, for the reveal's rows and zoom.
  const fieldRef = useRef(null);
  const [fieldWidth, setFieldWidth] = useState(0);
  useEffect(() => {
    const el = fieldRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setFieldWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fireConfetti = (rarity) => {
    celebrate({
      particleCount: rarity === 'legendary' ? 150 : rarity === 'epic' ? 100 : 50,
      spread: 70,
      origin: { y: 0.6 },
      colors: RARITY[rarity]?.hex || ['#FFFFFF'],
    });
  };
  const celebrateFor = (card) => {
    if (card.rarity === 'legendary' || card.rarity === 'epic') fireConfetti(card.rarity);
    else if (card.rarity === 'rare' && card.isNew) fireConfetti('rare');
  };

  const clearIdle = () => {
    if (idleRef.current) clearTimeout(idleRef.current);
    idleRef.current = null;
  };

  const setRevealedNow = (next) => { revealedRef.current = next; setRevealed(next); };
  const setChargingNow = () => setCharging([...chargingRef.current]);

  // The reveal moves focus on (to the next card to turn, the Next wave
  // control, or the table) only when it was on the card that just turned, or
  // is nowhere: the body, or the table, which holds it while controls come and
  // go. Anywhere else it is where the player put it. The idle fallback turns
  // cards on a timer, and moving focus whenever focus was anywhere on the
  // table took Reveal all (or a card Tabbed to out of order) away from a
  // keyboard player every 900ms.
  const focusLost = () => {
    const active = document.activeElement;
    return !active || active === document.body || active === stageRef.current;
  };
  const focusFollowsTurn = (i) => focusLost()
    || document.activeElement === cardEls.current[i]?.querySelector('button[data-turn]');

  // What happens next if the player does nothing: the next face-down card in
  // this wave turns, or the next wave is offered (then dealt), or the reveal
  // ends.
  const scheduleIdle = () => {
    clearIdle();
    const cards = pullRef.current;
    if (!cards) return;
    const ranges = waveRanges(cards.length);
    const [start, end] = ranges[waveRef.current];
    let next = -1;
    let held = false;
    for (let i = start; i < end; i++) {
      if (revealedRef.current[i]) continue;
      if (chargingRef.current.has(i)) { held = true; continue; }
      if (next === -1) next = i;
    }
    if (next !== -1) {
      idleRef.current = later(() => turn(next), IDLE_MS);
    } else if (held) {
      // A held beat is running; its flip schedules what comes after.
    } else if (waveRef.current < ranges.length - 1) {
      // Focus goes on to Next only if the turn that finished the wave asked
      // for it (see flip), so a player on Reveal all stays there.
      setWaveDone(true);
      idleRef.current = later(nextWave, WAVE_IDLE_MS);
    } else {
      idleRef.current = later(() => setIsOpening(false), END_MS);
    }
  };

  // Turns a card over: by tap, by key, or by the idle fallback. An epic or
  // legendary holds a beat first, the stage lit in its tier and its light
  // brightening, so the best card lands as the moment it is.
  const turn = (i) => {
    const cards = pullRef.current;
    if (!cards || revealedRef.current[i] || chargingRef.current.has(i)) return;
    clearIdle();
    if (rankOf(cards[i]) >= EPIC) {
      chargingRef.current.add(i);
      setChargingNow();
      later(() => flip(i), BEAT_MS);
      return;
    }
    flip(i);
  };

  const flip = (i) => {
    const cards = pullRef.current;
    if (!cards || revealedRef.current[i]) return;
    const card = cards[i];
    // Read before the turn: once it lands, this card's button is gone.
    const moveFocus = focusFollowsTurn(i);
    chargingRef.current.delete(i);
    setChargingNow();
    setRevealedNow(revealedRef.current.map((v, k) => v || k === i));
    setSpotlight(i);
    announcedRef.current.add(i);
    setAnnouncement(`${card.name}, ${card.rarity}${card.isNew ? ', new' : ''}. Card ${i + 1} of ${cards.length}.`);
    playSound(raritySound(card.rarity), useGameStore.getState().soundEnabled);
    celebrateFor(card);
    // A backstop: the layout keeps every card on screen, but if the player
    // has scrolled the dialog, bring the turning card back into view.
    cardEls.current[i]?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    if (moveFocus) pendingFocusRef.current = true;
    scheduleIdle();
  };

  // Deals a wave onto the table. The first wave also waits (briefly, and
  // never more than ART_HOLD_MS) for the first card's art to decode, so the
  // first face to turn is never a blank gradient on a slow connection.
  const dealWave = (w, first) => {
    const cards = pullRef.current;
    waveRef.current = w;
    setWave(w);
    // The line under the table belongs to a card of the wave just left; it
    // stays empty (its room held) until a card of this wave turns.
    setSpotlight(null);
    setReady(false);
    setWaveDone(false);
    const gen = genRef.current;
    const waits = [new Promise((resolve) => later(resolve, DEAL_MS))];
    if (first) {
      const [start] = waveRanges(cards.length)[w];
      const art = preloadRef.current.get(cards[start].id);
      waits.push(Promise.race([
        art?.decode ? art.decode().catch(() => {}) : Promise.resolve(),
        new Promise((resolve) => later(resolve, ART_HOLD_MS)),
      ]));
    }
    Promise.all(waits).then(() => {
      if (genRef.current !== gen) return;
      setReady(true);
      pendingFocusRef.current = true;
      scheduleIdle();
    });
  };

  const nextWave = () => {
    const cards = pullRef.current;
    if (!cards || waveRef.current >= waveRanges(cards.length).length - 1) return;
    clearIdle();
    dealWave(waveRef.current + 1, false);
  };

  // Everything left, face up, now: the wave on the table turns over and the
  // table moves to the last wave.
  const revealAll = () => {
    const cards = pullRef.current;
    if (!cards) return;
    clearIdle();
    const fresh = cards.filter((_, i) => !revealedRef.current[i]);
    chargingRef.current.clear();
    setChargingNow();
    setRevealedNow(cards.map(() => true));
    const last = waveRanges(cards.length).length - 1;
    waveRef.current = last;
    setWave(last);
    setWaveDone(false);
    setReady(true);
    const best = fresh.reduce((b, c) => (!b || rankOf(c) > rankOf(b) ? c : b), null);
    if (best) celebrateFor(best);
    // The line is the one the turns would have ended on: the last card, a best
    // card of the pull (the order never steps down), and in the wave that is on
    // the table now. Among cards of the best rarity, the first would not be.
    setSpotlight(cards.length - 1);
    pendingFocusRef.current = true;
    idleRef.current = later(() => setIsOpening(false), END_MS);
  };

  const handleOpenPack = () => {
    if (totalPacks <= 0 || isOpening) return;

    genRef.current += 1;
    clearIdle();
    // With Animations off a pack opens straight to its cards, face up:
    // nothing tears, nothing is dealt, nothing pulses.
    const instant = !useGameStore.getState().animationsEnabled || useGameStore.getState().instantOpen === true;
    const opening = getNextPackType();
    setIsOpening(true);
    setCeremony(packCeremonyLine());
    setPackAnimation(!instant);
    setPulledCards(null);
    setSpotlight(null);
    setRevealedNow([]);
    setOpenedType(opening);
    setAnnouncement(`Opening ${opening === 'legendary' ? 'Legendary ' : opening === 'premium' ? 'Premium ' : ''}pack…`);
    // The control that was pressed unmounts now. Hold focus on the table
    // until the reveal ends, rather than letting it fall out of the dialog.
    stageRef.current?.focus({ preventScroll: true });

    later(async () => {
      setShowPack(false);
      const packType = getNextPackType();
      const result = await openCardPackFromServer(packType);
      // The store claims the pack atomically; if none remain (e.g. a lost race),
      // it returns null — bail without crashing the reveal animation.
      if (!result || result.blocked) {
        setIsOpening(false);
        setShowPack(true);
        setPackAnimation(false);
        setOpenedType(null);
        // The store refused past the day's limit: another tab used the last
        // open, or the table's clock had not caught up. The table shows the
        // limit panel (focus goes to it as the open ends) and says the same.
        const at = new Date();
        if (result?.blocked === 'cap') setNow(at);
        setAnnouncement(result?.blocked === 'slow'
          ? opensPaceLine()
          : result?.blocked
            ? `${opensCapRule()} ${opensCapBack(getTimeUntilReset(false, at))} ${opensCapSkip(INSTANT_OPEN_GEMS)}`
            : '');
        return;
      }
      const shown = revealOrder(result.cards);
      const art = new Map();
      for (const c of shown) {
        if (art.has(c.id)) continue;
        const src = thumbUrl(c.id);
        if (!src) continue;
        const img = new Image();
        img.decoding = 'async';
        img.src = src;
        art.set(c.id, img);
      }
      preloadRef.current = art;
      pullRef.current = shown;
      announcedRef.current = new Set();
      chargingRef.current = new Set();
      setChargingNow();
      setPullId((n) => n + 1);
      setOpenedType(packType);
      linesRef.current = pickRevealLines(linesRef.current);
      setPulledCards(shown);
      setPaid(coinsOf([result]));

      if (instant) {
        setRevealedNow(shown.map(() => true));
        const last = waveRanges(shown.length).length - 1;
        waveRef.current = last;
        setWave(last);
        // Everything is face up at once: the best card, which is last.
        setSpotlight(shown.length - 1);
        setReady(true);
        setIsOpening(false);
        return;
      }
      setRevealedNow(shown.map(() => false));
      dealWave(0, true);
    }, instant ? 0 : TEAR_MS);
  };

  // The server rolls each of them, so the table is busy from the press: the
  // buttons go, and a press on nothing cannot start a second lot.
  const openAll = async () => {
    if (totalPacks <= 0 || isOpening) return;
    setIsOpening(true);
    setCeremony(packCeremonyLine());
    setOpenedType(getNextPackType());
    setAnnouncement('Opening every pack…');
    stageRef.current?.focus({ preventScroll: true });
    const opened = await openAllPacks();
    setIsOpening(false);
    if (!opened?.length) {
      setOpenedType(null);
      setAnnouncement('');
      return;
    }
    const back = coinsOf(opened);
    const all = opened.flatMap((pack) => pack.cards);
    const shown = all.slice(0, 10);
    setPulledCards(shown);
    setShareCards(all);
    setPaid(back);
    setRevealedNow(shown.map(() => true));
    setShowPack(false);
    setAnnouncement(`Opened ${opened.length} packs. +${back.dupes + back.bonus + back.streak} coins. Same cards as opening them one by one.`);
  };

  // Hand focus to whatever the reveal now asks for (see focusLost), once the
  // render that put it on the page has landed. By then the control that had
  // it (the card that turned, Next) is gone, so focus is lost unless the
  // player has since put it somewhere.
  useEffect(() => {
    if (!pendingFocusRef.current) return;
    pendingFocusRef.current = false;
    const stage = stageRef.current;
    if (!stage || !focusLost()) return;
    const target = stage.querySelector('button[data-turn]:not([aria-disabled="true"])') || nextWaveRef.current || stage;
    if (target !== document.activeElement) target.focus({ preventScroll: true });
  });

  // When the reveal ends, hand focus to the next thing to do (Open Another, or
  // Done), then say how it went: the summary goes after the focus move, which
  // a screen reader would otherwise speak over it. Cards that
  // were never announced one by one (Reveal all, or Animations off) are named
  // in the summary.
  const wasOpening = useRef(false);
  useEffect(() => {
    if (isOpening) { wasOpening.current = true; return; }
    if (!wasOpening.current) return;
    wasOpening.current = false;
    const keyboard = document.activeElement?.matches?.(':focus-visible') ?? false;
    const next = pulledCards ? (openAnotherRef.current || doneRef.current) : (openRef.current || capRef.current);
    // The same rule: a player who has Tabbed to Close keeps it.
    if (focusLost()) next?.focus({ preventScroll: !keyboard });
    // Whoever is watching, the way on (Open Another / Done) comes into view —
    // 'nearest', so the cards just turned stay on screen.
    if (pulledCards) actionsRef.current?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    // Open all has said its own piece, for every pack of the lot.
    if (pulledCards && !shareCards) {
      const fresh = pulledCards.filter(c => c.isNew).length;
      const unheard = pulledCards
        .filter((_, i) => !announcedRef.current.has(i))
        .map((c) => `${c.name}, ${c.rarity}${c.isNew ? ', new' : ''}`);
      // That open was the day's last, with packs still held: the same line
      // the table shows under Done. Read from the store here rather than from
      // the render, so the summary is said once.
      const s = useGameStore.getState();
      const at = new Date();
      const held = (s.cardPacks || 0) + (s.premiumPacks || 0) + (s.legendaryPacks || 0);
      const lastOpen = held > 0 && !openAllowed({
        earnedOpensToday: s.earnedOpensToday, earnedOpensDay: s.earnedOpensDay, today: at.toDateString(), instant: s.instantOpen === true,
      });
      setAnnouncement([
        `Pack opened: ${pulledCards.length} cards.`,
        unheard.length ? `${unheard.join('; ')}.` : '',
        fresh > 0 ? `${fresh} new card${fresh > 1 ? 's' : ''} added to collection!` : '',
        paid.dupes > 0 ? `+${paid.dupes} coins for duplicate cards.` : '',
        paid.bonus > 0 ? bonusLine(paid.bonus) : '',
        paid.streak > 0 ? streakLine(paid.streak) : '',
        lastOpen ? opensCapAfter(getTimeUntilReset(false, at)) : '',
      ].filter(Boolean).join(' '));
    }
  }, [isOpening, pulledCards, shareCards, paid]);

  // While the table holds focus there is nothing after it to Tab to (the shop
  // is hidden mid-reveal), and the browser would carry focus out of the dialog.
  const onStageKeyDown = (e) => {
    if (e.key !== 'Tab' || e.shiftKey || e.target !== e.currentTarget) return;
    if (e.currentTarget.querySelector('button')) return;
    e.preventDefault();
    closeRef.current?.focus();
  };

  const resetView = () => {
    genRef.current += 1;
    clearIdle();
    timeoutsRef.current.forEach(clearTimeout);
    timeoutsRef.current.length = 0;
    pullRef.current = null;
    chargingRef.current = new Set();
    setPulledCards(null);
    setShareCards(null);
    setPaid(NO_COINS);
    setRevealedNow([]);
    setCharging([]);
    setWave(0);
    setSpotlight(null);
    waveRef.current = 0;
    setReady(false);
    setWaveDone(false);
    setShowPack(true);
    setPackAnimation(false);
    setOpenedType(null);
    setAnnouncement('');
  };

  const resetAndClose = () => {
    resetView();
    onClose();
  };

  const dialogRef = useDialog(resetAndClose);

  const newCardsCount = pulledCards ? pulledCards.filter(c => c.isNew).length : 0;
  const coinLines = [
    paid.dupes > 0 && dupesLine(linesRef.current.dupes, paid.dupes),
    paid.bonus > 0 && bonusLine(paid.bonus),
    paid.streak > 0 && streakLine(paid.streak),
  ].filter(Boolean);
  const ranges = pulledCards ? waveRanges(pulledCards.length) : [];
  const [waveStart, waveEnd] = ranges[wave] ?? [0, 0];
  const layout = tableLayout(waveEnd - waveStart, fieldWidth);
  const tableRows = [];
  for (let r = 0, i = waveStart; r < layout.rows.length; i += layout.rows[r], r++) {
    tableRows.push(Array.from({ length: layout.rows[r] }, (_, k) => i + k));
  }
  // The spotlit card's line shows once the card is face up.
  const shownCard = pulledCards && spotlight != null && revealed[spotlight] ? pulledCards[spotlight] : null;
  const allRevealed = !!pulledCards && revealed.length === pulledCards.length && revealed.every(Boolean);
  const faceDown = !!pulledCards && !allRevealed;

  const look = PACK_LOOK[nextPackType] || PACK_LOOK.regular;
  // The stage is lit by the pack being opened while it opens and is revealed
  // — brightened to the best tier turned (or about to turn) so far — and by
  // the pack on the table otherwise.
  const shownTier = pulledCards
    ? pulledCards.reduce((best, c, i) => {
      if (!revealed[i] && !charging.includes(i)) return best;
      const l = lookFor(c.rarity);
      return LOOK_RANK[l] > LOOK_RANK[best] ? l : best;
    }, openedType || 'regular')
    : null;
  const litType = ((isOpening || pulledCards) ? (shownTier || openedType) : nextPackType) || nextPackType || 'regular';
  const tierCount = { legendary: legendaryPacks, premium: premiumPacks }[nextPackType] ?? cardPacks;
  const openLabel = openPackLabel(nextPackType, tierCount);
  // The day's free opens are used (Instant open skips the count): the pack
  // stays dark and the limit panel stands where the Open button was.
  const capped = !openAllowed({ earnedOpensToday, earnedOpensDay, today: now.toDateString(), instant: instantOpen === true });
  const resetIn = getTimeUntilReset(false, now);
  const canOpen = totalPacks > 0 && !isOpening && !capped;
  // Only the tear needs the case to clip (its flash grows to ~2.3x the pack).
  // Clipping the reveal cut the rare+ glows off in a hard line along the case
  // wall on phones and sat the legendary crown on the top edge.
  const tearing = packAnimation && showPack;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Card packs"
      // Scrolls, and the panel is pinned to the top rather than centred: the
      // shop below the table goes away while a pack opens, and a centred panel
      // would jump down the screen under the player the moment they tap Open.
      // Below 360px the three nested paddings (here, the content, the stage)
      // drop to 8px each: at 320 they took 72px of a 320px screen.
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center ${SCRIM_PAD} ${SCRIM_PAD_NARROW} overflow-y-auto`}
    >
      <div className="relative w-full max-w-5xl rounded-2xl dialog-panel overflow-hidden">
        {/* Header. Below md the balances take their own row under the title
            and the close control: from sm they no longer fit beside a
            "Card Packs" title and the X wrapped under it. */}
        <div className="relative flex flex-wrap items-center gap-3 px-3 max-[359px]:px-2 sm:px-6 pt-4 sm:pt-5 pb-4">
          <div className="flex items-center gap-3 min-w-0 mr-auto">
            <Medallion icon={Package} />
            <h1 className="font-display text-3xl md:text-4xl font-extrabold leading-none text-brass-gradient">
              Card Packs
            </h1>
          </div>
          {/* The same wallet, in the same slot, as the Shop. */}
          <WalletChips
            className="order-last w-full md:order-none md:w-auto"
            coins={coins}
            gems={gems}
            gemDebt={gemDebt}
            packs={{ regular: cardPacks, premium: premiumPacks, legendary: legendaryPacks }}
          />
          <DialogClose ref={closeRef} label="Close card packs" onClick={resetAndClose} />
        </div>

        <div className="relative px-3 max-[359px]:px-2 sm:px-6 pb-5 sm:pb-6">
          <p role="status" className="sr-only">{announcement}</p>
          {isOpening && ceremony && (
            <p data-ceremony="" className="mb-3 text-center text-sm leading-snug text-plush-300 max-sm:[@media(max-height:620px)]:sr-only">{ceremony}</p>
          )}

          {/* The stage: a lit display case the pack sits in and the cards are
              dealt onto. Isolated so the pack's glow can sit behind it. It
              holds focus while a pack opens (the Open button is gone by then),
              hence the tab index and the name. */}
          <div
            ref={stageRef}
            tabIndex={-1}
            role="group"
            aria-label="Pack table"
            onKeyDown={onStageKeyDown}
            className={`game-surface relative isolate rounded-2xl border border-white/5 bg-night-950/55 shadow-[inset_0_2px_24px_rgba(0,0,0,0.65)] px-3 max-[359px]:px-2 py-6 max-sm:[@media(max-height:620px)]:py-3 sm:p-8 outline-none ${
              tearing ? 'overflow-hidden' : ''
            }`}
          >
            {/* The tier's light, one layer per tier, cross-faded on opacity
                (a gradient cannot be transitioned). */}
            {Object.entries(PACK_LOOK).map(([type, l]) => (
              <div
                key={type}
                aria-hidden="true"
                className={`absolute inset-0 -z-10 rounded-[inherit] transition-opacity duration-500 motion-reduce:transition-none [[data-motion=off]_&]:transition-none ${
                  type === litType ? 'opacity-100' : 'opacity-0'
                }`}
                style={{ background: `radial-gradient(ellipse 60% 70% at 50% 0%, ${l.light}, transparent 70%)` }}
              />
            ))}

            {/* Pack display / Card reveal */}
            <div ref={fieldRef} className="flex flex-col items-center justify-center min-h-[300px]">
              <AnimatePresence mode="wait">
                {!pulledCards && showPack && (
                  <motion.div
                    key="pack"
                    initial={{ scale: 0.85, opacity: 0 }}
                    // The tear: the pack strains (a shiver that builds), swells,
                    // and goes in a flash of light. One-shot keyframes on
                    // transform/opacity only.
                    animate={packAnimation ? {
                      rotate: [0, -2, 2, -4, 4, -6, 6, 0],
                      scale: [1, 1.01, 1.02, 1.03, 1.05, 1.07, 1.1, 1.35],
                      opacity: [1, 1, 1, 1, 1, 1, 1, 0],
                    } : { scale: 1, opacity: 1 }}
                    transition={packAnimation
                      ? { duration: 1.2, ease: 'easeInOut' }
                      : { duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
                    className={`relative isolate ${canOpen ? 'cursor-pointer' : ''}`}
                    onClick={canOpen ? handleOpenPack : undefined}
                  >
                    {/* The light the pack sits in. No blur: the gradient already
                        fades to nothing, and a pulsing 40px blur was redrawn on
                        every frame of an idle screen. It pulses only while there
                        is a pack to open, and goes out when there is none. */}
                    {totalPacks > 0 && (
                      <div
                        aria-hidden="true"
                        className={`absolute -inset-10 -z-10 rounded-full ${canOpen ? 'motion-safe:animate-pulse' : ''}`}
                        style={{ background: `radial-gradient(ellipse at center, ${look.glow}, transparent 70%)` }}
                      />
                    )}
                    <div className={`transition-transform duration-300 ${canOpen ? 'hover:-translate-y-1.5' : ''}`}>
                      <HeroPack look={look} print={packPrint(nextPackType || 'regular')} dimmed={totalPacks === 0 || capped} />
                    </div>
                    {/* The flash as it tears. Centred by the plain wrapper; the
                        motion layer animates only scale and opacity. */}
                    <div aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center">
                      <motion.div
                        initial={{ opacity: 0, scale: 0.3 }}
                        animate={packAnimation ? { opacity: [0, 0, 1, 0.7], scale: [0.3, 0.3, 1.15, 1.7] } : { opacity: 0, scale: 0.3 }}
                        transition={{ duration: 1.2, times: [0, 0.6, 0.9, 1] }}
                        className="w-96 h-96 rounded-full"
                        style={{ background: 'radial-gradient(circle, rgba(255,251,235,0.95) 0%, rgba(253,230,138,0.55) 28%, rgba(251,191,36,0.15) 50%, transparent 70%)' }}
                      />
                    </div>
                  </motion.div>
                )}

                {pulledCards && (
                  <motion.div
                    key="cards"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="w-full"
                  >
                    {/* One wave at a time, in explicit balanced rows (never a
                        card alone on a row), zoomed to the measured table: CSS
                        zoom, not transform, so the cards take the room they
                        appear to — as the GameBoard's fitField does. gap-y-6:
                        the legendary crown stands 24px above its card, and in
                        a narrower gap it sat on the caption above. */}
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={`${pullId}-${wave}`}
                        exit={{ opacity: 0, y: -16 }}
                        transition={{ duration: 0.25 }}
                        data-reveal-table=""
                        className="mx-auto flex flex-col items-center gap-y-6"
                        style={layout.zoom !== 1 ? { zoom: layout.zoom } : undefined}
                      >
                        {tableRows.map((row, r) => (
                          <div key={r} className="flex justify-center" style={{ columnGap: layout.gap }}>
                            {row.map((i) => (
                              <RevealCard
                                key={`${pullId}-${i}`}
                                card={pulledCards[i]}
                                index={i}
                                order={i - waveStart}
                                revealed={!!revealed[i]}
                                charging={charging.includes(i)}
                                ready={ready && isOpening}
                                settled={!isOpening}
                                onTurn={turn}
                                cardRef={(el) => { cardEls.current[i] = el; }}
                              />
                            ))}
                          </div>
                        ))}
                      </motion.div>
                    </AnimatePresence>

                    {/* A ten-card pack is dealt in two waves; afterwards either
                        can be put back on the table. */}
                    {!isOpening && ranges.length > 1 && (
                      <div className="mt-6 flex justify-center">
                        <div role="group" aria-label="Cards on the table" className="seg-well inline-flex gap-1">
                          {ranges.map(([start, end], w) => (
                            <button
                              key={start}
                              type="button"
                              aria-pressed={wave === w}
                              onClick={() => { waveRef.current = w; setWave(w); setSpotlight(end - 1); }}
                              className={`rounded-lg px-3 py-1.5 font-display font-bold text-sm tabular-nums ${FOCUS_OUTLINE} ${
                                wave === w ? 'seg-on' : 'seg-off'
                              }`}
                            >
                              {`Cards ${start + 1}–${end}`}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* One chip, wrapping inside itself: as two stacked chips at
                        320px the summary pushed Done off the bottom. */}
                    {allRevealed && !isOpening && (newCardsCount > 0 || coinLines.length > 0) && (
                      <motion.div
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="mt-6 flex justify-center"
                      >
                        <div className="panel-glass rounded-xl px-3.5 py-2 inline-flex flex-wrap items-center justify-center gap-x-4 gap-y-1 font-display font-bold text-sm sm:text-base">
                          {newCardsCount > 0 && (
                            <span className="inline-flex items-center gap-2 text-emerald-300">
                              <PartyPopper aria-hidden="true" className="w-5 h-5 shrink-0" strokeWidth={2.2} />
                              {freshLine(linesRef.current.fresh, newCardsCount)}
                            </span>
                          )}
                          {coinLines.map((line) => (
                            <span key={line} data-reveal-coins="" className="inline-flex items-center gap-2 text-brass-300">
                              <Coins aria-hidden="true" className="w-5 h-5 shrink-0" strokeWidth={2.2} />
                              {line}
                            </span>
                          ))}
                        </div>
                      </motion.div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* The flavor line of the card turned last: its joke, under the
                table it came from, drawn as the Collection draws it. Its room
                is kept from the deal (two lines; a long line grows it by one),
                so the first turn moves nothing. Plain content, not live: the
                status line above already says which card turned. */}
            {pulledCards && (
              <div
                data-reveal-flavor=""
                className="mx-auto mt-3 flex min-h-[2.85rem] max-w-md flex-col items-center justify-center text-center [@media(min-height:700px)]:min-h-[4rem] max-sm:[@media(max-height:620px)]:mt-2 max-sm:[@media(max-height:620px)]:min-h-[2.1rem]"
              >
                {shownCard && (
                  <>
                    {/* Whose line it is, beside the line and not wrapped round
                        it: a small label on screens tall enough to spare the
                        row (the zone reserves it from 700px up), and for a
                        screen reader only below that, where the stage has no
                        spare height. */}
                    <span
                      data-flavor-name=""
                      className="label-caps mb-0.5 text-plush-300 [@media(max-height:699px)]:sr-only"
                    >
                      {shownCard.name}
                    </span>
                    <FlavorLine
                      key={shownCard.id}
                      card={shownCard}
                      data-flavor-of={shownCard.id}
                      className="text-balance max-sm:[@media(max-height:620px)]:text-xs max-sm:[@media(max-height:620px)]:leading-[1.3]"
                    />
                  </>
                )}
              </div>
            )}

            {/* Actions */}
            <div ref={actionsRef} className={`flex flex-wrap justify-center gap-3 min-h-11 scroll-mb-3 ${pulledCards ? 'mt-4 max-sm:[@media(max-height:620px)]:mt-2' : 'mt-7'}`}>
              {!pulledCards && !isOpening && totalPacks > 0 && !capped && (
                // Below sm it sheds the icon and some padding: at 320 the
                // Legendary label alone is wider than the case at text-lg.
                <button
                  ref={openRef}
                  type="button"
                  onClick={handleOpenPack}
                  className={`${ACTION} btn-brass sheen relative px-4 text-base sm:px-8 sm:text-lg`}
                >
                  <PackageOpen aria-hidden="true" className="hidden min-[360px]:block w-5 h-5" strokeWidth={2.2} />
                  {openLabel}
                </button>
              )}
              {!pulledCards && !isOpening && totalPacks > 0 && capped && (
                // In the Open button's place once the day's opens are used:
                // the rule, when it lifts, and the shortcut the Shop sells
                // that lifts it. No control in here, and nothing moves, so
                // the colours axe reads are the resting ones.
                <div
                  ref={capRef}
                  tabIndex={-1}
                  role="group"
                  aria-labelledby={capTitleId}
                  data-opens-cap=""
                  className="panel-glass w-full max-w-md rounded-xl p-4 text-left outline-none"
                >
                  <h2 id={capTitleId} className="font-display text-lg font-extrabold leading-tight text-white">{OPENS_CAP_TITLE}</h2>
                  <p className="mt-0.5 text-sm text-plush-300">{opensCapRule()}</p>
                  <p className="mt-1 text-sm text-plush-300">{opensCapBack(resetIn)}</p>
                  <p className="mt-1 text-sm text-plush-300">{opensCapSkip(INSTANT_OPEN_GEMS)}</p>
                </div>
              )}
              {!pulledCards && !isOpening && instantOpen && totalPacks > 1 && (
                <button
                  type="button"
                  onClick={openAll}
                  className={`${ACTION} btn-glass px-4 text-base`}
                >
                  Open all
                </button>
              )}

              {!pulledCards && !isOpening && totalPacks === 0 && (
                <PackSources
                  onBuy={(item) => requestBuy(item, (result) => {
                    // The panel (and this button) goes once a pack is held;
                    // focus goes on to the Open button that replaces it, or
                    // to the limit panel that says why it cannot open yet.
                    if (result.success) requestAnimationFrame(() => (openRef.current || capRef.current)?.focus({ preventScroll: true }));
                  })}
                  routes={{ onGetGems, onBattlePass, onDailyRewards, onNightly }}
                  now={now}
                />
              )}

              {/* Mid-reveal: deal the next wave, or turn everything now. */}
              {pulledCards && isOpening && waveDone && (
                <button
                  ref={nextWaveRef}
                  type="button"
                  onClick={nextWave}
                  className={`${ACTION} btn-glass px-6 text-base`}
                >
                  {`Next ${(ranges[wave + 1]?.[1] ?? 0) - (ranges[wave + 1]?.[0] ?? 0)}`}
                </button>
              )}
              {pulledCards && isOpening && faceDown && (
                <button type="button" onClick={revealAll} className={`${ACTION} btn-glass px-6 text-base`}>
                  Reveal all
                </button>
              )}

              {pulledCards && !isOpening && (
                <>
                  {/* Named for the pack it opens next, which need not be
                      the tier just opened: "Open Another" did not say the
                      next one was a Premium. */}
                  {totalPacks > 0 && !capped && (
                    <button
                      ref={openAnotherRef}
                      type="button"
                      onClick={() => { resetView(); handleOpenPack(); }}
                      className={`${ACTION} btn-brass px-4 text-base sm:px-6`}
                    >
                      <PackageOpen aria-hidden="true" className="hidden min-[360px]:block w-5 h-5" strokeWidth={2.2} />
                      {openLabel}
                    </button>
                  )}
                  <PullShare cards={shareCards || pulledCards} />
                  <button ref={doneRef} type="button" onClick={resetAndClose} className={`${ACTION} btn-glass sm:min-w-[7rem] px-6 text-base`}>
                    Done
                  </button>
                  {/* That was the day's last open: one line on its own row
                      under the buttons, where Open Another would have been. */}
                  {totalPacks > 0 && capped && (
                    <p data-opens-cap-line="" className="w-full text-center text-sm leading-snug text-plush-200">
                      {opensCapAfter(resetIn)}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Shop */}
          {!pulledCards && !isOpening && (
            <div className="mt-6">
              <SectionHeading as="h2">Shop</SectionHeading>
              {/* Every item the Shop sells for packs or coins, through the
                  Shop's own tile. Eight cells for seven items: the BEST VALUE
                  tile is two wide, so the grid comes out in whole rows (of 2,
                  then 4) instead of leaving one tile alone on the last. Four
                  across only from md: at 640 a quarter-width tile is 111px
                  inside and "Need 200 more" ran out of it (and 8 across at lg
                  did the same in a 112px tile). */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-3">
                {QUICK_SHOP.map((item) => (
                  <StoreTile
                    key={item.id}
                    item={item}
                    variant="compact"
                    bestValue={item.id === BEST_VALUE}
                    className={item.id === BEST_VALUE ? 'col-span-2' : ''}
                    onBuy={requestBuy}
                  />
                ))}
              </div>
            </div>
          )}

          {/* The odds, rendered from PACK_ODDS — every tier, since two are
              sold for gems. */}
          <div className="mt-6">
            <PackOddsGuide />
          </div>
        </div>
      </div>
      {confirmNode}
    </div>
  );
};

// The empty table: where the next pack comes from, with the real numbers —
// coins toward the cheapest pack (SHOP_ITEMS), the next Battle Pass tier that
// grants packs (its reward table), the next login-streak day that does
// (DAILY_REWARDS). It used to say "No packs available. Buy some below!" over
// a shop whose every tile was greyed out. When a pack is affordable, buying
// one is right here; when one is waiting somewhere else, a button goes there
// (`routes`, from App): a reached pass tier to the Battle Pass, today's
// unclaimed login reward to Daily Rewards, a gem pack the balance is short of
// to the Shop's gems tab. Each is offered only where it leads to a pack. The
// Nightly's streak pays packs too (dailyFight.js's table); its route is
// offered while tonight's seat is open, since a win there is the only way
// the streak moves. `now` is the table's clock, so the day rows turn over on
// its tick.
const PackSources = ({ onBuy, routes = {}, now = new Date() }) => {
  const {
    coins, gems, seasonXP, claimedBattlePassRewards, hasBattlePassPremium, consecutiveLogins, lastLoginDate, streakShields, syncSeason,
    dailyKey, dailyResult, dailyStreak,
  } = useGameStore();
  // Roll the Battle Pass over first, as the pass does when it opens: a save
  // from an ended season still holds that season's XP and claims, and read
  // straight it promised a returning player packs the pass would wipe the
  // moment they went to claim them. A layout effect, so the stale numbers are
  // never painted.
  useLayoutEffect(() => { syncSeason(); }, [syncSeason]);
  const coin = nextCoinPack(coins);
  const gem = nextGemPack(gems);
  const pass = nextPassPack(
    { seasonXP, claimed: claimedBattlePassRewards, hasPremium: hasBattlePassPremium },
    BATTLE_PASS_REWARDS,
  );
  // The banked shield too: it is what holds the streak over one missed night.
  const daily = nextDailyPack({ consecutiveLogins, lastLoginDate, streakShields }, now);
  const nightly = nextNightlyPack({ dailyKey, dailyResult, dailyStreak }, localDateKey(now));
  const nightlyWords = nightlySource(nightly);
  const packs = (n) => `${n} pack${n === 1 ? '' : 's'}`;
  const DISC = 'grid h-9 w-9 shrink-0 place-items-center rounded-full bg-night-950/60 border border-white/10';
  // Routes are glass: the one brass button here is the coin buy.
  const ROUTE = `${ACTION} btn-glass mt-2 h-10 px-4 text-[15px]`;
  return (
    <div className="panel-glass w-full max-w-md rounded-xl p-4 text-left">
      <h2 className="font-display text-lg font-extrabold leading-tight text-white">No packs to open</h2>
      <p className="mt-0.5 text-sm text-plush-300">Everyone’s gone home with someone. Here’s where the next ones come from.</p>
      <ul className="mt-3.5 space-y-3.5">
        {coin && (
          <li className="flex gap-3">
            <BrassCoin size="md" aria-hidden="true">
              <Coins className="h-4 w-4 text-night-950/70" strokeWidth={2.4} />
            </BrassCoin>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">{`${coin.item.name} · ${coin.item.price.toLocaleString()} coins`}</p>
              <Progress
                value={Math.round(coin.progress * 100)}
                aria-label={`Coins toward a ${coin.item.name}: ${coins.toLocaleString()} of ${coin.item.price.toLocaleString()}`}
                className="mt-1.5 h-2 bg-night-950/70 ring-1 ring-inset ring-white/[0.08] [&>div]:bg-gradient-to-r [&>div]:from-brass-200 [&>div]:to-brass-500"
              />
              <p className="mt-1 text-xs text-plush-300">
                {coin.short > 0
                  ? `${coin.short.toLocaleString()} more coins — win battles. Don’t ask Chuck.`
                  : 'You have enough for one now.'}
              </p>
              {coin.short === 0 && (
                <button
                  type="button"
                  onClick={() => onBuy(coin.item)}
                  onKeyDown={ignoreKeyRepeat}
                  className={`${ACTION} btn-brass mt-2.5 h-10 px-4 text-[15px]`}
                >
                  <Coins aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                  {`Buy a ${coin.item.name}`}
                </button>
              )}
            </div>
          </li>
        )}
        {gem && (
          <li className="flex gap-3">
            <span aria-hidden="true" className={DISC}>
              <Gem className="h-4 w-4 text-fuchsia-300" strokeWidth={2.4} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">{`${gem.item.name} · ${gem.item.price.toLocaleString()} gems`}</p>
              <p className="mt-0.5 text-xs text-plush-300">
                {gem.short > 0
                  ? `You have ${gems.toLocaleString()} gems: ${gem.short.toLocaleString()} short.`
                  : 'You have enough for one now.'}
              </p>
              {gem.short === 0 ? (
                <button type="button" onClick={() => onBuy(gem.item)} onKeyDown={ignoreKeyRepeat} className={ROUTE}>
                  <Gem aria-hidden="true" className="h-4 w-4 text-fuchsia-300" strokeWidth={2.4} />
                  {`Buy a ${gem.item.name}`}
                </button>
              ) : routes.onGetGems && (
                <button type="button" onClick={routes.onGetGems} className={ROUTE}>
                  <Gem aria-hidden="true" className="h-4 w-4 text-fuchsia-300" strokeWidth={2.4} />
                  Get gems
                </button>
              )}
            </div>
          </li>
        )}
        {pass && (
          <li className="flex gap-3">
            <span aria-hidden="true" className={DISC}>
              <Trophy className="h-4 w-4 text-brass-300" strokeWidth={2.4} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">
                {`Battle Pass tier ${pass.tier}${pass.track === 'premium' ? ' (premium)' : ''} · ${packs(pass.packs)}`}
              </p>
              <p className="mt-0.5 text-xs text-plush-300">
                {pass.ready ? 'Reached — claim it in the Battle Pass.' : `${pass.xpToGo.toLocaleString()} XP to go.`}
              </p>
              {pass.ready && routes.onBattlePass && (
                <button type="button" onClick={routes.onBattlePass} className={ROUTE}>
                  <Trophy aria-hidden="true" className="h-4 w-4 text-brass-300" strokeWidth={2.4} />
                  Open the Battle Pass
                </button>
              )}
            </div>
          </li>
        )}
        {daily && (
          <li className="flex gap-3">
            <span aria-hidden="true" className={DISC}>
              <CalendarDays className="h-4 w-4 text-sky-300" strokeWidth={2.4} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">{`Login streak day ${daily.day} · ${packs(daily.packs)}`}</p>
              <p className="mt-0.5 text-xs text-plush-300">
                {daily.inDays === 0
                  ? (daily.comeback ? DAILY_COMEBACK_LINE : "Today's daily reward.")
                  : daily.inDays === 1
                    ? 'Tomorrow, if you log in.'
                    : `In ${daily.inDays} days, if you log in each day.`}
              </p>
              {daily.inDays === 0 && routes.onDailyRewards && (
                <button type="button" onClick={routes.onDailyRewards} className={ROUTE}>
                  <CalendarDays aria-hidden="true" className="h-4 w-4 text-sky-300" strokeWidth={2.4} />
                  Open Daily Rewards
                </button>
              )}
            </div>
          </li>
        )}
        <li className="flex gap-3" data-pack-source="nightly">
          <span aria-hidden="true" className={DISC}>
            <Moon className="h-4 w-4 text-violet-300" strokeWidth={2.4} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-white">{nightlyWords.title}</p>
            <p className="mt-0.5 text-xs text-plush-300">{nightlyWords.detail}</p>
            {nightly.open && routes.onNightly && (
              <button type="button" onClick={routes.onNightly} className={ROUTE}>
                <Moon aria-hidden="true" className="h-4 w-4 text-violet-300" strokeWidth={2.4} />
                Open the Nightly
              </button>
            )}
          </div>
        </li>
      </ul>
    </div>
  );
};

// The light a face-down rare-or-better card sits in (index.css .reveal-tease),
// in its tier's colour, and the colour named for a screen reader: the tease is
// what a sighted player sees, so it is what the button says.
const TEASE = {
  rare: { light: 'rgba(56, 189, 248, 0.8)', name: 'blue' },
  epic: { light: 'rgba(192, 132, 252, 0.85)', name: 'purple' },
  legendary: { light: 'rgba(251, 191, 36, 0.9)', name: 'gold' },
};

// One card of the reveal. It is dealt onto the table face down, then turns
// over when the player turns it (or the idle timer does): a real two-faced
// flip (each face hides its back), so the front is never seen mirrored. The
// face is only mounted once revealed, so nothing about the card — its name,
// its art — is in the DOM before the player sees it. A face-down rare or
// better does sit in a faint light of its tier: the tease is deliberate, and
// it is all the table gives away. Everything here is a one-shot animation on
// transform/opacity, apart from the tease's CSS breathing.
//
// Face down and dealt, the card is a real button over the card back, so a tap
// or a key turns it. The back stays mounted under the face for the flip, so it
// is aria-hidden: backface-visibility hides it from the eye only, and its 🧸
// prefixed every revealed card with "teddy bear" for a screen reader.
//
// `settled` is a card put back on the table after the reveal (the other wave
// of a ten-card pack, or the whole pack with Animations off): no deal, no
// burst of light, just the card.
export const RevealCard = ({ card, index, order, revealed, charging, ready, settled, onTurn, cardRef }) => {
  const r = RARITY[card.rarity];
  const rank = RARITY_ORDER.indexOf(card.rarity);
  const tease = !revealed && rank >= RARE ? TEASE[card.rarity] : null;
  const move = revealed ? describeMove(card) : '';
  return (
    <motion.div
      initial={settled ? false : { opacity: 0, y: -40, scale: 0.7 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay: order * 0.05, type: 'spring', stiffness: 260, damping: 24 }}
      className="flex flex-col items-center gap-1.5"
    >
      <div ref={cardRef} data-reveal-card={revealed ? 'up' : 'down'} className="group relative w-24 h-36">
        {tease && (
          <div
            aria-hidden="true"
            data-tease={card.rarity}
            data-charged={charging ? '' : undefined}
            // Solid to just inside the card's edge, so what shows round the
            // back is a ring of light rather than the last whisper of a fade.
            className="reveal-tease pointer-events-none absolute -inset-6 rounded-[36px]"
            style={{ background: `radial-gradient(closest-side, ${tease.light} 60%, transparent)` }}
          />
        )}
        {/* Rare and up turn over into their own light. */}
        {revealed && rank >= RARE && (
          <motion.div
            aria-hidden="true"
            initial={settled ? false : { opacity: 0, scale: 0.6 }}
            animate={settled
              ? { opacity: rank >= EPIC ? 0.7 : 0.45, scale: 1 }
              : { opacity: [0, 1, rank >= EPIC ? 0.7 : 0.45], scale: [0.6, 1.2, 1] }}
            transition={{ duration: 0.8, times: [0, 0.4, 1] }}
            className={`absolute -inset-3 rounded-2xl blur-xl bg-gradient-to-br ${r.gradient}`}
          />
        )}
        {/* A plain wrapper takes the hover lift: Framer Motion owns the
            transform of the flip inside it. */}
        <div className={`relative w-24 h-36 transition-transform duration-200 ${!revealed && ready ? 'group-hover:-translate-y-1' : ''}`}>
          <motion.div
            initial={false}
            animate={{ rotateY: revealed ? 0 : 180 }}
            transition={{ type: 'spring', stiffness: 220, damping: 20 }}
            style={{ transformStyle: 'preserve-3d', transformPerspective: 900 }}
            className="relative w-24 h-36"
          >
            <div aria-hidden="true" className="absolute inset-0 [backface-visibility:hidden] [-webkit-backface-visibility:hidden] [transform:rotateY(180deg)]">
              <CardBack />
            </div>
            {revealed && (
              <div className="absolute inset-0 [backface-visibility:hidden] [-webkit-backface-visibility:hidden]">
                <TeddyCard teddy={card} artLoading="eager" move={moveFace(card)} />
              </div>
            )}
          </motion.div>
        </div>
        {!revealed && ready && (
          <button
            type="button"
            data-turn=""
            onClick={() => onTurn(index)}
            // In the held beat it is already turning: still the same control
            // (focus stays put), but not one that does anything more.
            aria-disabled={charging ? 'true' : undefined}
            aria-label={`Turn over card ${index + 1}${tease ? `, glowing ${tease.name}` : ''}`}
            className={`absolute inset-0 rounded-lg ${charging ? 'cursor-default' : 'cursor-pointer'} ${FOCUS_OUTLINE}`}
          />
        )}
        {!revealed && !ready && <span className="sr-only">Face-down card</span>}
        {/* The face has room for the move's name alone. */}
        {move && <span data-move-words="" className="sr-only">{move}</span>}
        {revealed && card.isNew && (
          <motion.div
            initial={settled ? false : { scale: 0, opacity: 0 }}
            animate={settled ? { scale: 1, opacity: 1 } : { scale: [0, 1.25, 1], opacity: 1 }}
            transition={{ delay: 0.25, duration: 0.4 }}
            // Up and out past the corner, so it does not sit on the cost coin.
            className="absolute -top-3 -right-3 z-10 inline-flex items-center gap-0.5 rounded-full bg-emerald-300 text-night-950 pl-1 pr-1.5 py-[3px] text-[9px] font-extrabold leading-none ring-2 ring-night-950 shadow-lg"
          >
            <Sparkles aria-hidden="true" className="w-2.5 h-2.5" strokeWidth={2.6} />
            NEW
          </motion.div>
        )}
        {revealed && card.rarity === 'legendary' && (
          <div aria-hidden="true" className="absolute -top-6 left-1/2 -translate-x-1/2 z-10">
            <motion.div
              initial={settled ? false : { opacity: 0, y: -10, scale: 0.5 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ delay: 0.2, type: 'spring', stiffness: 300, damping: 14 }}
            >
              <Crown className="w-6 h-6 text-brass-300 fill-brass-300/30 drop-shadow-[0_2px_4px_rgba(0,0,0,0.8)]" strokeWidth={2} />
            </motion.div>
          </div>
        )}
      </div>
      {/* Fades in as the card finishes turning, not the instant it starts. */}
      <motion.span
        initial={false}
        animate={{ opacity: revealed ? 1 : 0 }}
        transition={{ delay: revealed && !settled ? 0.3 : 0, duration: 0.25 }}
        className={`label-caps text-[10px] leading-3 h-3 ${r.text}`}
      >
        {revealed ? card.rarity : ''}
      </motion.span>
    </motion.div>
  );
};

export default CardPackOpening;
