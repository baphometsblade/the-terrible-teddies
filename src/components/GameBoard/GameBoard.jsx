import { useState, useEffect, useCallback, useRef, createContext, useContext, forwardRef, useImperativeHandle } from 'react';
import {
  Crosshair, FastForward, Flag, Ghost, Hand, Heart, HeartCrack, Layers, ScrollText, Smartphone, Trophy, Volume2, VolumeX, X, Zap,
} from 'lucide-react';
import TeddyCard, { CardBack, legibleSize } from '../TeddyCard';
import { Progress } from "@/components/ui/progress";
import { RARITY_METAL } from '@/lib/rarity';
import { useToast } from "@/components/ui/use-toast";
import { motion, AnimatePresence, useIsPresent, useReducedMotionConfig } from 'framer-motion';
import { playSound as playSoundEffect } from '@/utils/sounds';
import { useGameStore, ALL_CARDS } from '../../stores/gameStore';
import { celebrate } from '@/lib/celebrate';
import { resolveCreatureHit, rallyField, effectiveCost, effectiveAttack, canAttack, canSwingFace, readyCreatures, getValidTargets, describeBlockedTarget, describeCantAttack, attackAuraNote, pickBlackoutTarget, stampSwing } from '../../utils/battleUtils';
import { applyInterest, commitBarSpecial, energyAfterCut, payTab, playPlainSpecial, pourExtra, tabTip } from '@/lib/barService';
import { resolveArrival } from '@/lib/arrivals';
import { pickQuip, startPoolFor, OPPONENT_NAME } from '../../utils/teddyTalk';
import { pickResultCopy, RESULT_TITLES, RESULT_SUBLINES } from '../../utils/resultLines';
import { oneMoreFor } from '@/lib/oneMore';
import { trackProduct } from '@/lib/productEvents';
import { RESULT_NUDGE } from '@/lib/oneMoreLines';
import { paymentProvider } from '@/lib/paymentProvider';
import { LAST_CALL_BANNER, lastCallLog, BOARD_LINES, pickLine } from '@/lib/houseLines';
import { noteBooth, retireBooth } from '@/lib/boothAi';
import { coachDue } from '@/lib/coach';
import Coach from './Coach';
import { PRACTICE, practiceResult } from '@/lib/practice';
import { fatigueForEmptyDraw } from '@/lib/fatigue';
import { applyMulligan, mulliganKeptLine, mulliganOpponentDeck, mulliganOpponentLine, mulliganSwapLine } from '@/lib/mulligan';
import { MODIFIERS, liveNightlyStreak, nightlyReturn } from '@/lib/dailyFight';
import { syncPlayerLevel } from '../../utils/supabaseClient';
import { closeRewardTicket, syncPackWin } from '@/lib/packSync';
import { armFallbackTicket, armRewardTicket, createRewardSlot, endsWithin, FALLBACK_WAIT_MS, settleRewardTicket } from '@/lib/rewardTicket';
import { applyHouseIntent, createHouseFight, walkAwayLog } from '@/lib/houseBattle';
import { capSwings, difficultyProfile, engineFromDeal, fatigueDue, HOUSE_ENGINE_VERSION } from '@/lib/houseEngine';
import { consumeHouseDeal, issueFallbackHouseTicket, requestVerifiedHouseDeal, verifyHouseResult } from '@/lib/houseClient';
import { ladderResultPath } from '@/lib/ladderDeal';
import { OPPONENT_GOONS } from '@/data/opponentRoster';
import { OPPONENT_ENERGY_BY_DIFFICULTY } from '../../utils/opponentAI';
import { planOpponentPlays, planAttackTarget, orderAttackers, mindLine } from '../../utils/opponentMind';
import { attackLabel, blockedAttackLabel, faceAside, previewStrike, strikeBadge, strikePrompt } from '@/lib/combatPreview';
import { pulseImpact, motionReduced, strongestShake } from '@/lib/combatJuice';
import { emptySlip, foeLine, shownRound } from '@/lib/turnSlip';
import './combatFeel.css';
import { buildOpponentDeck, OPPONENT_HEALTH_MOD_BY_DIFFICULTY } from '../../utils/opponentDeck';
import { TAUNTS, tauntLine } from '@/lib/social/taunts';
import { pressable } from '@/lib/a11y';
import { useDialog } from '@/hooks/useDialog';
import { bestOwnedBorder, ownedEmotes, cosmeticLong } from '@/lib/cosmetics';
import { abilityRules, arrivalChip, describeCard } from '@/lib/abilities';
import { handNameStripStyle } from '../../lib/handNameStrip';
import {
  MAX_HAND_SIZE, MAX_FIELD_SIZE, MOMENTUM_MAX, canRally, energyForTurn, hasMoveLeft, isUsefulPlay,
  openerFirst, openingBonus, playerEnergyForTurn,
} from './turn';
import { BOSS_CARD, BOSS_HEAL, STANDARD_RULE, bossMends, houseRuleById, readHouseRule } from '@/lib/houseRules';
import { crewTaunt } from '@/lib/crewVoice';
import { pickMvp, pushRecap, tallyMvp } from '@/lib/matchNight';
import NightSlip from '../NightSlip';
import NightlyShare from '../NightlyShare';
import { beginHouseTape, compileTape, noteHouse, takeHouseTape } from '@/lib/replay/houseTape';
import { packHouseLog } from '@/lib/replay/codec';
import { beginBoardTape, noteBoard, packBoardTape, seeBoard, takeBoardTape } from '@/lib/replay/boardTape';
import { openReplay, saveReplay } from '@/lib/replay/client';
import { flushPendingReports, reportAccountFight, snapshotBattles } from '@/lib/fightReport';
import { newFightId } from '@/lib/pendingBattleSync';
import FlavorLine from '../FlavorLine';
import LeaveBattleDialog from './LeaveBattleDialog';
import BarTab, { REWARD_BEATS } from './BarTab';
import { battlePassTier } from './battlePassTiers';
import { placePreview, CARD_W, CAPTION_W, CAPTION_ROW_W } from './previewPlacement';
import { lastCallDue, nearDeathDue } from './lastCall';
import { STORY_LINES, beatsOf, tableOf, tell, tellAll, waveQuip } from './fightStory';
import { FOCUS_OUTLINE, FOCUS_RING } from '@/lib/focus';
import { preloadCardThumbs } from '@/lib/preloadArt';
import { SCRIM_PAD } from '@/lib/safeArea';
import { DOUBLE_PRESS_MS, ignoreKeyRepeat } from '@/lib/keyRepeat';

// Stamp a creature's starting durability when it enters the field. `defense` is
// the HP pool in the creature-HP combat model; `currentHp` tracks the remaining
// pool as it takes hits (see resolveCreatureHit).
const withHp = (card) => ({ ...card, currentHp: card.defense });

const STARTER_NAMES = [
  "Shitstarter Ted", "Shit-Talk Sally", "Honey Trap", "Emergency Fluff Job",
  "Shiv-in-a-Pillow", "Chokehold Cuddles", "Peeping Pete", "Honey on the Rocks",
  "The F-Bomb", "Restraining-Order Randy",
];

function cardsForDeck(ids) {
  const picked = (ids || [])
    .map((id) => ALL_CARDS.find((card) => card.id === id))
    .filter(Boolean);
  if (picked.length >= 5) return picked;
  return STARTER_NAMES
    .map((name) => ALL_CARDS.find((card) => card.name === name))
    .filter(Boolean);
}

const PLAYER_MAX_HEALTH = 30;

// Board metals. Brass is the player's (and the plaque on their turn); crimson
// is Chuck's.
const PLAQUE_BRASS = 'linear-gradient(180deg, #fde68a 0%, #fbbf24 45%, #d97706 100%)';
const PLAQUE_CRIMSON = 'linear-gradient(180deg, #ef4444 0%, #b91c1c 50%, #7f1d1d 100%)';
const OPPONENT_RING = 'linear-gradient(145deg, #fecaca 0%, #b91c1c 40%, #f87171 65%, #7f1d1d 100%)';

// Shared shape of every board control; the material (btn-brass / btn-glass)
// is added per button. Plain <button>s rather than the shadcn Button, whose
// bg-primary is a utility and would beat a component-layer material. 44px
// tall, the smallest comfortable touch target. FOCUS_OUTLINE, not a ring: a
// ring is a box-shadow and would replace the material's own (the brass lip,
// the glass rim) for as long as the control has focus.
const ACTION =
  'inline-flex items-center justify-center gap-1.5 h-11 px-4 md:w-full rounded-xl font-display font-bold ' +
  `text-sm sm:text-base whitespace-nowrap ${FOCUS_OUTLINE}`;

const Avatar = ({ ring }) => (
  <div
    className="h-10 w-10 shrink-0 rounded-full p-[2px] shadow-[0_4px_12px_-4px_rgba(0,0,0,0.8)]"
    style={{ background: ring }}
    aria-hidden="true"
  >
    <div className="flex h-full w-full items-center justify-center rounded-full bg-night-900 text-xl">🧸</div>
  </div>
);

// How long a combat effect (a floating number, a shake, a flash) lives.
const FX_MS = 1150;

// How long the banner across the felt (a turn's, or last call's) stays up: the
// length of the .fx-banner animation in index.css.
const BANNER_MS = 1300;

// How much of the night the log keeps, and how much of that the screen
// reader's copy holds. A round told in full runs to a dozen lines and more,
// and the player's own last move has to outlast Chuck's answer to it.
const LOG_KEPT = 24;
const LOG_SPOKEN = 16;
// The wait between a card arriving in the hand and the turn proper.
const DRAW_MS = 500;
// Where Enter and Space already mean something of their own.
const OWN_KEYS = 'button, a[href], input, select, textarea, [role="button"], [role="region"], [role="dialog"], [contenteditable]';

// The board's live combat events (see pushFx), for the cards and meters that
// draw them. Context rather than props on purpose: a card that has just died
// is still on screen for its exit, rendered by AnimatePresence from the
// element it had BEFORE it died — props frozen without the killing blow — but
// a context value still reaches it, so the dying card can draw its own hit.
const FxContext = createContext([]);

// How a creature leaves the table: a flash, then it crumples and drops away
// toward its own side. The slot is held (invisible) for the rest of FX_MS, so
// its number finishes over the spot where it died instead of over whichever
// neighbour slides into it. With reduced motion — the OS setting, or the
// Animations switch through MotionConfig — it only fades, still holding the
// slot.
const exitFor = (side, reduced) => (reduced
  ? { opacity: [1, 0, 0], transition: { duration: FX_MS / 1000, times: [0, 0.3, 1] } }
  : {
      opacity: [1, 1, 0, 0],
      scale: [1, 1.06, 0.45, 0.45],
      rotate: [0, -2, side === 'player' ? 16 : -16, side === 'player' ? 16 : -16],
      y: [0, 0, side === 'player' ? 40 : -40, side === 'player' ? 40 : -40],
      filter: ['grayscale(0) brightness(1)', 'grayscale(0) brightness(1)', 'grayscale(1) brightness(0.6)', 'grayscale(1) brightness(0.6)'],
      transition: { duration: FX_MS / 1000, times: [0, 0.12, 0.5, 1], ease: 'easeIn' },
    });

// A floating number: "−3" over a struck card, "+5" over a healed face. Pure
// decoration — the battle log is the accessible record of every hit — and the
// motion is CSS (index.css, .fx-float), so it stops with the Animations
// switch and reduced motion.
const FX_TONE = {
  damage: 'text-red-300',
  heal: 'text-emerald-300',
  buff: 'text-brass-200',
};
const FloatNumber = ({ fx, className = '' }) => (
  <span
    className={`fx-float font-display text-[26px] font-extrabold leading-none tabular-nums ${fx.crit ? 'fx-crit' : ''} ${FX_TONE[fx.tone] ?? FX_TONE.damage} ${className}`}
    style={{ '--fx-i': fx.stack ?? 0, ...(fx.crit ? { color: '#fde68a' } : {}) }}
  >
    {fx.text}
    {fx.flavor ? <span className="fx-flavor">{fx.flavor}</span> : null}
  </span>
);

// The newest hit in a list of events, and a class that restarts the shake for
// each new one: re-adding the same class name does not replay a CSS animation,
// so two hits inside FX_MS alternate between two identical keyframe names.
const latestHit = (events) => events.reduce((last, e) => (e.hit && (!last || e.id > last.id) ? e : last), null);
const shakeClass = (hit) => (hit ? (hit.id % 2 ? 'fx-hit' : 'fx-hit-alt') : '');

const HealthMeter = ({ hp, max, fill, label, side }) => {
  // This side's face events. A hit shakes the meter; the number floats off it
  // — up from your rail, and in place to the left of Chuck's (his rail is the
  // top edge of the screen, and drifting down would put it under the toast
  // dock). The numbers sit OUTSIDE the shaking element: a transform makes a
  // stacking context, which would trap them under the table for the shake.
  const events = useContext(FxContext).filter((e) => e.face === side);
  const hit = latestHit(events);
  const numbers = events.filter((e) => e.text);
  return (
    <div className="relative">
      {numbers.length > 0 && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute z-30 ${side === 'opponent' ? 'right-full top-1/2 mr-4 fx-in-place' : 'bottom-full right-8 mb-1 fx-above'}`}
        >
          {numbers.map((e) => <FloatNumber key={e.id} fx={e} className="absolute" />)}
        </span>
      )}
      <div className={`flex flex-col items-end gap-1 ${shakeClass(hit)}`}>
        <div className="flex items-center gap-1.5 leading-none">
          <Heart className="h-3.5 w-3.5 text-red-400" fill="currentColor" aria-hidden="true" />
          {/* key-remount replays the pop on every HP change, so each hit reads. */}
          <motion.span
            key={hp}
            initial={{ scale: 1.6, color: '#fca5a5' }}
            animate={{ scale: 1, color: '#f7f1e8' }}
            transition={{ type: 'spring', stiffness: 400, damping: 14 }}
            className="inline-block font-display text-lg sm:text-xl font-extrabold tabular-nums whitespace-nowrap"
          >
            {hp}/{max}
          </motion.span>
        </div>
        <Progress
          value={(hp / max) * 100}
          className={`h-2 w-20 sm:w-36 bg-black/45 ring-1 ring-white/10 ${fill}`}
          aria-label={label}
        />
      </div>
    </div>
  );
};

// A creature on the table, and everything combat draws on it: its numbers,
// its shake and red flash when hit, its lunge when it attacks, and — when it
// dies — the crumple. AnimatePresence keeps a dead card on screen through
// its exit, rendered from its last props; while it exits (useIsPresent false)
// it is out of the tab order and the accessibility tree, takes no taps, and
// stops showing the target ring and crosshair it may have been drawn with
// (data-exiting; index.css). Its effects come from FxContext, which still
// reaches it, so the killing blow shows on the card that took it.
const FieldSlot = ({ cardId, side, press, className = '', children, ...motionProps }) => {
  const present = useIsPresent();
  const reduced = useReducedMotionConfig();
  const events = useContext(FxContext).filter((e) => e.card === cardId);
  const hit = latestHit(events);
  const strike = events.some((e) => e.strike);
  const numbers = events.filter((e) => e.text);
  const cls = present ? className : `${className.replace('cursor-crosshair', '')} pointer-events-none`;
  return (
    <motion.div
      {...motionProps}
      data-card-id={cardId}
      exit={exitFor(side, reduced)}
      className={cls}
      {...(present ? press : { inert: '', 'aria-hidden': true, 'data-exiting': '' })}
    >
      <div className={`relative ${shakeClass(hit)} ${strike ? (side === 'player' ? 'fx-strike-up' : 'fx-strike-down') : ''}`}>
        {children}
        {hit && <span key={hit.id} className={`fx-flash${hit.crit ? ' fx-crit-flash' : ''}`} aria-hidden="true" />}
      </div>
      {numbers.length > 0 && (
        <span aria-hidden="true" className="pointer-events-none absolute left-1/2 top-[3.75rem] z-30">
          {numbers.map((e) => <FloatNumber key={e.id} fx={e} className="absolute" />)}
        </span>
      )}
    </motion.div>
  );
};

// A card in the hand. A played card animates out, and AnimatePresence keeps
// it on screen meanwhile with the props it last had — its click handler
// included, which still saw it in the hand — so a second tap during the exit
// played the same card again: energy spent twice, and two copies on the table
// sharing one id. While it leaves it takes no taps, no focus and no place in
// the accessibility tree, as a dying FieldSlot does.
const HandSlot = ({ press, className = '', children, ...motionProps }) => {
  const present = useIsPresent();
  return (
    <motion.div
      {...motionProps}
      className={present ? className : `${className} pointer-events-none`}
      {...(present ? press : { inert: '', 'aria-hidden': true })}
    >
      {children}
    </motion.div>
  );
};

// Ten segments rather than a bar, so "two more hits to Rally" is countable at a
// glance. The ring glows (CSS pulse, compositor-only) once it is full, unless
// `glow` is off — at game over, so nothing animates under the result dialog.
const MomentumMeter = ({ value, glow = true }) => {
  const full = value >= MOMENTUM_MAX;
  return (
    <div
      className="relative shrink-0 w-[6.5rem] sm:w-32"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={MOMENTUM_MAX}
      aria-valuenow={value}
      aria-label={`Momentum: ${value} of ${MOMENTUM_MAX}`}
    >
      <div className="flex items-baseline justify-between" aria-hidden="true">
        <span className="label-caps text-[9px] text-brass-300">Momentum</span>
        <span className="text-[10px] font-bold tabular-nums text-brass-200">{value}/{MOMENTUM_MAX}</span>
      </div>
      <div className="mt-1 flex gap-[3px]" aria-hidden="true">
        {Array.from({ length: MOMENTUM_MAX }, (_, i) => (
          <span
            key={i}
            className={`h-1.5 flex-1 rounded-full ${i < value
              ? 'bg-gradient-to-b from-brass-200 to-brass-400 shadow-[0_0_6px_rgba(251,191,36,0.6)]'
              : 'bg-black/45 ring-1 ring-inset ring-white/5'}`}
          />
        ))}
      </div>
      {full && glow && (
        <span
          className="absolute -inset-1.5 rounded-lg ring-1 ring-brass-300/70 shadow-[0_0_14px_rgba(251,191,36,0.5)] motion-safe:animate-pulse pointer-events-none"
          aria-hidden="true"
        />
      )}
    </div>
  );
};

// A field row's footprint at zoom 1, which the board scales to fit the felt:
// a card (h-36), and per card a w-24 slot with the sm gap between them. The
// row used to reserve 24px more under every card for its status chip, which
// on a 320x640 phone held the rows at 0.59 — names at 5.3px.
const FIELD_ROW_HEIGHT = 144;
const FIELD_SLOT = 96;
const FIELD_GAP = 12;

// The hand at zoom 1: a w-24 card, and the gap-2 after it. A hand wider than
// the screen overlaps its cards (see fitHand) rather than scrolling, down to a
// visible strip of HAND_MIN_STRIP — never under 44 screen pixels to tap, and
// never under 52 layout pixels, where the next card would start covering this
// one's centre (which is where a click, Playwright's included, lands).
const HAND_CARD = 96;
const HAND_STEP = HAND_CARD + 8;
const HAND_MIN_STRIP = 52;
const TOUCH_TARGET = 44;

// The hand's fan: each card turns this many degrees (and drops this many
// pixels) per place from the middle — tighter from six cards, so the outer
// corners stay inside the row and leave the overlap room to fit a phone.
const fanStep = (count) => (count > 5 ? 2 : 3);
// How far the outermost card's top corner swings past its own edge, at the
// 1.08 hover lift: the room the strip keeps at each end so the fan never
// makes it scroll.
const fanOverhang = (count) => {
  const turn = (((count - 1) / 2) * fanStep(count) * Math.PI) / 180;
  const half = HAND_CARD / 2;
  return Math.ceil((144 * Math.sin(turn) + half * Math.cos(turn) - half) * 1.08) + 1;
};

// How long a mouse rests on a card before its enlarged preview opens, and how
// long a finger holds a card for the same. The hover delay keeps the preview
// from flashing up under every card the pointer crosses on its way to a
// play. The grace is how long the preview waits, once the mouse leaves the
// card, for the pointer to arrive on it.
const PREVIEW_HOVER_MS = 350;
const PREVIEW_HOVER_GRACE_MS = 300;
const LONG_PRESS_MS = 450;

// A key, drawn as a key cap (a bare capital I in a pill read as a bar).
const Kbd = ({ children }) => (
  <kbd className="mr-1 inline-grid h-4 min-w-[1.25rem] place-items-center rounded-[4px] bg-white/10 px-1 font-sans text-[10px] font-bold text-plush-100 ring-1 ring-inset ring-white/20 shadow-[0_1px_0_rgba(255,255,255,0.15)]">
    {children}
  </kbd>
);

/**
 * A card at full size, for reading it. Board cards are scaled to fit the felt
 * (to 0.64 on a 320px phone) and hand cards overlap, so neither can always be
 * read where it lies. Opened by hovering a card with a mouse, focusing it from
 * the keyboard or pressing I (which reaches every card, tab stop or not),
 * holding a card down, or the first tap on a hand card on a touch screen.
 * Escape closes it. Drawn at the hand layout (cost, rarity, rules line), with
 * the ability's rules text beside or beneath it, and — opened from the
 * keyboard — the keys that drive it.
 *
 * `placement` (previewPlacement.js) is the box on the felt to centre it in,
 * clear of the row it was opened from, and the zoom and layout that fit. Its
 * caption holds the ability's rules, the card's flavor line (`flavor`: the
 * best joke on the card, which the table has no room for) and, when a
 * keyboard opened it, the keys that drive it; the placement says whether the
 * flavor fit, and the caller hands it down only if it did.
 *
 * Decorative — aria-hidden — because what it shows a screen reader already
 * has: the card in words (CardWords, in every card's slot; the flavor line is
 * a joke, not a rule) and the battle log. Transparent to the pointer except
 * when a mouse opened it: then the pointer can move onto it without it
 * closing (`onKeep`), and leaving it or clicking it closes it (`onDismiss`).
 */
const CardPreview = ({
  card, placement, rules, flavor = '', keys, hoverable, dismissible, onKeep, onDismiss, costDelta = 0, attackDelta = 0, raisedNote = 'a Royal ally', cosmeticBorder = null,
}) => {
  const { place, x, y, w, h, zoom, layout } = placement;
  const beside = layout === 'row';
  return (
    <div
      data-card-preview={place}
      className="pointer-events-none absolute z-30 flex items-center justify-center"
      style={{ left: x, top: y, width: w, height: h }}
    >
      <div aria-hidden="true" className={`flex items-center gap-2 ${beside ? 'flex-row' : 'flex-col'} ${hoverable ? 'pointer-events-auto' : ''}`}
        onPointerEnter={hoverable ? onKeep : undefined}
        onPointerLeave={hoverable ? onDismiss : undefined}
        onClick={hoverable ? onDismiss : undefined}
      >
        <div className="rounded-[10px] shadow-[0_24px_48px_-12px_rgba(0,0,0,0.9)]" style={{ zoom }}>
          <TeddyCard teddy={card} lift={false} cosmeticBorder={cosmeticBorder} costDelta={costDelta} attackDelta={attackDelta} raisedNote={raisedNote} artVariant="responsive" artLoading="eager" />
        </div>
        {(rules || flavor || keys) && (
          <div
            className="rounded-lg bg-night-950/95 px-3 py-2 text-center ring-1 ring-white/10 shadow-[0_10px_24px_-8px_rgba(0,0,0,0.8)]"
            style={{ width: beside ? (placement.captionW || CAPTION_ROW_W) : Math.max(CAPTION_W, Math.round(CARD_W * zoom)) }}
          >
            {rules && (
              <>
                <div className="label-caps text-brass-300">{card.ability}</div>
                <div className="mt-0.5 text-xs leading-snug text-plush-100">{rules}</div>
              </>
            )}
            {/* The flavor line, under the rules (or alone, for a card with
                none), drawn by FlavorLine like every other screen's: the
                caption only sets it smaller and italic (the ! utilities beat
                FLAVOR_LINE's own size and leading), the 11px / 15px that
                captionHeight counts the room by. The placement counted it
                with quotation marks round it, which FlavorLine does not
                add, so it can only take less room than reserved. */}
            {flavor && (
              <FlavorLine
                card={card}
                data-preview-flavor=""
                className={`!text-[11px] !leading-[15px] italic ${rules ? 'mt-1.5 border-t border-white/10 pt-1.5' : ''}`}
              />
            )}
            {/* Each key with its action, unbroken; the pairs wrap onto two
                lines in the narrow caption beside the card. */}
            {keys && (
              <div
                data-preview-keys=""
                className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] leading-4 text-plush-300 ${rules || flavor ? 'mt-1.5 border-t border-white/10 pt-1.5' : ''}`}
              >
                <span className="whitespace-nowrap"><Kbd>I</Kbd> next card</span>
                <span className="whitespace-nowrap"><Kbd>Esc</Kbd> close</span>
              </div>
            )}
          </div>
        )}
      </div>
      {/* A finger has no Escape key. The card stays aria-hidden (its slot
          already says it); this control is the way to put it down. */}
      {dismissible && (
        <button
          type="button"
          aria-label="Close card preview"
          onClick={onDismiss}
          onPointerEnter={hoverable ? onKeep : undefined}
          className={`pointer-events-auto absolute right-0 top-0 z-10 grid h-11 w-11 place-items-center rounded-full bg-night-950/95 text-plush-100 ring-1 ring-white/20 ${FOCUS_RING}`}
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
};

// What a raised hand card says it will do on a second tap (touch screens,
// where the first tap only raises it). Not a control: the card is. It sits
// 10px over the card's top edge: with the raise (20px up, 1.08x from the
// bottom edge) that keeps it inside the hand's 44px top padding, where the
// strip's overflow would otherwise cut off the top of the words.
const RaisedHint = ({ children }) => (
  <span
    aria-hidden="true"
    className="pointer-events-none absolute -top-2.5 left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full bg-night-950/95 px-2 py-0.5 text-[10px] font-bold leading-[14px] text-brass-200 ring-1 ring-brass-300/60 shadow-[0_4px_10px_-2px_rgba(0,0,0,0.8)]"
  >
    {children}
  </span>
);

// "Warming Up" / "Exhausted", across the lower part of the card, above its
// stats — over the art rather than in a slot reserved below it. Outside the
// card's own dimming, so it keeps its contrast on a resting card. Hidden from
// a screen reader, which hears the state in the card's words (CardWords); the
// e2e suite counts these chips by their exact text, since those words say it
// too, in a longer line, and by data-status-chip, since a rush card's
// ability badge reads "Quickie" as well. `zoom` is the row's: the words grow to stay at 8px
// on screen (legibleSize), onto two lines where one no longer fits.
const StatusChip = ({ children, zoom = 1 }) => {
  const size = legibleSize(10, zoom);
  return (
    <div aria-hidden="true" data-status-chip="" className="pointer-events-none absolute inset-x-0 bottom-[37px] z-10 flex justify-center">
      <span
        className="max-w-full rounded-full bg-night-950/90 px-2 py-0.5 text-center text-[10px] leading-[14px] font-semibold text-plush-100 shadow-[0_2px_6px_rgba(0,0,0,0.6)] ring-1 ring-white/15"
        // Grown, it gives up most of its side padding, so "Warming Up" keeps
        // to one line down to 0.64 (87px of text on a 96px card).
        style={size > 10 ? { fontSize: size, lineHeight: `${Math.round(size * 1.15)}px`, paddingInline: 3 } : undefined}
      >
        {children}
      </span>
    </div>
  );
};

// Untracked: the rows are scaled to fit the felt (0.64 on a 320px phone), and
// letter-spaced capitals that small split apart at 1x, as the card's old 6px
// rarity line did ("COMM ON"). Hidden from a screen reader, as StatusChip is.
const StealthBand = ({ zoom = 1 }) => {
  const size = legibleSize(10, zoom);
  return (
    <div
      aria-hidden="true"
      className="absolute inset-x-0 top-[27px] z-10 flex items-center justify-center gap-1 bg-purple-700/90 py-0.5 text-[10px] font-bold leading-[14px] text-white"
      style={size > 10 ? { fontSize: size, lineHeight: `${Math.round(size * 1.2)}px` } : undefined}
    >
      <Ghost className="h-2.5 w-2.5" aria-hidden="true" />
      STEALTH
    </div>
  );
};

// Below this row zoom a table card's 10px name renders under 8px, and the
// card drops it (TeddyCard's `nameless`): its slot's words (CardWords) and
// its preview still name it.
const NAMELESS_BELOW = 0.8;

// A card in its slot, said once, in words (describeCard). The face beside it
// is aria-hidden: a control's children are presentational anyway, and where
// the card is content — Chuck's row outside targeting, a resting creature, a
// trap, the hand on Chuck's turn — the face read its numerals bare, its
// state chip twice, and below NAMELESS_BELOW no name at all. So a control
// gets the words as its description (its label names the card), and content
// reads them in place, name first.
const CardWords = ({ id, card, press, children }) => (
  <span id={id} className="sr-only">{press.role ? children : `${card.name}. ${children}`}</span>
);
// Press props with the description attached — only to a control: a card
// with no role is content, and its words are read in place.
const describedPress = (press, id) => (press.role ? { ...press, 'aria-describedby': id } : press);

// Whether an activation came from the keys (Enter or Space on a card, or a
// native button's keyboard click, which has no click count) or from
// assistive tech (a click with no pointer behind it), rather than a pointer.
const viaKeys = (e) => e?.type === 'keydown' || (e?.type === 'click' && e.detail === 0);

// What can hold the focus, for telling whether the focus has been lost.
const TABBABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

// Push the player's current level/xp to the server on the leaderboard's
// experience scale. Fire-and-forget; syncPlayerLevel no-ops when signed out.
// Reads live store state (not a hook) so it's safe to call from effects without
// threading level/xp through dependency arrays.
function syncLevelToServer() {
  const state = useGameStore.getState();
  // ownerUserId is this account's id (bindToUser stamps it at login), so the
  // helper can skip its auth.getUser() round-trip.
  syncPlayerLevel(state.level, state.getLeaderboardExperience(), state.ownerUserId)
    .catch(err => console.error('Level sync failed:', err));
}

// Whether a save owned by `owner` is the one a game dealt for `dealtFor` came
// from (saveStillBelongsTo, below, says why it may not be). Pure, for a render.
const isOwnersGame = (dealtFor, owner) => dealtFor === null || owner === dealtFor;

// Whether the save in the store is still the one a game was dealt from, given
// the account it was dealt for. Asked before anything of a battle is booked or
// sent, because a sign-in in another tab binds the device's one save to that
// account, and this tab's store takes it up on the next return to the tab
// (useRehydrateOnFocus), mid-battle included.
//
// A hidden tab's copy of the save can be older than the save: another tab may
// have played on meanwhile, sat tonight's Nightly and been paid for it, or
// signed someone else in. A tab closed from the tab strip fires pagehide
// without coming back to the front, and Chuck's queued attacks can end a
// battle in the background, so nothing has re-read the save, and one write
// saves the whole copy over it. It is re-read first. With localStorage that is
// done before rehydrate returns, as pagehide needs.
//
// A game dealt from a save nobody owned (null) is still the save's own once an
// account has claimed it: bindToUser keeps such a save, and wipes any other.
function saveStillBelongsTo(dealtFor) {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    useGameStore.persist?.rehydrate?.();
  }
  return isOwnersGame(dealtFor, useGameStore.getState().ownerUserId);
}

// The result panel's figures, from what recordBattleResult reported (or
// nothing yet): the battle's XP and coins, addXP's account of the level, and
// the Battle Pass tier either side of the XP. `stats` is the battle's own
// account of itself (battleStatsRef at the moment it ended), copied, because
// the ref is replaced for the next game while this panel is still leaving.
const rewardsFrom = (result, stats = null) => {
  const progress = result?.progress ?? null;
  return {
    xp: result?.xpGain ?? 0,
    coins: result?.coinsGain ?? 0,
    progress,
    tierBefore: progress ? battlePassTier(progress.seasonXPBefore) : 0,
    tierAfter: progress ? battlePassTier(progress.seasonXPAfter) : 0,
    stats: stats ? { ...stats } : {
      damageDealt: 0, healingDone: 0, cardsPlayed: 0, damageTaken: 0, fatigueTaken: 0, fatigueDealt: 0,
    },
  };
};

// The game-over overlay mounts conditionally, so it hosts its own useDialog
// (the hook must live in a component that mounts with the overlay). Gives the
// end screen dialog semantics + focus containment, so keyboard users can't
// tab into the finished board behind it.
const GameOverDialog = ({ label, onEscape, children }) => {
  const ref = useDialog(onEscape);
  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      // Scrolls, with the panel centred by my-auto rather than items-center:
      // a centred flex item taller than its box overflows at both ends, and on
      // a landscape phone that put Play Again and Menu out of reach.
      className={`absolute inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      {children}
    </motion.div>
  );
};

/**
 * Enhanced GameBoard with card abilities, sound effects, and improved AI.
 *
 * Combat model: a creature's `defense` is its HP pool (tracked per board
 * instance as `currentHp`). An attack deals the attacker's `attack` to that
 * pool; the creature survives a non-lethal hit and only dies when HP hits 0,
 * at which point trample overkill spills to the owner's face. Both sides
 * resolve identically via resolveCreatureHit.
 *
 * Card abilities and their rules text: src/lib/abilities.js.
 *
 * The ref exposes `requestLeave()`: the same "leave this battle?" path the
 * board's "← Menu" takes, for a caller outside the board (a browser Back
 * handler). While a game is live it asks first; once the game is over, or
 * before it has dealt, it leaves at once.
 *
 * `signUpPending` (a practice hand only): the guest has signed up and the
 * confirmation email is on its way, so the result asks them to confirm and
 * sign in, never to sign up again.
 */
const GameBoard = forwardRef(function GameBoard({ onBackToMenu, onOpenShop, daily = null, brawl = null, practice = false, signUpPending = false }, ref) {
  // Get store data
  // Not the deck or the difficulty: a game is dealt from a snapshot of
  // those (see the deal below), so nothing the store does mid-game can reach
  // a game in progress.
  const {
    soundEnabled: storeSoundEnabled,
    setSoundEnabled,
    markFirstFightSeen,
    currentWinStreak,
    recordBattleResult,
    playerName,
    gems,
    cardPacks,
    premiumPacks,
    legendaryPacks,
    unlockedCosmetics,
    dailyKey,
    dailyResult,
    dailyStreak,
    dailyBest,
    ownerUserId: saveOwner,
  } = useGameStore();

  // Battle Pass cosmetics: premium card frames on the player's own cards (never
  // Chuck's), and unlocked table emotes. Pure derivations, cheap per render.
  const cosmeticBorder = bestOwnedBorder(unlockedCosmetics);
  const emotes = ownedEmotes(unlockedCosmetics);
  // The tile already says one sitting. The result says the same thing, from
  // the record settleDaily just wrote, and does not offer another fight. The
  // packs a win paid come from what the store returned (nightlyPaid), never
  // from the streak: a streak that reached a paying night before the payout
  // existed was not paid, and must not read as if it was.
  const [nightlyPaid, setNightlyPaid] = useState(null);
  // What the Nightly's Share said after the tap, printed under the buttons.
  const [nightlyNote, setNightlyNote] = useState('');
  const nightlyLine = daily && dailyKey === daily.key
    ? nightlyReturn({ dailyKey, dailyResult, dailyStreak }, daily.key, { paid: nightlyPaid }).line
    : null;
  // The nightly streak a loss here would end, for the leave question: the
  // live one the menu put on the line. None once tonight is already on the
  // books (another tab sat it), since this loss then books nothing.
  const nightlyAtStake = daily && !(dailyKey === daily.key && dailyResult)
    ? liveNightlyStreak({ dailyKey, dailyResult, dailyStreak }, daily.key)
    : 0;

  // Accumulate per-game stats for challenge/achievement tracking
  // damageTaken is what the 'Flawless' achievement actually means. Final HP
  // can't answer it: heal is capped at 30, so a player who gets hit and then
  // heals back finishes at full and would have claimed "Win without losing HP".
  const dailyRef = useRef(daily);
  dailyRef.current = daily;
  // A ladder ticket dealt instead of Chuck's crew. Read from a ref, like the
  // nightly fight, so a re-render cannot re-deal the table.
  const brawlRef = useRef(brawl);
  brawlRef.current = brawl;
  const practiceRef = useRef(practice);
  practiceRef.current = practice;
  // The server ticket for this fight. A ladder brawl uses the same ticket
  // when the server locked the ghost deck. With no lock, the old report
  // still attests the result.
  const rewardRef = useRef(createRewardSlot());
  // Set only when the server locked a seed. The legacy deal leaves it null.
  const fightRef = useRef(null);
  // The fight being played. Each deal gets its own id, so a late ticket or a
  // Play Again cannot mark the next fight as already reported.
  const fightIdRef = useRef(null);
  // A fight the board dealt itself opens its unlocked ticket after the table
  // starts. The account report writes nothing while the latest ticket still
  // holds a locked deal, and a successful RPC is not proof that it counted.
  const syncAccountBattleResult = (won, damageDealt, healingDone, coinsEarned, failLabel, after) => {
    const owner = useGameStore.getState().ownerUserId;
    const fight = rewardRef.current.current;
    const verified = Boolean(fightRef.current?.ticketId);
    const fightId = fight?.id || fightIdRef.current || newFightId();
    fightIdRef.current = fightId;
    if (fight?.accountSent) {
      after?.();
      return;
    }
    if (fight) fight.accountSent = true;
    const payload = {
      fightId, won, damageDealt, healingDone, coinsEarned, owner, verified,
      battlesBefore: fight?.battlesBefore ?? null,
    };
    const waitForTicket = (!verified && fight?.ready && !fight.takeId())
      ? async () => {
        try { await fight.ready; } catch { /* the flush retries a ticket that never opened */ }
        // Settled is enough to try: a missing ticket is a no-op the books
        // will not confirm, and the report stays on the device.
        return true;
      }
      : null;
    // Remember before the ticket wait: a tab that dies while the unlocked
    // ticket is still opening still has the report on the device.
    reportAccountFight(payload, waitForTicket).catch((err) => console.error(failLabel, err));
    if (waitForTicket) {
      waitForTicket().then(() => after?.(), () => after?.());
      return;
    }
    after?.();
  };
  const brawlSettledRef = useRef(false);
  const tauntRef = useRef(null);
  const [tauntPick, setTauntPick] = useState(null);
  // One attested result. Also marks the battle finished for the unmount
  // path, so a win cannot be booked again as a walk-away.
  const settleBrawl = (won) => {
    const spec = brawlRef.current;
    if (!spec || brawlSettledRef.current) return false;
    brawlSettledRef.current = true;
    abandonHandledRef.current = true;
    useGameStore.getState().noteFight(won, slateRef.current.facts(won));
    const fight = fightRef.current;
    // A locked ghost deal is paid by the replay. The attested report would
    // be a second writer, and the server refuses it.
    if (fight?.verifiedLadder && fight.ticketId) {
      let actions = fight.actions || [];
      if (fight.phase !== 'over') {
        let state = fight;
        if (state.phase === 'mulligan') {
          const kept = applyHouseIntent(state, { t: 'mulligan', toss: [] });
          if (kept.ok) state = kept.state;
        }
        const step = applyHouseIntent(state, { t: 'concede' });
        if (step.ok) {
          fightRef.current = step.state;
          actions = step.state.actions;
        }
      }
      const taunt = tauntRef.current;
      verifyHouseResult(fight.ticketId, actions, dealtForRef.current).then((receipt) => {
        if (!receipt || receipt.reason === 'early' || receipt.reason === 'slow') return;
        if (typeof spec.onVerified === 'function') spec.onVerified(receipt, taunt);
      }).catch(() => {});
      return true;
    }
    if (typeof spec.onSettled === 'function') spec.onSettled(won, tauntRef.current);
    return true;
  };
  const dailySettledRef = useRef(false);
  const settleDaily = (won) => {
    const spec = dailyRef.current;
    if (!spec || dailySettledRef.current) return;
    dailySettledRef.current = true;
    // On the pagehide and unmount path the setState is a harmless no-op.
    const booked = useGameStore.getState().recordDailyResult(won, spec.key);
    setNightlyPaid(booked?.paid ?? null);
  };
  // Cuts and tabs Chuck's drinks leave for the next round. Refs, because the
  // opponent's turn is a timeout and must see what this turn just wrote.
  const barRef = useRef({ playerCut: 0, opponentCut: 0, playerTab: 0, opponentTab: 0 });
  const battleStatsRef = useRef({
    damageDealt: 0, healingDone: 0, cardsPlayed: 0, damageTaken: 0, fatigueTaken: 0, fatigueDealt: 0,
  });

  // Track timeouts so queued turn steps can be cancelled on restart/concede/
  // game-over/unmount, instead of firing later and mutating a fresh game.
  const timeoutsRef = useRef([]);
  const safeTimeout = useCallback((fn, delay) => {
    const id = setTimeout(fn, delay);
    timeoutsRef.current.push(id);
    return id;
  }, []);
  const clearAllTimeouts = useCallback(() => {
    timeoutsRef.current.forEach(clearTimeout);
    // Clear in place so the unmount cleanup's captured reference stays valid.
    timeoutsRef.current.length = 0;
  }, []);

  // A battle that levelled the player up: the result panel announces it
  // (LevelUpRow), so it comes off the store's queue — App would otherwise
  // toast it too once the player is back on the menu — and confetti marks
  // the beat the bar tops out. celebrate() honours the Animations switch and
  // reduced motion. A battle abandoned through "← Menu" never gets here, and
  // App's toast is then its only announcement.
  const showLevelUp = useCallback((progress) => {
    if (!progress?.levelsGained) return;
    useGameStore.getState().dismissLevelUp(progress.levelUpId);
    safeTimeout(() => celebrate({
      particleCount: 90,
      spread: 70,
      startVelocity: 35,
      origin: { y: 0.55 },
      colors: ['#fde68a', '#fbbf24', '#f59e0b', '#ffffff'],
    }), REWARD_BEATS.levelUp * 1000);
  }, [safeTimeout]);

  useEffect(() => {
    // Capture the array reference so the cleanup clears the same list we push
    // into (it's mutated in place, never reassigned), satisfying the rule that
    // warns against reading a possibly-changed ref in cleanup.
    const timeouts = timeoutsRef.current;
    return () => {
      timeouts.forEach(clearTimeout);
    };
  }, []);

  // Game state
  const [gameId, setGameId] = useState(0); // Used to trigger deck re-initialization on restart
  // False until the deck-init effect has dealt the opening hand, so the draw
  // phase never runs against the pre-initialization empty deck.
  const [deckReady, setDeckReady] = useState(false);
  // 'draw' for the moment the turn's card arrives, 'main' for the rest of
  // the player's turn (play cards and attack, in any order), 'end' once it
  // has been handed to Chuck.
  const [phase, setPhase] = useState('draw');
  const [currentTurn, setCurrentTurn] = useState('player');
  const [turnCount, setTurnCount] = useState(1);

  // Player state
  const [playerHealth, setPlayerHealth] = useState(PLAYER_MAX_HEALTH);
  const [playerEnergy, setPlayerEnergy] = useState(energyForTurn(1));
  const [playerMomentum, setPlayerMomentum] = useState(0);
  const [playerHand, setPlayerHand] = useState([]);
  const [playerField, setPlayerField] = useState([]);
  const [playerDeck, setPlayerDeck] = useState([]);

  // Opponent state
  const [opponentHealth, setOpponentHealth] = useState(30);
  // Chuck's starting HP is difficulty-scaled (hard adds +5), so the bar's
  // denominator has to travel with it. Hardcoding 30 made hard render "35/30"
  // at 117% — and Radix rejects a value above max by logging an error AND
  // falling back to null, which silently drops the aria-valuenow the
  // accessibility pass added and reports the bar as indeterminate.
  const [opponentMaxHealth, setOpponentMaxHealth] = useState(30);
  const [opponentField, setOpponentField] = useState([]);
  const [opponentDeck, setOpponentDeck] = useState([]);

  // UI state
  const [selectedCard, setSelectedCard] = useState(null);
  const [targetingMode, setTargetingMode] = useState(false);
  const [battleLog, setBattleLog] = useState([]);
  const [logOpen, setLogOpen] = useState(false);
  const [playerFatigue, setPlayerFatigue] = useState(0);
  const [opponentFatigue, setOpponentFatigue] = useState(0);
  const playerFatigueRef = useRef(0);
  const opponentFatigueRef = useRef(0);
  // Armed at the deal for a player's first two fights (coachDue), and for the
  // whole of each: Coach.jsx says one line at a time until the result is up or
  // the player sends it away.
  const [coachArmed, setCoachArmed] = useState(false);
  // The opening hand, before turn 1's draw. One decision a fight: keep, or
  // throw some back. deckReady stays false until it is made, so the draw
  // (and End Turn) wait.
  const [mulliganOpen, setMulliganOpen] = useState(false);
  const [mulliganPicks, setMulliganPicks] = useState(() => new Set());
  const [gameOver, setGameOver] = useState(false);
  const [winner, setWinner] = useState(null);
  const [showAbilityPopup, setShowAbilityPopup] = useState(null);
  const abilityTimerRef = useRef(null);
  const [battleRewards, setBattleRewards] = useState(() => rewardsFrom(null));
  // What the result panel says that varies (the headline, the line under it,
  // the receipt's footer), picked once when the game ends and kept: the panel
  // re-renders, and a pick made while rendering would change under the player.
  // `lastResultCopyRef` is the previous game's, so Play Again never answers
  // with the line it has just shown.
  const [resultCopy, setResultCopy] = useState(null);
  const lastResultCopyRef = useRef(null);
  const resultPanelRef = useRef(null);
  const settleResultCopy = useCallback((won) => {
    const copy = pickResultCopy(won, lastResultCopyRef.current);
    lastResultCopyRef.current = copy;
    setResultCopy(copy);
  }, []);
  // The nearest reward one more fight earns (oneMore.js), for an ordinary
  // fight against the House: a practice hand, a Nightly sitting and a ladder
  // ticket have no Play Again to name one for. Picked once, right after the
  // store has booked the fight, and kept like the result copy.
  const [oneMore, setOneMore] = useState(null);
  // Each result panel that offers Play Again is counted once (result_shown),
  // with whether the line is up, so Play Again's rate can be read with and
  // without it (play_again carries the same flags).
  const settleOneMore = useCallback((won) => {
    if (practiceRef.current || dailyRef.current || brawlRef.current) {
      setOneMore(null);
      if (practiceRef.current) trackProduct('result_shown', { nudged: false, practice: true });
      return;
    }
    const line = oneMoreFor(useGameStore.getState(), { won, now: new Date() });
    setOneMore(line);
    trackProduct('result_shown', { nudged: Boolean(line), practice: false });
  }, []);
  // The result panel's nudge to the Shop: 'packs' for a player with no
  // unopened pack of any kind ("Out of packs" would be false beside a
  // Premium or Legendary pack; only when no one-more line is up), 'gems' for one low on gems
  // (always; the line it shows depends on whether the gem till is open), or
  // none. A practice hand has no shop.
  const paymentsOpen = paymentProvider() !== 'none';
  const nudge = practice || !(onOpenShop || onBackToMenu)
    ? null
    : ((cardPacks || 0) + (premiumPacks || 0) + (legendaryPacks || 0) === 0 && !oneMore
      ? 'packs'
      : (gems < 50 ? 'gems' : null));

  // Where the keyboard focus goes after a keyboard move takes its control
  // away. A played hand card goes inert on its way out, a target stops being
  // a control once it is hit, End Turn leaves the screen for Chuck's turn,
  // Rally and Cancel go once used — and the focus fell to the page each time,
  // which resets a screen reader's place and leaves the board's own keys (I)
  // deaf until the player Tabs back in. Set by the move, acted on by the
  // effect further down once the board has re-rendered. Pointer moves leave
  // it alone.
  const refocusRef = useRef(null);
  const endTurnRef = useRef(null);

  // A line from one of the House's lists (BOARD_LINES), never the same one
  // twice running. Picked where the line is written or the banner raised,
  // never while rendering: the panel re-renders and a pick made there would
  // change under the player.
  const lastLinesRef = useRef({});
  const boardLine = useCallback((key) => {
    const line = pickLine(BOARD_LINES[key], lastLinesRef.current[key]);
    lastLinesRef.current[key] = line;
    return line;
  }, []);

  // Add to battle log. Ids must be unique — several entries are appended in
  // the same millisecond during the opponent's turn, so Date.now() collides
  // and duplicate React keys corrupt the rendered list.
  const logIdRef = useRef(0);
  // The rescued commentator. One canned line per turn; a Gemini key may add
  // a second. The ref keeps the same line from landing twice in a row.
  const lastBoothRef = useRef(null);
  const addToBattleLog = useCallback((message) => {
    // Capture the id now — reading the ref inside the updater would give two
    // batched updates the same (final) value and recreate the duplicate keys.
    logIdRef.current += 1;
    const id = logIdRef.current;
    setBattleLog(prev => [...prev.slice(1 - LOG_KEPT), { id, message }]);
  }, []);
  // Replace the log outright, for the start of a game.
  const startBattleLog = useCallback((messages) => {
    setBattleLog(messages.map((message) => {
      logIdRef.current += 1;
      return { id: logIdRef.current, message };
    }));
  }, []);

  // Chuck's trash talk: a transient speech bubble ({id, text}) plus his parting
  // shot on the game-over screen. Decorative flavor — aria-hidden, the battle
  // log stays the accessible record.
  const [oppQuip, setOppQuip] = useState(null);
  // The line under the table on Chuck's turn, picked as the turn starts.
  const [thinkingLine, setThinkingLine] = useState(BOARD_LINES.thinking[0]);
  const [endQuip, setEndQuip] = useState(null);
  const quipIdRef = useRef(0);
  // One counter across both mouths, so the centre line can show whichever
  // spoke last when Chuck and the player's emote are up together.
  const speechSeqRef = useRef(0);
  const lastQuipRef = useRef(null);
  const nearDeathQuippedRef = useRef(false);

  // Snapshot of the in-progress state for the unmount handler below — a cleanup
  // closes over its mount-time values, so it must read the latest through a ref.
  const liveRef = useRef({ gameOver, deckReady, playerHealth });
  liveRef.current = { gameOver, deckReady, playerHealth };
  const shownRef = useRef(null);
  shownRef.current = {
    php: playerHealth, ohp: opponentHealth, hand: playerHand, deck: playerDeck, pf: playerField, of: opponentField,
  };

  // Leaving a battle mid-game counts as a loss. Leaving through "← Menu" (once
  // the player confirms it, see requestLeave) simply unmounts the board — with
  // no result recorded, a player could bail out of a losing game and keep their
  // win streak intact. Record the loss on unmount, but only for a battle that
  // was actually joined (deckReady) and isn't already resolved (gameOver) — a
  // finished game recorded its own result, and the `deckReady` gate also makes
  // this inert under React 18 StrictMode's mount→unmount→remount in dev, where
  // the opening hand hasn't been dealt yet at the throwaway cleanup.
  const abandonHandledRef = useRef(false);
  // Set when the player confirms leaving the live game (confirmLeave). A
  // practice hand books its walk-away on unmount only then: App also takes
  // the board away when a session arrives under the hand (the guest confirms
  // their address in another tab), and that guest did not walk away.
  const walkedAwayRef = useRef(false);
  // The xp/coins the abandonment loss actually granted, so a bfcache-restored
  // defeat screen can show real figures instead of zeros. `abandonWonRef` is
  // the one walk-away that is a win: a fight already won while its last turn
  // was still being shown (see recordAbandonment).
  const abandonRewardsRef = useRef(null);
  const abandonWonRef = useRef(false);
  // The account this game was dealt for: the owner of the save its deck came
  // from, noted at the deal. Who owns the save now is a different question
  // (saveStillBelongsTo).
  const dealtForRef = useRef(null);
  // Chuck's turn in a fight the server dealt, while the board is still
  // showing it: the parts left to show (beatsOf, fightStory.js), the table and
  // his round as far as they have been shown, and the state it all ends on.
  // That state is fightRef's from the moment End Turn is pressed. `foeActing`
  // is the same fact for the render: it holds the result back until the last
  // blow has been seen, and offers the hurry.
  const foeRunRef = useRef(null);
  const [foeActing, setFoeActing] = useState(false);
  // His round so far, for the chip under the table, once he has done anything.
  const [foeTally, setFoeTally] = useState('');
  // Shows the next part, on this render's closures: the timer that calls it
  // was set by an earlier one.
  const foeBeatRef = useRef(null);
  // When the player last cut his turn short (hurryFoe).
  const hurriedAtRef = useRef(0);
  const dropFoeRun = useCallback(() => {
    foeRunRef.current = null;
    setFoeActing(false);
    setFoeTally('');
  }, []);
  // Set when the battle was over with the save in another account's hands, so
  // nothing of it was booked or sent, for anyone. No defeat is shown for it on
  // a bfcache restore, and nothing books it later.
  const strandedRef = useRef(false);
  const strand = useCallback(() => {
    strandedRef.current = true;
    abandonHandledRef.current = true;
  }, []);
  useEffect(() => {
    // Empty deps + reading the action through getState() means this effect never
    // re-runs, so it only tears down on a genuine unmount — never mid-battle
    // because a dependency changed.
    const recordAbandonment = () => {
      const { gameOver: over, deckReady: ready, playerHealth: shownHp } = liveRef.current;
      if (over || !ready || abandonHandledRef.current) return;
      // A save that has changed hands is not this battle's to book, and
      // whoever is signed in now is not the one who walked away. Nor is a
      // practice hand booked once its guest has an account, unless they said
      // they were leaving it (walkedAwayRef): the account starts without a
      // loss. Past here the save is current, and what is booked is what is
      // still unbooked: a night another tab has booked stays booked
      // (settleDaily books nothing, as nightlyAtStake says).
      const ours = saveStillBelongsTo(dealtForRef.current);
      const signedUp = practiceRef.current && !walkedAwayRef.current
        && useGameStore.getState().ownerUserId !== dealtForRef.current;
      if (!ours || signedUp) {
        strand();
        return;
      }
      // A ladder ticket books the walk-away itself and does not pay the till,
      // the streak or the challenges. A locked deal is replayed; an old
      // client still attests. Either way it is one result.
      //
      // A fight the server dealt can be over before the board has shown it:
      // Chuck's last turn plays out card by card, and the state behind it is
      // already the last one. Nothing is being walked out of then, so what is
      // booked and sent is what happened, a win included.
      const fight = fightRef.current;
      const decided = fight?.phase === 'over';
      const won = decided && fight.winner === 'player';
      const hp = decided ? fight.player.hp : shownHp;
      abandonWonRef.current = won;
      if (settleBrawl(won)) return;
      abandonHandledRef.current = true;
      if (!rewardRef.current.settled) {
        // A fight the server dealt is left the way the Concede button leaves
        // it: the log so far and a concede, replayed there as a loss, so the
        // server's streak (the one that prices the next win) breaks with the
        // local one. Closing the ticket moved only the ticket. A ticket with
        // no fight behind it (a deal that never came) is just closed.
        settleRewardTicket(
          rewardRef.current,
          Boolean(fight?.ticketId),
          (id) => verifyHouseResult(id, decided ? fight.actions : walkAwayLog(fight.actions), dealtForRef.current),
          (id) => closeRewardTicket(id, dealtForRef.current),
        ).catch(() => {});
      }
      settleDaily(won);
      const stats = battleStatsRef.current;
      // The local record persists synchronously through the store — that is what
      // closes the streak exploit even mid-unload. The server syncs are best-effort.
      abandonRewardsRef.current = useGameStore.getState()
        .recordBattleResult(won, stats.damageDealt, stats.healingDone, hp, stats.cardsPlayed, stats.damageTaken, slateRef.current.facts(won));
      // The coins the local save granted. sync_battle_result still takes
      // p_coins_earned so a server that has not applied the grant migration
      // keeps the old credit. Once that migration is on, the argument is
      // discarded and the formula (and a server doubler span) is the grant.
      const abandonCoins = abandonRewardsRef.current?.coinsGain ?? 5;
      // A practice hand is a guest's and stays on this device. It never
      // reaches an account's row, not even one whose session has turned up
      // under the hand: syncBattleResult finds whatever session there is.
      if (practiceRef.current) return;
      syncAccountBattleResult(won, stats.damageDealt, stats.healingDone, abandonCoins, 'Abandon sync failed:', syncLevelToServer);
    };
    // Back/forward-cache restore. pagehide fires when the page ENTERS bfcache
    // too (pagehide listeners never block caching), so the loss above is
    // recorded — and then the browser can restore this exact component state,
    // mid-battle, gameOver still false. Without reconciliation, finishing that
    // restored battle would book a SECOND result for the same game (the
    // game-over effect checks only health). Settle the restored battle as the
    // defeat that was already recorded: setGameOver(true) makes the game-over
    // effect a permanent no-op (it early-returns on gameOver), so one battle
    // can never record twice.
    const onPageShow = (e) => {
      if (!e.persisted || !abandonHandledRef.current) return;
      if (liveRef.current.gameOver) return;
      // A walk-away that booked nothing, because the save had changed hands,
      // has no defeat to show. Nor is the battle played on: all it could book
      // now would land in the other account's save. The board is left. So is
      // one whose walk-away was booked, if the save has changed hands since:
      // the defeat is not the newcomer's to be shown.
      if (strandedRef.current || !saveStillBelongsTo(dealtForRef.current)) {
        clearAllTimeouts();
        onBackToMenuRef.current?.();
        return;
      }
      clearAllTimeouts();
      dropFoeRun();
      setOppQuip(null);
      setPlayerQuip(null);
      const won = abandonWonRef.current;
      setEndQuip(pickQuip(won ? 'oppLoses' : 'oppWins'));
      settleResultCopy(won);
      if (abandonRewardsRef.current) {
        setBattleRewards(rewardsFrom(abandonRewardsRef.current, battleStatsRef.current));
        showLevelUp(abandonRewardsRef.current.progress);
      }
      setWinner(won ? 'player' : 'opponent');
      setGameOver(true);
      setMvp(pickMvp(mvpRef.current));
      setRecap([...recapRef.current]);
    };
    // pagehide covers reload / tab-close / cross-document navigation — the cases
    // where React effect cleanups do NOT run, so the unmount path alone would
    // miss them and a losing game could be dropped (F5) with the streak intact.
    // Battle state is component-local, not persisted, so nothing else records it.
    window.addEventListener('pagehide', recordAbandonment);
    window.addEventListener('pageshow', onPageShow);
    // Unmount — e.g. the "← Menu" SPA button, which does NOT fire pagehide.
    // abandonHandledRef makes the two paths mutually idempotent. A practice
    // hand taken away without the player leaving it ends with nothing booked
    // (walkedAwayRef).
    return () => {
      window.removeEventListener('pagehide', recordAbandonment);
      window.removeEventListener('pageshow', onPageShow);
      if (practiceRef.current && !walkedAwayRef.current) return;
      recordAbandonment();
    };
    // clearAllTimeouts, dropFoeRun, showLevelUp, settleResultCopy and strand
    // are stable useCallbacks (their own dependencies never change), so this
    // still runs once.
  }, [clearAllTimeouts, dropFoeRun, showLevelUp, settleResultCopy, strand]);

  // Giving up a live battle asks first (LeaveBattleDialog). `leaveMode` is
  // which control asked — 'leave' ("← Menu") or 'concede' — or null.
  const [leaveMode, setLeaveMode] = useState(null);
  const onBackToMenuRef = useRef(onBackToMenu);
  onBackToMenuRef.current = onBackToMenu;
  // Stable, and reads the live game through liveRef, so a caller holding it
  // (the ref handle below) never acts on a stale idea of whether the game is
  // still being played.
  const requestLeave = useCallback(() => {
    const { gameOver: over, deckReady: ready } = liveRef.current;
    if (ready && !over) setLeaveMode('leave');
    else onBackToMenuRef.current?.();
  }, []);
  useImperativeHandle(ref, () => ({ requestLeave }), [requestLeave]);
  // The game can end with the question still open — Chuck's turn plays on
  // behind it — and then the result dialog is the only thing to answer.
  useEffect(() => {
    if (gameOver) setLeaveMode(null);
  }, [gameOver]);

  // Player-side emote bubble (Battle Pass emote cosmetics). Mirrors Chuck's
  // quip bubble: decorative and aria-hidden, with the battle log carrying the
  // accessible record of every emote.
  const [playerQuip, setPlayerQuip] = useState(null);
  const playerQuipIdRef = useRef(0);
  const lastEmoteAtRef = useRef(0);
  const sendEmote = (emote) => {
    // Small cooldown so mashing the button can't spam confetti/bubbles.
    const now = Date.now();
    if (now - lastEmoteAtRef.current < 2500) return;
    lastEmoteAtRef.current = now;

    if (emote.effect === 'confetti') {
      celebrate({ particleCount: 90, spread: 75, origin: { y: 0.75 } });
      addToBattleLog(`You fire the confetti cannon. ${OPPONENT_NAME} is unimpressed, and covered in glitter. He'll be finding it for weeks. In places.`);
      return;
    }
    const text = pickQuip('playerEmote', playerQuip?.text ?? null);
    if (!text) return;
    const id = ++playerQuipIdRef.current;
    setPlayerQuip({ id, text, seq: ++speechSeqRef.current });
    addToBattleLog(`🎭 You: "${text}"`);
    safeTimeout(() => {
      setPlayerQuip((q) => (q && q.id === id ? null : q));
    }, 3500);
  };

  const speak = useCallback((pool) => {
    const text = pickQuip(pool, lastQuipRef.current);
    if (!text) return;
    lastQuipRef.current = text;
    const id = ++quipIdRef.current;
    setOppQuip({ id, text, seq: ++speechSeqRef.current });
    // Logged like the player's emotes. The bubble is gone in three seconds
    // and, on a phone, clipped to two lines, so the log is where the whole
    // line stays readable (from md up), and the only place a screen reader
    // hears it: every bubble is aria-hidden.
    addToBattleLog(`🧸 ${OPPONENT_NAME}: "${text}"`);
    // Dismiss via the tracked-timeout system so restart/concede/unmount cancel
    // it; only clear if a newer quip hasn't already replaced this one.
    safeTimeout(() => {
      setOppQuip((q) => (q && q.id === id ? null : q));
    }, 3200);
  }, [safeTimeout, addToBattleLog]);

  // Combat feedback. Each event is a short-lived record of something that
  // just happened on the table — an attacker striking, a card taking a hit or
  // dying, a face hit, a heal or a buff — that the cards and meters turn into
  // a lunge, a shake and flash, a crumple, a floating number (FieldSlot and
  // HealthMeter, through FxContext). Decorative: the battle log and its live
  // region are the accessible record of the same events, and no game state
  // waits on any of it.
  //
  // Each number is given its stack position when it is pushed, from the
  // numbers already live on the same card or face: several in one wave stack
  // instead of overlapping, and a live one never jumps when an older one goes.
  const feltRef = useRef(null);
  const centreRef = useRef(null);
  const boardRef = useRef(null);
  const [fx, setFx] = useState([]);
  const [boardShake, setBoardShake] = useState(null);
  // The round so far. The ref is the same slip, ahead of the render: two moves
  // in one frame are the second card down, not twice the first.
  const [turnSlip, showTurnSlip] = useState(emptySlip);
  const turnSlipRef = useRef(turnSlip);
  const setTurnSlip = useCallback((slip) => {
    turnSlipRef.current = slip;
    showTurnSlip(slip);
  }, []);
  // His round, kept on the chip until this one actually does something.
  const [foeNote, setFoeNote] = useState('');
  const foeSlipRef = useRef(emptySlip());
  const [houseRule, setHouseRule] = useState(STANDARD_RULE);
  const [mvp, setMvp] = useState(null);
  const [recap, setRecap] = useState([]);
  const [replayId, setReplayId] = useState(null);
  // Packed night for this result. Watch it back can open it even when the
  // live replay function still refuses a house log (it has not been redeployed).
  const [replayLog, setReplayLog] = useState(null);
  const mvpRef = useRef({});
  const recapRef = useRef([]);
  const [aimId, setAimId] = useState(null);
  const fxIdRef = useRef(0);
  const shakeGen = useRef(0);
  const pushFx = useCallback((events) => {
    if (!events.length) return;
    const wave = strongestShake(events);
    if (wave) {
      const gen = ++shakeGen.current;
      setBoardShake(wave.shake);
      pulseImpact(wave.impact, {
        reduced: motionReduced(),
        enabled: useGameStore.getState().hapticsEnabled,
      });
      safeTimeout(() => {
        if (shakeGen.current === gen) setBoardShake(null);
      }, 420);
    }
    const withIds = events.map((e) => ({ ...e, id: ++fxIdRef.current }));
    setFx((prev) => {
      const next = new Map();
      for (const e of prev) {
        if (!e.text) continue;
        const key = e.card ?? `face:${e.face}`;
        next.set(key, Math.max(next.get(key) ?? 0, e.stack + 1));
      }
      return [...prev, ...withIds.map((e) => {
        if (!e.text) return { ...e, stack: 0 };
        const key = e.card ?? `face:${e.face}`;
        const stack = next.get(key) ?? 0;
        next.set(key, stack + 1);
        return { ...e, stack };
      })];
    });
    const ids = new Set(withIds.map((e) => e.id));
    safeTimeout(() => setFx((prev) => prev.filter((e) => !ids.has(e.id))), FX_MS);
  }, [safeTimeout]);


  // Battle callouts stay up as long as they take to read, not Radix's flat five
  // seconds: a toast parked on the table's centre line for 5 s sits through
  // the next play, while the rule explanations ("Still finding the floor —
  // …") run to twenty words and are not written to the battle log, so cutting
  // every toast to one short duration lost them. About 55 ms a character plus
  // a second to notice, between 2.6 s and 7 s.
  const { toast: notify, dismiss: dismissToasts } = useToast();
  const toast = useCallback((t) => {
    const chars = `${t.title ?? ''} ${t.description ?? ''}`.length;
    return notify({ duration: Math.min(7000, Math.max(2600, 1000 + 55 * chars)), ...t });
  }, [notify]);

  // Asking whether to leave retires any open callout. Toasts sit above every
  // dialog, and on a phone on the centre line, which is where the leave
  // dialog's medallion and title land: a refusal ("Still finding the floor —
  // …"), often the very thing that makes a player give up, otherwise sat on
  // the question for up to 7 s. Here rather than in each control that opens
  // it, so a caller of requestLeave from outside the board is covered too.
  useEffect(() => {
    if (leaveMode) dismissToasts();
  }, [leaveMode, dismissToasts]);

  // From md up a battle toast docks at the top of the log column (index.css),
  // and the log steps down to make room for it instead of lying under it: the
  // toasts left are mostly rule explanations, which are not logged, and
  // docked over the log they hid exactly its newest lines. The height is the
  // toast list's own, measured, so the room always matches what is showing.
  const [toastRoom, setToastRoom] = useState(0);
  useEffect(() => {
    const list = document.querySelector('.toast-viewport');
    if (!list || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setToastRoom(Math.round(list.getBoundingClientRect().height)));
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  // The banner across the felt: "Your turn" / "Chuck's turn" at each turn
  // boundary and at the start of a game, so the hand-over reads at a glance,
  // and "Last call" the once a game the house lights come up. Decorative (the
  // log announces both) and never in the way of a tap. Cleared at game over,
  // when the result dialog takes the table.
  //
  // One banner at a time. Last call outranks a turn banner it meets: the
  // wave that takes a side to its last points is followed 500 ms later by the
  // next turn's "Your turn", which used to be the only thing on the felt, so
  // each waits for the other's 1.3 s to end instead of cutting it short. A
  // turn banner is still replaced by the next turn's at once.
  const [banner, setBanner] = useState(null);
  const bannerIdRef = useRef(0);
  // When the turn banner, and the last-call banner (up or waiting), end.
  const turnBannerEndsRef = useRef(0);
  const lastCallBannerEndsRef = useRef(0);
  useEffect(() => {
    if (gameOver) {
      turnBannerEndsRef.current = 0;
      lastCallBannerEndsRef.current = 0;
      setBanner(null);
      return undefined;
    }
    if (!deckReady) return undefined;
    const id = ++bannerIdRef.current;
    // A turn boundary retires the last turn's callouts: on phones a toast
    // shares the centre line with the banner and would sit on top of it.
    dismissToasts();
    const timers = [];
    const show = () => {
      setBanner({
        id,
        turn: currentTurn,
        text: boardLine(currentTurn === 'player' ? 'bannerPlayer' : 'bannerChuck'),
      });
      turnBannerEndsRef.current = Date.now() + BANNER_MS;
      timers.push(setTimeout(() => setBanner((b) => (b?.id === id ? null : b)), BANNER_MS));
    };
    const wait = lastCallBannerEndsRef.current - Date.now();
    if (wait > 0) timers.push(setTimeout(show, wait));
    else show();
    return () => {
      timers.forEach(clearTimeout);
      // Gone with its run, so a banner waiting out a last call is not left
      // standing from the run before, and a replaced one does not hold up
      // the next.
      turnBannerEndsRef.current = 0;
      setBanner((b) => (b?.id === id ? null : b));
    };
  }, [currentTurn, deckReady, gameOver, dismissToasts, boardLine]);

  // Last call. The first time either side is down to LAST_CALL_HP or fewer
  // (lastCall.js), once a game: the room lights up (data-last-call on the
  // board, which index.css answers with .house-lights and the lamp over the
  // felt), the log says so (it is the accessible record: every light and the
  // banner are aria-hidden), the banner comes up, and Chuck says a line
  // from his lastCall pool. `lastCallRef` is the game it fired in, so a new
  // game (gameId) is a new night.
  const [lastCall, setLastCall] = useState(false);
  const lastCallRef = useRef(null);
  const lastCallSpokeRef = useRef(null);
  const raiseLastCallBanner = useCallback(() => {
    // After a turn banner that is up, never over it.
    const wait = Math.max(0, turnBannerEndsRef.current - Date.now());
    const id = ++bannerIdRef.current;
    lastCallBannerEndsRef.current = Date.now() + wait + BANNER_MS;
    const show = () => {
      setBanner({ id, lastCall: true });
      safeTimeout(() => setBanner((b) => (b?.id === id ? null : b)), BANNER_MS);
    };
    if (wait > 0) safeTimeout(show, wait);
    else show();
  }, [safeTimeout]);
  useEffect(() => {
    const due = lastCallDue({
      gameId, firedIn: lastCallRef.current, deckReady, gameOver, playerHealth, opponentHealth,
    });
    if (!due) return;
    lastCallRef.current = gameId;
    // The commit it spoke in, so oppNearDeath (below, the later effect, which
    // would otherwise replace this bubble) can stand aside for it.
    lastCallSpokeRef.current = { gameId, playerHealth, opponentHealth };
    setLastCall(true);
    addToBattleLog(lastCallLog(due.side, due.hp));
    raiseLastCallBanner();
    // Chuck gloats when the player is the one down, and bluffs when he is. He
    // waits for the banner to clear: it sits on the felt's centre line, where
    // his bubble is, and covered half of what he said for a second.
    const pool = due.side === 'opponent' ? 'lastCallChuckDown' : 'lastCall';
    const hold = Math.max(0, lastCallBannerEndsRef.current - Date.now());
    if (hold > 0) safeTimeout(() => speak(pool), hold);
    else speak(pool);
  }, [gameId, deckReady, gameOver, playerHealth, opponentHealth, addToBattleLog, raiseLastCallBanner, safeTimeout, speak]);

  // While a battle is in play, notifications move off the turn controls (see
  // index.css): in their usual corner they covered the controls on desktop
  // and Chuck's health on phones. At game over any open toast is dismissed
  // rather than left to jump back to that corner over the result dialog,
  // which says everything anyway.
  useEffect(() => {
    if (gameOver) {
      // The board stays mounted under the result dialog, so Play Again is not
      // the only end of a fight. A model line still in flight must not land
      // on the finished log.
      retireBooth();
      dismissToasts();
      // Game over cancels every tracked timer, these effects' removal among
      // them, so they would otherwise stay drawn under the result dialog.
      setFx([]);
      return undefined;
    }
    const root = document.documentElement;
    root.dataset.screen = 'battle';
    return () => { delete root.dataset.screen; };
  }, [gameOver, dismissToasts]);

  // Play sound helper
  const playSound = useCallback((soundName) => {
    playSoundEffect(soundName, storeSoundEnabled);
  }, [storeSoundEnabled]);

  // Tells what just happened (fightStory.js): the log first, which is the
  // record and what a screen reader hears, then the numbers, the sound and
  // whatever Chuck makes of it. Every move comes through here, whichever rules
  // the fight is on, so a blow reads the same in both.
  const tellBoard = useCallback((told) => {
    told.lines.forEach(addToBattleLog);
    pushFx(told.fx);
    told.sounds.forEach(playSound);
    told.mvp.forEach((hit) => { mvpRef.current = tallyMvp(mvpRef.current, hit); });
    told.recap.forEach((line) => { recapRef.current = pushRecap(recapRef.current, line); });
    // A card with a rule gets the ability callout, which names the rule it
    // brings; it clears any toast left over from earlier in the turn, which
    // would otherwise stack on it on the table's centre line. A plain card
    // gets nothing more: the card landing on the table is the news, and the
    // log records it (and is what a screen reader hears), so a "Card Played"
    // toast on every play only repeated both. One timer for the callout: an
    // earlier play's would otherwise take a later callout down early.
    if (told.popup) {
      dismissToasts();
      setShowAbilityPopup(told.popup);
      clearTimeout(abilityTimerRef.current);
      abilityTimerRef.current = safeTimeout(() => setShowAbilityPopup(null), 1500);
    }
    if (told.toast) toast(told.toast);
    if (told.party) celebrate(told.party);
    if (told.speak) speak(told.speak);
  }, [addToBattleLog, pushFx, playSound, dismissToasts, toast, speak, safeTimeout]);

  // Shuffle deck helper
  const shuffleDeck = (deck) => {
    const shuffled = [...deck];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  };

  // The difficulty this game was dealt at: Chuck's energy budget reads it
  // all game, so a change in Settings applies from the next deal.
  const dealtDifficultyRef = useRef('normal');

  // What the fight log (src/lib/fightLog.js) keeps about this fight, whichever
  // way it ends. Through a ref, because the walk-away asks from an effect that
  // never re-runs. `gaveUpAt` is the health a concede was made at, since the
  // defeat it is settled as has none left.
  const slateRef = useRef({ deck: null, gaveUpAt: null });
  slateRef.current.facts = (won) => {
    // A fight the server dealt can be over while Chuck's last turn is still
    // being shown. What is filed is how it ended, not how far the board had got.
    const over = fightRef.current?.phase === 'over';
    const conceded = slateRef.current.gaveUpAt !== null;
    const health = conceded ? slateRef.current.gaveUpAt : over ? fightRef.current.player.hp : playerHealth;
    return {
      mode: brawlRef.current ? 'ladder' : dailyRef.current ? 'nightly' : practiceRef.current ? 'practice' : 'house',
      difficulty: brawlRef.current ? null : dealtDifficultyRef.current,
      rule: houseRule.id,
      turns: turnCount,
      health,
      bear: pickMvp(mvpRef.current)?.name,
      deck: slateRef.current.deck,
      // Health left on a loss is a fight they walked out of, unless the bar
      // shut on it first (HOUSE_MAX_TURNS): the house gives that one to Chuck.
      quit: !won && health > 0 && (conceded || !over),
    };
  };

  // Deal. From a snapshot of the deck and the difficulty taken here, and once
  // per game (gameId), never again until Play Again or the next battle. It
  // used to depend on the store's currentDeck, and every rehydrate — each
  // focus and each return to the tab, see useRehydrateOnFocus — puts a newly
  // parsed array there: one alt-tab re-dealt the game in progress, with a new
  // hand, a new crew for Chuck at full HP and the log restarted, while the
  // table and the turn stayed as they were.
  useEffect(() => {
    let cancel = false;
    (async () => {
    barRef.current = { playerCut: 0, opponentCut: 0, playerTab: 0, opponentTab: 0 };
    fightRef.current = null;
    fightIdRef.current = newFightId();
    const pendingOwner = useGameStore.getState().ownerUserId;
    if (!practiceRef.current) {
      const previousSettle = rewardRef.current.settled;
      await flushPendingReports(pendingOwner, {
        openTicket: async () => {
          // A fallback win still recording its pack-win is not on the house
          // queue. Issuing now would close that ticket before the redeem.
          if (previousSettle && !(await endsWithin(Promise.resolve(previousSettle).catch(() => {}), FALLBACK_WAIT_MS))) {
            return null;
          }
          return issueFallbackHouseTicket(
            practiceRef.current ? 'practice' : 'house', pendingOwner,
          );
        },
      });
    }
    if (cancel) return;
    // A recording left over goes first. Only a finished battle takes its own,
    // so one that was left, taken away or stranded is still there, and a fight
    // the server deals starts none: it would add its plays to the old one and
    // send that in as its replay. Every fight begins here, however the last
    // one ended.
    takeHouseTape();
    takeBoardTape();
    const { currentDeck, difficulty: aiDifficulty, ownerUserId } = useGameStore.getState();
    dealtForRef.current = ownerUserId;
    const brawlSpec = brawlRef.current;
    const ruleNow = (dailyRef.current || brawlSpec) ? STANDARD_RULE : readHouseRule();
    let issued = null;
    const committed = cardsForDeck(currentDeck);
    Object.assign(slateRef.current, { deck: committed.map((card) => card.id), gaveUpAt: null });
    if (!brawlSpec) {
      issued = await armRewardTicket(
        rewardRef.current,
        practiceRef.current ? 'practice' : 'house',
        () => requestVerifiedHouseDeal({
          kind: practiceRef.current ? 'practice' : 'house',
          player_ids: committed.map((card) => card.id),
          difficulty: aiDifficulty,
          rule: ruleNow.id,
          nightly: dailyRef.current?.key || null,
        }, ownerUserId),
      );
    } else if (brawlSpec.matchId) {
      issued = await armRewardTicket(
        rewardRef.current,
        'ladder',
        () => requestVerifiedHouseDeal({
          kind: 'ladder',
          match_id: brawlSpec.matchId,
          player_ids: committed.map((card) => card.id),
        }, ownerUserId),
      );
    }
    if (cancel) return;
    if (rewardRef.current.current) {
      rewardRef.current.current.battlesBefore = await snapshotBattles(ownerUserId);
    }
    if (cancel) return;
    // The brawl is over already: its result had been waiting to be sent, and
    // went ahead of this deal, or it was finished in another tab. Nothing
    // played here could count, so nothing is dealt and nothing is reported.
    if (brawlSpec && issued?.reason === 'match') {
      brawlSettledRef.current = true;
      abandonHandledRef.current = true;
      brawlSpec.onOver?.();
      return;
    }
    if (issued?.seed != null && issued?.deal?.opponent_ids && issued?.deal?.player_ids) {
      const known = new Map([...ALL_CARDS, ...OPPONENT_GOONS, BOSS_CARD].map((card) => [String(card.id), card]));
      const playerCards = issued.deal.player_ids.map((id) => known.get(String(id))).filter(Boolean);
      const opponentCards = issued.deal.opponent_ids.map((id) => known.get(String(id))).filter(Boolean);
      if (playerCards.length === issued.deal.player_ids.length && opponentCards.length === issued.deal.opponent_ids.length) {
        const nightly = issued.deal.modifier ? MODIFIERS.find((row) => row.id === issued.deal.modifier) || null : null;
        const dealt = [];
        const fight = createHouseFight({
          seed: issued.seed,
          playerCards,
          opponentCards,
          difficulty: issued.deal.difficulty,
          ruleId: issued.deal.rule,
          nightly,
          // A deal locked by the function before engine versions has no
          // engine field. That fight was dealt on the old table, so it plays
          // engine 1, the same version the verifier replays it on.
          engine: engineFromDeal(issued.deal.engine),
          events: dealt,
        });
        fight.ticketId = issued.ticket_id;
        fight.verifiedLadder = Boolean(brawlSpec) && ladderResultPath(issued.deal) === 'verify';
        // The original deal ids, kept on the fight so a finished night can be
        // packed for "Watch it back". applyHouseIntent clones every key.
        fight.lockedDeal = issued.deal;
        fightRef.current = fight;
        consumeHouseDeal();
        mvpRef.current = {};
        setMvp(null);
        setRecap([]);
        recapRef.current = [];
        setPlayerMomentum(0);
        const coach = useGameStore.getState();
        if (coach.coachNextFight) useGameStore.setState({ coachNextFight: false });
        const ghost = Boolean(brawlSpec);
        setCoachArmed(coachDue({ save: coach, ghost }));
        dealtDifficultyRef.current = ghost ? 'normal' : (issued.deal.difficulty || aiDifficulty);
        const crewName = ghost ? (brawlSpec.label || 'a saved deck') : (issued.deal.crew || 'the crew');
        setHouseRule(nightly ? STANDARD_RULE : houseRuleById(issued.deal.rule));
        setPlayerHealth(fight.player.hp);
        setOpponentHealth(fight.opponent.hp);
        setOpponentMaxHealth(fight.opponent.maxHp);
        setPlayerEnergy(fight.player.energy);
        setPlayerHand(fight.player.hand);
        setPlayerDeck(fight.player.deck);
        setPlayerField(fight.player.field);
        setOpponentField(fight.opponent.field);
        setOpponentDeck(fight.opponent.deck);
        playerFatigueRef.current = 0;
        opponentFatigueRef.current = 0;
        setPlayerFatigue(0);
        setOpponentFatigue(0);
        setMulliganPicks(new Set());
        setMulliganOpen(true);
        setDeckReady(false);
        setTurnSlip(emptySlip());
        setFoeNote('');
        const intro = [ghost
          ? `${brawlSpec.rivalName || 'A rival'} stepped out. The deck stayed. Still warm.`
          : `${OPPONENT_NAME} slams his deck on the table with ${crewName} at his back. Difficulty: ${(issued.deal.difficulty || aiDifficulty).toUpperCase()} ${crewTaunt(crewName)}`];
        if (!ghost && !nightly) intro.push(mindLine(issued.deal.difficulty || aiDifficulty));
        if (!ghost && issued.deal.rule && issued.deal.rule !== 'standard') {
          const rule = houseRuleById(issued.deal.rule);
          if (rule.blurb) intro.push(rule.blurb);
        }
        if (ghost) {
          const greeting = tauntLine(brawlSpec.greeting);
          if (greeting) intro.push(greeting);
        }
        intro.push(...tellAll(dealt).lines);
        if (nightly) intro.push(`${nightly.name}. ${nightly.rules}`);
        startBattleLog(intro);
        speak(startPoolFor(new Date()));
        addToBattleLog('Your turn. Make it hurt.');
        noteBooth(addToBattleLog, lastBoothRef);
        return;
      }
      // Cards this copy of the game does not know. The next board asks afresh.
      consumeHouseDeal();
      if (brawlSpec && ladderResultPath(issued.deal) === 'verify') {
        verifyHouseResult(issued.ticket_id, [{ t: 'mulligan', toss: [] }, { t: 'concede' }], ownerUserId).catch(() => {});
        brawlSettledRef.current = true;
        abandonHandledRef.current = true;
        startBattleLog(['The deck would not lock. The fight is a loss.']);
        return;
      }
      closeRewardTicket(issued.ticket_id, ownerUserId).catch(() => {});
      rewardRef.current.current?.holdId(null);
    }
    if (cancel) return;
    // The verified deal did not land. Open a ticket with no locked deal so
    // this fight can still be counted: the previous locked ticket would
    // otherwise stay the latest row, and the account would write nothing.
    // The table does not wait on that ticket; settlement does.
    if (!brawlSpec) {
      armFallbackTicket(
        rewardRef.current,
        () => issueFallbackHouseTicket(practiceRef.current ? 'practice' : 'house', ownerUserId),
      );
    }
    // No locked deal. A saved deck is piloted at normal on the live engine
    // (version 2: energy, fatigue onset, and the swing cap below), whatever
    // the player has Chuck set to. A locked ticket never reaches here.
    dealtDifficultyRef.current = brawlSpec ? 'normal' : aiDifficulty;
    // Build player deck from store's currentDeck (card IDs mapped to ALL_CARDS)
    const playerDeckCards = currentDeck
      .map(cardId => ALL_CARDS.find(c => c.id === cardId))
      .filter(Boolean)
      .map((card, idx) => ({ ...card, instanceId: `p-${card.id}-${idx}` }));

    // Fallback if no deck is set — the starter ten, resolved from ALL_CARDS
    // by name so ids, stats, rarities (and shipped card art) stay canonical.
    const starterNames = [
      "Shitstarter Ted", "Shit-Talk Sally", "Honey Trap", "Emergency Fluff Job",
      "Shiv-in-a-Pillow", "Chokehold Cuddles", "Peeping Pete", "Honey on the Rocks",
      "The F-Bomb", "Restraining-Order Randy",
    ];
    const deckToUse = playerDeckCards.length >= 5
      ? playerDeckCards
      : starterNames
          .map(name => ALL_CARDS.find(c => c.name === name))
          .filter(Boolean)
          .map((card, idx) => ({ ...card, instanceId: `p-${card.id}-${idx}` }));

    const initialPlayerDeck = shuffleDeck(deckToUse);

    // A nightly fight brings its own crew and its own rules. A normal fight
    // still rolls a fresh crew scaled by the difficulty it was dealt at.
    const spec = dailyRef.current;
    let opponentCards;
    let crewName;
    let healthMod = 0;
    let faceHp = 30;
    if (spec) {
      const bump = spec.modifier.opponentAttack || 0;
      opponentCards = spec.deck.map((card, idx) => ({
        ...card,
        instanceId: `d-${card.id}-${idx}`,
        ...(bump && card.type === 'action' ? { attack: card.attack + bump } : {}),
      }));
      crewName = spec.crewName;
    } else if (brawlSpec?.cards?.length) {
      opponentCards = brawlSpec.cards.map((card, idx) => ({
        ...card,
        instanceId: card.instanceId || `g-${card.id}-${idx}`,
      }));
      crewName = brawlSpec.label || 'a saved deck';
      const asked = Number(brawlSpec.faceHp);
      faceHp = Number.isInteger(asked) && asked >= 1 && asked <= 30 ? asked : 30;
    } else {
      const built = buildOpponentDeck(aiDifficulty);
      opponentCards = built.cards;
      crewName = built.crewName;
      healthMod = OPPONENT_HEALTH_MOD_BY_DIFFICULTY[aiDifficulty] ?? 0;
    }

    const rule = (spec || brawlSpec) ? STANDARD_RULE : readHouseRule();
    let initialOpponentDeck = shuffleDeck(opponentCards);
    if (rule.boss) {
      initialOpponentDeck = [{ ...BOSS_CARD, instanceId: 'o-boss' }, ...initialOpponentDeck.slice(0, 7)];
    }
    // The opener is a card that sits on a table. Whatever the shuffle put first
    // is not always one (a nightly crew and a ghost deck both hold heals and
    // draws), and a special set on his table is a card with no health that
    // nothing can clear.
    const opening = openerFirst(initialOpponentDeck);
    initialOpponentDeck = opening.deck;

    setHouseRule(rule);
    mvpRef.current = {};
    recapRef.current = [];
    setMvp(null);
    setRecap([]);
    const startHp = (spec?.modifier.startingHealth ?? 30) + rule.hp;
    const opponentHp = brawlSpec?.cards?.length ? faceHp : startHp + healthMod + rule.chuckHp;
    setPlayerHealth(startHp);
    setOpponentHealth(opponentHp);
    setOpponentMaxHealth(opponentHp);
    setPlayerEnergy(playerEnergyForTurn(1, { modifier: spec?.modifier, rule }));

    const playerInitialHand = initialPlayerDeck.slice(0, 5);
    const playerRemainingDeck = initialPlayerDeck.slice(5);
    beginHouseTape({
      kind: brawlSpec ? 'ghost' : 'house',
      seed: 1,
      deckA: initialPlayerDeck.map((card) => card.id),
      deckB: initialOpponentDeck.map((card) => card.id),
      names: [useGameStore.getState().playerName || 'You', brawlSpec?.rivalName || OPPONENT_NAME],
      rules: { id: rule.id, hp: rule.hp || 0, energy: rule.energy || 0, damage: rule.damage || 0 },
    });

    setPlayerHand(playerInitialHand);
    setPlayerDeck(playerRemainingDeck);

    // Chuck's opener is summoning-sick too, so neither side swings on its
    // first turn. Without this the rule is lopsided: the player's turn-1 play
    // has to sit still while the opener — placed before the game even starts —
    // hits it for free, handing Chuck first blood every single game.
    const { opener } = opening;
    // With no opener the whole deck is still to be drawn: slicing one off would
    // drop a card from the game.
    const mulled = mulliganOpponentDeck(opener ? initialOpponentDeck.slice(1) : initialOpponentDeck);
    setOpponentField(opener ? [{ ...withHp(opener), summoningSick: true }] : []);
    setOpponentDeck(mulled.deck);
    // The replay of a fight the board dealt is the table that was shown.
    // A locked deal already has the house engine's own log.
    if (!brawlSpec) {
      beginBoardTape({
        hand: playerInitialHand,
        deck: playerRemainingDeck,
        foeField: opener ? [{ ...withHp(opener), summoningSick: true }] : [],
        foeDeck: mulled.deck,
        php: startHp,
        ohp: opponentHp,
        energy: playerEnergyForTurn(1, { modifier: spec?.modifier, rule }),
      });
    }

    playerFatigueRef.current = 0;
    opponentFatigueRef.current = 0;
    setPlayerFatigue(0);
    setOpponentFatigue(0);
    setLogOpen(false);
    setMulliganPicks(new Set());
    setMulliganOpen(true);
    setDeckReady(false);
    // The coach is for the first two fights, or the one How to play just
    // asked for. Read here, at the deal. coachNextFight is this fight only,
    // and it is not part of the save.
    const coach = useGameStore.getState();
    if (coach.coachNextFight) useGameStore.setState({ coachNextFight: false });
    setCoachArmed(coachDue({ save: coach, ghost: Boolean(brawlSpec) }));

    // A fresh log at every deal, rather than appending to whatever is there.
    // Everything above replaces state, so this effect can run twice and end
    // the same — and in development it does: StrictMode mounts, unmounts and
    // remounts, and appending showed the intro twice, the first copy naming
    // a crew from the throwaway deal that is not the one in play. (The two
    // lines after it append to that fresh log, so a second run still ends
    // with one copy of each.) Chuck's opening line goes between the intro and
    // the hand-over, in the order it is said.
    setTurnSlip(emptySlip());
    setFoeNote('');
    const intro = [brawlSpec
      ? `${brawlSpec.rivalName || 'A rival'} stepped out. The deck stayed. Still warm.`
      : `${OPPONENT_NAME} slams his deck on the table with ${crewName} at his back. Difficulty: ${aiDifficulty.toUpperCase()} ${crewTaunt(crewName)}`];
    // Chuck's mood is his. A ghost fight is someone else's deck, so it gets their greeting instead.
    if (!brawlSpec) intro.push(mindLine(aiDifficulty));
    if (!brawlSpec && rule.id !== 'standard') intro.push(rule.blurb);
    const greeting = brawlSpec ? tauntLine(brawlSpec.greeting) : null;
    if (greeting) intro.push(greeting);
    if (mulled.tossed > 0) intro.push(mulliganOpponentLine(OPPONENT_NAME, mulled.tossed));
    if (spec) intro.push(`${spec.modifier.name}. ${spec.modifier.rules}`);
    startBattleLog(intro);
    // The clock is read here, once, at the deal: a battle begun between
    // midnight and five in the morning opens differently, and one that runs
    // past the hour does not change its mind.
    speak(startPoolFor(new Date()));
    addToBattleLog('Your turn. Make it hurt.');
    noteBooth(addToBattleLog, lastBoothRef);
    // The draw waits on the mulligan. deckReady is set when they keep or swap.
    })();
    return () => { cancel = true; retireBooth(); };
  }, [startBattleLog, addToBattleLog, gameId, speak, setTurnSlip]);

  // Check for game over. Opponent death is checked first so that a simultaneous
  // lethal (both reach 0 in the same commit) counts as a win for the player who
  // dealt it, rather than an unconditional loss.
  useEffect(() => {
    if (gameOver || strandedRef.current) return;
    // Chuck's turn is still being shown. A trap can take him to nothing and
    // his own tab stand him back up, so the points on the way are not the
    // result; the last ones are (endFoeRun).
    if (foeActing) return;
    if (opponentHealth > 0 && playerHealth > 0) return;
    // The save has changed hands since the deal. A result no save recorded is
    // not shown, any more than it is after a walk-away (see onPageShow): the
    // board is left.
    if (!saveStillBelongsTo(dealtForRef.current)) {
      clearAllTimeouts();
      strand();
      onBackToMenuRef.current?.();
      return;
    }
    if (opponentHealth <= 0) {
      clearAllTimeouts(); // cancel any queued opponent-turn steps
      setGameOver(true);
      setMvp(pickMvp(mvpRef.current));
      setRecap([...recapRef.current]);
      const tape = takeHouseTape();
      seeBoard({ ...shownRef.current, php: playerHealth, ohp: opponentHealth });
      noteBoard({ t: 'end', s: 'a' });
      const names = [useGameStore.getState().playerName || 'You', brawlRef.current?.rivalName || OPPONENT_NAME];
      const compiled = fightRef.current?.lockedDeal
        ? packHouseLog({
          seed: fightRef.current.seed,
          engine: fightRef.current.engine,
          deal: fightRef.current.lockedDeal,
          names,
          kind: brawlRef.current ? 'ghost' : 'house',
          actions: fightRef.current.actions || [],
        })
        : (packBoardTape(takeBoardTape(), { names, kind: 'house' }) || compileTape(tape));
      if (compiled) {
        setReplayLog(compiled);
        saveReplay(compiled).then((saved) => { if (saved?.id) setReplayId(saved.id); });
      }
      setWinner('player');
      settleDaily(true);
      setOppQuip(null);
      setPlayerQuip(null); // its dismiss timer was just cancelled by clearAllTimeouts
      setEndQuip(pickQuip('oppLoses'));
      settleResultCopy(true);
      playSound('victory');

      // The ladder takes the finish. A locked deal is replayed; an old client
      // still attests. Neither pays the till, the streak or the challenges.
      if (settleBrawl(true)) {
        setBattleRewards(rewardsFrom(null, battleStatsRef.current));
      } else {
        // Record victory — store handles XP and coin rewards
        const result = recordBattleResult(
          true,
          battleStatsRef.current.damageDealt,
          battleStatsRef.current.healingDone,
          playerHealth,
          battleStatsRef.current.cardsPlayed,
          battleStatsRef.current.damageTaken,
          slateRef.current.facts(true)
        );
        settleRewardTicket(
          rewardRef.current,
          true,
          (id) => (fightRef.current?.ticketId
            ? verifyHouseResult(id, fightRef.current?.actions || [], dealtForRef.current)
            : syncPackWin(id, undefined, dealtForRef.current)),
          (id) => closeRewardTicket(id, dealtForRef.current),
        ).catch(() => {});
        settleOneMore(true);
        const { coinsGain } = result;
        setBattleRewards(rewardsFrom(result, battleStatsRef.current));
        showLevelUp(result.progress);

        // Sync to server (fire and forget - don't block UI). Not a practice
        // hand: it stays on this device (see recordAbandonment).
        if (!practiceRef.current) {
          syncAccountBattleResult(
            true, battleStatsRef.current.damageDealt, battleStatsRef.current.healingDone, coinsGain, 'Battle sync failed:',
            syncLevelToServer,
          );
          // recordBattleResult ran addXP synchronously, so the store level/xp are
          // now current. Push them so the leaderboard's rival rows stop reading as
          // Level 1 (players.experience is otherwise never written).
        }
      }

      // Victory confetti
      celebrate({
        particleCount: 150,
        spread: 100,
        origin: { y: 0.6 },
        colors: ['#fbbf24', '#f59e0b', '#fde68a', '#a855f7', '#38bdf8'],
      });
      // No result toast, here or on a defeat: the game-over dialog announces
      // the result (it is labelled Victory / Defeat), and a toast only landed
      // on top of it saying the same thing.
    } else if (playerHealth <= 0) {
      clearAllTimeouts(); // cancel any queued opponent-turn steps
      setGameOver(true);
      setMvp(pickMvp(mvpRef.current));
      setRecap([...recapRef.current]);
      const lostTape = takeHouseTape();
      seeBoard({ ...shownRef.current, php: playerHealth, ohp: opponentHealth });
      noteBoard({ t: 'end', s: 'a' });
      const lostNames = [useGameStore.getState().playerName || 'You', brawlRef.current?.rivalName || OPPONENT_NAME];
      const lostLog = fightRef.current?.lockedDeal
        ? packHouseLog({
          seed: fightRef.current.seed,
          engine: fightRef.current.engine,
          deal: fightRef.current.lockedDeal,
          names: lostNames,
          kind: brawlRef.current ? 'ghost' : 'house',
          actions: fightRef.current.actions || [],
        })
        : (packBoardTape(takeBoardTape(), { names: lostNames, kind: 'house' }) || compileTape(lostTape));
      if (lostLog) {
        setReplayLog(lostLog);
        saveReplay(lostLog).then((saved) => { if (saved?.id) setReplayId(saved.id); });
      }
      setWinner('opponent');
      settleDaily(false);
      setOppQuip(null);
      setPlayerQuip(null); // its dismiss timer was just cancelled by clearAllTimeouts
      setEndQuip(pickQuip('oppWins'));
      settleResultCopy(false);
      playSound('defeat');

      if (settleBrawl(false)) {
        setBattleRewards(rewardsFrom(null, battleStatsRef.current));
      } else {
        // Record defeat — store now handles consolation coins internally
        const result = recordBattleResult(
          false,
          battleStatsRef.current.damageDealt,
          battleStatsRef.current.healingDone,
          playerHealth,
          battleStatsRef.current.cardsPlayed,
          0,
          slateRef.current.facts(false)
        );
        settleRewardTicket(
          rewardRef.current,
          Boolean(fightRef.current?.ticketId),
          (id) => verifyHouseResult(id, fightRef.current?.actions || [], dealtForRef.current),
          (id) => closeRewardTicket(id, dealtForRef.current),
        ).catch(() => {});
        settleOneMore(false);
        const { coinsGain } = result;
        setBattleRewards(rewardsFrom(result, battleStatsRef.current));
        showLevelUp(result.progress);

        // Sync to server (fire and forget - don't block UI). Not a practice
        // hand: it stays on this device (see recordAbandonment).
        if (!practiceRef.current) {
          syncAccountBattleResult(
            false, battleStatsRef.current.damageDealt, battleStatsRef.current.healingDone, coinsGain, 'Battle sync failed:',
            syncLevelToServer,
          );
          // Keep the server level/xp current even on a loss (a loss still grants XP).
        }
      }
    }
  }, [playerHealth, opponentHealth, gameOver, foeActing, playSound, recordBattleResult, clearAllTimeouts, showLevelUp, settleResultCopy, settleOneMore, strand]);

  // Chuck starts sweating when he's nearly unstuffed — once per game.
  useEffect(() => {
    if (gameOver) return;
    if (nearDeathDue({
      gameId, quipped: nearDeathQuippedRef.current, gameOver, playerHealth, opponentHealth,
      lastCallSpoke: lastCallSpokeRef.current,
    })) {
      // Last call, spoken in this commit, wins (see nearDeathDue).
      nearDeathQuippedRef.current = true;
      speak('oppNearDeath');
    }
  }, [opponentHealth, playerHealth, gameId, gameOver, speak]);

  useEffect(() => {
    if (!gameOver || !coachArmed) return;
    setCoachArmed(false);
    markFirstFightSeen();
  }, [gameOver, coachArmed, markFirstFightSeen]);

  // Handle draw phase. The draw mutates playerDeck/playerHand — this effect's
  // own dependencies — so without a per-turn guard it re-fires during the
  // 500ms draw window and keeps drawing until the phase flips (draining the
  // deck; and StrictMode's double-invoke would add the same card twice,
  // producing duplicate hand keys). The ref guarantees exactly one draw per
  // turn per game.
  const lastDrawRef = useRef(null);
  useEffect(() => {
    if (!deckReady || currentTurn !== 'player' || gameOver || phase !== 'draw') return;

    const drawKey = `${gameId}-${turnCount}`;
    if (lastDrawRef.current === drawKey) return;
    lastDrawRef.current = drawKey;

    const spec = dailyRef.current;
    const clock = fatigueDue({
      deckEmpty: playerDeck.length === 0,
      turn: turnCount,
      nightlyFrom: spec?.modifier.fatigueFromTurn,
      profileFrom: difficultyProfile(HOUSE_ENGINE_VERSION, dealtDifficultyRef.current).fatigueFromTurn,
    });
    let fatigueHit = 0;
    if (clock) {
      const amount = fatigueForEmptyDraw(playerFatigueRef.current);
      fatigueHit = amount;
      playerFatigueRef.current = amount;
      setPlayerFatigue(amount);
      setPlayerHealth((prev) => Math.max(0, prev - amount));
      battleStatsRef.current.damageTaken += amount;
      battleStatsRef.current.fatigueTaken += amount;
      tellBoard(tell({ kind: 'fatigue', side: 'player', amount }));
    }
    const full = playerDeck.length > 0 && playerHand.length >= MAX_HAND_SIZE;
    const drawnCard = playerDeck.length > 0 && !full ? playerDeck[0] : null;
    if (drawnCard) {
      setPlayerHand(prev => [...prev, drawnCard]);
      setPlayerDeck(prev => prev.slice(1));
    }
    // No toast: the card arriving in the hand is the news, and the log
    // records it. A toast every turn was noise on the table's centre line.
    tellBoard(tell({ kind: 'draw', side: 'player', card: drawnCard, full }));
    const shown = shownRef.current;
    seeBoard({
      php: Math.max(0, shown.php - fatigueHit),
      ohp: shown.ohp,
      hand: drawnCard ? [...shown.hand, drawnCard] : shown.hand,
      deck: drawnCard ? shown.deck.slice(1) : shown.deck,
      pf: shown.pf,
      of: shown.of,
    });
    noteBoard({ t: 'draw', s: 'a', i: drawnCard?.instanceId });
    // Remove stealth from cards that have been on field for a turn
    setPlayerField(prev => prev.map(c => ({ ...c, stealthActive: false })));
    safeTimeout(() => setPhase('main'), DRAW_MS);
  }, [deckReady, phase, currentTurn, turnCount, gameId, playerDeck, playerHand.length, gameOver, tellBoard, safeTimeout]);

  // Get valid attack targets considering abilities. Traps are excluded: they
  // are not creatures and spring on their own, so they must never gate a direct
  // attack — otherwise a board of only traps soft-locks the game.
  // getValidTargets now lives in battleUtils (pure, and unit-tested for the
  // taunt > protect > all precedence — see battleUtils.test.js). Imported at
  // the top; both call sites here pass (attackerField, defenderField) as before.

  // The hand as last rendered, for playCard's own check below: a handler can
  // outlive the render it was made in (see HandSlot).
  const handRef = useRef(playerHand);
  handRef.current = playerHand;

  // Puts the table of a fight the server dealt on the board.
  const publishFight = (fight) => {
    setPlayerHealth(fight.player.hp);
    setOpponentHealth(fight.opponent.hp);
    setOpponentMaxHealth(fight.opponent.maxHp);
    setPlayerEnergy(fight.player.energy);
    setPlayerMomentum(fight.player.momentum);
    setPlayerHand(fight.player.hand);
    setPlayerDeck(fight.player.deck);
    setPlayerField(fight.player.field);
    setOpponentField(fight.opponent.field);
    setOpponentDeck(fight.opponent.deck);
    setPlayerFatigue(fight.player.fatigue);
    setOpponentFatigue(fight.opponent.fatigue);
    playerFatigueRef.current = fight.player.fatigue;
    opponentFatigueRef.current = fight.opponent.fatigue;
    barRef.current = {
      playerCut: fight.player.cut,
      opponentCut: fight.opponent.cut,
      playerTab: fight.player.tab,
      opponentTab: fight.opponent.tab,
    };
    battleStatsRef.current = { ...fight.stats };
  };

  // One of the player's own moves, told: `events` is what happened, in order
  // (fightStory.js), and `before` the table it happened on.
  const tellMove = (events, before) => {
    const told = tellAll(events, { before, slip: turnSlipRef.current, say: boardLine });
    setTurnSlip(told.slip);
    tellBoard(told);
  };
  // The board's own table, for a move on its own rules.
  const tableNow = () => ({
    playerHp: playerHealth, opponentHp: opponentHealth, playerField, opponentField,
  });
  // A move the house engine has taken, in a fight the server dealt. The state
  // it returns is the fight from here on: its log is what the server replays
  // and its stats are the night's, so nothing of the move is added up again.
  // The Pub Brawl tape is not kept: that engine refuses most of Chuck's moves.
  // A finished fight is packed from the locked deal and fight.actions instead.
  const takeMove = (step, events) => {
    const before = tableOf(fightRef.current);
    fightRef.current = step.state;
    publishFight(step.state);
    tellMove(events, before);
  };

  // Play a card from hand. Says whether it did, for a caller that acts on a
  // play (pressHandCard's keyboard focus).
  const playCard = (card) => {
    if (fightRef.current) {
      if (currentTurn !== 'player' || phase !== 'main' || gameOver) return;
      const events = [];
      const step = applyHouseIntent(fightRef.current, { t: 'play', i: card.instanceId }, events);
      if (!step.ok) {
        if (step.reason === 'energy') {
          toast({ title: 'Tapped out', description: `${card.name} costs ${effectiveCost(card, playerField)} energy`, variant: 'destructive' });
        } else if (step.reason === 'full') {
          toast({
            title: 'Standing room only',
            description: `${MAX_FIELD_SIZE} teddies is the limit. One has to go down before ${card.name} can join.`,
            variant: 'destructive',
          });
        }
        return;
      }
      cancelTargeting();
      takeMove(step, events);
      return true;
    }
    if (currentTurn !== 'player' || phase !== 'main' || gameOver) return;
    if (!handRef.current.some((c) => c.instanceId === card.instanceId)) return;

    // A 'swarm' card is 1 energy cheaper (min 1) once another creature is
    // already on the field — see effectiveCost. Use this for both the
    // affordability check and the deduction below so the rule and the UI
    // (and the "not enough energy" message) always agree.
    const cost = effectiveCost(card, playerField);

    if (playerEnergy < cost) {
      toast({
        title: "Tapped out",
        description: `${card.name} costs ${cost} energy`,
        variant: "destructive",
      });
      return;
    }

    // Special cards. Playing any card is a change of plan, so it drops an
    // attacker the player had picked but not yet sent (cancelTargeting here
    // and below); a refused play (above, or a full field below) leaves the
    // selection alone.
    if (card.type === 'special') {
      cancelTargeting();
      const after = applySpecialEffect(card);
      setPlayerEnergy(prev => prev - cost);
      setPlayerHand(prev => prev.filter(c => c.instanceId !== card.instanceId));
      setPlayerMomentum(prev => Math.min(MOMENTUM_MAX, prev + 1));
      battleStatsRef.current.cardsPlayed += 1;
      noteHouse('a', { t: 'play', c: card.id });
      seeBoard(after);
      noteBoard({ t: 'play', s: 'a', i: card.instanceId });
      return true;
    }

    // Handle action/trap cards
    if (playerField.length >= MAX_FIELD_SIZE) {
      // Nothing removes a teddy by hand, so the copy cannot say "remove one".
      toast({
        title: "Standing room only",
        description: `${MAX_FIELD_SIZE} teddies is the limit. One has to go down before ${card.name} can join.`,
        variant: "destructive",
      });
      return;
    }

    // Stamp starting HP; apply stealth on play. Creatures also enter
    // summoning-sick, so they cannot swing until the player's next turn (see
    // canAttack in battleUtils) — traps never attack, so they carry no flag.
    const cardToPlay = {
      ...withHp(card),
      ...(card.type === 'action' ? { summoningSick: true } : {}),
      ...(card.ability === 'stealth' ? { stealthActive: true } : {}),
    };
    const arrival = card.type === 'action'
      ? resolveArrival({
        card: cardToPlay,
        ownField: [...playerField, cardToPlay],
        enemyField: opponentField,
        ownHp: playerHealth,
        enemyHp: opponentHealth,
        maxHp: PLAYER_MAX_HEALTH,
        // Eggnog's Nice coin must not wake a bear that was already sitting out.
        // Only the board asks (see resolveArrival): the PvP engine does not.
        keepEarnedHangover: true,
      })
      : null;

    cancelTargeting();
    setPlayerField(arrival ? arrival.ownField : (prev) => [...prev, cardToPlay]);
    setPlayerHand(prev => prev.filter(c => c.instanceId !== card.instanceId));
    setPlayerEnergy(prev => prev - cost);
    setPlayerMomentum(prev => Math.min(MOMENTUM_MAX, prev + 1));
    battleStatsRef.current.cardsPlayed += 1;
    if (arrival) {
      setOpponentField(arrival.enemyField);
      if (arrival.ownHp !== playerHealth) {
        setPlayerHealth(arrival.ownHp);
        battleStatsRef.current.healingDone += arrival.healing;
      }
      if (arrival.enemyHp !== opponentHealth) {
        setOpponentHealth(arrival.enemyHp);
        battleStatsRef.current.damageDealt += arrival.damageToEnemy;
      }
    }
    tellMove([{
      kind: 'play',
      side: 'player',
      card,
      arrival: arrival && { logs: arrival.logs, healing: arrival.healing, damage: arrival.damageToEnemy },
      table: arrival
        ? {
          playerHp: arrival.ownHp, opponentHp: arrival.enemyHp, playerField: arrival.ownField, opponentField: arrival.enemyField,
        }
        : { ...tableNow(), playerField: [...playerField, cardToPlay] },
    }], tableNow());
    noteHouse('a', { t: 'play', c: card.id });
    seeBoard({
      php: arrival ? arrival.ownHp : playerHealth,
      ohp: arrival ? arrival.enemyHp : opponentHealth,
      hand: playerHand.filter((c) => c.instanceId !== card.instanceId),
      deck: playerDeck,
      pf: arrival ? arrival.ownField : [...playerField, cardToPlay],
      of: arrival ? arrival.enemyField : opponentField,
    });
    noteBoard({ t: 'play', s: 'a', i: card.instanceId });
    return true;
  };

  // Apply special card effects. How each is told, and the toast for one that
  // did nothing, are in fightStory.js.
  const applySpecialEffect = (card) => {
    const kept = playerHand.filter((c) => c.instanceId !== card.instanceId);
    const shown = {
      php: playerHealth, ohp: opponentHealth, hand: kept, deck: playerDeck, pf: playerField, of: opponentField,
    };
    const bar = commitBarSpecial({
      health: playerHealth,
      maxHealth: PLAYER_MAX_HEALTH,
      field: playerField,
      deck: playerDeck,
      hand: playerHand.filter((c) => c.instanceId !== card.instanceId),
      handRoom: Math.max(0, MAX_HAND_SIZE - Math.max(0, playerHand.length - 1)),
    }, card);
    if (bar) {
      if (bar.healed > 0) {
        setPlayerHealth(bar.health);
        battleStatsRef.current.healingDone += bar.healed;
      }
      if (bar.topped > 0 || bar.buff > 0) setPlayerField(bar.field);
      if (bar.drawn > 0) {
        setPlayerHand(bar.hand);
        setPlayerDeck(bar.deck);
      }
      if (bar.energyCut) barRef.current.opponentCut += bar.energyCut;
      if (bar.due) barRef.current.playerTab += bar.due;
      tellMove([{
        kind: 'special',
        side: 'player',
        card,
        result: bar,
        table: { ...tableNow(), playerHp: bar.health, playerField: bar.field },
      }], tableNow());
      return {
        ...shown,
        php: bar.health,
        hand: bar.drawn > 0 ? bar.hand : kept,
        deck: bar.drawn > 0 ? bar.deck : playerDeck,
        pf: (bar.topped > 0 || bar.buff > 0) ? bar.field : playerField,
      };
    }
    switch (card.effect) {
      case 'heal': {
        // Credit the healing that actually landed, not the card's face value.
        // Healing caps at 30, so playing a +10 heal at 28 HP restores 2 — but
        // the full 10 was being counted toward the 'Medic Bear' achievement and
        // the daily healing challenge, letting both be farmed at full HP.
        // Chuck behind the bar tops the pour.
        const amount = card.amount + pourExtra(playerField);
        const healed = Math.min(PLAYER_MAX_HEALTH, playerHealth + amount) - playerHealth;
        setPlayerHealth(prev => Math.min(PLAYER_MAX_HEALTH, prev + amount));
        battleStatsRef.current.healingDone += healed;
        tellMove([{
          kind: 'special', side: 'player', card, plain: { healed }, table: { ...tableNow(), playerHp: playerHealth + healed },
        }], tableNow());
        return { ...shown, php: playerHealth + healed };
      }
      case 'draw': {
        // The card being played is still in playerHand here — playCard calls
        // applySpecialEffect BEFORE filtering it out — so the hand cap has to
        // account for the slot it is about to free. Without the -1 a 9-card
        // hand playing "draw 2" only drew 1 and finished at 9 instead of 10.
        const handAfterPlay = Math.max(0, playerHand.length - 1);
        const cardsToDraw = Math.min(card.amount, playerDeck.length, Math.max(0, MAX_HAND_SIZE - handAfterPlay));
        const drawnCards = playerDeck.slice(0, cardsToDraw);
        setPlayerHand(prev => [...prev, ...drawnCards]);
        setPlayerDeck(prev => prev.slice(cardsToDraw));
        tellMove([{ kind: 'special', side: 'player', card, plain: { drawn: cardsToDraw }, table: tableNow() }], tableNow());
        return { ...shown, hand: [...kept, ...drawnCards], deck: playerDeck.slice(cardsToDraw) };
      }
      case 'buff': {
        const pumped = playerField.map((c) => ({ ...c, attack: c.attack + card.amount }));
        setPlayerField(pumped);
        tellMove([{
          kind: 'special', side: 'player', card, plain: { buff: card.amount }, table: { ...tableNow(), playerField: pumped },
        }], tableNow());
        return { ...shown, pf: pumped };
      }
      default:
        // Nothing resolves it. It is spent all the same, and says so.
        tellMove([{ kind: 'spent', side: 'player', card, table: tableNow() }], tableNow());
        return shown;
    }
  };

  // Pick an attacker. At any point in the player's turn: there is no separate
  // battle phase, so cards can be played before and after attacking.
  // The first swing is the lesson had, on whatever device the save goes to
  // next. The coach itself stays for the rest of its two fights (see coachDue).
  const finishFirstFight = () => {
    if (!coachArmed) return;
    // The lesson was the dealt-for account's. Another one that has the save
    // now has not had it.
    if (saveStillBelongsTo(dealtForRef.current)) markFirstFightSeen();
  };

  const selectCardForAttack = (card) => {
    if (currentTurn !== 'player' || phase !== 'main' || gameOver) return;
    // canAttack is the rule and describeCantAttack words its refusal. This used
    // to list three of the four reasons a creature cannot swing, so a tap on a
    // Hungover or kissed bear (a ready creature is the only button, but any
    // creature takes a tap) started an attack the keyboard was never offered.
    const cant = describeCantAttack(card);
    if (cant) {
      toast({ ...cant, variant: "destructive" });
      return;
    }

    // Selection always proceeds; the attack step enforces taunt/protect and
    // allows a direct hit when only traps or stealthed cards remain.
    setSelectedCard(card);
    setTargetingMode(true);
    // On narrow screens a toast sits on the centre line, exactly where the
    // "Pick a victim" prompt appears — and so, at every width, does the
    // ability callout, an opaque panel that hid the prompt for the rest of
    // its 1.5s when the player picked an attacker straight after a play. Both
    // have done their job once the player moves on.
    dismissToasts();
    setShowAbilityPopup(null);
    // And the attacker's own preview: below ~900px there is no room beside
    // the rows, so a hover preview of a card on your side opens over Chuck's
    // row — over the targets — and the first click on one only closed it.
    hidePreview();
  };

  // Attack a target. `e` is the activation, so a keyboard attack can put the
  // focus somewhere once the target stops being a control (see refocusRef).
  const attackTarget = (target, e) => {
    if (fightRef.current) {
      if (!selectedCard || !targetingMode) return;
      const attacker = playerField.find((row) => row.instanceId === selectedCard.instanceId) || selectedCard;
      const cant = describeCantAttack(attacker);
      if (cant) {
        toast({ ...cant, variant: 'destructive' });
        cancelTargeting();
        return;
      }
      const events = [];
      const step = applyHouseIntent(fightRef.current, {
        t: 'attack',
        a: attacker.instanceId,
        g: attacker.ability === 'blackout' ? undefined : target.instanceId,
      }, events);
      if (!step.ok) {
        const blocked = describeBlockedTarget(target, opponentField);
        if (blocked) toast({ ...blocked, variant: 'destructive' });
        return;
      }
      takeMove(step, events);
      cancelTargeting();
      finishFirstFight();
      if (viaKeys(e)) refocusRef.current = { kind: 'attack' };
      return;
    }
    if (!selectedCard || !targetingMode) return;

    // Only creatures are valid targets (traps spring on their own and are
    // triggered by going face — see attackOpponentDirectly).
    const validTargets = getValidTargets(playerField, opponentField);
    if (!validTargets.find(t => t.instanceId === target.instanceId)) {
      // Say WHY, for every reason a target can be blocked. This branch used to
      // cover only taunt and, worse, could not run at all: the click handler
      // was gated on isValidTarget, so tapping a blocked teddy did nothing
      // whatsoever and the message below was dead code. The rule the player
      // has just run into is the most interesting thing on the board — it is
      // the whole point of taunt and protect — so it has to be spoken aloud.
      // Mirrors getValidTargets' own precedence: traps and stealth first,
      // then taunt, then protect.
      const blocked = describeBlockedTarget(target, opponentField);
      if (blocked) toast({ ...blocked, variant: "destructive" });
      return;
    }

    // Re-read the attacker from the live field instead of trusting the
    // selection snapshot. selectedCard is captured when targeting opens, but
    // the board can change while targeting is still up — Rally is the reachable
    // case: it replaces every field card with a +1-attack, fully-restuffed copy,
    // so attacking after rallying mid-targeting resolved with the stale
    // pre-Rally attack and silently ate the buff the player just spent a full
    // momentum gauge on.
    const attacker = playerField.find(c => c.instanceId === selectedCard.instanceId) || selectedCard;
    // The live card also answers whether it may still swing: what was legal
    // when targeting opened can have changed under it (a kiss across the table,
    // a play that hung the bear over), and a swing that is no longer legal must
    // not land because it was once.
    const cant = describeCantAttack(attacker);
    if (cant) {
      toast({ ...cant, variant: "destructive" });
      cancelTargeting();
      return;
    }
    const struck = attacker.ability === 'blackout' ? (pickBlackoutTarget(validTargets) || target) : target;

    // Resolve against the target's HP: it survives a non-lethal hit (and its
    // fury fires), or dies and trample overkill spills to the opponent's face.
    // Pass playerField so a 'royal' ally on the attacker's side buffs the hit.
    // The outcome is drawn on the table (the lunge, the hit, the number, the
    // crumple) and written to the log, so it gets no toast: a toast for every
    // hit covered the log and the table to repeat them.
    const { survivor, overkill, dmg } = resolveCreatureHit(attacker, struck, playerField, houseRule.damage || 0, { health: playerHealth });
    battleStatsRef.current.damageDealt += dmg;
    if (survivor) {
      setOpponentField(prev => prev.map(c => c.instanceId === struck.instanceId ? survivor : c));
    } else {
      setOpponentField(prev => prev.filter(c => c.instanceId !== struck.instanceId));
      if (overkill > 0) setOpponentHealth(prev => Math.max(0, prev - overkill));
    }
    tellMove([{ kind: 'hit', side: 'player', attacker, target: struck, dmg, overkill, survivor }], tableNow());

    setPlayerField(prev => prev.map(c => (
      c.instanceId === selectedCard.instanceId ? stampSwing(c) : c
    )));

    setPlayerMomentum(prev => Math.min(MOMENTUM_MAX, prev + 2));
    finishFirstFight();
    setSelectedCard(null);
    setTargetingMode(false);
    setAimId(null);
    if (viaKeys(e)) refocusRef.current = { kind: 'attack' };
    noteHouse('a', { t: 'hit', c: attacker.id, g: struck.id });
    seeBoard({
      php: playerHealth,
      ohp: survivor ? opponentHealth : Math.max(0, opponentHealth - overkill),
      hand: playerHand,
      deck: playerDeck,
      pf: playerField.map((c) => (c.instanceId === selectedCard.instanceId ? stampSwing(c) : c)),
      of: survivor
        ? opponentField.map((c) => (c.instanceId === struck.instanceId ? survivor : c))
        : opponentField.filter((c) => c.instanceId !== struck.instanceId),
    });
    noteBoard({ t: 'attack', s: 'a', a: attacker.instanceId, g: struck.instanceId });
  };

  // Attack opponent directly
  const attackOpponentDirectly = (e) => {
    if (fightRef.current) {
      if (!selectedCard || !targetingMode) return;
      const attacker = playerField.find((row) => row.instanceId === selectedCard.instanceId) || selectedCard;
      const cant = describeCantAttack(attacker);
      if (cant) {
        toast({ ...cant, variant: 'destructive' });
        cancelTargeting();
        return;
      }
      const events = [];
      const step = applyHouseIntent(fightRef.current, { t: 'attack', a: attacker.instanceId, g: 'face' }, events);
      if (!step.ok) {
        if (step.reason === 'blocked') {
          toast({ title: 'Goons first', description: `${OPPONENT_NAME}'s goons are in the way. Deal with them first.`, variant: 'destructive' });
        } else if (step.reason === 'rush') {
          toast({ title: 'Not on the first date', description: `${attacker.name} only takes the other bears this turn. ${OPPONENT_NAME} can wait.`, variant: 'destructive' });
        }
        return;
      }
      takeMove(step, events);
      cancelTargeting();
      finishFirstFight();
      if (viaKeys(e)) refocusRef.current = { kind: 'attack' };
      return;
    }
    if (!selectedCard || !targetingMode) return;

    const validTargets = getValidTargets(playerField, opponentField);
    if (validTargets.length > 0) {
      toast({
        title: "Goons first",
        description: `${OPPONENT_NAME}'s goons are in the way. Deal with them first.`,
        variant: "destructive"
      });
      return;
    }

    // Re-read the attacker before the trap-or-face split. A Quickie that just
    // arrived can hit creatures and must not reach the face, or spring a trap
    // by swinging at it, until next turn.
    const attacker = playerField.find(c => c.instanceId === selectedCard.instanceId) || selectedCard;
    const cant = describeCantAttack(attacker);
    if (cant) {
      toast({ ...cant, variant: 'destructive' });
      cancelTargeting();
      return;
    }
    if (!canSwingFace(attacker)) {
      toast({
        title: 'Not on the first date',
        description: `${attacker.name} only takes the other bears this turn. ${OPPONENT_NAME} can wait.`,
        variant: 'destructive',
      });
      return;
    }

    // No blocking creatures. If the opponent has a trap on the field, the attack
    // springs it (the attacker takes the trap damage and the trap is consumed)
    // instead of hitting face — so traps stay meaningful without permanently
    // gating the attack: the next strike gets through.
    const trap = opponentField.find(c => c.type === 'trap');
    let interestAttack = null;
    if (trap) {
      const trapDamage = trap.amount || 3;
      setPlayerHealth(prev => Math.max(0, prev - trapDamage));
      battleStatsRef.current.damageTaken += trapDamage;
      setOpponentField(prev => prev.filter(c => c.instanceId !== trap.instanceId));
      const taxed = applyInterest(attacker, trap);
      if (taxed.attack !== attacker.attack) interestAttack = taxed.attack;
      tellMove([{
        kind: 'trap', side: 'player', attacker, trap, damage: trapDamage, taxed: attacker.attack - taxed.attack,
      }], tableNow());
    } else {
      // The attacker was re-read above, so a Rally mid-targeting is already
      // in `attacker`. effectiveAttack folds in any royal ally on top.
      const faceDamage = effectiveAttack(attacker, playerField, { health: playerHealth }) + (houseRule.damage || 0);
      setOpponentHealth(prev => Math.max(0, prev - faceDamage));
      battleStatsRef.current.damageDealt += faceDamage;
      tellMove([{
        kind: 'face', side: 'player', attacker, dmg: faceDamage, killed: faceDamage >= opponentHealth,
      }], tableNow());
    }

    setPlayerField(prev => prev.map(c => (
      c.instanceId === selectedCard.instanceId
        ? stampSwing(interestAttack === null ? c : { ...c, attack: interestAttack })
        : c
    )));

    setPlayerMomentum(prev => Math.min(MOMENTUM_MAX, prev + 3));
    finishFirstFight();
    setSelectedCard(null);
    setTargetingMode(false);
    setAimId(null);
    if (viaKeys(e)) refocusRef.current = { kind: 'attack' };
    noteHouse('a', { t: 'face', c: attacker.id });
    seeBoard({
      php: trap ? Math.max(0, playerHealth - (trap.amount || 3)) : playerHealth,
      ohp: trap ? opponentHealth : Math.max(0, opponentHealth - (effectiveAttack(attacker, playerField, { health: playerHealth }) + (houseRule.damage || 0))),
      hand: playerHand,
      deck: playerDeck,
      pf: playerField.map((c) => (c.instanceId === selectedCard.instanceId ? stampSwing(c) : c)),
      of: trap ? opponentField.filter((c) => c.instanceId !== trap.instanceId) : opponentField,
    });
    noteBoard({ t: 'attack', s: 'a', a: attacker.instanceId, g: 'face' });
  };

  // Chuck's turn in a fight the server dealt. The engine has already played it
  // out by the time End Turn's click returns, and that state is the fight from
  // then on: a page closed halfway through his swings sends the whole log. What
  // is left is the showing. beatsOf (fightStory.js) cuts what happened into
  // parts and the board shows them one at a time, each on the table it left
  // behind, with the player's own controls gone until the last of them.
  const showTable = (table) => {
    setPlayerHealth(table.playerHp);
    setOpponentHealth(table.opponentHp);
    setPlayerField(table.playerField);
    setOpponentField(table.opponentField);
  };
  const startFoeRun = (final, events) => {
    const mine = events.findIndex((event) => event.kind === 'end') + 1;
    const before = tableOf(fightRef.current);
    fightRef.current = final;
    battleStatsRef.current = { ...final.stats };
    const told = tellAll(events.slice(0, mine), { before, slip: turnSlipRef.current, say: boardLine });
    setTurnSlip(told.slip);
    tellBoard(told);
    cancelTargeting();
    showTable(told.table);
    setThinkingLine(boardLine('thinking'));
    setCurrentTurn('opponent');
    setPhase('end');
    const run = {
      final,
      beats: beatsOf(events.slice(mine), { still: motionReduced() }),
      next: 0,
      slip: emptySlip(),
      table: told.table,
      from: Date.now(),
      timer: null,
    };
    foeRunRef.current = run;
    setFoeActing(true);
    waitForBeat(run, run.beats[0].wait);
  };
  const waitForBeat = (run, wait) => {
    clearTimeout(run.timer);
    run.timer = safeTimeout(() => foeBeatRef.current?.(run), wait);
  };
  // The next `count` parts as one. Hurried, that is several of them at once:
  // every line still goes to the log, in order.
  const showFoeBeats = (run, count = 1) => {
    if (foeRunRef.current !== run) return;
    clearTimeout(run.timer);
    const beats = run.beats.slice(run.next, run.next + count);
    run.next += beats.length;
    const events = beats.flatMap((beat) => beat.events);
    const rival = brawlRef.current?.rivalName || OPPONENT_NAME;
    const told = tellAll(events, { before: run.table, slip: run.slip, say: boardLine, rival });
    // The tally is a new one only when something in it moved (tellAll).
    if (told.slip !== run.slip) setFoeTally(foeLine(told.slip, rival));
    run.slip = told.slip;
    run.table = told.table;
    tellBoard(told);
    const aloud = beats.reduce((last, beat) => beat.speak || last, null);
    if (aloud) speak(aloud);
    if (run.next >= run.beats.length) {
      endFoeRun(run, told.foeNote);
      return;
    }
    showTable(told.table);
    // The card he put down is off his deck, and an empty deck has bitten.
    const down = new Set(events.filter((event) => event.side === 'opponent' && event.card).map((event) => event.card.instanceId));
    if (down.size > 0) setOpponentDeck((deck) => deck.filter((card) => !down.has(card.instanceId)));
    const bitten = events.find((event) => event.kind === 'fatigue' && event.side === 'opponent');
    if (bitten) setOpponentFatigue(bitten.amount);
    waitForBeat(run, run.beats[run.next].wait);
  };
  foeBeatRef.current = showFoeBeats;
  // The turn is back with the player, or the fight is over and the result can
  // be shown.
  const endFoeRun = (run, foeSummary) => {
    const { final } = run;
    dropFoeRun();
    publishFight(final);
    if (final.phase === 'over') {
      // The bar closed on a fight nobody finished. The house gives those to
      // Chuck, with both sides still standing.
      if (final.player.hp > 0 && final.opponent.hp > 0) setPlayerHealth(0);
      return;
    }
    // The engine has drawn for the turn already (see the draw effect).
    lastDrawRef.current = `${gameId}-${final.turn}`;
    setCurrentTurn('player');
    setTurnSlip(emptySlip());
    setTurnCount(final.turn);
    if (foeSummary) setFoeNote(foeSummary);
    setPhase('draw');
    noteBooth(addToBattleLog, lastBoothRef);
    safeTimeout(() => setPhase('main'), DRAW_MS);
  };
  // "Hurry him up": the button under the table, a tap on the felt, Enter or
  // Space. Not the second tap of the one that ended the turn. A fight his turn
  // ends still gets its last blow seen: the result waits its own moment, so
  // the tap that hurried cannot land on the panel either.
  const hurryFoe = (e) => {
    const run = foeRunRef.current;
    if (!run || Date.now() - run.from < DOUBLE_PRESS_MS) return;
    if (viaKeys(e)) refocusRef.current = { kind: 'turn' };
    const left = run.beats.length - run.next;
    if (run.final.phase !== 'over') {
      hurriedAtRef.current = Date.now();
      showFoeBeats(run, left);
    } else if (left > 1) {
      showFoeBeats(run, left - 1);
    }
  };
  const hurryRef = useRef(null);
  hurryRef.current = hurryFoe;
  // The keys, for a player whose focus went with End Turn. A control that has
  // the focus keeps its own Enter and Space.
  useEffect(() => {
    if (!foeActing || leaveMode) return undefined;
    const onKey = (e) => {
      if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat || e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof Element && e.target.closest(OWN_KEYS)) return;
      e.preventDefault();
      hurryRef.current?.(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [foeActing, leaveMode]);

  // End turn
  const endTurn = (e) => {
    // The tap that hurried Chuck may have a second one behind it, and End Turn
    // comes back where that button was.
    if (Date.now() - hurriedAtRef.current < DRAW_MS + DOUBLE_PRESS_MS) return;
    if (fightRef.current) {
      if (currentTurn !== 'player' || phase !== 'main' || gameOver) return;
      if (viaKeys(e)) refocusRef.current = { kind: 'turn' };
      const events = [];
      const step = applyHouseIntent(fightRef.current, { t: 'end' }, events);
      if (!step.ok) return;
      startFoeRun(step.state, events);
      return;
    }
    // Guard like every sibling handler: only the player, on their own turn, ends
    // it — so a stray call during the opponent's turn can't queue a second
    // executeOpponentTurn.
    if (currentTurn !== 'player') return;
    // End Turn leaves the screen for Chuck's turn; from the keyboard, the
    // focus goes back to it when it returns.
    if (viaKeys(e)) refocusRef.current = { kind: 'turn' };
    const tip = tabTip(playerField);
    if (tip && playerHealth < PLAYER_MAX_HEALTH) {
      const gained = Math.min(tip, PLAYER_MAX_HEALTH - playerHealth);
      setPlayerHealth((prev) => Math.min(PLAYER_MAX_HEALTH, prev + tip));
      battleStatsRef.current.healingDone += gained;
      tellMove([{ kind: 'tip', side: 'player', healed: gained }], tableNow());
    }
    setPlayerField(prev => readyCreatures(prev));
    setSelectedCard(null);
    setTargetingMode(false);
    setAimId(null);
    setCurrentTurn('opponent');
    setPhase('end');
    tellMove([{ kind: 'end', side: 'player' }], tableNow());
    noteHouse('a', { t: 'end' });
    seeBoard({
      php: tip && playerHealth < PLAYER_MAX_HEALTH ? Math.min(PLAYER_MAX_HEALTH, playerHealth + tip) : playerHealth,
      ohp: opponentHealth,
      hand: playerHand,
      deck: playerDeck,
      pf: readyCreatures(playerField),
      of: opponentField,
    });
    noteBoard({ t: 'end', s: 'a' });
    safeTimeout(executeOpponentTurn, 1000);
  };

  // Momentum payoff: at a full gauge, spend it all to rally the board — every
  // teddy gets +1 attack and heals to full HP (the only way to heal wounded
  // creatures under the HP model). Usable any time on the player's turn.
  const rally = () => {
    if (fightRef.current) {
      if (currentTurn !== 'player' || gameOver) return;
      const events = [];
      const step = applyHouseIntent(fightRef.current, { t: 'rally' }, events);
      if (step.ok) takeMove(step, events);
      return;
    }
    if (currentTurn !== 'player' || gameOver || !canRally({ momentum: playerMomentum, field: playerField })) return;
    const rallied = rallyField(playerField);
    setPlayerField(rallied);
    setPlayerMomentum(0);
    tellMove([{ kind: 'rally', side: 'player', table: { ...tableNow(), playerField: rallied } }], tableNow());
    seeBoard({ php: playerHealth, ohp: opponentHealth, hand: playerHand, deck: playerDeck, pf: rallied, of: opponentField });
    noteBoard({ t: 'rally', s: 'a' });
  };

  // Opponent AI turn
  const executeOpponentTurn = () => {
    foeSlipRef.current = emptySlip();
    setThinkingLine(boardLine('thinking'));
    // What he does, told as it is worked out. `scene` is the table the next
    // number is read against.
    let scene = tableNow();
    const tellFoe = (events) => {
      const told = tellAll(events, {
        before: scene, slip: foeSlipRef.current, say: boardLine, rival: brawlRef.current?.rivalName || OPPONENT_NAME,
      });
      foeSlipRef.current = told.slip;
      scene = told.table;
      tellBoard(told);
      return told;
    };
    tellFoe([{ kind: 'foe-turn', side: 'opponent' }]);

    // An empty deck is a draw he cannot make. Fatigue lands before he plays
    // or swings, and a lethal one ends the turn so the corpse does not also attack.
    const spec = dailyRef.current;
    const clock = fatigueDue({
      deckEmpty: opponentDeck.length === 0,
      turn: turnCount,
      nightlyFrom: spec?.modifier.fatigueFromTurn,
      profileFrom: difficultyProfile(HOUSE_ENGINE_VERSION, dealtDifficultyRef.current).fatigueFromTurn,
    });
    let foeFatigue = 0;
    if (clock) {
      const amount = fatigueForEmptyDraw(opponentFatigueRef.current);
      foeFatigue = amount;
      opponentFatigueRef.current = amount;
      setOpponentFatigue(amount);
      const hp = Math.max(0, opponentHealth - amount);
      setOpponentHealth(hp);
      battleStatsRef.current.damageDealt += Math.min(opponentHealth, amount);
      battleStatsRef.current.fatigueDealt += Math.min(opponentHealth, amount);
      tellFoe([{ kind: 'fatigue', side: 'opponent', amount }]);
      seeBoard({
        php: playerHealth, ohp: hp, hand: playerHand, deck: playerDeck, pf: playerField, of: opponentField,
      });
      noteBoard({ t: 'fatigue', s: 'b' });
      if (hp <= 0) return;
    }

    // Remove stealth from opponent cards. Compute the cleared field once and
    // use it for BOTH the state update and the attack loop below — the loop
    // otherwise iterates this closure's stale snapshot, where a stealth card
    // played last turn still reads stealthActive and skips an extra full turn
    // of attacks.
    const activeOpponentField = opponentField.map(c => ({ ...c, stealthActive: false }));
    setOpponentField(prev => prev.map(c => ({ ...c, stealthActive: false })));
    // The mend is applied to the HP this turn plans from. A queued setState
    // would still show the pre-mend number to the heal check, and a later
    // absolute write for the tab would wipe the mend.
    let hpNow = Math.max(0, opponentHealth - foeFatigue);
    if (houseRule.boss && bossMends(activeOpponentField)) {
      const room = Math.max(0, opponentMaxHealth - hpNow);
      const healed = Math.min(BOSS_HEAL, room);
      if (healed > 0) {
        hpNow = Math.min(opponentMaxHealth, hpNow + healed);
        tellFoe([{ kind: 'mend', side: 'opponent', healed }]);
      }
    }

    // Opponent plays every card it can afford within its per-turn energy
    // budget (difficulty-scaled) while the field has room. Only played cards
    // leave the deck, so a full board never mills it.
    // At the difficulty this game was dealt at, not the live setting.
    const owed = payTab(hpNow, barRef.current.opponentTab);
    barRef.current.opponentTab = 0;
    hpNow = owed.health;
    if (hpNow !== opponentHealth) setOpponentHealth(hpNow);
    if (owed.paid) {
      tellFoe([{ kind: 'tab', side: 'opponent', paid: owed.paid }]);
      if (hpNow <= 0) {
        seeBoard({
          php: playerHealth, ohp: 0, hand: playerHand, deck: playerDeck, pf: playerField, of: activeOpponentField,
        });
        noteBoard({ t: 'tab', s: 'b' });
        return;
      }
    }
    if (hpNow !== opponentHealth || (houseRule.boss && bossMends(activeOpponentField))) {
      seeBoard({
        php: playerHealth, ohp: hpNow, hand: playerHand, deck: playerDeck, pf: playerField, of: activeOpponentField,
      });
      noteBoard({ t: 'mend', s: 'b' });
    }
    const energyBudget = energyAfterCut(
      (OPPONENT_ENERGY_BY_DIFFICULTY[dealtDifficultyRef.current] ?? OPPONENT_ENERGY_BY_DIFFICULTY.normal)
      + openingBonus(dailyRef.current?.modifier, turnCount)
      + (houseRule.energy || 0),
      barRef.current.opponentCut,
    );
    barRef.current.opponentCut = 0;
    // Pass activeOpponentField so a 'swarm' card in the opponent's hand is
    // budgeted at its discounted cost under the same rule the player follows.
    const { plays, remainingDeck } = planOpponentPlays({
      difficulty: dealtDifficultyRef.current,
      deck: opponentDeck,
      field: activeOpponentField,
      energy: energyBudget,
      maxField: MAX_FIELD_SIZE,
      enemyField: readyCreatures(playerField),
      ownHp: hpNow,
      maxHp: opponentMaxHealth,
    });
    // Bar specials settle first. Creatures the opponent plays this turn then
    // run their arrivals on a ready copy of the player's field, so a kiss or
    // an eggnog survives the wave's write-back.
    let opponentSide = {
      health: owed.paid ? owed.health : opponentHealth,
      maxHealth: opponentMaxHealth,
      field: activeOpponentField,
      deck: remainingDeck,
      hand: [],
      handRoom: 0,
    };
    const bodies = [];
    const played = [];
    // The table each card left, for the numbers it floats.
    let laid = {
      playerHp: playerHealth, opponentHp: opponentSide.health, playerField: readyCreatures(playerField), opponentField: activeOpponentField,
    };
    scene = laid;
    for (const c of plays) {
      // Every special is spent on the spot: the bar's (a top-up, last orders, a
      // cut-off, a tab) and the plain ones (a heal, a draw, a buff), which
      // had no resolver here at all and so landed on his table as creatures
      // with no health. A card that is not a special falls through as a body.
      const committed = playPlainSpecial(opponentSide, c) || commitBarSpecial(opponentSide, c);
      if (!committed) {
        bodies.push(c);
        continue;
      }
      opponentSide = {
        ...opponentSide,
        health: committed.health,
        field: committed.field,
        deck: committed.deck,
      };
      if (committed.energyCut) barRef.current.playerCut += committed.energyCut;
      if (committed.due) barRef.current.opponentTab += committed.due;
      laid = { ...laid, opponentHp: committed.health, opponentField: committed.field };
      played.push({ kind: 'special', side: 'opponent', card: c, result: committed, table: laid });
    }
    let wavePlayer = readyCreatures(playerField);
    let waveOpp = [...opponentSide.field];
    let wavePlayerHp = playerHealth;
    let waveOppHp = opponentSide.health;
    for (const raw of bodies) {
      const card = {
        ...withHp(raw),
        summoningSick: raw.type === 'action',
        ...(raw.ability === 'stealth' ? { stealthActive: true } : {}),
      };
      if (card.type !== 'action') {
        // A trap goes face down on the table. A special with an effect nothing
        // resolves is spent here instead: it must never sit among the
        // creatures, where it would be a target nobody can kill.
        if (card.type === 'trap') waveOpp = [...waveOpp, card];
        laid = { ...laid, opponentField: waveOpp };
        played.push({ kind: card.type === 'trap' ? 'play' : 'spent', side: 'opponent', card, table: laid });
        continue;
      }
      const arrival = resolveArrival({
        card,
        ownField: [...waveOpp, card],
        enemyField: wavePlayer,
        ownHp: waveOppHp,
        enemyHp: wavePlayerHp,
        maxHp: opponentMaxHealth,
        // As on the player's own arrival: Chuck's nog does not wake a bear that
        // was already sitting out.
        keepEarnedHangover: true,
      });
      waveOpp = arrival.ownField;
      wavePlayer = arrival.enemyField;
      waveOppHp = arrival.ownHp;
      wavePlayerHp = arrival.enemyHp;
      if (arrival.damageToEnemy) battleStatsRef.current.damageTaken += arrival.damageToEnemy;
      laid = { playerHp: wavePlayerHp, opponentHp: waveOppHp, playerField: wavePlayer, opponentField: waveOpp };
      played.push({
        kind: 'play',
        side: 'opponent',
        card,
        arrival: { logs: arrival.logs, healing: arrival.healing, damage: arrival.damageToEnemy },
        table: laid,
      });
    }
    opponentSide = { ...opponentSide, health: waveOppHp, field: waveOpp };
    if (plays.length > 0) {
      setOpponentDeck(opponentSide.deck);
      setOpponentField(waveOpp);
      setPlayerField(wavePlayer);
      if (waveOppHp !== opponentHealth) setOpponentHealth(waveOppHp);
      if (wavePlayerHp !== playerHealth) setPlayerHealth(wavePlayerHp);
      tellFoe(played);
      plays.forEach((c) => {
        noteHouse('b', { t: 'play', c: c.id });
        seeBoard({
          php: wavePlayerHp, ohp: waveOppHp, hand: playerHand, deck: playerDeck, pf: wavePlayer, of: waveOpp,
        });
        noteBoard({ t: 'play', s: 'b', i: c.instanceId });
      });
      speak('oppPlays');
    }

    // Opponent attacks — resolve against a live working copy so each attacker
    // re-evaluates targets (taunt/protect) as creatures fall, instead of every
    // attacker piling onto a single stale target and the rest no-opping.
    safeTimeout(() => {
      // Ready the working copy: endTurn already cleared these flags in state,
      // but this closure predates that render, and the unconditional write-back
      // below would otherwise restore them — bricking any attacker that
      // survives an opponent turn as permanently Exhausted, and any creature
      // played last turn as permanently summoning-sick.
      let livePlayerField = wavePlayer;
      let faceDamage = 0;
      let trapDamageToOpponent = 0;
      const hungoverSwung = [];
      const interestHits = new Map();
      // The wave, told together once it has resolved.
      const swung = [];

      // Aura field for royal: the pre-existing board PLUS what was just played,
      // so a royal the opponent dropped this turn buffs its other attackers.
      // Quickies played this turn join the wave; other arrivals stay sick.
      const auraField = waveOpp;
      const swingCap = difficultyProfile(HOUSE_ENGINE_VERSION, dealtDifficultyRef.current).swings;
      const ordered = orderAttackers({
        difficulty: dealtDifficultyRef.current,
        attackers: waveOpp.filter(canAttack),
        attackerField: auraField,
        enemyField: livePlayerField,
        health: opponentSide.health,
        bonus: houseRule.damage || 0,
      });
      const swingers = capSwings(ordered, swingCap);

      swingers.forEach((card, index) => {
        // Creature blockers (taunt/protect/normal) must be dealt with first.
        const targets = getValidTargets(opponentField, livePlayerField);

        if (targets.length > 0) {
          // Easy swings at the smallest threat. Normal takes a kill when one
          // is there. Hard will not feed a fury the rest of this wave cannot
          // finish, and sends the smallest killer of a Catcall in first.
          const target = card.ability === 'blackout'
            ? pickBlackoutTarget(targets)
            : planAttackTarget({
              difficulty: dealtDifficultyRef.current,
              attacker: card,
              targets,
              attackerField: auraField,
              company: swingers.slice(index + 1),
              health: opponentSide.health,
              bonus: houseRule.damage || 0,
            });
          if (!target) {
            swung.push({ kind: 'hold', side: 'opponent', card });
            return;
          }
          if (card.ability === 'hungover') hungoverSwung.push(card.instanceId);
          const { survivor, overkill, dmg } = resolveCreatureHit(card, target, auraField, houseRule.damage || 0, { health: opponentSide.health });
          swung.push({ kind: 'hit', side: 'opponent', attacker: card, target, dmg, overkill, survivor });
          noteHouse('b', { t: 'hit', c: card.id, g: target.id });
          seeBoard({
            php: Math.max(0, wavePlayerHp - faceDamage - (survivor ? 0 : overkill)),
            ohp: opponentSide.health, hand: playerHand, deck: playerDeck,
            pf: survivor ? livePlayerField.map((c) => (c.instanceId === target.instanceId ? survivor : c)) : livePlayerField.filter((c) => c.instanceId !== target.instanceId),
            of: opponentSide.field,
          });
          noteBoard({ t: 'attack', s: 'b', a: card.instanceId, g: target.instanceId });
          if (survivor) {
            livePlayerField = livePlayerField.map(c => c.instanceId === target.instanceId ? survivor : c);
          } else {
            livePlayerField = livePlayerField.filter(c => c.instanceId !== target.instanceId);
            faceDamage += overkill;
          }
          return;
        }

        // No creature blockers. A Quickie that just arrived stops here: the
        // face, and the trap a face swing would spring, wait a turn.
        if (!canSwingFace(card)) return;
        if (card.ability === 'hungover') hungoverSwung.push(card.instanceId);

        // A player trap springs on the attacker (and is consumed); otherwise
        // the attack hits face.
        const trap = livePlayerField.find(c => c.type === 'trap');
        if (trap) {
          const trapDamage = trap.amount || 3;
          trapDamageToOpponent += trapDamage;
          livePlayerField = livePlayerField.filter(c => c.instanceId !== trap.instanceId);
          const taxed = applyInterest(card, trap);
          if (taxed.attack !== card.attack) interestHits.set(card.instanceId, taxed.attack);
          swung.push({
            kind: 'trap', side: 'opponent', attacker: card, trap, damage: trapDamage, taxed: card.attack - taxed.attack,
          });
          noteHouse('b', { t: 'face', c: card.id });
          seeBoard({
            php: Math.max(0, wavePlayerHp - faceDamage), ohp: Math.max(0, opponentSide.health - trapDamageToOpponent), hand: playerHand, deck: playerDeck,
            pf: livePlayerField, of: opponentSide.field,
          });
          noteBoard({ t: 'attack', s: 'b', a: card.instanceId, g: 'face' });
        } else {
          // Include a 'royal' ally's aura in the opponent's face damage too, not
          // just its creature-vs-creature hits. Uses auraField so a royal played
          // this turn counts. Mirrors the player-side fix at attackOpponentDirectly.
          const oppFaceDamage = effectiveAttack(card, auraField, { health: opponentSide.health }) + (houseRule.damage || 0);
          const standing = liveRef.current.playerHealth - faceDamage;
          swung.push({
            kind: 'face',
            side: 'opponent',
            attacker: card,
            dmg: oppFaceDamage,
            // The swing that does it, and not the ones behind it in the wave.
            killed: standing > 0 && oppFaceDamage >= standing,
          });
          faceDamage += oppFaceDamage;
          noteHouse('b', { t: 'face', c: card.id });
          seeBoard({
            php: Math.max(0, wavePlayerHp - faceDamage), ohp: opponentSide.health, hand: playerHand, deck: playerDeck,
            pf: livePlayerField, of: opponentSide.field,
          });
          noteBoard({ t: 'attack', s: 'b', a: card.instanceId, g: 'face' });
        }
      });

      setPlayerField(livePlayerField);
      // Chuck's board has now sat through a full round, so everything on it —
      // the opener, and whatever he just slammed down — is settled and free to
      // swing next turn. Done after the wave rather than before it so cards
      // played this turn still sit out the turn they arrived.
      setOpponentField(prev => readyCreatures(prev.map((c) => {
        const attack = interestHits.has(c.instanceId) ? interestHits.get(c.instanceId) : c.attack;
        const next = attack === c.attack ? c : { ...c, attack };
        return hungoverSwung.includes(c.instanceId) ? { ...next, pendingHangover: true } : next;
      })));
      const oppTip = tabTip(opponentSide.field);
      // Counted as it lands: at full health it is nothing, and says nothing.
      const topped = Math.min(oppTip, Math.max(0, opponentMaxHealth - opponentSide.health));
      if (oppTip) setOpponentHealth((hp) => Math.min(opponentMaxHealth, hp + oppTip));
      if (faceDamage > 0) {
        setPlayerHealth(prev => Math.max(0, prev - faceDamage));
        battleStatsRef.current.damageTaken += faceDamage;
      }
      if (trapDamageToOpponent > 0) {
        setOpponentHealth(prev => Math.max(0, prev - trapDamageToOpponent));
        battleStatsRef.current.damageDealt += trapDamageToOpponent;
      }
      const phpNow = Math.max(0, wavePlayerHp - faceDamage);
      const ohpNow = Math.max(0, Math.min(opponentMaxHealth, opponentSide.health + topped) - trapDamageToOpponent);
      seeBoard({
        php: phpNow, ohp: ohpNow, hand: playerHand, deck: playerDeck,
        pf: livePlayerField, of: opponentSide.field,
      });
      noteBoard({ t: 'end', s: 'b' });
      tellFoe([...swung, ...(topped > 0 ? [{ kind: 'tip', side: 'opponent', healed: topped }] : [])]);
      const gloat = waveQuip(swung);
      if (gloat) speak(gloat);

      safeTimeout(() => {
        setCurrentTurn('player');
        setTurnSlip(emptySlip());
        setTurnCount(prev => prev + 1);
        // turnCount is still the pre-increment value in this closure — use +1
        // so energy tracks the turn the player is about to take.
        const due = barRef.current.playerTab;
        barRef.current.playerTab = 0;
        if (due) {
          setPlayerHealth((hp) => payTab(hp, due).health);
          tellFoe([{ kind: 'tab', side: 'player', due, paid: payTab(liveRef.current.playerHealth, due).paid }]);
          const paid = payTab(liveRef.current.playerHealth, due);
          seeBoard({
            php: paid.health, ohp: opponentHealth, hand: playerHand, deck: playerDeck, pf: playerField, of: opponentField,
          });
          noteBoard({ t: 'tab', s: 'a' });
        }
        const nextEnergy = energyAfterCut(
          playerEnergyForTurn(turnCount + 1, { modifier: dailyRef.current?.modifier, rule: houseRule }),
          barRef.current.playerCut,
        );
        barRef.current.playerCut = 0;
        setPlayerEnergy(nextEnergy);
        setPhase('draw');
        setFoeNote(tellFoe([{ kind: 'turn', side: 'player' }]).foeNote);
        noteHouse('b', { t: 'end' });
        noteBooth(addToBattleLog, lastBoothRef);
      }, 500);
    }, 1000);
  };

  // Cancel targeting
  const cancelTargeting = () => {
    setSelectedCard(null);
    setTargetingMode(false);
    setAimId(null);
  };

  // Concede the battle — counts as a loss. Guarantees the player can always
  // exit a stalled board (e.g. a hand of only buff/heal cards with an empty
  // deck) instead of being soft-locked with no damaging play available. Asks
  // first, through the same dialog as "← Menu".
  const concedeGame = () => {
    if (gameOver) return;
    setLeaveMode('concede');
  };

  // The dialog's answer. From "← Menu" the player is leaving: go, and the
  // unmount books the loss (see recordAbandonment). From Concede they stay
  // for the result: the defeat flow records it and shows the result dialog.
  const confirmLeave = () => {
    const mode = leaveMode;
    setLeaveMode(null);
    if (mode === 'leave') {
      walkedAwayRef.current = true;
      onBackToMenuRef.current?.();
      return;
    }
    if (liveRef.current.gameOver) return;
    clearAllTimeouts(); // cancel any in-flight opponent-turn steps
    dropFoeRun();
    addToBattleLog(boardLine('conceded'));
    if (fightRef.current && fightRef.current.phase !== 'over') {
      let state = fightRef.current;
      if (state.phase === 'mulligan') {
        const kept = applyHouseIntent(state, { t: 'mulligan', toss: [] });
        if (kept.ok) state = kept.state;
      }
      const step = applyHouseIntent(state, { t: 'concede' });
      if (step.ok) {
        fightRef.current = step.state;
        publishFight(step.state);
      }
    }
    slateRef.current.gaveUpAt = liveRef.current.playerHealth;
    seeBoard({ php: 0, ohp: opponentHealth, hand: playerHand, deck: playerDeck, pf: playerField, of: opponentField });
    noteBoard({ t: 'concede', s: 'a' });
    setPlayerHealth(0); // routes through the existing defeat flow
  };

  // Restart game with proper state reset
  const restartGame = () => {
    // Cancel any queued opponent-turn steps from the finished game so they can't
    // fire and mutate the fresh board.
    clearAllTimeouts();
    dropFoeRun();
    fightRef.current = null;

    // Reset battle stats ref
    battleStatsRef.current = {
      damageDealt: 0, healingDone: 0, cardsPlayed: 0, damageTaken: 0, fatigueTaken: 0, fatigueDealt: 0,
    };

    // Reset game state. deckReady gates the draw phase until the init effect
    // has dealt the new opening hand.
    setDeckReady(false);
    setMulliganOpen(false);
    setMulliganPicks(new Set());
    setPhase('draw');
    setCurrentTurn('player');
    setTurnCount(1);

    // Reset player state
    setPlayerHealth(PLAYER_MAX_HEALTH);
    setPlayerEnergy(energyForTurn(1));
    setPlayerMomentum(0);
    setPlayerHand([]);
    setPlayerField([]);
    setPlayerDeck([]);
    playerFatigueRef.current = 0;
    opponentFatigueRef.current = 0;
    setPlayerFatigue(0);
    setOpponentFatigue(0);

    // Reset opponent state (initializeGame re-applies the difficulty mod to
    // both of these when the fresh game deals).
    setOpponentHealth(30);
    setOpponentMaxHealth(30);
    setOpponentField([]);
    setOpponentDeck([]);

    // Reset UI state
    setSelectedCard(null);
    setTargetingMode(false);
    setAimId(null);
    setBoardShake(null);
    setTurnSlip(emptySlip());
    setFoeNote('');
    setLeaveMode(null);
    setBattleLog([]);
    setFx([]);
    setGameOver(false);
    setWinner(null);
    setShowAbilityPopup(null);
    setBattleRewards(rewardsFrom(null));
    setResultCopy(null);
    setOneMore(null);

    // Reset both mouths
    setOppQuip(null);
    setPlayerQuip(null);
    setEndQuip(null);
    lastQuipRef.current = null;
    nearDeathQuippedRef.current = false;

    // The lights go down: a new game is a new night (see lastCallRef).
    setLastCall(false);
    lastCallRef.current = null;
    lastCallBannerEndsRef.current = 0;
    turnBannerEndsRef.current = 0;

    // Re-arm abandonment tracking: after a bfcache-settled defeat, Play Again
    // keeps this component mounted, so the latch must reset or the NEW
    // battle's abandonment would silently never record.
    abandonHandledRef.current = false;
    abandonRewardsRef.current = null;
    abandonWonRef.current = false;
    strandedRef.current = false;
    fightIdRef.current = null;
    setReplayId(null);
    setReplayLog(null);

    // Increment gameId to trigger deck re-initialization useEffect
    setGameId(prev => prev + 1);
  };

  const won = winner === 'player';
  // A Nightly sitting can be shared once the store has booked this game's
  // result for tonight (settleDaily). Not before, and not when another tab
  // booked the night first with a different result: the card would then
  // carry this game's numbers under that tab's result.
  const nightlyShareable = Boolean(daily) && gameOver
    && dailyKey === daily.key && dailyResult === (won ? 'win' : 'loss');
  // The most energy this turn could have held: what the rail prints after the
  // energy left, and what a screen reader hears. The deal and each later grant
  // read the same helper, so the maximum cannot fall short of what was dealt.
  const energyMax = playerEnergyForTurn(turnCount, { modifier: daily?.modifier, rule: houseRule });
  const playerTurn = currentTurn === 'player';
  // The player's turn proper: their card has arrived, and they can play cards
  // and attack with ready creatures in any order until they end it.
  const playerMove = playerTurn && phase === 'main' && !gameOver;
  const moveState = {
    hand: playerHand, field: playerField, energy: playerEnergy, health: playerHealth,
    maxHealth: PLAYER_MAX_HEALTH, deckSize: playerDeck.length, momentum: playerMomentum,
  };
  // Nothing left worth doing this turn: End Turn becomes the primary action.
  const outOfMoves = playerMove && !hasMoveLeft(moveState);
  const liveAttacker = selectedCard
    ? (playerField.find((c) => c.instanceId === selectedCard.instanceId) || selectedCard)
    : null;
  const faceOpen = targetingMode && getValidTargets(playerField, opponentField).length === 0;
  const directTargets = faceOpen && (!liveAttacker || canSwingFace(liveAttacker));
  const strike = targetingMode && liveAttacker
    ? strikePrompt({
      attacker: liveAttacker,
      attackerField: playerField,
      defenderField: opponentField,
      focusId: aimId,
      foeName: OPPONENT_NAME,
      health: playerHealth,
      bonus: houseRule.damage || 0,
    })
    : null;
  // Marks follow the objects getValidTargets just returned, every render.
  // A card that set excludes used to keep the bare "Attack <name>" a missing
  // preview would use — Holly, while stealth held — and the badge only
  // appeared once the flag cleared. The name now says the block.
  const aimMarks = new Map();
  if (targetingMode && liveAttacker) {
    const blind = liveAttacker.ability === 'blackout';
    const aimCtx = Number.isFinite(playerHealth) ? { health: playerHealth } : undefined;
    for (const target of getValidTargets(playerField, opponentField)) {
      const hit = previewStrike(liveAttacker, target, playerField, aimCtx, houseRule.damage || 0);
      aimMarks.set(target, {
        hit,
        blind,
        badge: blind ? '' : strikeBadge(hit),
        label: attackLabel(target.name, hit, blind ? liveAttacker : null),
      });
    }
  }
  const faceAimId = 'battle-face-attack-desc';
  const faceLine = directTargets && liveAttacker
    ? faceAside({
      foeName: brawl?.rivalName || OPPONENT_NAME,
      attacker: liveAttacker,
      attackerField: playerField,
      defenderField: opponentField,
      health: playerHealth,
      bonus: houseRule.damage || 0,
    })
    : '';
  const latestLog = battleLog.length > 0 ? battleLog[battleLog.length - 1].message : '';
  // Whoever spoke last, for the centre line below xl (see the bubbles).
  const speech = [oppQuip && { ...oppQuip, who: 'opponent' }, playerQuip && { ...playerQuip, who: 'player' }]
    .filter(Boolean)
    .sort((a, b) => b.seq - a.seq)[0] ?? null;
  const lastPlayerHit = latestHit(fx.filter((e) => e.face === 'player'));

  // Fit the two card rows to the table. The board is a fixed-height column
  // (rails, table, controls, hand), and the height the table actually gets
  // depends on the real viewport — a phone's browser toolbars, the control row
  // wrapping, a short window — which fixed viewport-height breakpoints could
  // not see: on short phones the player's row spilled out of the felt onto
  // the turn controls and took their taps. So measure the felt and scale the
  // rows to what fits (CSS zoom, so the layout scales with them), on resize
  // only. A creature's status chip sits over the card, so a "Warming Up"
  // appearing never rescales the board.
  //
  // The same measurement is what the card preview is placed by (see
  // previewPlacement.js): the felt's box, the centre line, and the rows'
  // size at their zoom.
  const [fieldZoom, setFieldZoom] = useState(1);
  const [feltGeom, setFeltGeom] = useState(null);
  const rowSlots = Math.max(1, playerField.length, opponentField.length + (directTargets ? 1 : 0));
  const rowSlotsRef = useRef(rowSlots);
  rowSlotsRef.current = rowSlots;
  const fitField = useCallback(() => {
    const felt = feltRef.current;
    const centre = centreRef.current;
    if (!felt || !centre) return;
    const cs = getComputedStyle(felt);
    const px = (v) => parseFloat(v) || 0;
    const inner = felt.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom);
    const forRows = inner - centre.offsetHeight - 2 * px(cs.rowGap);
    const width = felt.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight);
    const n = rowSlotsRef.current;
    const rowWidth = n * FIELD_SLOT + (n - 1) * FIELD_GAP;
    const fit = Math.min(1, forRows / (2 * FIELD_ROW_HEIGHT), width / rowWidth);
    const zoom = Math.max(0.45, Math.floor(fit * 100) / 100);
    setFieldZoom(zoom);
    const geom = {
      width: felt.clientWidth,
      height: felt.clientHeight,
      pad: { top: px(cs.paddingTop), right: px(cs.paddingRight), bottom: px(cs.paddingBottom), left: px(cs.paddingLeft) },
      gap: px(cs.rowGap),
      centre: { top: centre.offsetTop, bottom: centre.offsetTop + centre.offsetHeight },
      rowH: FIELD_ROW_HEIGHT * zoom,
      rowW: rowWidth * zoom,
    };
    setFeltGeom((g) => (g && JSON.stringify(g) === JSON.stringify(geom) ? g : geom));
    // Where the centre line really is, for the narrow-screen toast placement
    // in index.css (toasts are fixed, so viewport coordinates are right).
    const r = centre.getBoundingClientRect();
    document.documentElement.style.setProperty('--battle-centre-y', `${Math.round(r.top + r.height / 2)}px`);
  }, []);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => fitField());
    if (feltRef.current) observer.observe(feltRef.current);
    if (centreRef.current) observer.observe(centreRef.current);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('--battle-centre-y');
    };
  }, [fitField]);
  useEffect(() => { fitField(); }, [rowSlots, fitField]);

  // Hands and the table are on screen the moment they are dealt. Ask for
  // every picture in the two decks then, so a slow connection does not leave
  // the opening hand as a row of teddy-icon backs while the thumbs trickle in.
  useEffect(() => {
    preloadCardThumbs([
      ...playerHand, ...playerDeck, ...playerField,
      ...opponentDeck, ...opponentField,
    ].map((card) => card.id));
  }, [playerHand, playerDeck, playerField, opponentDeck, opponentField]);

  // Fit the hand to the screen the way the rows are fitted to the felt. At
  // full spacing an opening hand of six is 616px wide: on a 390px phone the
  // fourth card was cut at the edge and the fifth and sixth were off screen,
  // with nothing to say the strip scrolled — and the card just drawn, which
  // joins at the end, was the one you could not see. Now the cards overlap
  // just enough to fit, as every mobile card game's hand does, each keeping
  // a visible strip; only past HAND_MIN_STRIP (a big hand on a 320px phone)
  // does the strip scroll, with its edges faded to say so. Measured in the
  // strip's own zoomed units (the hand steps down with .board-zoom), so a
  // strip's on-screen width is checked against TOUCH_TARGET through the zoom.
  const handScrollerRef = useRef(null);
  const [handFit, setHandFit] = useState({ step: HAND_STEP, overflow: false });
  const handCountRef = useRef(playerHand.length);
  handCountRef.current = playerHand.length;
  const fitHand = useCallback(() => {
    const el = handScrollerRef.current;
    // Not laid out yet (or not at all, as in jsdom): nothing to fit.
    if (!el || !el.clientWidth) return;
    const cs = getComputedStyle(el);
    const px = (v) => parseFloat(v) || 0;
    const scale = parseFloat(cs.zoom) || 1;
    const n = handCountRef.current;
    const edge = Math.max(px(cs.paddingLeft), fanOverhang(n));
    const available = el.clientWidth - 2 * edge;
    const minStrip = Math.max(HAND_MIN_STRIP, Math.ceil(TOUCH_TARGET / scale));
    let step = HAND_STEP;
    if (n > 1 && HAND_CARD + (n - 1) * HAND_STEP > available) {
      step = Math.max(minStrip, Math.floor((available - HAND_CARD) / (n - 1)));
    }
    const overflow = n > 1 && HAND_CARD + (n - 1) * step > available + 0.5;
    setHandFit((f) => (f.step === step && f.overflow === overflow ? f : { step, overflow }));
  }, []);
  useEffect(() => {
    const el = handScrollerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => fitHand());
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitHand]);
  useEffect(() => { fitHand(); }, [playerHand.length, fitHand]);
  // A drawn card joins the end of the hand. When the strip still has to
  // scroll, bring it into view rather than leave the news off screen.
  const prevHandCountRef = useRef(playerHand.length);
  const reducedMotion = useReducedMotionConfig();
  useEffect(() => {
    const grew = playerHand.length > prevHandCountRef.current;
    prevHandCountRef.current = playerHand.length;
    const el = handScrollerRef.current;
    if (!grew || !handFit.overflow || !el) return;
    el.scrollTo?.({ left: el.scrollWidth, behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [playerHand.length, handFit.overflow, reducedMotion]);
  const handOverlap = HAND_STEP - handFit.step;

  // The focus a keyboard move left behind (see refocusRef), once the board
  // has re-rendered: the card now in a played card's place, else End Turn;
  // after an attack the next ready attacker, else End Turn; after Cancel the
  // attacker it let go of; after End Turn, Rally or Play Again, End Turn —
  // once it is there, on the player's turn. Only when the focus really has
  // been lost (to the page, an inert card on its way out, or a card that is
  // no longer a control): a player who has moved on keeps their place.
  useEffect(() => {
    const want = refocusRef.current;
    if (!want) return;
    if (gameOver) {
      refocusRef.current = null;
      return;
    }
    // A wait for End Turn decides once End Turn is back, not before.
    if (want.kind === 'turn' && (currentTurn !== 'player' || phase !== 'main' || !endTurnRef.current)) return;
    // `from` is a control on its way out (Play Again leaves with its panel),
    // so the focus still on it counts as lost.
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected || active === want.from
      || Boolean(active.closest('[inert]')) || !active.matches(TABBABLE);
    if (!lost) {
      refocusRef.current = null;
      return;
    }
    const endTurnButton = endTurnRef.current;
    let target = null;
    if (want.kind === 'turn') {
      target = endTurnButton;
    } else if (want.kind === 'hand') {
      const cards = [...(handScrollerRef.current?.querySelectorAll('[data-hand-id][role="button"]:not([inert])') ?? [])];
      target = cards[Math.min(want.index, cards.length - 1)] ?? endTurnButton;
    } else if (want.kind === 'attack') {
      target = feltRef.current?.querySelector('[data-field="player"][role="button"]:not([inert])') ?? endTurnButton;
    } else if (want.kind === 'select') {
      target = feltRef.current?.querySelector(`[data-card-id="${want.id}"][role="button"]`) ?? endTurnButton;
    }
    refocusRef.current = null;
    target?.focus();
  }, [playerHand, playerField, currentTurn, phase, targetingMode, gameOver]);

  // Reading a card: the enlarged preview (CardPreview). `preview` is
  // { id, from, via, anchor }: the card (from 'hand', 'player' or
  // 'opponent'), what opened it — 'hover' (a mouse resting on it), 'focus'
  // (the keyboard landing on it), 'hold' (a finger held on a table card) or
  // 'key' (I, below) — and the row it must keep clear (previewPlacement.js).
  // `raisedId` is the hand card a first tap raised on a touch screen — there
  // the first tap inspects and the second plays, because overlapped cards
  // hide their cost coins and a tap that played at once left no way to read
  // a card before committing it. A mouse click, Enter and Space still play at
  // once, and the control's name is still "Play <name>".
  const [preview, setPreview] = useState(null);
  const [raisedId, setRaisedId] = useState(null);
  const previewTimerRef = useRef(null);
  const hideTimerRef = useRef(null);
  // Whether a preview is on screen right now, for the hover's delay.
  const previewShownRef = useRef(false);
  // The last press: its pointer type and the card it landed on.
  const lastPointerRef = useRef({ type: 'mouse', id: null });
  const longPressRef = useRef({ timer: null, fired: false, x: 0, y: 0 });
  useEffect(() => () => {
    clearTimeout(previewTimerRef.current);
    clearTimeout(hideTimerRef.current);
    clearTimeout(longPressRef.current.timer);
  }, []);
  const showPreview = useCallback((p, delay = 0) => {
    clearTimeout(previewTimerRef.current);
    clearTimeout(hideTimerRef.current);
    if (delay) previewTimerRef.current = setTimeout(() => setPreview(p), delay);
    else setPreview(p);
  }, []);
  // Take the preview down if it is showing card `id` (any card, without one)
  // and `keep` does not claim it.
  // The hover's own goodbye (hideAfterHover) is left to run: clicking End Turn
  // takes the mouse off one card and the focus off another in the same press,
  // and cancelling it here left the first card's preview up for good, over
  // whatever Chuck did next.
  const hidePreview = useCallback((id, keep = () => false) => {
    clearTimeout(previewTimerRef.current);
    setPreview((cur) => (cur && (id == null || cur.id === id) && !keep(cur) ? null : cur));
  }, []);
  // A mouse leaving a card gets a moment to reach the preview, which then
  // stays for as long as the pointer is on it (WCAG 1.4.13: what hovering
  // shows can itself be hovered — a magnifier user has to move there to
  // read it). Only a hover preview goes this way; the keyboard's stays.
  const hideAfterHover = useCallback((id) => {
    clearTimeout(previewTimerRef.current);
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      setPreview((cur) => (cur && cur.id === id && cur.via === 'hover' ? null : cur));
    }, PREVIEW_HOVER_GRACE_MS);
  }, []);
  const keepPreview = useCallback(() => clearTimeout(hideTimerRef.current), []);
  // Any tap outside the raised card lowers it (a tap on another hand card
  // then raises that one). A preview pinned by a long-press (the opening
  // hand, where a tap throws a card back) goes the same way, unless the tap
  // is the close control or the card it is about.
  useEffect(() => {
    const pinned = preview?.via === 'pin' ? preview.id : null;
    if (!raisedId && !pinned) return undefined;
    const onDown = (e) => {
      if (!(e.target instanceof Element)) return;
      if (e.target.closest('[data-card-preview]')) return;
      if (raisedId && e.target.closest(`[data-hand-id="${raisedId}"]`)) return;
      if (pinned && e.target.closest(`[data-hand-id="${pinned}"]`)) return;
      setRaisedId(null);
      if (pinned) setPreview(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [raisedId, preview]);
  useEffect(() => {
    if (gameOver || leaveMode) {
      clearTimeout(previewTimerRef.current);
      setRaisedId(null);
      setPreview(null);
    }
  }, [gameOver, leaveMode]);

  // The pointer and focus handlers that open a card's preview. `hold` is
  // what holding a finger on the card does: 'preview' (a table card) opens
  // the preview for as long as the finger stays, 'raise' (a hand card) raises
  // the card, as a first tap does, and it stays raised, 'pin' (the opening
  // hand, where a tap throws a card back) leaves the preview up until it is
  // closed. Either way the click that ends the hold is swallowed, so reading
  // Chuck's card mid-targeting does not also attack it, and reading a hand
  // card never plays it. `hover` is off for the opening hand: a pointer
  // resting on the card it was dealt under is not a request to read it.
  const inspectHandlers = (p, { hold = null, hover = true } = {}) => {
    const endHold = () => {
      const lp = longPressRef.current;
      clearTimeout(lp.timer);
      lp.timer = null;
      if (lp.fired && hold === 'preview') hidePreview(p.id);
    };
    return {
      onPointerDown: (e) => {
        lastPointerRef.current = { type: e.pointerType, id: p.id };
        const lp = longPressRef.current;
        lp.fired = false;
        if (!hold || e.pointerType !== 'touch') return;
        clearTimeout(lp.timer);
        lp.x = e.clientX;
        lp.y = e.clientY;
        lp.timer = setTimeout(() => {
          lp.timer = null;
          lp.fired = true;
          if (hold === 'raise') {
            hidePreview();
            setRaisedId(p.id);
          } else if (hold === 'pin') {
            setRaisedId(null);
            showPreview({ ...p, via: 'pin', anchor: p.from });
          } else {
            showPreview({ ...p, via: 'hold', anchor: p.from });
          }
        }, LONG_PRESS_MS);
      },
      onPointerMove: hold ? (e) => {
        const lp = longPressRef.current;
        if (lp.timer && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) {
          clearTimeout(lp.timer);
          lp.timer = null;
        }
      } : undefined,
      onPointerUp: hold ? endHold : undefined,
      // A cancelled press (the finger scrolled the hand) ends in no click, so
      // nothing may be left saying a finger is down on this card.
      onPointerCancel: () => {
        if (hold) endHold();
        lastPointerRef.current = { type: 'mouse', id: null };
      },
      onClickCapture: hold ? (e) => {
        if (!longPressRef.current.fired) return;
        longPressRef.current.fired = false;
        e.stopPropagation();
        e.preventDefault();
      } : undefined,
      // A held finger opens the phone's own menu (Android's contextmenu) on
      // top of the preview otherwise.
      onContextMenu: (e) => { if (lastPointerRef.current.type === 'touch') e.preventDefault(); },
      // The first card a mouse rests on waits PREVIEW_HOVER_MS; moving on to
      // the next while one is open swaps at once, as a row of tooltips does.
      onPointerEnter: (e) => {
        if (!hover || e.pointerType !== 'mouse') return;
        // While an attacker is picked, a card on your own side opens no hover
        // preview: below ~900px it would open over Chuck's row, on the very
        // targets, and swallow the click meant for one.
        if (targetingMode && p.from === 'player') return;
        showPreview({ ...p, via: 'hover', anchor: p.from }, previewShownRef.current ? 0 : PREVIEW_HOVER_MS);
      },
      onPointerLeave: (e) => { if (e.pointerType === 'mouse') hideAfterHover(p.id); },
      // Keyboard focus only: a click focuses a card too, and the preview
      // would then outstay the mouse.
      onFocus: (e) => {
        let keyboard = false;
        try { keyboard = e.target === e.currentTarget && e.target.matches(':focus-visible'); } catch { /* old engine */ }
        if (keyboard) showPreview({ ...p, via: 'focus', anchor: p.from });
      },
      onBlur: () => hidePreview(p.id, (cur) => cur.via === 'hover'),
    };
  };

  // A hand card's press. With a finger, the first tap raises the card (and
  // opens its preview) and only a tap on the raised card plays it. A click
  // counts as a tap only when a finger came down on this same card before
  // it: a screen reader's activation is a click with no press behind it, and
  // must play at once, as Enter does — its user cannot see the raise, and
  // would hear nothing happen. Where the browser says what made the click
  // (Chromium, Firefox and Safari 17 send it as a PointerEvent), it must also
  // say 'touch'. There is no time limit: a slow press is still a finger, and
  // the 1-second window this once had played a card held down to be read.
  const finishMulligan = (ids) => {
    if (!mulliganOpen) return;
    if (fightRef.current) {
      const events = [];
      const step = applyHouseIntent(fightRef.current, { t: 'mulligan', toss: [...ids] }, events);
      if (!step.ok) return;
      lastDrawRef.current = `${gameId}-${step.state.turn}`;
      setMulliganOpen(false);
      setMulliganPicks(new Set());
      setRaisedId(null);
      setPreview(null);
      addToBattleLog(ids.size ? mulliganSwapLine(ids.size) : mulliganKeptLine());
      takeMove(step, events);
      setDeckReady(true);
      setPhase('draw');
      safeTimeout(() => setPhase('main'), DRAW_MS);
      return;
    }
    const next = applyMulligan(playerHand, playerDeck, ids);
    setPlayerHand(next.hand);
    setPlayerDeck(next.deck);
    seeBoard({
      php: playerHealth, ohp: opponentHealth, hand: next.hand, deck: next.deck, pf: playerField, of: opponentField,
    });
    noteBoard({ t: 'mulligan', s: 'a' });
    setMulliganOpen(false);
    setMulliganPicks(new Set());
    setRaisedId(null);
    setPreview(null);
    addToBattleLog(next.drawn ? mulliganSwapLine(next.drawn) : mulliganKeptLine());
    setDeckReady(true);
  };

  const pressHandCard = (card, playable, index) => (e) => {
    if (mulliganOpen) {
      setMulliganPicks((prev) => {
        const next = new Set(prev);
        if (next.has(card.instanceId)) next.delete(card.instanceId);
        else next.add(card.instanceId);
        return next;
      });
      return;
    }
    const last = lastPointerRef.current;
    lastPointerRef.current = { type: 'mouse', id: null };
    const clickType = typeof e?.nativeEvent?.pointerType === 'string' ? e.nativeEvent.pointerType : null;
    const touch = e?.type === 'click' && last.type === 'touch' && last.id === card.instanceId
      && (clickType === null || clickType === 'touch');
    if (touch && raisedId !== card.instanceId) {
      hidePreview();
      setRaisedId(card.instanceId);
      return;
    }
    setRaisedId(null);
    // Played from the keys, the card's slot goes inert on its way out and
    // the focus would fall to the page: it moves on to the card now in its
    // place (see refocusRef).
    if (playable && playCard(card) && viaKeys(e)) refocusRef.current = { kind: 'hand', index };
  };

  // The card the preview shows, looked up live, so a card that has just been
  // played or has died takes its preview with it.
  const raisedInHand = raisedId != null && playerHand.some((c) => c.instanceId === raisedId);
  const previewTarget = raisedInHand
    ? { id: raisedId, from: 'hand', via: 'raise', anchor: 'hand' }
    : preview;
  const previewPool = { hand: playerHand, player: playerField, opponent: opponentField };
  const previewCard = previewTarget && !gameOver && !leaveMode
    ? previewPool[previewTarget.from]?.find((c) => c.instanceId === previewTarget.id) ?? null
    : null;
  const previewRules = previewCard?.ability && previewCard.ability !== 'none' ? abilityRules(previewCard.ability) : '';
  // A preview the keyboard opened says which keys drive it.
  const previewKeys = previewTarget?.via === 'focus' || previewTarget?.via === 'key';
  // What goes with the card, in words, so the placement can count the room it
  // takes (previewPlacement.captionHeight): its rules, its flavor line and the
  // keys. The flavor line is shown only where the placement found the room.
  const previewCaption = previewCard
    ? { rules: previewRules, flavor: previewCard.description ?? '', keys: previewKeys }
    : null;
  const previewPlacement = previewCard && feltGeom
    ? placePreview(
      feltGeom,
      previewTarget.anchor ?? previewTarget.from,
      previewCaption.rules || previewCaption.flavor || previewCaption.keys ? previewCaption : false,
    )
    : null;
  const previewShown = Boolean(previewPlacement && previewPlacement.zoom > 0);
  previewShownRef.current = previewShown;

  // Escape takes the preview down, however it was opened, and it stays down
  // until something opens it again: focus moving, the mouse coming back,
  // I. On document, because a hover preview may be up with focus nowhere.
  // A dialog over the board owns Escape (useDialog), so the preview leaves
  // it alone then.
  useEffect(() => {
    if (!previewShown) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      clearTimeout(previewTimerRef.current);
      clearTimeout(hideTimerRef.current);
      setPreview(null);
      setRaisedId(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [previewShown]);

  // I reads the cards from the keyboard: the focused card first (or the
  // first on the table), then each card in turn — Chuck's row, yours, your
  // hand — and Shift+I goes back. Focus alone only ever reached the cards
  // with a tab stop, so a keyboard player could not read Chuck's cards
  // outside targeting, a creature warming up, or the hand on Chuck's turn,
  // all of which a mouse or a finger can. Only while focus is on the board
  // (the key is handled on its root), never in a dialog over it, and the
  // preview keeps clear of the focused card's row.
  const readingOrder = [
    ...opponentField.map((c) => ({ id: c.instanceId, from: 'opponent' })),
    ...playerField.map((c) => ({ id: c.instanceId, from: 'player' })),
    ...playerHand.map((c) => ({ id: c.instanceId, from: 'hand' })),
  ];
  const onBoardKeyDown = (e) => {
    if ((e.key !== 'i' && e.key !== 'I') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (gameOver || leaveMode || !(e.target instanceof Element) || e.target.closest('[role="dialog"]')) return;
    if (readingOrder.length === 0) return;
    e.preventDefault();
    const focusedRow = e.target.closest('[data-field]')?.getAttribute('data-field') ?? null;
    const focusedId = e.target.closest('[data-card-id]')?.getAttribute('data-card-id')
      ?? e.target.closest('[data-hand-id]')?.getAttribute('data-hand-id');
    const at = previewShown ? readingOrder.findIndex((c) => c.id === previewTarget.id) : -1;
    const next = at === -1
      ? readingOrder.find((c) => String(c.id) === focusedId) ?? readingOrder[0]
      : readingOrder[(at + (e.shiftKey ? -1 : 1) + readingOrder.length) % readingOrder.length];
    setRaisedId(null);
    showPreview({ ...next, via: 'key', anchor: focusedRow ?? next.from });
  };
  // A preview I opened belongs to where focus was: once focus moves, it goes
  // (a card that takes focus opens its own straight after).
  const onBoardFocus = () => setPreview((cur) => (cur?.via === 'key' ? null : cur));

  return (
    // Exactly the viewport's height on touch screens. With a mouse it never
    // goes below 640px and the page scrolls instead: zooming the browser in
    // shrinks the CSS viewport, and a board fitted to it would answer by
    // making the cards smaller — the opposite of what zooming in asked for.
    // (The height must stay definite either way; the felt's fit is measured
    // from it.)
    <div
      className="game-surface relative w-full h-[100dvh] [@media(pointer:fine)]:h-[max(100dvh,40rem)] bar-backdrop overflow-hidden"
      ref={boardRef}
      data-last-call={lastCall ? '' : undefined}
      onKeyDown={onBoardKeyDown}
      onFocus={onBoardFocus}
    >
      <FxContext.Provider value={fx}>
      {/* The screen's heading, for a screen reader and for App, which puts
          the focus here when the battle opens (the tile that opened it is
          gone by then). The table says it visually. */}
      <h1 className="sr-only">{practice ? 'Practice battle' : 'Battle'} against {brawl?.rivalName || OPPONENT_NAME}</h1>
      <div className="absolute inset-0 grain pointer-events-none" aria-hidden="true" />
      {/* The house lights: last call's cold wash over the room, under all
          the content beside the grain, so no text sits under it (index.css,
          .house-lights; the lamp over the felt is a layer of the felt's own).
          Unlit until data-last-call is set on the board. */}
      <div className="house-lights absolute inset-0 z-0 pointer-events-none" aria-hidden="true" />
      {/* A hit to your face reddens the edges of the screen for a moment. */}
      {lastPlayerHit && <div key={lastPlayerHit.id} className="fx-vignette" aria-hidden="true" />}

      {/* Landscape phones: the board needs more height than a sideways phone
          has (two card rows, a hand and two rails in ~360px), and below that
          it overlaps itself — Chuck's cards across the turn controls. CSS
          decides when this shows (index.css, .rotate-hint). The board stays in
          the accessibility tree underneath, so assistive tech can still play. */}
      <div className="rotate-hint" aria-hidden="true">
        <Smartphone className="h-10 w-10 text-brass-300" strokeWidth={1.75} />
        <p className="font-display text-xl font-extrabold text-white">Turn your phone upright</p>
        <p className="text-sm text-plush-200 max-w-xs">The table needs more height than a sideways phone has. {OPPONENT_NAME} will wait.</p>
      </div>

      {/* The board's own way out, in the slot Chuck's rail leaves for it
          (pl-28), centred on the rail. The board owns it rather than App so
          that, while a game is live, it can ask before booking the loss.
          Above the rotate-phone card (z-30), so a landscape player can still
          leave. */}
      {onBackToMenu && (
        <button
          type="button"
          onClick={requestLeave}
          className={`btn-glass absolute top-[calc(0.375rem+env(safe-area-inset-top))] sm:top-[calc(0.625rem+env(safe-area-inset-top))] left-4 z-40 inline-flex h-11 items-center rounded-xl px-4 text-sm font-semibold ${FOCUS_OUTLINE}`}
        >
          {practice ? PRACTICE.leave : '← Menu'}
        </button>
      )}

      {/* Keyed by gameOver: when the game ends with the question still open
          (Chuck's turn plays on behind it), the dialog goes at once instead
          of fading out. A fade would finish after the result dialog had taken
          the focus, and its focus restore would then hand the focus back to
          "← Menu" behind that dialog, where Enter means leave, not Play
          Again. Gone in the same commit, it restores first. */}
      <AnimatePresence key={gameOver ? 'over' : 'live'}>
        {leaveMode && !gameOver && (
          <LeaveBattleDialog
            key="leave"
            mode={leaveMode}
            // Its way out is "← Sign in", back to the sign-in screen.
            practice={practice}
            // Asked of the store as it is drawn: the sign-in that changes the
            // answer can come from another tab with the question already up.
            stranded={!isOwnersGame(dealtForRef.current, saveOwner)}
            // What leaving books (recordAbandonment): the state behind Chuck's
            // turn is the last one before the board has shown it.
            won={fightRef.current?.phase === 'over' && fightRef.current.winner === 'player'}
            // A ladder brawl is settled on the ladder (settleBrawl) and never
            // touches the win streak, so its loss ends none.
            streak={brawl ? 0 : currentWinStreak}
            nightlyStreak={nightlyAtStake}
            onKeepPlaying={() => setLeaveMode(null)}
            onConcede={confirmLeave}
          />
        )}
      </AnimatePresence>

      {/* Game Over Overlay */}
      <AnimatePresence>
        {gameOver && (
          <GameOverDialog
            label={won ? 'Victory' : 'Defeat'}
            onEscape={() => onBackToMenu && onBackToMenu()}
          >
            <motion.div
              ref={resultPanelRef}
              initial={{ scale: 0.85, y: 30 }}
              animate={{ scale: 1, y: 0 }}
              // useDialog focused Play Again as the panel arrived at 85% of its
              // size, and the scroll that focus did was for a panel that is
              // shorter than the one that has just settled: on a screen the
              // Tab makes it taller than, the button was left half below the
              // fold. Once the panel is its own size, bring it back into view
              // (a no-op where it already is). A frame on, because with
              // reduced motion the panel reaches its size on the frame after
              // this callback.
              onAnimationComplete={() => requestAnimationFrame(() => {
                resultPanelRef.current?.querySelector('[data-autofocus]')?.scrollIntoView?.({ block: 'nearest' });
              })}
              className={`relative my-auto rounded-2xl px-6 py-7 [@media(max-height:880px)]:py-5 sm:px-8 text-center max-w-md w-full overflow-hidden dialog-panel ${won ? 'trim-brass' : ''}`}
            >
              {/* The light the medallion sits in: amber for a win, a cold
                  wash for a loss. */}
              <div
                aria-hidden="true"
                className={`absolute inset-x-0 top-0 h-48 pointer-events-none ${won
                  ? 'bg-[radial-gradient(ellipse_60%_80%_at_50%_0%,rgba(251,191,36,0.28),transparent_70%)]'
                  : 'bg-[radial-gradient(ellipse_60%_80%_at_50%_0%,rgba(129,140,248,0.16),transparent_70%)]'}`}
              />
              <motion.div
                animate={{ scale: [1, 1.15, 1], rotate: [0, 8, -8, 0] }}
                transition={{ duration: 0.6 }}
                className="relative mx-auto mb-4 h-20 w-20 rounded-full p-[3px] [@media(max-height:880px)]:mb-3 [@media(max-height:880px)]:h-16 [@media(max-height:880px)]:w-16"
                style={{ background: won ? RARITY_METAL.legendary : RARITY_METAL.common }}
                aria-hidden="true"
              >
                <div className="flex h-full w-full items-center justify-center rounded-full bg-night-900">
                  {won
                    ? <Trophy className="h-9 w-9 text-brass-300" strokeWidth={1.75} />
                    : <HeartCrack className="h-9 w-9 text-plush-300" strokeWidth={1.75} />}
                </div>
              </motion.div>
              {/* The headline and the line under it come from the tables in
                  resultLines.js, picked once when the game ended (resultCopy).
                  The first of each stands in for the instant before that. */}
              <h2 className={`relative text-balance font-display text-3xl sm:text-4xl font-extrabold leading-tight mb-2 ${won ? 'text-brass-gradient' : 'text-plush-100'}`}>
                {resultCopy?.title ?? RESULT_TITLES[won ? 'win' : 'loss'][0]}
              </h2>
              <p className="relative mb-2 text-balance text-plush-200">
                {resultCopy?.subline ?? RESULT_SUBLINES[won ? 'win' : 'loss'][0]}
              </p>
              {endQuip && (
                <p className="relative mb-5 text-sm italic text-plush-300">
                  🧸 {OPPONENT_NAME}: “{endQuip}”
                </p>
              )}

              {/* The Tab: what the battle paid, printed as a bar tab. The
                  night itemized, then XP and coins, the level's progress, a
                  level-up and its bonus coins when there is one, and a Battle
                  Pass tier the XP opened, then Chuck's running bill and a
                  footer (BarTab.jsx). It used to be two chips and a bar,
                  while a level-up paid 100 x the new level in coins without a
                  word. */}
              <NightSlip
                mvp={mvp}
                recap={recap}
                onWatch={replayId
                  ? () => openReplay({ id: replayId })
                  : replayLog
                    ? () => openReplay({ log: replayLog })
                    : null}
              />
              <BarTab rewards={battleRewards} footer={resultCopy?.footer} />
              {/* A practice hand has no shop. The line says what signing up
                  keeps: the packs counted from the live save, so it never
                  names one that is not there. A guest whose sign-up waits on
                  its email is told to confirm and sign in instead. */}
              {practice && (
                <p data-practice-result="" className="relative mb-5 text-sm leading-snug text-plush-200">
                  {practiceResult((cardPacks || 0) + (premiumPacks || 0) + (legendaryPacks || 0), { pending: signUpPending })}
                </p>
              )}
              {nightlyLine && (
                <p data-nightly-return="" role="status" className="relative mb-4 text-sm font-semibold leading-snug text-brass-200">
                  {nightlyLine}
                </p>
              )}
              {/* The nearest reward one more fight earns, picked once at the
                  end (settleOneMore). Words only: Play Again keeps the focus.
                  A whole-pixel line (leading-5, not snug's 19.25px): a
                  fractional one left Play Again a quarter-pixel under the
                  fold on a short screen, since the scroll that brings it
                  into view lands on whole pixels. */}
              {oneMore && (
                <p data-one-more={oneMore.id} className="relative mb-4 text-sm font-semibold leading-5 text-brass-200">
                  {oneMore.line}
                </p>
              )}
              {/* Upsell nudge — only shown when player is low on resources.
                  Out of coin packs gives way to the line above; low on gems
                  never does, and while the gem till is closed it says so and
                  opens Buy Gems, which lists the gems that are still free. */}
              {nudge && (
                <motion.div
                  initial={reducedMotion ? false : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.8 }}
                  className="relative mb-5 rounded-xl bg-black/25 ring-1 ring-white/5 p-3"
                >
                  <p data-shop-nudge={nudge} className="text-sm mb-2 text-plush-200">
                    {nudge === 'packs' ? RESULT_NUDGE.packs : (paymentsOpen ? RESULT_NUDGE.gemsOpen : RESULT_NUDGE.gemsClosed)}
                  </p>
                  <button
                    type="button"
                    onClick={() => (onOpenShop ? onOpenShop(nudge === 'gems' ? 'gems' : 'packs') : onBackToMenu())}
                    className={`btn-glass rounded-lg px-4 h-11 text-sm font-bold ${FOCUS_OUTLINE}`}
                  >
                    Visit Shop
                  </button>
                </motion.div>
              )}

              {brawl && (
                <div className="relative mb-4">
                  <p className="mb-3 text-sm text-plush-200">The ladder takes the finish. The till keeps its hands to itself.</p>
                  <p className="label-caps mb-2 text-plush-300">Leave them a line</p>
                  <div className="grid grid-cols-2 gap-2">
                    {TAUNTS.map((taunt) => (
                      <button
                        key={taunt.id}
                        type="button"
                        aria-pressed={tauntPick === taunt.id}
                        onClick={() => { tauntRef.current = taunt.id; setTauntPick(taunt.id); }}
                        className={`btn-glass h-11 rounded-xl px-2 text-sm font-bold ${FOCUS_OUTLINE} ${tauntPick === taunt.id ? 'border-2 border-brass-300' : ''}`}
                      >
                        {taunt.short}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className={`relative flex justify-center gap-3 ${practice ? 'flex-col' : ''}`}>
                {/* The dialog's first focus (useDialog's data-autofocus), so
                    Enter plays again. The upsell above comes first in the
                    DOM, and it used to take the focus for every player low
                    on gems or packs: Enter left the battle for the Shop.
                    Pressed from the keys, the focus goes on to the new game's
                    End Turn: this button goes with the panel, and the focus
                    went to the page. A ladder ticket is one result, so it
                    has no Play Again: Menu takes the focus instead. A nightly
                    sitting is the same: the tile says no rematch, and Play
                    Again was a second fight the night had already closed.
                    A practice hand's first focus is the sign-up that keeps the
                    tab, or, with a sign-up waiting on its email, the way back
                    to the panel that says to confirm it and sign in. */}
                {practice && onBackToMenu && (
                  <button type="button" data-autofocus="" onClick={onBackToMenu} className={`${ACTION} btn-brass w-full`}>
                    {signUpPending ? PRACTICE.keepPending : PRACTICE.keep}
                  </button>
                )}
                {!brawl && !daily && (
                  <button
                    type="button"
                    data-autofocus={practice ? undefined : ''}
                    onClick={(e) => {
                      if (viaKeys(e)) refocusRef.current = { kind: 'turn', from: e.currentTarget };
                      // Whether a one-more line (oneMore.js) was up when the
                      // player chose another fight: the measure of that line.
                      trackProduct('play_again', { nudged: Boolean(oneMore), practice: Boolean(practice) });
                      restartGame();
                    }}
                    className={`${ACTION} ${practice ? 'btn-glass w-full' : 'btn-brass min-w-[8rem]'}`}
                  >
                    Play Again
                  </button>
                )}
                {onBackToMenu && !practice && (
                  <button type="button" data-autofocus={brawl || daily ? '' : undefined} onClick={onBackToMenu} className={`${ACTION} btn-glass min-w-[6rem]`}>
                    Menu
                  </button>
                )}
                {/* A sat Nightly can be shown off: the date, the result in
                    numbers and the streak, with a link to the front door
                    (NightlyShare). Menu keeps the focus. */}
                {nightlyShareable && (
                  <NightlyShare
                    nightKey={daily.key}
                    dailyKey={dailyKey}
                    dailyResult={dailyResult}
                    dailyStreak={dailyStreak}
                    dailyBest={dailyBest}
                    turn={turnCount}
                    health={won ? playerHealth : 0}
                    onNote={setNightlyNote}
                    className={`${ACTION} btn-glass min-w-[6rem]`}
                  />
                )}
              </div>
              {nightlyShareable && (
                <p
                  role="status"
                  data-share-note=""
                  className={nightlyNote ? 'relative mt-3 text-center text-xs leading-snug text-plush-300' : 'sr-only'}
                >
                  {nightlyNote}
                </p>
              )}
            </motion.div>
          </GameOverDialog>
        )}
      </AnimatePresence>

      <div className="relative z-10 flex h-full flex-col">
        {/* Opponent's rail. pl-28 leaves room for the "← Menu" control; the
            safe-area padding keeps it out from under a notch when the game is
            installed full-screen (the viewport is viewport-fit=cover). */}
        <div className="hud-opponent shrink-0 h-[calc(3.5rem+env(safe-area-inset-top))] sm:h-[calc(4rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] flex items-center justify-between gap-2 pl-28 pr-3 sm:pr-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Avatar ring={OPPONENT_RING} />
            <div className="min-w-0">
              <div className="font-display font-extrabold text-white leading-tight truncate max-w-[7rem] sm:max-w-none">{brawl?.rivalName || OPPONENT_NAME}</div>
              {practice && (
                <div data-practice="" className="truncate text-[11px] font-semibold text-brass-200 max-w-[8rem] sm:max-w-none">{PRACTICE.chip}</div>
              )}
              {daily && (
                <div data-daily="" className="truncate text-[11px] font-semibold text-brass-200 max-w-[8rem] sm:max-w-none">{daily.modifier.name}</div>
              )}
              <div className="text-red-200/80 text-[11px] whitespace-nowrap">
                Deck: {opponentDeck.length}
                {opponentDeck.length === 0 && (
                  <span className="text-brass-200" data-fatigue="opponent"> · next {opponentFatigue + 1}</span>
                )}
              </div>
            </div>
            {/* Opponent's draw pile, face down on the table */}
            {opponentDeck.length > 0 && (
              <div className="relative w-8 h-11 shrink-0 hidden sm:block" aria-hidden="true">
                <div className="absolute inset-0 rotate-6"><CardBack className="w-8 h-11" mini /></div>
                <div className="absolute inset-0 -rotate-3"><CardBack className="w-8 h-11" mini /></div>
                <CardBack className="w-8 h-11" mini />
              </div>
            )}
          </div>
          <HealthMeter
            hp={opponentHealth}
            max={opponentMaxHealth}
            side="opponent"
            fill="[&>div]:bg-gradient-to-r [&>div]:from-red-600 [&>div]:to-rose-400"
            label={`${OPPONENT_NAME} health: ${opponentHealth} of ${opponentMaxHealth}`}
          />
        </div>

        {/* The table, and beside it from md up the log and the controls. */}
        <div className="relative flex-1 min-h-0 flex flex-col md:flex-row gap-2 md:gap-4 px-2 sm:px-4 lg:px-6 pt-2 sm:pt-3">
          <div className="table-rail flex-1 min-h-0 min-w-0">
            <div
              ref={feltRef}
              onClick={foeActing ? hurryFoe : undefined}
              data-shake={boardShake || undefined}
              className="felt-table felt-print stitched relative h-full rounded-[15px] grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-3 px-3.5 py-3 sm:p-4"
            >
              {/* The lamp over the felt, brightened by last call. Absolute,
                  so it takes no place in the grid (and fitField's
                  measurement of the felt is untouched), and under the cards
                  and text like the print on the cloth (z -1 in the felt's own
                  stacking context). */}
              <div className="felt-lamp" aria-hidden="true" />
              {/* Chuck's trash talk — decorative speech bubble in the felt's
                  corner on his side; the battle log is the accessible record,
                  so this is hidden from assistive tech. From xl up only: the
                  rows are centred, and narrower than that a full row reaches
                  the corner (measured: at 1024px a three-card row starts at
                  x=261 and a full bubble ends at 263; at 390 the bubble hid
                  his opener's name and cost at every deal). Below xl the line
                  goes on the centre line instead, which never covers a card. */}
              <AnimatePresence>
                {oppQuip && (
                  <motion.div
                    key={oppQuip.id}
                    data-speech="opponent"
                    aria-hidden="true"
                    initial={{ opacity: 0, y: -8, scale: 0.9 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={{ type: 'spring', stiffness: 350, damping: 22 }}
                    className="absolute top-3 left-3 z-20 max-w-[220px] pointer-events-none hidden xl:block"
                  >
                    <div className="relative bg-plush-100 text-night-900 text-xs sm:text-sm font-semibold rounded-2xl rounded-tl-sm px-3 py-2 shadow-[0_10px_24px_-8px_rgba(0,0,0,0.8)] ring-1 ring-red-300/70">
                      <span className="mr-1">🧸</span>
                      {oppQuip.text}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Chuck's half */}
              <div data-coach-scroll="" className="self-center flex justify-center items-start gap-2 sm:gap-3" style={{ zoom: fieldZoom }}>
                {/* Keyed by game: Play Again remounts the row, rather than
                    playing the last game's cards out as if they had died. */}
                <AnimatePresence key={gameId}>
                {opponentField.map((card) => {
                  const mark = aimMarks.get(card);
                  const hittable = Boolean(mark);
                  const aimed = mark?.hit ?? null;
                  const blind = Boolean(mark?.blind);
                  // A bear the rules exclude is still a button, so the click
                  // can say why. Its name must not be the bare "Attack <name>"
                  // a legal target uses when the outcome failed to render.
                  const attackName = hittable ? mark.label : blockedAttackLabel(card, opponentField);
                  const press = {
                    ...describedPress(
                      pressable((e) => attackTarget(card, e), attackName, targetingMode),
                      `desc-field-${card.instanceId}`,
                    ),
                    ...(hittable ? {
                      onPointerEnter: () => setAimId(card.instanceId),
                      onPointerLeave: () => setAimId((id) => (id === card.instanceId ? null : id)),
                    } : {}),
                  };
                  const inspect = inspectHandlers({ id: card.instanceId, from: 'opponent' }, { hold: 'preview' });
                  const badgePx = legibleSize(10, fieldZoom);

                  return (
                    <FieldSlot
                      key={card.instanceId}
                      cardId={card.instanceId}
                      side="opponent"
                      initial={{ y: -40, opacity: 0 }}
                      animate={{ y: 0, opacity: 1 }}
                      data-field="opponent"
                      className={`relative rounded-[10px] ${FOCUS_OUTLINE} ${hittable ? 'cursor-crosshair' : ''}`}
                      press={press}
                      {...inspect}
                      onFocus={(e) => {
                        inspect.onFocus?.(e);
                        if (hittable) setAimId(card.instanceId);
                      }}
                      onBlur={(e) => {
                        inspect.onBlur?.(e);
                        if (hittable) setAimId((id) => (id === card.instanceId ? null : id));
                      }}
                    >
                      <div
                        data-target-ring={hittable ? '' : undefined}
                        className={`relative rounded-[10px] transition-shadow ${hittable
                          ? 'ring-2 ring-red-400 shadow-[0_0_22px_4px_rgba(248,113,113,0.55)]'
                          : ''}`}
                      >
                        {/* Only the card dims for stealth; the band and tags
                            stay at full strength so they keep their contrast.
                            The face is said in words (CardWords). */}
                        <div aria-hidden="true" className={card.stealthActive ? 'opacity-50' : ''}>
                          <TeddyCard
                            teddy={card}
                            lift={false}
                            wearRing={false}
                            variant="board"
                            side="opponent"
                            tauntActive={card.ability === 'taunt' && !card.stealthActive}
                            attackDelta={effectiveAttack(card, opponentField, { health: opponentHealth }) - card.attack}
                            raisedNote={attackAuraNote(card, opponentField) || 'a Royal ally'}
                            nameless={fieldZoom < NAMELESS_BELOW}
                            zoom={fieldZoom}
                            artLoading="eager"
                          />
                        </div>
                        {card.stealthActive && <StealthBand zoom={fieldZoom} />}
                        {/* Tells the player which of Chuck's teddies can
                            actually swing at them next turn — without it,
                            summoning sickness is only legible on their own
                            half of the table. */}
                        {card.hungover && <StatusChip zoom={fieldZoom}>Hungover</StatusChip>}
                        {card.summoningSick && !card.hungover && (
                          <StatusChip zoom={fieldZoom}>{arrivalChip(card)}</StatusChip>
                        )}
                        <CardWords id={`desc-field-${card.instanceId}`} card={card} press={press}>
                          {describeCard(card, { attack: effectiveAttack(card, opponentField, { health: opponentHealth }), aura: attackAuraNote(card, opponentField, { health: opponentHealth }) })}
                        </CardWords>
                        {hittable && mark.badge && (
                          <span
                            data-target-mark=""
                            data-strike-outcome={aimed.kills ? 'kill' : 'hit'}
                            aria-hidden="true"
                            className="pointer-events-none absolute top-8 left-1/2 z-30 w-fit -translate-x-1/2 whitespace-nowrap rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold leading-[14px] text-white ring-2 ring-red-200 shadow-lg"
                            style={badgePx > 10 ? { fontSize: badgePx, lineHeight: `${Math.round(badgePx * 1.15)}px` } : undefined}
                          >
                            {mark.badge}
                          </span>
                        )}
                        {hittable && blind && (
                          <span data-target-mark="" className="absolute -top-2.5 -right-2.5 z-20 grid h-7 w-7 place-items-center rounded-full bg-red-600 ring-2 ring-red-200 shadow-lg" aria-hidden="true">
                            <Crosshair className="h-4 w-4 text-white" />
                          </span>
                        )}
                      </div>
                    </FieldSlot>
                  );
                })}
                </AnimatePresence>
                {directTargets && (
                  <motion.div
                    whileHover={{ scale: 1.04 }}
                    whileFocus={{ scale: 1.04 }}
                    className={`w-24 h-36 rounded-[10px] border-2 border-dashed border-red-400/80 bg-red-950/50 shadow-[0_0_22px_rgba(248,113,113,0.35)] flex flex-col items-center justify-center gap-2 cursor-crosshair ${FOCUS_OUTLINE}`}
                    {...pressable(attackOpponentDirectly, opponentField.some(c => c.type === 'trap') ? 'Strike (springs trap)' : 'Attack opponent directly')}
                    data-face-attack=""
                    aria-describedby={faceLine ? faceAimId : undefined}
                    onPointerEnter={() => setAimId('face')}
                    onPointerLeave={() => setAimId((id) => (id === 'face' ? null : id))}
                    onFocus={() => setAimId('face')}
                  >
                    <Crosshair className="h-7 w-7 text-red-300" aria-hidden="true" />
                    <span className="text-red-200 text-xs font-bold text-center px-1">
                      {opponentField.some(c => c.type === 'trap') ? 'Strike (springs trap)' : 'Attack Directly'}
                    </span>
                    {faceLine && <span id={faceAimId} className="sr-only">{faceLine}</span>}
                  </motion.div>
                )}
              </div>

              {/* The centre line: momentum, the turn plaque, and a second line
                  that is always reserved — the targeting prompt; else, below
                  xl, the last thing said (Chuck's quip or your emote); else,
                  below md, the latest event — so nothing appearing there
                  moves the rows. */}
              <div ref={centreRef} className="relative flex flex-col items-center gap-1.5">
                <div className="flex w-full items-center gap-2 sm:gap-3">
                  <MomentumMeter value={playerMomentum} glow={!gameOver} />
                  <span className="h-px flex-1 bg-gradient-to-r from-transparent to-brass-300/45" aria-hidden="true" />
                  <div
                    data-turn-plaque=""
                    className={`relative z-50 shrink-0 rounded-lg px-3 sm:px-4 py-1 font-display font-extrabold text-sm sm:text-base whitespace-nowrap shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_6px_14px_-6px_rgba(0,0,0,0.8)] ${playerTurn ? 'text-night-950' : 'text-white'} ${banner ? 'invisible' : ''}`}
                    style={{ background: playerTurn ? PLAQUE_BRASS : PLAQUE_CRIMSON }}
                  >
                    Turn {turnCount}
                    <span className="mx-1.5 opacity-60" aria-hidden="true">·</span>
                    {playerTurn
                      ? <>You<span className="hidden min-[360px]:inline">r move</span></>
                      : <>{OPPONENT_NAME}<span className="hidden min-[360px]:inline">&apos;s turn</span></>}
                  </div>
                  <span className="h-px flex-1 bg-gradient-to-l from-transparent to-brass-300/45" aria-hidden="true" />
                  <span className="hidden lg:block w-32 shrink-0" aria-hidden="true" />
                </div>

                {/* Two lines tall below xl, where Chuck's lines show here:
                    they run to 63 characters, and one line at 390px holds
                    about 42, which cut most of them before the punchline. */}
                <div className="flex min-h-8 xl:min-h-[1.5rem] max-w-full items-center justify-center">
                  {targetingMode ? (
                    <div
                      data-strike-preview=""
                      className="relative flex max-w-full items-center gap-1.5 rounded-full bg-red-950/90 px-3 py-1 text-xs font-bold text-red-100"
                    >
                      {/* The ring pulses, not the text, so the prompt keeps its
                          contrast at every point of the pulse. */}
                      <span className="absolute inset-0 rounded-full ring-1 ring-red-400/70 motion-safe:animate-pulse" aria-hidden="true" />
                      <Crosshair className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        Pick a victim for {selectedCard?.name}{strike?.tail ? ` · ${strike.tail}` : ''}
                      </span>
                    </div>
                  ) : speech ? (
                    /* Up to two lines (every line in the pools fits two at
                       320px), and the whole line is in the log as well. Keyed
                       so each new line fades in. Framer Motion owns this
                       element's transform, so it carries no transform class. */
                    <motion.div
                      key={`${speech.who}-${speech.id}`}
                      aria-hidden="true"
                      data-speech={speech.who}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2 }}
                      className={`xl:hidden max-w-full line-clamp-2 break-words rounded-2xl px-3 py-0.5 text-center text-xs leading-[14px] font-semibold text-night-900 pointer-events-none ${banner ? 'invisible' : ''} ${speech.who === 'opponent'
                        ? 'bg-plush-100 ring-1 ring-red-300/70'
                        : 'bg-brass-200 ring-1 ring-brass-400/70'}`}
                    >
                      <span className="mr-1">{speech.who === 'opponent' ? '🧸' : '🎭'}</span>
                      {speech.text}
                    </motion.div>
                  ) : latestLog && (
                    /* Latest-event ticker for screens without the log panel.

                       Purely visual: aria-hidden, because the sr-only log below
                       is the single announcer. This element used to BE the
                       announcer, carrying the only aria-live on the board —
                       with md:hidden on it. A live region inside a display:none
                       subtree is out of the accessibility tree, so on any
                       viewport >= 768px nothing was ever announced: a
                       screen-reader player pressed End Turn and was told
                       nothing about Chuck's plays, their creature dying, the
                       damage they took, or that it was their turn again. */
                    <div
                      aria-hidden="true"
                      className={`md:hidden max-w-full line-clamp-2 break-words rounded-2xl bg-night-950/80 ring-1 ring-white/5 px-3 py-1 text-xs leading-4 text-plush-200 pointer-events-none ${banner ? 'invisible' : ''}`}
                    >
                      {latestLog}
                    </div>
                  )}
                </div>

                {/* The board's one announcer, present at every viewport and
                    visually hidden rather than display:none, so it is always in
                    the accessibility tree. A log of the recent entries, each
                    its own node, rather than one line of text: Chuck's attack
                    wave writes several entries in one render ("X UNSTUFFED Y",
                    then the face hit), and a single text node jumped straight
                    to the last of them, so a screen-reader player was never
                    told their creature had died. Each added node is announced. */}
                <div role="log" aria-live="polite" className="sr-only">
                  {battleLog.slice(-LOG_SPOKEN).map((entry) => (
                    <div key={entry.id}>{entry.message}</div>
                  ))}
                </div>
              </div>

              {/* The player's half */}
              <div data-coach-scroll="" className="self-center flex justify-center items-start gap-2 sm:gap-3" style={{ zoom: fieldZoom }}>
                <AnimatePresence key={gameId}>
                {playerField.map((card) => {
                  const selected = selectedCard?.instanceId === card.instanceId;
                  // A ready creature is an attacker the player can pick at
                  // any point in their turn; nothing else on their side is.
                  const ready = playerMove && canAttack(card);
                  const resting = card.type === 'action' && !canAttack(card);
                  /* Only a ready creature is a button: a warming-up or spent
                     one, or a trap, would be a "Select … to attack" that
                     cannot attack, and its chip ("Warming Up", "Exhausted")
                     already says why. A tap on one still reaches
                     selectCardForAttack, which owns the rejection messages,
                     so a pointer player who tries is told the rule rather
                     than met with silence. */
                  const press = ready
                    ? describedPress(pressable(() => selectCardForAttack(card), `Select ${card.name} to attack`), `desc-field-${card.instanceId}`)
                    : (playerMove ? { onClick: () => selectCardForAttack(card) } : {});
                  return (
                    <FieldSlot
                      key={card.instanceId}
                      cardId={card.instanceId}
                      side="player"
                      initial={{ y: 30, opacity: 0, scale: 0.88 }}
                      animate={{ y: 0, opacity: 1, scale: 1 }}
                      transition={{ type: 'spring', stiffness: 380, damping: 26 }}
                      whileHover={ready ? { y: -5 } : undefined}
                      whileFocus={ready ? { y: -5 } : undefined}
                      className={`relative rounded-[10px] ${FOCUS_OUTLINE} ${ready ? 'cursor-pointer' : ''}`}
                      press={press}
                      data-field="player"
                      {...inspectHandlers({ id: card.instanceId, from: 'player' }, { hold: 'preview' })}
                    >
                      <div
                        data-target-ring={selected || ready ? '' : undefined}
                        className={`relative rounded-[10px] transition-shadow ${selected
                          ? 'ring-2 ring-brass-300 shadow-[0_0_24px_4px_rgba(251,191,36,0.55)]'
                          : ready ? 'shadow-[0_0_18px_2px_rgba(52,211,153,0.5)]' : ''}`}
                      >
                        {/* Resting dims the art alone: the Taunt frame, the
                            name and the stats keep their strength. The face
                            is said in words (CardWords). */}
                        <div aria-hidden="true">
                          <TeddyCard
                            teddy={card}
                            cosmeticBorder={cosmeticBorder}
                            lift={false}
                            variant="board"
                            side="player"
                            resting={resting}
                            tauntActive={card.ability === 'taunt' && !card.stealthActive}
                            attackDelta={effectiveAttack(card, playerField, { health: playerHealth }) - card.attack}
                            raisedNote={attackAuraNote(card, playerField) || 'a Royal ally'}
                            nameless={fieldZoom < NAMELESS_BELOW}
                            zoom={fieldZoom}
                            artLoading="eager"
                          />
                        </div>
                        {card.stealthActive && <StealthBand zoom={fieldZoom} />}
                        {card.hungover && <StatusChip zoom={fieldZoom}>Hungover</StatusChip>}
                        {card.hasAttacked && !card.hungover && <StatusChip zoom={fieldZoom}>Exhausted</StatusChip>}
                        {card.summoningSick && !card.hasAttacked && !card.hungover && (
                          <StatusChip zoom={fieldZoom}>{arrivalChip(card)}</StatusChip>
                        )}
                        <CardWords id={`desc-field-${card.instanceId}`} card={card} press={press}>
                          {describeCard(card, { attack: effectiveAttack(card, playerField, { health: playerHealth }), aura: attackAuraNote(card, playerField, { health: playerHealth }) })}
                        </CardWords>
                      </div>
                    </FieldSlot>
                  );
                })}
                </AnimatePresence>
              </div>

              {/* The banner (see its effect): a turn's, or last call's. Over
                  the centre line, which is empty of controls at a turn
                  boundary. Last call's is plain cold white: no colour of
                  the board's (brass for you, red for Chuck) is its. */}
              {banner && (
                <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 z-50 flex -translate-y-1/2 justify-center">
                  <div
                    key={banner.id}
                    data-banner={banner.lastCall ? 'last-call' : 'turn'}
                    className={`fx-banner rounded-xl px-8 py-2.5 font-display text-3xl font-extrabold tracking-tight shadow-[0_18px_40px_-14px_rgba(0,0,0,0.9)] sm:text-4xl ${banner.lastCall
                      ? 'bg-night-950/90 ring-1 ring-plush-100/40'
                      : banner.turn === 'player'
                        ? 'bg-night-950/90 ring-1 ring-brass-300/50'
                        : 'bg-night-950/90 ring-1 ring-red-400/50'}`}
                  >
                    {banner.lastCall
                      ? <span className="text-plush-100">{LAST_CALL_BANNER}</span>
                      : banner.turn === 'player'
                        ? <span className="text-brass-gradient">{banner.text}</span>
                        : <span className="text-red-300">{banner.text}</span>}
                  </div>
                </div>
              )}

              {/* The player's emote bubble (Teddy Emote cosmetic), in the
                  felt's corner on their side — same decorative treatment, and
                  the same xl threshold, as Chuck's; the battle log carries the
                  accessible record. */}
              <AnimatePresence>
                {playerQuip && (
                  <motion.div
                    key={playerQuip.id}
                    data-speech="player"
                    aria-hidden="true"
                    initial={{ opacity: 0, y: 8, scale: 0.9 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={{ type: 'spring', stiffness: 350, damping: 22 }}
                    className="absolute bottom-3 left-3 z-20 max-w-[220px] pointer-events-none hidden xl:block"
                  >
                    {/* brass-200, not brass-100: the palette starts at 200, so
                        bg-brass-100 generated no CSS at all. The bubble was
                        transparent and its near-black text sat on the
                        near-black battlefield — a 1:1 contrast ratio.
                        src/tailwindShades.test.js now fails on any class
                        naming a shade the palette lacks. */}
                    <div className="relative bg-brass-200 text-night-900 text-xs sm:text-sm font-semibold rounded-2xl rounded-bl-sm px-3 py-2 shadow-[0_10px_24px_-8px_rgba(0,0,0,0.8)] ring-1 ring-brass-400/70">
                      <span className="mr-1">🎭</span>
                      {playerQuip.text}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Ability callout — names the rule a card just brought to the
                  table. Inside the felt so it centres on the table, not the
                  window (they differ by the log column at md+). Centred by a
                  plain wrapper: Framer Motion writes an inline transform for
                  y/scale, which silently replaced the -translate-x-1/2 this
                  used to carry, so the callout hung off to the right. */}
              <AnimatePresence>
                {showAbilityPopup && (
                  <div
                    key={`${showAbilityPopup.name}-${showAbilityPopup.ability}`}
                    data-ability-callout=""
                    className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-30 w-max max-w-[calc(100%-1rem)] pointer-events-none"
                  >
                    <motion.div
                      initial={{ opacity: 0, y: -16, scale: 0.85 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.9 }}
                      className="dialog-panel rounded-xl px-5 py-3 text-center"
                    >
                      <div className="label-caps text-brass-300">{showAbilityPopup.ability}</div>
                      <div className="font-display text-lg font-extrabold text-white">{showAbilityPopup.name}</div>
                      <div className="text-sm text-plush-200">{abilityRules(showAbilityPopup.ability)}</div>
                    </motion.div>
                  </div>
                )}
              </AnimatePresence>

              {/* The card being read, at full size (see CardPreview). */}
              {previewShown && (
                <CardPreview
                  card={previewCard}
                  placement={previewPlacement}
                  rules={previewPlacement.kept.rules ? previewRules : ''}
                  flavor={previewPlacement.kept.flavor ? previewCaption.flavor : ''}
                  keys={previewPlacement.kept.keys && previewKeys}
                  hoverable={previewTarget.via === 'hover'}
                  dismissible
                  onKeep={keepPreview}
                  onDismiss={() => { hidePreview(); setRaisedId(null); }}
                  costDelta={previewTarget.from === 'hand' ? effectiveCost(previewCard, playerField) - previewCard.cost : 0}
                  // A hand card is not on the table yet, so no aura reaches it.
                  attackDelta={previewTarget.from === 'hand'
                    ? 0
                    : effectiveAttack(previewCard, previewTarget.from === 'player' ? playerField : opponentField, { health: previewTarget.from === 'player' ? playerHealth : opponentHealth }) - previewCard.attack}
                  raisedNote={previewTarget.from === 'hand'
                    ? 'a Royal ally'
                    : (attackAuraNote(previewCard, previewTarget.from === 'player' ? playerField : opponentField) || 'a Royal ally')}
                  cosmeticBorder={previewTarget.from === 'opponent' ? null : cosmeticBorder}
                  wearRing={previewTarget.from !== 'opponent'}
                />
              )}
            </div>
          </div>

          {/* Beside the table from md up; rows under it on phones. */}
          <div className="shrink-0 flex flex-col gap-2 md:gap-3 md:w-56 md:pb-1">
            {/* The room an open toast docks into from md up (see toastRoom). */}
            {toastRoom > 0 && (
              <div aria-hidden="true" data-toast-room="" className="hidden md:block shrink-0" style={{ height: toastRoom }} />
            )}
            {/* Battle log — a panel from md up; phones get the ticker on the
                centre line instead, since a panel there would cover cards.
                tabIndex + role/aria-label make the scrolling panel keyboard-
                reachable (axe: scrollable-region-focusable), and the region
                itself is the scroller, which axe requires. It has no aria-live
                of its own; the sr-only log on the table is the one announcer.
                Newest first, so the entry that just happened is in view, and
                set apart as the log's headline. */}
            <div
              role="region"
              aria-label="Battle log"
              tabIndex={0}
              className={`hidden md:block flex-1 min-h-0 overflow-y-auto panel-glass rounded-xl p-3 ${FOCUS_OUTLINE}`}
            >
              <div className="flex items-center gap-1.5 mb-2 text-brass-300">
                <ScrollText className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="label-caps">Battle Log</span>
              </div>
              {[...battleLog].reverse().map((entry, i) => (
                <div
                  key={entry.id}
                  data-newest={i === 0 ? '' : undefined}
                  className={`text-xs leading-snug py-1.5 border-b border-white/[0.06] last:border-0 ${i === 0
                    ? '-mx-1.5 mb-1 rounded-md border-l-2 border-l-brass-300 bg-white/[0.06] pl-2 pr-1.5 font-semibold text-plush-100'
                    : 'text-plush-300'}`}
                >
                  {entry.message}
                </div>
              ))}
            </div>

            {/* Battle Pass emote cosmetics — only rendered once unlocked, on a
                line of their own so the turn controls below never wrap around
                them. Usable on either turn (heckling Chuck mid-swing is the
                point). */}
            {!gameOver && emotes.length > 0 && (
              <div className="flex flex-row justify-center gap-2">
                {emotes.map((emote) => (
                  <button
                    type="button"
                    key={emote.name}
                    onClick={() => sendEmote(emote)}
                    // Named as the pass sells it ("Trash Talk emote"), not by its save key.
                    aria-label={cosmeticLong(emote.name)}
                    title={cosmeticLong(emote.name)}
                    className={`btn-glass flex-none grid place-items-center h-11 w-11 rounded-xl text-lg ${FOCUS_OUTLINE}`}
                  >
                    {emote.icon}
                  </button>
                ))}
              </div>
            )}

            {/* Phone log. The centre line gives its spot to a quip, so the
                record itself is this panel: it stays while Chuck is talking,
                and it is one tap, not a replacement for the line. */}
            {logOpen && (
              <div
                id="battle-log-phone"
                role="region"
                aria-label="Battle log"
                tabIndex={0}
                className={`md:hidden max-h-36 overflow-y-auto panel-glass rounded-xl p-2 ${FOCUS_OUTLINE}`}
              >
                {[...battleLog].reverse().map((entry, i) => (
                  <div
                    key={entry.id}
                    className={`text-xs leading-snug py-1.5 border-b border-white/[0.06] last:border-0 ${i === 0 ? 'font-semibold text-plush-100' : 'text-plush-300'}`}
                  >
                    {entry.message}
                  </div>
                ))}
              </div>
            )}

            {/* Game controls. The line keeps its height on Chuck's turn, when
                the buttons are gone: below md the table's height depends on
                it, and an empty line made the whole table grow and shrink at
                every turn boundary. Concede is icon-only on phones, to keep
                the line short enough not to wrap. */}
            {mulliganOpen && (
              <p data-mulligan="" className="text-center text-xs font-semibold text-plush-100">
                Opening hand. Throw any back. Once.
              </p>
            )}
            <p data-turn-slip="" className="max-w-full truncate px-2 text-center text-[11px] leading-4 text-plush-200">
              {foeTally || shownRound(turnSlip, foeNote)}
            </p>
            <div role="group" aria-label="Battle actions" className="flex min-h-11 flex-row flex-wrap items-center justify-center gap-2 md:flex-col md:items-stretch">
              <button
                type="button"
                className={`${ACTION} btn-glass md:hidden h-11 w-11 !px-0`}
                aria-expanded={logOpen}
                aria-controls="battle-log-phone"
                aria-label={logOpen ? 'Hide battle log' : 'Battle log'}
                onClick={() => setLogOpen((open) => !open)}
              >
                <ScrollText className="h-4 w-4" aria-hidden="true" />
              </button>
              {!gameOver && !playerTurn && (
                <span
                  className={`text-xs italic text-plush-300 ${foeActing ? 'line-clamp-2 min-w-0 max-w-60 flex-1 text-center leading-4 md:max-w-none md:flex-none' : ''}`}
                  aria-hidden="true"
                >
                  {thinkingLine}
                </span>
              )}
              {/* A tap on the felt or Enter does the same (hurryFoe): this is
                  the one that says so. Icon-only on phones, like Concede,
                  whose place it takes. */}
              {foeActing && !gameOver && (
                <button
                  type="button"
                  title={STORY_LINES.hurry}
                  data-hurry=""
                  className={`${ACTION} btn-glass min-w-11 !px-3 sm:!px-4 text-xs`}
                  onKeyDown={ignoreKeyRepeat}
                  onClick={hurryFoe}
                >
                  <FastForward className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">{STORY_LINES.hurry}</span>
                </button>
              )}
              {targetingMode && (
                <button
                  type="button"
                  data-coach-id="cancel"
                  className={`${ACTION} btn-glass`}
                  onClick={(e) => {
                    if (viaKeys(e) && selectedCard) refocusRef.current = { kind: 'select', id: selectedCard.instanceId };
                    cancelTargeting();
                  }}
                >
                  Cancel
                </button>
              )}
              {/* Only with a teddy to rally (canRally): with none, a full
                  gauge would buy nothing, and a brass Rally sat beside the
                  brass End Turn that no-moves-left lights. */}
              {!gameOver && playerTurn && canRally(moveState) && (
                <button
                  type="button"
                  data-coach-id="rally"
                  className={`${ACTION} btn-brass foil relative`}
                  onClick={(e) => {
                    if (viaKeys(e)) refocusRef.current = { kind: 'turn' };
                    rally();
                  }}
                >
                  {/* Above the foil band (::after), which would otherwise
                      sweep across the label and wash it out. */}
                  <span className="relative z-10 inline-flex items-center gap-1.5">
                    <Zap className="h-4 w-4" fill="currentColor" aria-hidden="true" />
                    Rally!
                  </span>
                </button>
              )}
              {/* The one turn control. Glass while the player still has a
                  move (a ready attacker, a card worth playing, a Rally),
                  brass once they have none, like Hearthstone's End Turn. */}
              {mulliganOpen && (
                <>
                  {mulliganPicks.size > 0 && (
                    <button
                      type="button"
                      data-coach-id="swap"
                      className={`${ACTION} btn-glass`}
                      onClick={() => finishMulligan(mulliganPicks)}
                    >
                      Swap {mulliganPicks.size}
                    </button>
                  )}
                  <button
                    type="button"
                    data-coach-id="keep"
                    className={`${ACTION} btn-brass`}
                    onClick={() => finishMulligan(new Set())}
                  >
                    Keep hand
                  </button>
                </>
              )}
              {playerMove && (
                <button
                  ref={endTurnRef}
                  type="button"
                  data-coach-id="end"
                  className={`${ACTION} ${outOfMoves ? 'btn-brass end-turn-ready' : 'btn-glass'}`}
                  data-out-of-moves={outOfMoves ? '' : undefined}
                  onClick={endTurn}
                >
                  End Turn
                </button>
              )}
              {!gameOver && playerTurn && (
                <button
                  type="button"
                  title="Concede"
                  className={`${ACTION} btn-glass min-w-11 !px-3 sm:!px-4 text-plush-300 hover:text-white text-xs md:mt-1`}
                  onClick={concedeGame}
                >
                  <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">Concede</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* The coach of a player's first two fights sits above the hand, in
            the flow, so it covers nothing: the hand's own padding stays the
            room a raised card lifts into. It reads the table and says one
            line about it (src/lib/coach.js). */}
        {coachArmed && !gameOver && (
          <Coach
            boardRef={boardRef}
            gameId={gameId}
            table={{
              ...moveState,
              mulligan: mulliganOpen,
              picked: mulliganPicks.size,
              playerTurn,
              ready: playerMove,
              turn: turnCount,
              foes: opponentField,
              foeHealth: opponentHealth,
              bonus: houseRule.damage || 0,
              attacker: targetingMode ? liveAttacker : null,
              raisedId,
            }}
            onAway={() => {
              finishFirstFight();
              setCoachArmed(false);
            }}
          />
        )}

        {/* Player's hand. The cards overlap to fit the screen (see fitHand),
            and the strip only scrolls once they cannot overlap any further,
            with its edges faded then to say there is more. The cards sit in a
            w-max mx-auto strip rather than using justify-center on the
            scroller: centred overflow spills to both sides and the left side
            cannot be scrolled to, which hid the first cards of a big hand.
            The padding is the room a hovered or raised card lifts into and
            the fan's outer corners swing into; overflow-y is hidden so the
            lift never summons a vertical scrollbar. Later cards lie over
            earlier ones (zIndex), so every card keeps its left strip — and
            its name — in view. */}
        <div
          ref={handScrollerRef}
          data-hand-overflow={handFit.overflow ? '' : undefined}
          data-coach-scroll=""
          className={`board-zoom relative shrink-0 max-w-full overflow-x-auto overflow-y-hidden px-3 sm:px-6 pt-11 pb-6 ${handFit.overflow
            ? '[mask-image:linear-gradient(90deg,transparent,#000_16px,#000_calc(100%-16px),transparent)]'
            : ''}`}
        >
          <div className="mx-auto flex w-max gap-2">
            {/* Keyed by game, as the rows are: Play Again remounts the hand,
                rather than playing the last game's cards out beside the new
                deal (holding their slots, so it dealt in with gaps) and
                reviving the ones whose ids recur in place of dealing them. */}
            <AnimatePresence key={gameId}>
              {playerHand.map((card, index) => {
                const mid = (playerHand.length - 1) / 2;
                const step = fanStep(playerHand.length);
                // One figure for the coin, the dimming and playCard's own
                // check (Swarm's discount), so the three always agree.
                const cost = effectiveCost(card, playerField);
                const affordable = playerEnergy >= cost;
                const playable = playerMove;
                // The glow marks a card worth playing now; a legal play that
                // would do nothing (a heal at full HP) stays bright but unlit.
                const lit = playable && isUsefulPlay(card, moveState);
                const raised = raisedId === card.instanceId;
                const picked = mulliganOpen && mulliganPicks.has(card.instanceId);
                const toggle = pressHandCard(card, false, index);
                const press = mulliganOpen
                  ? { ...describedPress(pressable(toggle, picked ? `Keep ${card.name} in hand` : `Throw back ${card.name}`), `desc-hand-${card.instanceId}`), 'aria-pressed': picked }
                  : playable
                    ? describedPress(pressable(pressHandCard(card, true, index), `Play ${card.name}`), `desc-hand-${card.instanceId}`)
                    : { onClick: pressHandCard(card, false, index) };
                return (
                  <HandSlot
                    key={card.instanceId}
                    data-hand-id={card.instanceId}
                    data-raised={raised ? '' : undefined}
                    initial={{ y: 50, opacity: 0 }}
                    animate={raised
                      ? { y: -20, scale: 1.08, opacity: 1, rotate: 0, zIndex: 20 }
                      : { y: Math.abs(index - mid) * step, scale: 1, opacity: 1, rotate: (index - mid) * step, zIndex: index }}
                    exit={{ y: 50, opacity: 0 }}
                    whileHover={{ y: -20, scale: 1.08, zIndex: 10 }}
                    // The same lift for the keyboard (Framer Motion's focus
                    // gesture follows :focus-visible and adds no tab stop),
                    // and a brass outline rather than the browser's default
                    // ring, which read as a stray line on the dark board.
                    whileFocus={{ y: -20, scale: 1.08, zIndex: 10 }}
                    // The overlap is a margin, not a transform: Framer Motion
                    // owns this element's transform (the fan and the lift).
                    style={{ transformOrigin: 'bottom center', marginLeft: index ? -handOverlap : 0 }}
                    data-mulligan-picked={picked ? '' : undefined}
                    className={`relative shrink-0 rounded-[10px] ${FOCUS_OUTLINE} ${playable || mulliganOpen ? 'cursor-pointer' : ''} ${picked ? 'ring-2 ring-brass-300' : ''} ${!mulliganOpen && !affordable
                      ? 'opacity-50 saturate-50'
                      : lit ? 'shadow-[0_0_16px_1px_rgba(251,191,36,0.4)]' : ''}`}
                    {...inspectHandlers(
                      { id: card.instanceId, from: 'hand' },
                      mulliganOpen ? { hold: 'pin', hover: false } : { hold: 'raise' },
                    )}
                    press={press}
                  >
                    {/* The face is said in words (CardWords). */}
                    <div aria-hidden="true">
                      <TeddyCard
                        teddy={card}
                        cosmeticBorder={cosmeticBorder}
                        lift={false}
                        costDelta={cost - card.cost}
                        hideName={index < playerHand.length - 1 && handFit.step < 88}
                        artLoading="eager"
                      />
                    </div>
                    {index < playerHand.length - 1 && handFit.step < 88 && (
                      <span
                        data-hand-name=""
                        aria-hidden="true"
                        className="hand-name pointer-events-none absolute left-0 top-[22px] z-30 line-clamp-4 overflow-hidden rounded-r-md bg-night-950/90 px-0.5 py-1 text-center font-display font-extrabold text-white [overflow-wrap:break-word] [word-break:normal] [hyphens:manual]"
                        // A word still too long for the strip (Fluffpocalypse)
                        // breaks rather than being cut off.
                        style={handNameStripStyle(handFit.step)}
                      >
                        {card.name}
                      </span>
                    )}
                    {/* What the dimming says, too: pressed now, it is refused. */}
                    <CardWords id={`desc-hand-${card.instanceId}`} card={card} press={press}>
                      {`${describeCard(card, { cost })}${playable && !affordable ? ' Not enough energy.' : ''}`}
                    </CardWords>
                    {raised && playable && (
                      <RaisedHint>{affordable ? 'Tap again to play' : `Needs ${cost} energy`}</RaisedHint>
                    )}
                  </HandSlot>
                );
              })}
            </AnimatePresence>
          </div>
        </div>

        {/* Player's rail */}
        <div className="hud-player shrink-0 h-[calc(3.5rem+env(safe-area-inset-bottom))] sm:h-[calc(4rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] flex items-center justify-between gap-2 px-3 sm:px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Avatar ring={RARITY_METAL.legendary} />
            <div className="min-w-0">
              <div className="font-display font-extrabold text-white leading-tight truncate max-w-[7rem] sm:max-w-none">{playerName}</div>
              {/* Words from sm up; below it an icon and a number each, since
                  "Deck: 4 | Hand: 5" did not fit a 320px rail and ran under
                  the sound button. The words a screen reader hears follow
                  what is shown. */}
              <div data-rail-counts="" className="flex items-center gap-2 overflow-hidden whitespace-nowrap text-[11px] text-emerald-200/80">
                <span className="inline-flex items-center gap-0.5">
                  <span className="hidden sm:inline">Deck: </span>
                  <Layers className="h-3 w-3 sm:hidden" aria-hidden="true" />
                  {playerDeck.length}
                  <span className="sr-only sm:hidden"> in deck</span>
                  {playerDeck.length === 0 && (
                    <span className="text-brass-200" data-fatigue="player">
                      {' '}· next {playerFatigue + 1}
                      <span className="sr-only"> fatigue</span>
                    </span>
                  )}
                </span>
                <span className="hidden sm:inline" aria-hidden="true">|</span>
                <span className="inline-flex items-center gap-0.5">
                  <span className="hidden sm:inline">Hand: </span>
                  <Hand className="h-3 w-3 sm:hidden" aria-hidden="true" />
                  {playerHand.length}
                  <span className="sr-only sm:hidden"> in hand</span>
                </span>
              </div>
            </div>
            {/* Player's draw pile */}
            {playerDeck.length > 0 && (
              <div className="relative w-8 h-11 shrink-0 hidden sm:block" aria-hidden="true">
                <div className="absolute inset-0 -rotate-6"><CardBack className="w-8 h-11" mini /></div>
                <div className="absolute inset-0 rotate-3"><CardBack className="w-8 h-11" mini /></div>
                <CardBack className="w-8 h-11" mini />
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 sm:gap-5">
            {/* The sound switch, here because the only other one is in
                Settings, and getting there means leaving the battle. It
                used to be a picture of a speaker that looked like this
                button and did nothing. 44px to tap around a 28-32px chip:
                the negative margin spends the extra on the gaps either side
                (gap-2), so the rail's layout does not move. No material on
                the button itself, so FOCUS_RING. */}
            <button
              type="button"
              onClick={() => setSoundEnabled(!storeSoundEnabled)}
              aria-pressed={storeSoundEnabled}
              aria-label="Sound effects"
              title={storeSoundEnabled ? 'Mute sound effects' : 'Turn sound effects on'}
              className={`group -mx-2 grid h-11 w-11 shrink-0 place-items-center rounded-full ${FOCUS_RING}`}
            >
              <span className="grid h-7 w-7 sm:h-8 sm:w-8 place-items-center rounded-full bg-black/30 ring-1 ring-white/10 text-plush-300 transition-colors group-hover:text-white group-hover:ring-brass-300/40">
                {storeSoundEnabled
                  ? <Volume2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
                  : <VolumeX className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />}
              </span>
            </button>
            <div className="flex items-center gap-1.5">
              <span
                className="grid h-7 w-7 place-items-center rounded-full shadow-[inset_0_1px_0_rgba(255,255,255,0.6),0_3px_8px_-3px_rgba(0,0,0,0.8)]"
                style={{ background: PLAQUE_BRASS }}
                aria-hidden="true"
              >
                <Zap className="h-4 w-4 text-night-950" fill="currentColor" />
              </span>
              {/* Current over the turn's maximum, as Hearthstone's crystals
                  read: "2/4" says both what is left and what the turn gave. */}
              <span className="font-display text-xl font-extrabold text-white tabular-nums" aria-hidden="true" data-energy="">
                {playerEnergy}<span className="text-sm font-bold text-plush-300">/{energyMax}</span>
              </span>
              <span className="sr-only">{playerEnergy} of {energyMax} energy</span>
            </div>
            <HealthMeter
              hp={playerHealth}
              max={PLAYER_MAX_HEALTH}
              side="player"
              fill="[&>div]:bg-gradient-to-r [&>div]:from-emerald-600 [&>div]:to-emerald-300"
              label={`Your health: ${playerHealth} of ${PLAYER_MAX_HEALTH}`}
            />
          </div>
        </div>
      </div>
      </FxContext.Provider>
    </div>
  );
});

export default GameBoard;
