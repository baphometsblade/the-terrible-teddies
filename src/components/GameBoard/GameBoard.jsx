import { useState, useEffect, useCallback, useRef, useContext, forwardRef, useImperativeHandle } from 'react';
import { flushSync } from 'react-dom';
import {
  Crosshair, FastForward, Flag, Ghost, Hand, HeartCrack, Layers, MessageCircle, PartyPopper, ScrollText, Smartphone, Trophy, Volume2, VolumeX, X, Zap,
} from 'lucide-react';
import TeddyCard, { CardBack, legibleSize } from '../TeddyCard';
import BearMark from '../ui/BearMark';
import { RARITY_METAL } from '@/lib/rarity';
import { useToast } from "@/components/ui/use-toast";
import { motion, AnimatePresence, useIsPresent, useReducedMotionConfig } from 'framer-motion';
import { playSound as playSoundEffect } from '@/utils/sounds';
import { useGameStore, ALL_CARDS, LAST_CALL_HP } from '../../stores/gameStore';
import { celebrate } from '@/lib/celebrate';
import { resolveCreatureHit, rallyField, effectiveCost, effectiveAttack, canAttack, canSwingFace, readyCreatures, getValidTargets, describeBlockedTarget, describeCantAttack, attackAuraNote, pickBlackoutTarget, stampSwing } from '../../utils/battleUtils';
import { applyInterest, commitBarSpecial, energyAfterCut, payTab, playPlainSpecial, pourExtra, tabTip } from '@/lib/barService';
import { resolveArrival } from '@/lib/arrivals';
import { pickQuip, startPoolFor, OPPONENT_NAME } from '../../utils/teddyTalk';
import { pickResultCopy, resultLines } from '../../utils/resultLines';
import { oneMoreFor } from '@/lib/oneMore';
import { trackProduct } from '@/lib/productEvents';
import { RESULT_NUDGE } from '@/lib/oneMoreLines';
import { paymentProvider } from '@/lib/paymentProvider';
import { LAST_CALL_BANNER, lastCallLog, BOARD_LINES, DEALING, RIVAL_EMOTES, RIVAL_LINES, fillLine, pickLine } from '@/lib/houseLines';
import { noteBooth, retireBooth } from '@/lib/boothAi';
import { coachDue, coachPress } from '@/lib/coach';
import Coach from './Coach';
import MoveButton from './MoveButton';
import { MoveIcon } from '../MoveMark';
import { PRACTICE, practiceResult } from '@/lib/practice';
import { fatigueForEmptyDraw } from '@/lib/fatigue';
import { applyMulligan, mulliganKeptLine, mulliganOpponentDeck, mulliganOpponentLine, mulliganSwapLine } from '@/lib/mulligan';
import { MODIFIERS, liveNightlyStreak, nightlyReturn, nightOn } from '@/lib/dailyFight';
import { syncPlayerLevel } from '../../utils/supabaseClient';
import { finishFight, forgetFight, openFight, refuseDeal } from '@/lib/fightLedger';
import { applyHouseIntent, createHouseFight, moveMoment, playWave, walkAwayLog } from '@/lib/houseBattle';
import {
  describeCantMove, doMove, moveFor, moveKind, onArrive, onDawn, onDusk, onFace, onSwing, pressMoves, readyMoves, stampMove,
} from '@/lib/moves';
import { moveOn } from '@/lib/moveStats';
import { describeMove, moveCaption, moveFace, moveRules } from '@/lib/moveWords';
import { matchRules } from '@/lib/combat/engine';
import { chuckEnergy, difficultyProfile, engineFromDeal, fatigueDue, HOUSE_ENGINE_VERSION } from '@/lib/houseEngine';
import { ladderResultPath } from '@/lib/ladderDeal';
import { OPPONENT_GOONS } from '@/data/opponentRoster';
import { planOpponentPlays, mindLine } from '../../utils/opponentMind';
import { attackLabel, blockedAttackLabel, faceAside, previewStrike, strikeBadge, strikePrompt } from '@/lib/combatPreview';
import { pulseImpact, motionReduced, strongestShake } from '@/lib/combatJuice';
import { emptySlip, foeLine, shownRound } from '@/lib/turnSlip';
import './combatFeel.css';
import './battleBoard.css';
import { buildOpponentDeck, OPPONENT_HEALTH_MOD_BY_DIFFICULTY } from '../../utils/opponentDeck';
import { pressable } from '@/lib/a11y';
import { useDialog } from '@/hooks/useDialog';
import { bestOwnedBorder, ownedEmotes, cosmeticLong } from '@/lib/cosmetics';
import { abilityLabel, abilityRules, arrivalChip, describeCard } from '@/lib/abilities';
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
import { beginBoardTape, noteBoard, packBoardTape, seeBoard, takeBoardTape } from '@/lib/replay/boardTape';
import { packHouseLog } from '@/lib/replay/codec';
import { openReplay, saveReplay } from '@/lib/replay/client';
import FlavorLine from '../FlavorLine';
import LeaveBattleDialog from './LeaveBattleDialog';
import { tauntLine } from '@/lib/social/taunts';
import BarTab, { REWARD_BEATS } from './BarTab';
import ResultPanel from './ResultPanel';
import LeaveLine from './LeaveLine';
import { battlePassTier } from './battlePassTiers';
import { placePreview, CARD_W, CAPTION_W, CAPTION_ROW_W, CLOSE_OUT, CLOSE_ROOM } from './previewPlacement';
import { lastCallDue, nearDeathDue } from './lastCall';
import { STORY_LINES, beatsOf, foeNameOf, tableOf, tell, tellAll, waveQuip } from './fightStory';
import { fitRows, laneBox } from './fit';
import HeroPlate from './HeroPlate';
import EnergyRow from './EnergyRow';
import ClothPrint from './ClothPrint';
import AimThread from './AimThread';
import DragGhost from './DragGhost';
import { useCardDrag } from './useCardDrag';
import { liftFrom, useRowMotion } from './useRowMotion';
import { bearSlot, handSlot, rectOf } from './slots';
import { Burst, FxContext, FX_MS, FloatNumber, exitFor, landsLate, latestHit, shakeClass, useLunge } from './fx';
import { FOCUS_OUTLINE, FOCUS_RING } from '@/lib/focus';
import { ART_WIDTHS, preloadCardThumbs } from '@/lib/preloadArt';
import { CHUCK_FACE, captainOf, rivalFace } from '@/lib/heroPortrait';
import { avatarId } from '@/lib/wardrobe';
import { SCRIM_PAD } from '@/lib/safeArea';
import { DOUBLE_PRESS_MS, ignoreKeyRepeat } from '@/lib/keyRepeat';

// A move that was pressed, not one that came round by itself, and the card it is
// on: a move is filed under its card's id, which is a number for most of them.
const wasPressed = (event) => event.kind === 'move' && moveKind(moveFor({ id: event.move })) === 'activated';
const cardIdOf = ({ move }) => (Number.isInteger(Number(move)) ? Number(move) : move);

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

// Shared shape of every board control; the material (btn-brass / btn-glass)
// is added per button. Plain <button>s rather than the shadcn Button, whose
// bg-primary is a utility and would beat a component-layer material. 44px
// tall, the smallest comfortable touch target. FOCUS_OUTLINE, not a ring: a
// ring is a box-shadow and would replace the material's own (the brass lip,
// the glass rim) for as long as the control has focus.
const ACTION =
  'inline-flex items-center justify-center gap-1.5 h-11 px-4 md:w-full rounded-xl font-display font-bold ' +
  `text-sm sm:text-base whitespace-nowrap ${FOCUS_OUTLINE}`;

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
// How long the cards may be shuffled before the board says why (DEALING.slow).
const SLOW_DEAL_MS = 3000;
// Where Enter and Space already mean something of their own.
const OWN_KEYS = 'button, a[href], input, select, textarea, [role="button"], [role="region"], [role="dialog"], [contenteditable]';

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
  const all = useContext(FxContext);
  const events = all.filter((e) => e.card === cardId);
  const hit = latestHit(events);
  const strike = events.find((e) => e.strike);
  const numbers = events.filter((e) => e.text);
  const moverRef = useRef(null);
  useLunge(moverRef, strike, all, side);
  const cls = present ? className : `${className.replace('cursor-crosshair', '')} pointer-events-none`;
  return (
    <motion.div
      {...motionProps}
      data-card-id={cardId}
      exit={exitFor(side, reduced)}
      // The one that is swinging goes over all it passes, the plaque included.
      className={`${cls} ${strike ? 'z-[55]' : ''} ${landsLate(all, hit) ? 'fx-late' : ''}`}
      {...(present ? press : { inert: '', 'aria-hidden': true, 'data-exiting': '' })}
    >
      <div ref={moverRef} className={`relative ${shakeClass(hit)} ${strike ? (side === 'player' ? 'fx-strike-up' : 'fx-strike-down') : ''}`}>
        <span className="bear-shadow" aria-hidden="true" />
        <span className="fx-thud" aria-hidden="true" />
        {children}
        {hit && <span key={hit.id} className={`fx-flash${hit.crit ? ' fx-crit-flash' : ''}`} aria-hidden="true" />}
        {hit && <Burst key={`burst-${hit.id}`} crit={hit.crit} />}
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
const MomentumMeter = ({ value, glow = true, covered = false }) => {
  const full = value >= MOMENTUM_MAX;
  return (
    <div
      className={`relative shrink-0 w-[6.5rem] sm:w-32 transition-opacity duration-150 ${covered ? 'max-lg:opacity-0' : ''}`}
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
          className="absolute -inset-x-1.5 -inset-y-1 rounded-lg ring-1 ring-brass-300/60 shadow-[0_0_10px_rgba(251,191,36,0.3)] motion-safe:animate-pulse pointer-events-none"
          aria-hidden="true"
        />
      )}
    </div>
  );
};

// The hand at zoom 1: a w-24 card, and the gap-2 after it. A hand wider than
// the screen overlaps its cards (see fitHand) rather than scrolling, down to a
// visible strip of HAND_MIN_STRIP — never under 44 screen pixels to tap, and
// never under 52 layout pixels, where the next card would start covering this
// one's centre (which is where a click, Playwright's included, lands).
const HAND_CARD = 96;
const HAND_STEP = HAND_CARD + 8;
const HAND_MIN_STRIP = 52;
const TOUCH_TARGET = 44;

// Every size above is at the browser's 16px text, and the cards are sized in
// rem: Settings' larger text draws them an eighth bigger. Asked of the page each
// time something is fitted, or the rows and the hand are fitted for cards
// smaller than the ones drawn, and spill.
const textScale = () => (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;

// The hand's fan: each card turns this many degrees (and drops this many
// pixels) per place from the middle — tighter from six cards, so the outer
// corners stay inside the row and leave the overlap room to fit a phone.
const fanStep = (count) => (count > 5 ? 2 : 3);
// How far the outermost card's top corner swings past its own edge, at the
// 1.08 hover lift: the room the strip keeps at each end so the fan never
// makes it scroll.
const fanOverhang = (count, text = 1) => {
  const turn = (((count - 1) / 2) * fanStep(count) * Math.PI) / 180;
  const half = HAND_CARD / 2;
  return Math.ceil((144 * Math.sin(turn) + half * Math.cos(turn) - half) * 1.08 * text) + 1;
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
 * caption holds the ability's rules, the bear's own move (`move`: its name,
 * kind and rules, from moveCaption), the card's flavor line (`flavor`: the
 * best joke on the card, which the table has no room for) and, when a
 * keyboard opened it, the keys that drive it; the placement says which of them
 * fit, and the caller hands down only those.
 *
 * Decorative — aria-hidden — because what it shows a screen reader already
 * has: the card in words (CardWords, in every card's slot; the flavor line is
 * a joke, not a rule) and the battle log. Transparent to the pointer except
 * when a mouse opened it: then the pointer can move onto it without it
 * closing (`onKeep`), and leaving it or clicking it closes it (`onDismiss`).
 */
export const CardPreview = ({
  card, placement, rules, move = null, flavor = '', keys, hoverable, dismissible, onKeep, onDismiss, costDelta = 0, attackDelta = 0, raisedNote = 'a Royal ally', cosmeticBorder = null, text = 1,
}) => {
  const { place, x, y, w, h, zoom, layout } = placement;
  const beside = layout === 'row';
  // A hairline over each part of the caption that has another above it.
  const under = (above) => (above ? 'mt-1.5 border-t border-white/10 pt-1.5' : '');
  return (
    <div
      data-card-preview={place}
      className="pointer-events-none absolute z-30 flex items-center justify-center"
      style={{ left: x, top: y, width: w, height: h }}
    >
      <div aria-hidden="true" className={`flex items-center gap-2 ${beside ? 'flex-row' : 'flex-col'} ${hoverable ? 'pointer-events-auto' : ''}`}
        style={beside ? { marginRight: CLOSE_ROOM } : undefined}
        onPointerEnter={hoverable ? onKeep : undefined}
        onPointerLeave={hoverable ? onDismiss : undefined}
        onClick={hoverable ? onDismiss : undefined}
      >
        {/* Placed for a card at 16px text (previewPlacement.js), so the zoom
            takes back what a larger text size adds to it. */}
        <div className="rounded-[10px] shadow-[0_24px_48px_-12px_rgba(0,0,0,0.9)]" style={{ zoom: zoom / text }}>
          <TeddyCard teddy={card} lift={false} cosmeticBorder={cosmeticBorder} costDelta={costDelta} attackDelta={attackDelta} raisedNote={raisedNote} move={moveFace(card, { playing: true })} artVariant="responsive" artLoading="eager" />
        </div>
        {(rules || move || flavor || keys) && (
          <div
            className="rounded-lg bg-night-950/95 px-3 py-2 text-center ring-1 ring-white/10 shadow-[0_10px_24px_-8px_rgba(0,0,0,0.8)]"
            style={{ width: beside ? (placement.captionW || CAPTION_ROW_W) : Math.max(CAPTION_W, Math.round(CARD_W * zoom)) }}
          >
            {/* Each run on from its name, so that a card with an ability and a
                move still has room for both beside a full-size card. */}
            {rules && (
              <p className="text-xs leading-snug text-plush-100">
                <span className="font-display font-bold text-brass-300">{abilityLabel(card.ability)}</span> {rules}
              </p>
            )}
            {move && (
              <p data-preview-move="" className={`text-xs leading-snug text-plush-100 ${under(rules)}`}>
                <MoveIcon kind={move.kind} className="mr-1 inline-block h-3 w-3 align-[-1px] text-brass-300" />
                <span className="font-display font-bold text-brass-300">{move.name}</span> {move.text}
              </p>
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
                className={`!text-[11px] !leading-[15px] italic ${under(rules || move)}`}
              />
            )}
            {/* Each key with its action, unbroken; the pairs wrap onto two
                lines in the narrow caption beside the card. */}
            {keys && (
              <div
                data-preview-keys=""
                className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] leading-4 text-plush-300 ${under(rules || move || flavor)}`}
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
          style={{ right: -CLOSE_OUT }}
          className={`pointer-events-auto absolute top-0 z-10 grid h-11 w-11 place-items-center rounded-full bg-night-950/95 text-plush-100 ring-1 ring-white/20 ${FOCUS_RING}`}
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

// A bear in Stealth: smoke over the card, and the word on a tag. Untracked: the
// rows are scaled to fit the felt (0.64 on a 320px phone), and letter-spaced
// capitals that small split apart at 1x, as the card's old 6px rarity line did
// ("COMM ON"). Hidden from a screen reader, as StatusChip is.
const StealthVeil = ({ zoom = 1 }) => {
  const size = legibleSize(10, zoom);
  return (
    <>
      <span className="shadow-smoke" aria-hidden="true" />
      <span
        aria-hidden="true"
        className="absolute left-1/2 top-[26px] z-10 flex w-fit -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-full bg-purple-950 px-1.5 py-px text-[10px] font-bold leading-[14px] text-purple-100 ring-1 ring-purple-300/70 shadow-md"
        style={size > 10 ? { fontSize: size, lineHeight: `${Math.round(size * 1.2)}px` } : undefined}
      >
        <Ghost className="h-2.5 w-2.5" aria-hidden="true" />
        Stealth
      </span>
    </>
  );
};

// Below this row zoom a table card's 10px name renders under 8px, and the
// card drops it (TeddyCard's `nameless`): its slot's words (CardWords) and
// its preview still name it.
const NAMELESS_BELOW = 0.8;

// A thumbnail is twice a card's width at its printed size. Drawn much larger, a
// card offers the browser the next size up as well, for the screens that need it.
const sharperArt = (zoom) => (zoom > 1.1 ? { artVariant: 'responsive' } : null);
// And the size this screen will take from that offer (TeddyCard draws it to a
// 140px slot on a screen this large), so what is fetched early is what is drawn.
const artAhead = (zoom) => (sharperArt(zoom) && (globalThis.devicePixelRatio ?? 1) * 140 > ART_WIDTHS.thumb ? 'mid' : 'thumb');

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

// What the server replays of a fight it dealt: the moves so far, and the
// concede that a fight walked out of ends on, as the Concede button leaves one.
const movesOf = (fight) => (fight?.phase === 'over' ? fight.actions : walkAwayLog(fight?.actions));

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

// The first line of the log, whichever way the fight was dealt: who is across
// the table and what they brought. A ghost's owner is not there to say anything.
const openingLine = ({ brawl, crewName, difficulty }) => (brawl
  ? `${foeNameOf(brawl)} stepped out. The deck stayed. Still warm.`
  : `${OPPONENT_NAME} slams his deck on the table with ${crewName} at his back. Difficulty: ${difficulty.toUpperCase()}. ${crewTaunt(crewName)}`);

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
      // Fixed, not laid over the board: the board keeps at least 640px with a
      // mouse and scrolls past that, and the panel's foot has to be on the
      // screen, not on the board. The panel is never taller than this box
      // (ResultPanel); my-auto rather than items-center all the same, because
      // a centred flex item taller than its box overflows at both ends.
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      {children}
    </motion.div>
  );
};

// Sends a ladder fight to its replay, and promises what the ladder answered.
const bookBrawl = (fight, spec, result) => new Promise((resolve) => {
  finishFight(fight, {
    ...result,
    onAnswered: (receipt) => { spec.onVerified?.(receipt); resolve(receipt); },
  });
});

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
    equippedAvatar,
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
  // Set only when the server locked a seed. The legacy deal leaves it null.
  const fightRef = useRef(null);
  // This fight as the account's ledger has it (fightLedger.js): opened at the
  // deal and handed back with the result. A practice hand has none. It is a
  // guest's and stays on this device: it never reaches an account's row, not
  // even one whose session has turned up under the hand.
  const openedRef = useRef(null);
  // `coins` is what the local save granted. sync_battle_result still takes
  // p_coins_earned so a server that has not applied the grant migration keeps
  // the old credit. Once that migration is on, the argument is discarded and
  // the formula (and a server doubler span) is the grant.
  const bookFight = (won, coins) => finishFight(openedRef.current, {
    owner: useGameStore.getState().ownerUserId,
    won,
    damage: battleStatsRef.current.damageDealt,
    healing: battleStatsRef.current.healingDone,
    coins,
    actions: movesOf(fightRef.current),
    // recordBattleResult ran addXP synchronously, so the store's level and xp
    // are current. Pushed so the leaderboard's rival rows stop reading as
    // Level 1 (players.experience is otherwise never written), and only once
    // the account holds the fight, whose XP is what it checks the level by.
    onAnswered: syncLevelToServer,
  });
  const brawlSettledRef = useRef(false);
  // What the ladder answered for this brawl, once it has. The line a player
  // leaves the rival waits for it: the server takes one on a booked fight only.
  const brawlBookedRef = useRef(null);
  const leaveLine = async (id) => {
    const booked = await brawlBookedRef.current;
    return booked?.ok ? brawlRef.current?.onLine?.(id) : { ok: false, reason: booked ? 'fight' : 'unreachable' };
  };
  // One attested result. Also marks the battle finished for the unmount
  // path, so a win cannot be booked again as a walk-away.
  const settleBrawl = (won) => {
    const spec = brawlRef.current;
    if (!spec || brawlSettledRef.current) return false;
    brawlSettledRef.current = true;
    abandonHandledRef.current = true;
    useGameStore.getState().noteFight(won, slateRef.current.facts(won));
    // A locked ghost deal is paid by the replay. The attested report would
    // be a second writer, and the server refuses it.
    if (fightRef.current?.verifiedLadder) {
      brawlBookedRef.current = bookBrawl(openedRef.current, spec, { won, actions: movesOf(fightRef.current) });
      return true;
    }
    forgetFight(openedRef.current);
    brawlBookedRef.current = spec.onSettled?.(won);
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
  const settleResultCopy = useCallback((won, subline = null) => {
    const rival = brawlRef.current ? foeNameOf(brawlRef.current) : null;
    const copy = pickResultCopy(won, lastResultCopyRef.current, rival);
    lastResultCopyRef.current = copy;
    setResultCopy(subline ? { ...copy, subline } : copy);
  }, []);
  // The one line said for a fight that was over before it was dealt.
  const neverDealt = resultCopy?.subline === DEALING.unbuilt;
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
  const gemLines = brawl
    ? { open: RESULT_NUDGE.ladderOpen, closed: RESULT_NUDGE.ladderClosed }
    : { open: RESULT_NUDGE.gemsOpen, closed: RESULT_NUDGE.gemsClosed };
  const nudgeLine = nudge === 'packs' ? RESULT_NUDGE.packs : gemLines[paymentsOpen ? 'open' : 'closed'];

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

  // A line from one of the House's lists (BOARD_LINES, or RIVAL_LINES in a
  // ladder fight), never the same one twice running. Picked where the line is
  // written or the banner raised, never while rendering: the panel re-renders
  // and a pick made there would change under the player.
  const lastLinesRef = useRef({});
  const boardLine = useCallback((key) => {
    const line = pickLine((brawlRef.current ? RIVAL_LINES : BOARD_LINES)[key], lastLinesRef.current[key]);
    lastLinesRef.current[key] = line;
    return line && fillLine(line, { rival: foeNameOf(brawlRef.current) });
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
  const [thinkingLine, setThinkingLine] = useState((brawl ? RIVAL_LINES : BOARD_LINES).thinking[0]);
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
      settleDaily(won);
      const stats = battleStatsRef.current;
      // The local record persists synchronously through the store — that is what
      // closes the streak exploit even mid-unload. So does the row the account's
      // copy is sent from (finishFight): if this page goes before the answer
      // comes, the next one sends it again.
      abandonRewardsRef.current = useGameStore.getState()
        .recordBattleResult(won, stats.damageDealt, stats.healingDone, hp, stats.cardsPlayed, stats.damageTaken, slateRef.current.facts(won));
      // A fight the server dealt goes with its log so far and a concede,
      // replayed there as a loss, so the server's streak (the one that prices
      // the next win) breaks with the local one.
      bookFight(won, abandonRewardsRef.current?.coinsGain ?? 5);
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
      setEndQuip(brawlRef.current ? null : pickQuip(won ? 'oppLoses' : 'oppWins'));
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
      addToBattleLog(brawlRef.current
        ? "You fire the confetti cannon. The deck is unimpressed, and covered in glitter. It'll be finding it for weeks. In places."
        : `You fire the confetti cannon. ${OPPONENT_NAME} is unimpressed, and covered in glitter. He'll be finding it for weeks. In places.`);
      return;
    }
    const lastSaid = playerQuip?.text ?? null;
    const text = brawlRef.current ? pickLine(RIVAL_EMOTES, lastSaid) : pickQuip('playerEmote', lastSaid);
    if (!text) return;
    const id = ++playerQuipIdRef.current;
    setPlayerQuip({ id, text, seq: ++speechSeqRef.current });
    addToBattleLog(`You: "${text}"`);
    safeTimeout(() => {
      setPlayerQuip((q) => (q && q.id === id ? null : q));
    }, 3500);
  };

  // Chuck's own lines, for his own fights: he is not at the table when it is a
  // rival's deck, and the rival said their piece when they put it up.
  const speak = useCallback((pool) => {
    if (brawlRef.current) return;
    const text = pickQuip(pool, lastQuipRef.current);
    if (!text) return;
    lastQuipRef.current = text;
    const id = ++quipIdRef.current;
    setOppQuip({ id, text, seq: ++speechSeqRef.current });
    // Logged like the player's emotes. The bubble is gone in three seconds
    // and, on a phone, clipped to two lines, so the log is where the whole
    // line stays readable (from md up), and the only place a screen reader
    // hears it: every bubble is aria-hidden.
    addToBattleLog(`${OPPONENT_NAME}: "${text}"`);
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
  // HeroPlate, through FxContext). Decorative: the battle log and its live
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
  // The night this result can play back: `{ log, id }`, the packed log and,
  // once the bar has answered the save, the row it was kept in (`saving` until
  // then: that row's id, or null for a save that did not take). The log is
  // there at once, so Watch it back never waits for the network, nor for a
  // replay function that still refuses a house log.
  const [keptNight, setKeptNight] = useState(null);
  const keepNight = useCallback((log) => {
    if (!log) return;
    const saving = saveReplay(log).then((saved) => saved?.id || null);
    setKeptNight({ log, id: null, saving });
    // The answer can be a fight late, after Play Again: it is a row for this
    // log and for no other.
    saving.then((id) => {
      if (id) setKeptNight((night) => (night?.log === log ? { log, id } : night));
    });
  }, []);
  const boardSnap = useCallback((table) => ({
    php: table.php ?? table.playerHp ?? table.player?.hp,
    ohp: table.ohp ?? table.opponentHp ?? table.opponent?.hp,
    hand: table.hand ?? table.playerHand ?? table.player?.hand,
    deck: table.deck ?? table.playerDeck ?? table.player?.deck,
    foeDeck: table.foeDeck ?? table.opponentDeck ?? table.opponent?.deck,
    pf: table.pf ?? table.playerField ?? table.player?.field,
    of: table.of ?? table.opponentField ?? table.opponent?.field,
  }), []);
  const boardTable = (seated) => ({
    ...tableOf(seated),
    hand: seated.player.hand,
    deck: seated.player.deck,
    foeDeck: seated.opponent.deck,
  });
  const markBoard = useCallback((step, table) => {
    if (fightRef.current) return;
    if (table) seeBoard(boardSnap(table));
    noteBoard(step);
  }, [boardSnap]);
  const packBoardNight = useCallback((names) => packBoardTape(takeBoardTape(), { names, kind: brawlRef.current ? 'ghost' : 'house' }), []);
  const mvpRef = useRef({});
  const recapRef = useRef([]);
  const [aimId, setAimId] = useState(null);
  // The hand card under the player's finger on its way to the table, and
  // whether it is over it yet.
  const [dragged, setDragged] = useState(null);
  // Where the pointer is ({ x, y, type, dragging }): the aiming thread and a
  // dragged card follow it without a render for every move.
  const pointerRef = useRef(null);
  // Hit-testing a drag (`elementFromPoint`) on every pointermove forced a
  // layout, and a new aim re-rendered the board. One check a frame is enough.
  const dragFrameRef = useRef(0);
  const pendingDragRef = useRef(null);
  useEffect(() => () => {
    if (dragFrameRef.current) cancelAnimationFrame(dragFrameRef.current);
  }, []);
  // Cards on their way from the hand to the table (see useRowMotion).
  const liftsRef = useRef(new Map());
  const foeRowRef = useRef(null);
  const ownRowRef = useRef(null);
  useRowMotion(foeRowRef, liftsRef, gameId);
  useRowMotion(ownRowRef, liftsRef, gameId);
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
    playSoundEffect('turnStart', useGameStore.getState().soundEnabled);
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
    addToBattleLog(lastCallLog(due.side, due.hp, foeNameOf(brawlRef.current)));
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
    openedRef.current = null;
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
    const committed = cardsForDeck(currentDeck);
    Object.assign(slateRef.current, { deck: committed.map((card) => card.id), gaveUpAt: null });
    const playerIds = committed.map((card) => card.id);
    const opened = await (practiceRef.current || (brawlSpec && !brawlSpec.matchId) ? null : openFight({
      owner: ownerUserId,
      ask: brawlSpec
        ? { kind: 'ladder', match_id: brawlSpec.matchId, player_ids: playerIds }
        : {
          kind: 'house', player_ids: playerIds, difficulty: aiDifficulty, rule: ruleNow.id,
          nightly: dailyRef.current?.key || null,
        },
    }));
    if (cancel) {
      forgetFight(opened?.fight);
      return;
    }
    openedRef.current = opened?.fight ?? null;
    const issued = opened?.deal;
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
        // A deal locked by the function before engine versions has no
        // engine field. That fight was dealt on the old table, so it plays
        // engine 1, the same version the verifier replays it on.
        const engine = engineFromDeal(issued.deal.engine);
        const nightly = issued.deal.modifier ? nightOn(MODIFIERS.find((row) => row.id === issued.deal.modifier) || null, engine) : null;
        const dealt = [];
        const fight = createHouseFight({
          seed: issued.seed,
          playerCards,
          opponentCards,
          difficulty: issued.deal.difficulty,
          ruleId: issued.deal.rule,
          nightly,
          engine,
          events: dealt,
        });
        fight.verifiedLadder = Boolean(brawlSpec) && ladderResultPath(issued.deal) === 'verify';
        // The original deal ids, kept on the fight so a finished night can be
        // packed for "Watch it back". applyHouseIntent clones every key.
        fight.lockedDeal = issued.deal;
        fightRef.current = fight;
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
        const intro = [openingLine({ brawl: brawlSpec, crewName, difficulty: issued.deal.difficulty || aiDifficulty })];
        if (!ghost && !nightly) intro.push(mindLine(issued.deal.difficulty || aiDifficulty));
        if (!ghost && issued.deal.rule && issued.deal.rule !== 'standard') {
          const rule = houseRuleById(issued.deal.rule);
          if (rule.blurb) intro.push(rule.blurb);
        }
        if (ghost) {
          const greeting = tauntLine(brawlSpec.greeting);
          if (greeting) intro.push(greeting);
        }
        intro.push(...tellAll(dealt, { rival: foeNameOf(brawlSpec) }).lines);
        if (nightly) intro.push(`${nightly.name}. ${nightly.rules}`);
        startBattleLog(intro);
        speak(startPoolFor(new Date()));
        addToBattleLog('Your turn. Make it hurt.');
        noteBooth(addToBattleLog, lastBoothRef);
        return;
      }
      // Cards this copy of the game does not know. The match is locked to that
      // deal, so a brawl is over before it began, and the panel says so: the
      // board used to stay an empty table with no way on from it.
      if (brawlSpec && ladderResultPath(issued.deal) === 'verify') {
        brawlSettledRef.current = true;
        abandonHandledRef.current = true;
        brawlBookedRef.current = bookBrawl(openedRef.current, brawlSpec, { won: false, actions: walkAwayLog() });
        // The Slate keeps it as a loss and says no more: there was no turn, no
        // health and nobody who walked out.
        useGameStore.getState().noteFight(false, { mode: 'ladder', deck: slateRef.current.deck });
        startBattleLog([DEALING.unbuilt]);
        setBattleRewards(rewardsFrom(null, battleStatsRef.current));
        settleResultCopy(false, DEALING.unbuilt);
        setWinner('opponent');
        setGameOver(true);
        return;
      }
      refuseDeal(opened.fight);
    }
    // No locked deal. A saved deck is piloted at normal, whatever the player
    // has Chuck set to: the live engine's row for a ghost (houseEngine.js) is
    // Normal's energy and mind, with the cards as printed and the player's own
    // bar, which is how it is dealt below. A locked ticket never reaches here.
    dealtDifficultyRef.current = brawlSpec ? 'normal' : aiDifficulty;
    // Build player deck from store's currentDeck (card IDs mapped to ALL_CARDS)
    const playerDeckCards = currentDeck
      .map(cardId => ALL_CARDS.find(c => c.id === cardId))
      .filter(Boolean)
      .map((card, idx) => stampMove({ ...card, instanceId: `p-${card.id}-${idx}` }));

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
          .map((card, idx) => stampMove({ ...card, instanceId: `p-${card.id}-${idx}` }));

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
    let initialOpponentDeck = shuffleDeck(opponentCards.map(stampMove));
    if (rule.boss) {
      initialOpponentDeck = [stampMove({ ...BOSS_CARD, instanceId: 'o-boss' }), ...initialOpponentDeck.slice(0, 7)];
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
      rules: matchRules({ id: rule.id, hp: rule.hp || 0, energy: rule.energy || 0, damage: rule.damage || 0 }),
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
    const intro = [openingLine({ brawl: brawlSpec, crewName, difficulty: aiDifficulty })];
    // Chuck's mood is his. A ghost fight is someone else's deck, so it gets their greeting instead.
    if (!brawlSpec) intro.push(mindLine(aiDifficulty));
    if (!brawlSpec && rule.id !== 'standard') intro.push(rule.blurb);
    const greeting = brawlSpec ? tauntLine(brawlSpec.greeting) : null;
    if (greeting) intro.push(greeting);
    if (mulled.tossed > 0) intro.push(mulliganOpponentLine(foeNameOf(brawlSpec), mulled.tossed));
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
    return () => {
      cancel = true;
      // Only a fight that was left with nothing to book is still open here: at
      // the mulligan, or in a save that has changed hands.
      forgetFight(openedRef.current);
      retireBooth();
    };
  }, [startBattleLog, addToBattleLog, gameId, speak, setTurnSlip, settleResultCopy]);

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
      const names = [useGameStore.getState().playerName || 'You', brawlRef.current?.rivalName || OPPONENT_NAME];
      if (!fightRef.current?.lockedDeal) {
        const shown = shownRef.current;
        seeBoard({
          php: playerHealth, ohp: opponentHealth,
          hand: shown.playerHand, deck: shown.playerDeck, foeDeck: shown.opponentDeck, pf: shown.playerField, of: shown.opponentField,
        });
        noteBoard({ t: 'end', s: 'a' });
      }
      keepNight(fightRef.current?.lockedDeal
        ? packHouseLog({
          seed: fightRef.current.seed,
          engine: fightRef.current.engine,
          deal: fightRef.current.lockedDeal,
          names,
          kind: brawlRef.current ? 'ghost' : 'house',
          actions: fightRef.current.actions || [],
        })
        : (packBoardNight(names) || compileTape(tape)));
      setWinner('player');
      settleDaily(true);
      setOppQuip(null);
      setPlayerQuip(null); // its dismiss timer was just cancelled by clearAllTimeouts
      setEndQuip(brawlRef.current ? null : pickQuip('oppLoses'));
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
        bookFight(true, result.coinsGain);
        settleOneMore(true);
        setBattleRewards(rewardsFrom(result, battleStatsRef.current));
        showLevelUp(result.progress);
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
      const lostNames = [useGameStore.getState().playerName || 'You', brawlRef.current?.rivalName || OPPONENT_NAME];
      if (!fightRef.current?.lockedDeal) {
        const shown = shownRef.current;
        seeBoard({
          php: playerHealth, ohp: opponentHealth,
          hand: shown.playerHand, deck: shown.playerDeck, foeDeck: shown.opponentDeck, pf: shown.playerField, of: shown.opponentField,
        });
        noteBoard({ t: slateRef.current.gaveUpAt !== null ? 'concede' : 'end', s: 'a' });
      }
      keepNight(fightRef.current?.lockedDeal
        ? packHouseLog({
          seed: fightRef.current.seed,
          engine: fightRef.current.engine,
          deal: fightRef.current.lockedDeal,
          names: lostNames,
          kind: brawlRef.current ? 'ghost' : 'house',
          actions: fightRef.current.actions || [],
        })
        : (packBoardNight(lostNames) || compileTape(lostTape)));
      setWinner('opponent');
      settleDaily(false);
      setOppQuip(null);
      setPlayerQuip(null); // its dismiss timer was just cancelled by clearAllTimeouts
      setEndQuip(brawlRef.current ? null : pickQuip('oppWins'));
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
          battleStatsRef.current.damageTaken,
          slateRef.current.facts(false)
        );
        bookFight(false, result.coinsGain);
        settleOneMore(false);
        setBattleRewards(rewardsFrom(result, battleStatsRef.current));
        showLevelUp(result.progress);
      }
    }
  }, [playerHealth, opponentHealth, gameOver, foeActing, playSound, recordBattleResult, clearAllTimeouts, showLevelUp, settleResultCopy, settleOneMore, keepNight, packBoardNight, strand]);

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

  // The board's own table, the way the house engine keeps one. A bear's own move
  // and Chuck's wave are that engine's code here too (moveMoment, playWave), so
  // a fight the board deals and one the server deals cannot play them two ways,
  // and this is what they read and write. It is the table as last rendered: a
  // handler can outlive the render it was made in (see HandSlot).
  const shownRef = useRef(null);
  shownRef.current = {
    playerHealth, opponentHealth, opponentMaxHealth, playerField, opponentField, playerHand, playerDeck, opponentDeck, playerEnergy, houseRule,
  };
  const seatedNow = useCallback(() => {
    const shown = shownRef.current;
    return {
      engine: HOUSE_ENGINE_VERSION,
      difficulty: dealtDifficultyRef.current,
      rule: shown.houseRule,
      phase: 'main',
      winner: null,
      rng: Math.floor(Math.random() * 0x100000000),
      stats: battleStatsRef.current,
      player: {
        hp: shown.playerHealth, maxHp: PLAYER_MAX_HEALTH, energy: shown.playerEnergy, cut: barRef.current.playerCut,
        hand: shown.playerHand, deck: shown.playerDeck, field: shown.playerField,
      },
      opponent: {
        hp: shown.opponentHealth, maxHp: shown.opponentMaxHealth, cut: barRef.current.opponentCut,
        deck: shown.opponentDeck, field: shown.opponentField,
      },
    };
  }, []);
  const seatTable = useCallback(({ player, opponent }) => {
    setPlayerHealth(player.hp);
    setPlayerEnergy(player.energy);
    setPlayerHand(player.hand);
    setPlayerDeck(player.deck);
    setPlayerField(player.field);
    setOpponentHealth(opponent.hp);
    setOpponentDeck(opponent.deck);
    setOpponentField(opponent.field);
    barRef.current.playerCut = player.cut;
    barRef.current.opponentCut = opponent.cut;
  }, []);

  // One of the player's own moves, told: `events` is what happened, in order
  // (fightStory.js), and `before` the table it happened on.
  const tellMove = useCallback((events, before) => {
    const told = tellAll(events, {
      before, slip: turnSlipRef.current, say: boardLine, rival: foeNameOf(brawlRef.current),
    });
    setTurnSlip(told.slip);
    tellBoard(told);
  }, [boardLine, setTurnSlip, tellBoard]);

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

    const seated = seatedNow();
    const { player } = seated;
    const spec = dailyRef.current;
    const clock = fatigueDue({
      deckEmpty: player.deck.length === 0,
      turn: turnCount,
      nightlyFrom: spec?.modifier.fatigueFromTurn,
      profileFrom: difficultyProfile(HOUSE_ENGINE_VERSION, dealtDifficultyRef.current).fatigueFromTurn,
    });
    if (clock) {
      const amount = fatigueForEmptyDraw(playerFatigueRef.current);
      playerFatigueRef.current = amount;
      setPlayerFatigue(amount);
      player.hp = Math.max(0, player.hp - amount);
      battleStatsRef.current.damageTaken += amount;
      battleStatsRef.current.fatigueTaken += amount;
      tellBoard(tell({ kind: 'fatigue', side: 'player', amount }));
    }
    const full = player.deck.length > 0 && player.hand.length >= MAX_HAND_SIZE;
    const drawnCard = player.deck.length > 0 && !full ? player.deck[0] : null;
    if (drawnCard) {
      player.hand = [...player.hand, drawnCard];
      player.deck = player.deck.slice(1);
    }
    // No toast: the card arriving in the hand is the news, and the log
    // records it. A toast every turn was noise on the table's centre line.
    tellBoard(tell({ kind: 'draw', side: 'player', card: drawnCard, full }));
    // Remove stealth from cards that have been on field for a turn
    player.field = player.field.map(c => ({ ...c, stealthActive: false }));
    const woke = [];
    const drawnTo = tableOf(seated);
    if (player.hp > 0) moveMoment(seated, 'player', woke, onDawn);
    seatTable(seated);
    if (woke.length > 0) tellMove(woke, drawnTo);
    markBoard({ t: clock ? 'fatigue' : 'draw', s: 'a', i: drawnCard?.instanceId }, seated);
    safeTimeout(() => setPhase('main'), DRAW_MS);
  }, [deckReady, phase, currentTurn, turnCount, gameId, playerDeck, playerHand.length, gameOver, tellBoard, tellMove, seatedNow, seatTable, safeTimeout, markBoard]);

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
      markBoard({ t: 'play', s: 'a', i: card.instanceId }, after);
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
    setPlayerMomentum(prev => Math.min(MOMENTUM_MAX, prev + 1));
    battleStatsRef.current.cardsPlayed += 1;
    const seated = seatedNow();
    const { player, opponent } = seated;
    player.hand = player.hand.filter(c => c.instanceId !== card.instanceId);
    player.energy -= cost;
    player.field = arrival ? arrival.ownField : [...playerField, cardToPlay];
    if (arrival) {
      opponent.field = arrival.enemyField;
      if (arrival.ownHp !== playerHealth) battleStatsRef.current.healingDone += arrival.healing;
      if (arrival.enemyHp !== opponentHealth) battleStatsRef.current.damageDealt += arrival.damageToEnemy;
      player.hp = arrival.ownHp;
      opponent.hp = arrival.enemyHp;
    }
    const events = [{
      kind: 'play',
      side: 'player',
      card,
      arrival: arrival && { logs: arrival.logs, healing: arrival.healing, damage: arrival.damageToEnemy },
      table: tableOf(seated),
    }];
    if (arrival && opponent.hp > 0) moveMoment(seated, 'player', events, (table) => onArrive(table, card.instanceId));
    seatTable(seated);
    tellMove(events, tableNow());
    noteHouse('a', { t: 'play', c: card.id });
    markBoard({ t: 'play', s: 'a', i: card.instanceId }, seated);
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
    // A bear that cannot swing may still have a move to press. Picking it up
    // offers the button and asks for no victim.
    if (cant && !movable.has(card.instanceId)) {
      toast({ ...cant, variant: "destructive" });
      return;
    }

    // Selection always proceeds; the attack step enforces taunt/protect and
    // allows a direct hit when only traps or stealthed cards remain.
    // The thread starts where the pointer is now, not where the last blow fell.
    if (!pointerRef.current?.dragging) pointerRef.current = null;
    setSelectedCard(card);
    setTargetingMode(!cant);
    setAimId(null);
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

    // Re-read the attacker from the live field instead of trusting the
    // selection snapshot. selectedCard is captured when targeting opens, but
    // the board can change while targeting is still up — Rally is the reachable
    // case: it replaces every field card with a +1-attack, fully-restuffed copy,
    // so attacking after rallying mid-targeting resolved with the stale
    // pre-Rally attack and silently ate the buff the player just spent a full
    // momentum gauge on.
    const attacker = playerField.find(c => c.instanceId === selectedCard.instanceId) || selectedCard;

    // Only creatures are valid targets (traps spring on their own and are
    // triggered by going face — see attackOpponentDirectly).
    const validTargets = getValidTargets(playerField, opponentField);
    // A Blackout picks for itself, so a tap on any card over there sends it in,
    // as in a fight the server dealt: only an empty choice is refused.
    const blind = attacker.ability === 'blackout' && validTargets.length > 0;
    if (!blind && !validTargets.find(t => t.instanceId === target.instanceId)) {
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
    const struck = blind ? pickBlackoutTarget(validTargets) : target;

    // Resolve against the target's HP: it survives a non-lethal hit (and its
    // fury fires), or dies and trample overkill spills to the opponent's face.
    // Pass playerField so a 'royal' ally on the attacker's side buffs the hit.
    // The outcome is drawn on the table (the lunge, the hit, the number, the
    // crumple) and written to the log, so it gets no toast: a toast for every
    // hit covered the log and the table to repeat them.
    const { survivor, overkill, dmg } = resolveCreatureHit(attacker, struck, playerField, houseRule.damage || 0, { health: playerHealth });
    battleStatsRef.current.damageDealt += dmg;
    const seated = seatedNow();
    const { player, opponent } = seated;
    opponent.field = survivor
      ? opponent.field.map(c => (c.instanceId === struck.instanceId ? survivor : c))
      : opponent.field.filter(c => c.instanceId !== struck.instanceId);
    if (!survivor) opponent.hp = Math.max(0, opponent.hp - overkill);
    player.field = player.field.map(c => (c.instanceId === attacker.instanceId ? stampSwing(c) : c));
    const events = [{
      kind: 'hit', side: 'player', attacker, target: struck, dmg, overkill, survivor, table: tableOf(seated),
    }];
    if (opponent.hp > 0) moveMoment(seated, 'player', events, (table) => onSwing(table, attacker, struck));
    seatTable(seated);
    tellMove(events, tableNow());

    setPlayerMomentum(prev => Math.min(MOMENTUM_MAX, prev + 2));
    finishFirstFight();
    setSelectedCard(null);
    setTargetingMode(false);
    setAimId(null);
    if (viaKeys(e)) refocusRef.current = { kind: 'attack' };
    noteHouse('a', { t: 'hit', c: attacker.id, g: struck.id });
    markBoard({ t: 'attack', s: 'a', a: attacker.instanceId, g: struck.instanceId }, seated);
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
          toast({ title: 'Goons first', description: `${foeNameOf(brawlRef.current)}'s goons are in the way. Deal with them first.`, variant: 'destructive' });
        } else if (step.reason === 'rush') {
          toast({ title: 'Not on the first date', description: `${attacker.name} only takes the other bears this turn. ${foeNameOf(brawlRef.current)} can wait.`, variant: 'destructive' });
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
        description: `${foeNameOf(brawlRef.current)}'s goons are in the way. Deal with them first.`,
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
        description: `${attacker.name} only takes the other bears this turn. ${foeNameOf(brawlRef.current)} can wait.`,
        variant: 'destructive',
      });
      return;
    }

    // No blocking creatures. If the opponent has a trap on the field, the attack
    // springs it (the attacker takes the trap damage and the trap is consumed)
    // instead of hitting face — so traps stay meaningful without permanently
    // gating the attack: the next strike gets through.
    const trap = opponentField.find(c => c.type === 'trap');
    const seated = seatedNow();
    const { player, opponent } = seated;
    const swung = (attack = null) => {
      player.field = player.field.map(c => (
        c.instanceId === attacker.instanceId ? stampSwing(attack === null ? c : { ...c, attack }) : c
      ));
    };
    const events = [];
    if (trap) {
      const trapDamage = trap.amount || 3;
      player.hp = Math.max(0, player.hp - trapDamage);
      battleStatsRef.current.damageTaken += trapDamage;
      opponent.field = opponent.field.filter(c => c.instanceId !== trap.instanceId);
      const taxed = applyInterest(attacker, trap);
      swung(taxed.attack === attacker.attack ? null : taxed.attack);
      events.push({
        kind: 'trap', side: 'player', attacker, trap, damage: trapDamage, taxed: attacker.attack - taxed.attack, table: tableOf(seated),
      });
    } else {
      // The attacker was re-read above, so a Rally mid-targeting is already
      // in `attacker`. effectiveAttack folds in any royal ally on top.
      const faceDamage = effectiveAttack(attacker, playerField, { health: playerHealth }) + (houseRule.damage || 0);
      opponent.hp = Math.max(0, opponent.hp - faceDamage);
      battleStatsRef.current.damageDealt += faceDamage;
      swung();
      events.push({
        kind: 'face', side: 'player', attacker, dmg: faceDamage, killed: faceDamage >= opponentHealth, table: tableOf(seated),
      });
      if (opponent.hp > 0) moveMoment(seated, 'player', events, (table) => onFace(table, attacker));
    }
    seatTable(seated);
    tellMove(events, tableNow());

    setPlayerMomentum(prev => Math.min(MOMENTUM_MAX, prev + 3));
    finishFirstFight();
    setSelectedCard(null);
    setTargetingMode(false);
    setAimId(null);
    if (viaKeys(e)) refocusRef.current = { kind: 'attack' };
    noteHouse('a', { t: 'face', c: attacker.id });
    markBoard({ t: 'attack', s: 'a', a: attacker.instanceId, g: 'face' }, seated);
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
    const told = tellAll(events.slice(0, mine), {
      before, slip: turnSlipRef.current, say: boardLine, rival: foeNameOf(brawlRef.current),
    });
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
    const rival = foeNameOf(brawlRef.current);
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

  // One of your bears does its own move, for energy. It stays picked if it can
  // still swing, because most of what it does for itself is worth a swing.
  const pressMove = (card, e) => {
    if (currentTurn !== 'player' || phase !== 'main' || gameOver) return;
    const live = playerField.find((row) => row.instanceId === card?.instanceId);
    const cant = describeCantMove(live, { energy: playerEnergy });
    if (cant) {
      toast({ ...cant, variant: 'destructive' });
      return;
    }
    const events = [];
    let field = null;
    let ended = false;
    if (fightRef.current) {
      const step = applyHouseIntent(fightRef.current, { t: 'move', i: live.instanceId }, events);
      if (step.ok) {
        takeMove(step, events);
        field = step.state.player.field;
        ended = step.state.phase === 'over';
      }
    } else {
      const seated = seatedNow();
      if (moveMoment(seated, 'player', events, (table) => doMove(table, live.instanceId))) {
        seatTable(seated);
        tellMove(events, tableNow());
        noteHouse('a', { t: 'move', c: live.id });
        markBoard({ t: 'move', s: 'a', i: live.instanceId }, seated);
        field = seated.player.field;
        ended = seated.player.hp <= 0 || seated.opponent.hp <= 0;
      }
    }
    if (!field) {
      // Allowed, and it would change nothing: nobody hurt to mend, nobody over
      // there to bother. No energy goes on that.
      toast({ title: 'Nothing there for it', description: `${moveFor(live).name} would change nothing right now.`, variant: 'destructive' });
      return;
    }
    const after = field.find((row) => row.instanceId === live.instanceId);
    if (after && canAttack(after) && !ended) {
      setSelectedCard(after);
      setTargetingMode(true);
      if (viaKeys(e)) refocusRef.current = { kind: 'select', id: after.instanceId };
    } else {
      cancelTargeting();
      if (viaKeys(e)) refocusRef.current = { kind: 'attack' };
    }
  };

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
    const seated = seatedNow();
    const { player } = seated;
    const events = [];
    moveMoment(seated, 'player', events, onDusk);
    const live = seated.phase !== 'over';
    const tip = live ? tabTip(player.field) : 0;
    if (tip && player.hp < PLAYER_MAX_HEALTH) {
      const gained = Math.min(tip, PLAYER_MAX_HEALTH - player.hp);
      player.hp += gained;
      battleStatsRef.current.healingDone += gained;
      events.push({ kind: 'tip', side: 'player', healed: gained, table: tableOf(seated) });
    }
    if (live) player.field = readyCreatures(player.field);
    seatTable(seated);
    setSelectedCard(null);
    setTargetingMode(false);
    setAimId(null);
    setCurrentTurn('opponent');
    setPhase('end');
    events.push({ kind: 'end', side: 'player', table: tableOf(seated) });
    tellMove(events, tableNow());
    noteHouse('a', { t: 'end' });
    markBoard({ t: 'end', s: 'a' }, seated);
    // The last of his health went with the turn: there is no turn for him to take.
    if (live) safeTimeout(() => executeOpponentTurn(seated), 1000);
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
    markBoard({ t: 'rally', s: 'a' }, {
      php: playerHealth, ohp: opponentHealth, hand: playerHand, deck: playerDeck, pf: rallied, of: opponentField,
    });
  };

  // Opponent AI turn, on the table End Turn left. That one object is the fight
  // until the turn comes back: every step below reads what the last one left in
  // it, never the state of a render, and seatTable shows it.
  const executeOpponentTurn = (seated) => {
    const { player, opponent: foe } = seated;
    foeSlipRef.current = emptySlip();
    setThinkingLine(boardLine('thinking'));
    // What he does, told as it is worked out. `scene` is the table the next
    // number is read against.
    let scene = tableOf(seated);
    const tellFoe = (events) => {
      const told = tellAll(events, {
        before: scene, slip: foeSlipRef.current, say: boardLine, rival: foeNameOf(brawlRef.current),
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
      deckEmpty: foe.deck.length === 0,
      turn: turnCount,
      nightlyFrom: spec?.modifier.fatigueFromTurn,
      profileFrom: difficultyProfile(HOUSE_ENGINE_VERSION, dealtDifficultyRef.current).fatigueFromTurn,
    });
    if (clock) {
      const amount = fatigueForEmptyDraw(opponentFatigueRef.current);
      opponentFatigueRef.current = amount;
      setOpponentFatigue(amount);
      battleStatsRef.current.damageDealt += Math.min(foe.hp, amount);
      battleStatsRef.current.fatigueDealt += Math.min(foe.hp, amount);
      foe.hp = Math.max(0, foe.hp - amount);
      tellFoe([{ kind: 'fatigue', side: 'opponent', amount }]);
      if (foe.hp <= 0) {
        seatTable(seated);
        markBoard({ t: 'fatigue', s: 'b' }, seated);
        return;
      }
      markBoard({ t: 'fatigue', s: 'b' }, seated);
    }

    // Remove stealth from opponent cards.
    foe.field = foe.field.map(c => ({ ...c, stealthActive: false }));
    if (houseRule.boss && bossMends(foe.field)) {
      const healed = Math.min(BOSS_HEAL, Math.max(0, foe.maxHp - foe.hp));
      if (healed > 0) {
        foe.hp += healed;
        tellFoe([{ kind: 'mend', side: 'opponent', healed }]);
      }
    }

    const owed = payTab(foe.hp, barRef.current.opponentTab);
    barRef.current.opponentTab = 0;
    foe.hp = owed.health;
    if (owed.paid) tellFoe([{ kind: 'tab', side: 'opponent', paid: owed.paid }]);
    // What his bears do as his turn comes round, before he plays anything.
    const woke = [];
    scene = tableOf(seated);
    if (foe.hp > 0) moveMoment(seated, 'opponent', woke, onDawn);
    if (woke.length > 0) tellFoe(woke);
    if (foe.hp <= 0 || player.hp <= 0) {
      seatTable(seated);
      return;
    }

    // Opponent plays every card it can afford within its per-turn energy
    // budget (difficulty-scaled) while the field has room. Only played cards
    // leave the deck, so a full board never mills it.
    // At the difficulty this game was dealt at, not the live setting.
    const energyBudget = energyAfterCut(
      chuckEnergy(HOUSE_ENGINE_VERSION, dealtDifficultyRef.current, turnCount, dailyRef.current?.modifier)
      + openingBonus(dailyRef.current?.modifier, turnCount)
      + (houseRule.energy || 0),
      foe.cut,
    );
    foe.cut = 0;
    // His field goes in too, so a 'swarm' card is budgeted at its discounted
    // cost under the same rule the player follows.
    const { plays, remainingDeck, energyLeft } = planOpponentPlays({
      difficulty: dealtDifficultyRef.current,
      deck: foe.deck,
      field: foe.field,
      energy: energyBudget,
      maxField: MAX_FIELD_SIZE,
      enemyField: player.field,
      ownHp: foe.hp,
      maxHp: foe.maxHp,
      engine: HOUSE_ENGINE_VERSION,
    });
    foe.deck = remainingDeck;
    // Bar specials settle first, then each creature sits down and its arrival,
    // and any move that answers it, plays out before the next.
    const bodies = [];
    const played = [];
    scene = tableOf(seated);
    for (const c of plays) {
      // Every special is spent on the spot: the bar's (a top-up, last orders, a
      // cut-off, a tab) and the plain ones (a heal, a draw, a buff), which
      // had no resolver here at all and so landed on his table as creatures
      // with no health. A card that is not a special falls through as a body.
      const side = { health: foe.hp, maxHealth: foe.maxHp, field: foe.field, deck: foe.deck, hand: [], handRoom: 0 };
      const committed = playPlainSpecial(side, c) || commitBarSpecial(side, c);
      if (!committed) {
        bodies.push(c);
        continue;
      }
      foe.hp = committed.health;
      foe.field = committed.field;
      foe.deck = committed.deck;
      if (committed.energyCut) player.cut += committed.energyCut;
      if (committed.due) barRef.current.opponentTab += committed.due;
      played.push({ kind: 'special', side: 'opponent', card: c, result: committed, table: boardTable(seated) });
    }
    for (const raw of bodies) {
      if (seated.phase === 'over') break;
      const card = {
        ...withHp(raw),
        summoningSick: raw.type === 'action',
        ...(raw.ability === 'stealth' ? { stealthActive: true } : {}),
      };
      if (card.type !== 'action') {
        // A trap goes face down on the table. A special with an effect nothing
        // resolves is spent here instead: it must never sit among the
        // creatures, where it would be a target nobody can kill.
        if (card.type === 'trap') foe.field = [...foe.field, card];
        played.push({ kind: card.type === 'trap' ? 'play' : 'spent', side: 'opponent', card, table: boardTable(seated) });
        continue;
      }
      const arrival = resolveArrival({
        card,
        ownField: [...foe.field, card],
        enemyField: player.field,
        ownHp: foe.hp,
        enemyHp: player.hp,
        maxHp: foe.maxHp,
        // As on the player's own arrival: Chuck's nog does not wake a bear that
        // was already sitting out.
        keepEarnedHangover: true,
      });
      foe.field = arrival.ownField;
      player.field = arrival.enemyField;
      foe.hp = arrival.ownHp;
      player.hp = arrival.enemyHp;
      if (arrival.damageToEnemy) battleStatsRef.current.damageTaken += arrival.damageToEnemy;
      played.push({
        kind: 'play',
        side: 'opponent',
        card,
        arrival: { logs: arrival.logs, healing: arrival.healing, damage: arrival.damageToEnemy },
        table: boardTable(seated),
      });
      if (player.hp > 0) moveMoment(seated, 'opponent', played, (table) => onArrive(table, card.instanceId));
    }
    // With the energy the cards left, he has his bears do what they do for energy.
    if (seated.phase !== 'over' && player.hp > 0) {
      foe.energy = energyLeft;
      moveMoment(seated, 'opponent', played, (table) => pressMoves(table, dealtDifficultyRef.current));
      delete foe.energy;
    }
    seatTable(seated);
    if (played.length > 0) tellFoe(played);
    if (plays.length > 0) {
      plays.forEach(c => noteHouse('b', { t: 'play', c: c.id }));
      speak('oppPlays');
    }
    played.filter(wasPressed).forEach((event) => noteHouse('b', { t: 'move', c: cardIdOf(event) }));
    for (const event of played) {
      const table = event.table || seated;
      if (wasPressed(event)) {
        markBoard({ t: 'move', s: 'b', i: event.card?.instanceId }, table);
      } else if (event.card?.instanceId && (event.kind === 'play' || event.kind === 'special' || event.kind === 'spent' || event.kind === 'trap')) {
        markBoard({ t: 'play', s: 'b', i: event.card.instanceId }, table);
      }
    }
    if (foe.hp <= 0 || player.hp <= 0) return;

    // Opponent attacks, one swing at a time: each reads the table the last one
    // left (houseBattle.js), so a bear that has fallen, dozed off or earned
    // another go is what it is by then. His bears are readied after the wave and
    // not before it, so a card he played this turn still sits out the turn it
    // arrived.
    safeTimeout(() => {
      const swung = [];
      playWave(seated, swung);
      seatTable(seated);
      tellFoe(swung);
      for (const event of swung) {
        if (event.kind === 'hit') noteHouse('b', { t: 'hit', c: event.attacker.id, g: event.target.id });
        if (event.kind === 'face' || event.kind === 'trap') noteHouse('b', { t: 'face', c: event.attacker.id });
        const table = event.table || seated;
        if (event.kind === 'hit') {
          markBoard({ t: 'attack', s: 'b', a: event.attacker.instanceId, g: event.target.instanceId }, table);
        }
        if (event.kind === 'face' || event.kind === 'trap') {
          markBoard({ t: 'attack', s: 'b', a: event.attacker.instanceId, g: 'face' }, table);
        }
        if (wasPressed(event)) {
          markBoard({ t: 'move', s: 'b', i: event.card?.instanceId }, table);
        }
      }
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
          const bill = payTab(player.hp, due);
          player.hp = bill.health;
          setPlayerHealth(player.hp);
          tellFoe([{ kind: 'tab', side: 'player', due, paid: bill.paid }]);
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
        markBoard({ t: 'end', s: 'b' }, seated);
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
    setKeptNight(null);

    // Increment gameId to trigger deck re-initialization useEffect
    setGameId(prev => prev + 1);
  };

  // The one name for whoever is across the table, wherever it is said.
  const foeName = foeNameOf(brawl);
  const foeFace = brawl ? rivalFace(foeName) : CHUCK_FACE;
  const hurryWords = brawl ? STORY_LINES.hurryDeck : STORY_LINES.hurry;
  // Nothing is on the table: the deal is still out (openFight). Until it lands
  // the board says so and draws none of a fight's figures, which would be the
  // last fight's or nobody's. `undealt` hides them in place, so nothing moves
  // when the cards arrive.
  const dealt = deckReady || mulliganOpen;
  const undealt = dealt ? '' : 'invisible';
  // The face on the player's side is the best bear in the deck this game was
  // dealt, and stays that bear until the next deal.
  const captainRef = useRef({ game: null, id: undefined });
  if (dealt && captainRef.current.game !== gameId) {
    captainRef.current = { game: gameId, id: captainOf([...playerDeck, ...playerHand, ...playerField]) };
  }
  const captain = captainRef.current.id;
  const [slowDeal, setSlowDeal] = useState(false);
  useEffect(() => {
    if (dealt || gameOver) return undefined;
    const timer = setTimeout(setSlowDeal, SLOW_DEAL_MS, true);
    return () => {
      clearTimeout(timer);
      setSlowDeal(false);
    };
  }, [dealt, gameOver]);

  const won = winner === 'player';
  const standingCopy = resultLines(won, brawl ? foeName : null);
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
  // The bears whose move can be pressed right now and would do something.
  const moveTable = {
    me: {
      field: playerField, hp: playerHealth, maxHp: PLAYER_MAX_HEALTH, cut: barRef.current.playerCut,
      energy: playerEnergy, hand: playerHand, deck: playerDeck,
    },
    foe: { field: opponentField, hp: opponentHealth, maxHp: opponentMaxHealth, cut: barRef.current.opponentCut },
  };
  const movable = new Set(playerMove ? readyMoves(moveTable).map((card) => card.instanceId) : []);
  const moveState = {
    hand: playerHand, field: playerField, energy: playerEnergy, health: playerHealth,
    maxHealth: PLAYER_MAX_HEALTH, deckSize: playerDeck.length, momentum: playerMomentum,
    moves: movable.size,
  };
  // Nothing left worth doing this turn: End Turn becomes the primary action.
  const outOfMoves = playerMove && !hasMoveLeft(moveState);
  const liveAttacker = selectedCard
    ? (playerField.find((c) => c.instanceId === selectedCard.instanceId) || selectedCard)
    : null;
  // The picked bear's own move, when it has one to press.
  const pickedMove = playerMove && moveOn(liveAttacker)?.cost ? moveOn(liveAttacker) : null;
  const holding = targetingMode || !!pickedMove;
  const faceOpen = targetingMode && getValidTargets(playerField, opponentField).length === 0;
  const directTargets = faceOpen && (!liveAttacker || canSwingFace(liveAttacker));
  const springsTrap = opponentField.some((c) => c.type === 'trap');
  // The whole table, since a swing sets off the bears' own moves on both sides.
  const aimCtx = {
    health: playerHealth, maxHealth: PLAYER_MAX_HEALTH, hand: playerHand, deckCount: playerDeck.length,
    foe: { field: opponentField, health: opponentHealth, maxHealth: opponentMaxHealth },
  };
  const strike = targetingMode && liveAttacker
    ? strikePrompt({
      attacker: liveAttacker,
      attackerField: playerField,
      defenderField: opponentField,
      focusId: aimId,
      foeName,
      ctx: aimCtx,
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
  const blindSwing = [...aimMarks.values()].find((mark) => mark.blind)?.label;
  const faceAimId = 'battle-face-attack-desc';
  const faceLine = directTargets && liveAttacker
    ? faceAside({
      foeName,
      attacker: liveAttacker,
      attackerField: playerField,
      defenderField: opponentField,
      ctx: aimCtx,
      bonus: houseRule.damage || 0,
    })
    : '';
  const latestLog = battleLog.length > 0 ? battleLog[battleLog.length - 1].message : '';
  // Whoever spoke last, for the centre line below lg (see the bubbles).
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
  const fitField = useCallback(() => {
    const felt = feltRef.current;
    const centre = centreRef.current;
    if (!felt || !centre) return;
    const cs = getComputedStyle(felt);
    const px = (v) => parseFloat(v) || 0;
    const inner = felt.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom);
    const forRows = inner - centre.offsetHeight - 2 * px(cs.rowGap);
    const width = felt.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight);
    const text = textScale();
    const { zoom, rowH, rowW } = fitRows({ width, height: forRows, text });
    setFieldZoom(zoom);
    const geom = {
      width: felt.clientWidth,
      height: felt.clientHeight,
      pad: { top: px(cs.paddingTop), right: px(cs.paddingRight), bottom: px(cs.paddingBottom), left: px(cs.paddingLeft) },
      gap: px(cs.rowGap),
      centre: { top: centre.offsetTop, bottom: centre.offsetTop + centre.offsetHeight },
      rowH,
      rowW,
      text,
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
    // Settings' text size changes the root font, which resizes rem chrome
    // without always resizing the felt the observer watches. Text size is
    // data-text; watching style would retrigger this fit, which writes
    // --battle-centre-y onto the same attribute.
    const text = new MutationObserver(() => fitField());
    text.observe(document.documentElement, { attributes: true, attributeFilter: ['data-text'] });
    return () => {
      observer.disconnect();
      text.disconnect();
      document.documentElement.style.removeProperty('--battle-centre-y');
    };
  }, [fitField]);
  useEffect(() => { fitField(); }, [fitField]);

  // Hands and the table are on screen the moment they are dealt. Ask for
  // every picture in the two decks then, so a slow connection does not leave
  // the opening hand as a row of teddy-icon backs while the thumbs trickle in.
  const ahead = artAhead(fieldZoom);
  useEffect(() => {
    preloadCardThumbs([
      ...playerHand, ...playerDeck, ...playerField,
      ...opponentDeck, ...opponentField,
    ].map((card) => card.id), undefined, ahead);
  }, [playerHand, playerDeck, playerField, opponentDeck, opponentField, ahead]);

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
  const [handFit, setHandFit] = useState({ step: HAND_STEP, full: HAND_STEP, overflow: false, zoom: 1 });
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
    const text = textScale();
    const card = HAND_CARD * text;
    const full = HAND_STEP * text;
    const edge = Math.max(px(cs.paddingLeft), fanOverhang(n, text));
    const available = el.clientWidth - 2 * edge;
    const minStrip = Math.max(HAND_MIN_STRIP, Math.ceil(TOUCH_TARGET / scale));
    let step = full;
    if (n > 1 && card + (n - 1) * full > available) {
      step = Math.max(minStrip, Math.floor((available - card) / (n - 1)));
    }
    const overflow = n > 1 && card + (n - 1) * step > available + 0.5;
    setHandFit((f) => (f.step === step && f.full === full && f.overflow === overflow && f.zoom === scale
      ? f
      : { step, full, overflow, zoom: scale }));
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
  const handOverlap = handFit.full - handFit.step;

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
  }, [playerHand, playerField, currentTurn, phase, targetingMode, selectedCard, gameOver]);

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
    previewTimerRef.current = null;
    clearTimeout(hideTimerRef.current);
    // A card is being pulled across the others: none of them is being read.
    if (pointerRef.current?.dragging) return;
    if (delay) {
      previewTimerRef.current = setTimeout(() => {
        previewTimerRef.current = null;
        setPreview(p);
      }, delay);
    } else setPreview(p);
  }, []);
  // Take the preview down if it is showing card `id` (any card, without one)
  // and `keep` does not claim it.
  // The hover's own goodbye (hideAfterHover) is left to run: clicking End Turn
  // takes the mouse off one card and the focus off another in the same press,
  // and cancelling it here left the first card's preview up for good, over
  // whatever Chuck did next.
  const hidePreview = useCallback((id, keep = () => false) => {
    clearTimeout(previewTimerRef.current);
    previewTimerRef.current = null;
    setPreview((cur) => (cur && (id == null || cur.id === id) && !keep(cur) ? null : cur));
  }, []);
  // A mouse leaving a card gets a moment to reach the preview, which then
  // stays for as long as the pointer is on it (WCAG 1.4.13: what hovering
  // shows can itself be hovered — a magnifier user has to move there to
  // read it). Only a hover preview goes this way; the keyboard's stays.
  const hideAfterHover = useCallback((id) => {
    clearTimeout(previewTimerRef.current);
    previewTimerRef.current = null;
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
      previewTimerRef.current = null;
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
    setMulliganOpen(false);
    setMulliganPicks(new Set());
    setRaisedId(null);
    setPreview(null);
    addToBattleLog(next.drawn ? mulliganSwapLine(next.drawn) : mulliganKeptLine());
    markBoard({ t: 'mulligan', s: 'a', n: next.drawn || 0 }, {
      php: playerHealth, ohp: opponentHealth, hand: next.hand, deck: next.deck, pf: playerField, of: opponentField,
    });
    setDeckReady(true);
  };

  // Plays a card and sends it to the table from where it is: the hand, or the
  // finger that pulled it out. The one in the hand is gone at once, or it would
  // sink away there while its twin was on its way up.
  const playFrom = (card) => {
    const board = boardRef.current;
    const inHand = handSlot(board, card.instanceId);
    const lift = liftFrom(board?.querySelector('[data-drag-ghost]') ?? inHand);
    if (lift) liftsRef.current.set(card.instanceId, lift);
    const played = playCard(card);
    if (!played) liftsRef.current.delete(card.instanceId);
    else if (inHand && card.type !== 'special') inHand.style.visibility = 'hidden';
    return played;
  };

  // Pulling a bear at its target, or a card out of the hand. A tap does both
  // jobs too, and the keys do, so nothing here is the only way.
  const underPointer = ({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const bear = el?.closest?.('[data-field="opponent"][data-card-id]');
    if (bear) return bear.dataset.cardId;
    return el?.closest?.('[data-face-attack], [data-lane="opponent"][data-open]') ? 'face' : null;
  };
  const overTable = ({ y }) => y < (handScrollerRef.current ? rectOf(handScrollerRef.current).top : 0) + 24;
  const dragPress = useCardDrag({
    begin: ({ kind, id }, p) => {
      if (!playerMove || mulliganOpen) return false;
      if (kind === 'attack') {
        const bear = playerField.find((c) => c.instanceId === id);
        // Held down and being read: the finger is on its preview.
        if (!bear || !canAttack(bear) || longPressRef.current.fired) return false;
        pointerRef.current = { ...p, dragging: true };
        flushSync(() => selectCardForAttack(bear));
        return true;
      }
      if (!playerHand.some((c) => c.instanceId === id)) return false;
      // Up is out of the hand. Sideways is still deciding, or scrolling it.
      if (p.dy > -10) return null;
      pointerRef.current = { ...p, dragging: true };
      hidePreview();
      flushSync(() => {
        setRaisedId(null);
        setDragged({ id, over: false });
      });
      return true;
    },
    move: ({ kind }, p) => {
      pointerRef.current = { ...p, dragging: true };
      pendingDragRef.current = { kind, p };
      if (dragFrameRef.current) return;
      dragFrameRef.current = requestAnimationFrame(() => {
        dragFrameRef.current = 0;
        const next = pendingDragRef.current;
        if (!next) return;
        if (next.kind === 'attack') {
          const aim = underPointer(next.p);
          setAimId((was) => (was === aim ? was : aim));
        } else {
          setDragged((d) => (d && d.over !== overTable(next.p) ? { ...d, over: overTable(next.p) } : d));
        }
      });
    },
    end: ({ kind, id }, p) => {
      if (dragFrameRef.current) {
        cancelAnimationFrame(dragFrameRef.current);
        dragFrameRef.current = 0;
      }
      pendingDragRef.current = null;
      pointerRef.current = p ? { ...p, dragging: false } : null;
      longPressRef.current.fired = false;
      if (kind === 'play') {
        const card = playerHand.find((c) => c.instanceId === id);
        if (p && card && overTable(p)) playFrom(card);
        setDragged(null);
        return;
      }
      const on = p && underPointer(p);
      // The rules may turn this one down, and then the thread is free again.
      setAimId(null);
      const bear = on && opponentField.find((c) => c.instanceId === on);
      if (on === 'face') attackOpponentDirectly();
      else if (bear) attackTarget(bear);
      // Put back where it came from, it stays picked, as a tap would have left
      // it. Let go anywhere else, it is put down.
      else if (!p || !bearSlot(boardRef.current, id)?.contains(document.elementFromPoint(p.x, p.y))) cancelTargeting();
    },
  });
  const draggedCard = dragged && playerHand.find((c) => c.instanceId === dragged.id);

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
    if (playable && playFrom(card) && viaKeys(e)) refocusRef.current = { kind: 'hand', index };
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
  // What the card in the player's eye would cost: those glasses light.
  const pouring = previewCard && previewTarget.from === 'hand' && playerMove ? effectiveCost(previewCard, playerField) : 0;
  const previewRules = previewCard?.ability && previewCard.ability !== 'none' ? abilityRules(previewCard.ability) : '';
  // A preview the keyboard opened says which keys drive it.
  const previewKeys = previewTarget?.via === 'focus' || previewTarget?.via === 'key';
  // What goes with the card, in words, so the placement can count the room it
  // takes (previewPlacement.captionHeight): its rules, its flavor line and the
  // keys. The flavor line is shown only where the placement found the room.
  const previewCaption = previewCard
    ? {
      label: previewRules ? abilityLabel(previewCard.ability) : '',
      rules: previewRules,
      move: moveCaption(previewCard, { playing: true }),
      flavor: previewCard.description ?? '',
      keys: previewKeys,
    }
    : null;
  const previewPlacement = previewCard && feltGeom
    ? placePreview(
      feltGeom,
      previewTarget.anchor ?? previewTarget.from,
      previewCaption.rules || previewCaption.move || previewCaption.flavor || previewCaption.keys ? previewCaption : false,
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
    // Always listening, not only while a preview is up. The preview paints
    // before this effect would otherwise attach, and Escape in that gap left
    // the card open (the hover-preview spec).
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (!previewShownRef.current && !previewTimerRef.current) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      clearTimeout(previewTimerRef.current);
      clearTimeout(hideTimerRef.current);
      previewTimerRef.current = null;
      setPreview(null);
      setRaisedId(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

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
  // M presses a bear's own move: the focused one's, or the one picked up.
  const onBoardKeyDown = (e) => {
    const key = e.key?.toLowerCase();
    if ((key !== 'i' && key !== 'm') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (gameOver || leaveMode || !(e.target instanceof Element) || e.target.closest('[role="dialog"]')) return;
    if (key === 'm') {
      const id = e.target.closest('[data-field="player"]')?.getAttribute('data-card-id');
      const bear = (id && playerField.find((card) => String(card.instanceId) === id)) || liveAttacker;
      if (!playerMove || !bear || e.repeat) return;
      e.preventDefault();
      pressMove(bear, e);
      return;
    }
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
      <h1 className="sr-only">{practice ? 'Practice battle' : 'Battle'} against {foeName}</h1>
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
        <p className="text-sm text-plush-200 max-w-xs">The table needs more height than a sideways phone has. {foeName} will wait.</p>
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
            ladder={Boolean(brawl)}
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
            <ResultPanel
              won={won}
              foot={(
                <>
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
                </>
              )}
            >
              <motion.div
                animate={{ scale: [1, 1.15, 1], rotate: [0, 8, -8, 0] }}
                transition={{ duration: 0.6 }}
                className="relative mx-auto mb-4 h-20 w-20 rounded-full p-[3px] [@media(max-height:880px)]:mb-3 [@media(max-height:880px)]:h-16 [@media(max-height:880px)]:w-16 [@media(max-height:700px)]:mb-2 [@media(max-height:700px)]:h-12 [@media(max-height:700px)]:w-12 [@media(max-height:500px)]:hidden"
                style={{ background: won ? RARITY_METAL.legendary : RARITY_METAL.common }}
                aria-hidden="true"
              >
                <div className="flex h-full w-full items-center justify-center rounded-full bg-night-900">
                  {won
                    ? <Trophy className="h-9 w-9 text-brass-300 [@media(max-height:700px)]:h-6 [@media(max-height:700px)]:w-6" strokeWidth={1.75} />
                    : <HeartCrack className="h-9 w-9 text-plush-300 [@media(max-height:700px)]:h-6 [@media(max-height:700px)]:w-6" strokeWidth={1.75} />}
                </div>
              </motion.div>
              {/* The headline and the line under it come from the tables in
                  resultLines.js, picked once when the game ended (resultCopy).
                  The first of each stands in for the instant before that. */}
              <p data-result-outcome="" className="relative mb-1 font-display text-sm font-bold uppercase tracking-[0.14em] text-brass-200">
                {won ? 'You won' : 'You lost'}
              </p>
              <h2 className={`relative text-balance break-words font-display text-3xl sm:text-4xl font-extrabold leading-tight mb-2 ${won ? 'text-brass-gradient' : 'text-plush-100'}`}>
                {resultCopy?.title ?? standingCopy.titles[0]}
              </h2>
              <p className="relative mb-2 text-balance break-words text-plush-200">
                {resultCopy?.subline ?? standingCopy.sublines[0]}
              </p>
              {endQuip && (
                <p className="relative mb-5 flex items-center justify-center gap-1.5 text-sm italic text-plush-300">
                  <BearMark className="h-4 w-4 shrink-0 text-brass-200" />
                  <span>{OPPONENT_NAME}: “{endQuip}”</span>
                </p>
              )}

              {/* The Tab: what the battle paid, printed as a bar tab. The
                  night itemized, then XP and coins, the level's progress, a
                  level-up and its bonus coins when there is one, and a Battle
                  Pass tier the XP opened, then Chuck's running bill and a
                  footer (BarTab.jsx). It used to be two chips and a bar,
                  while a level-up paid 100 x the new level in coins without a
                  word. */}
              {/* Neither this nor the night's account for a brawl whose deck
                  would not lock: nobody played it, and a tab of noughts pushed
                  the line that says so off the top of a phone. */}
              {!neverDealt && <BarTab rewards={battleRewards} footer={resultCopy?.footer} ladder={Boolean(brawl)} />}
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
                  end (settleOneMore). Words only: Play Again keeps the focus. */}
              {oneMore && (
                <p data-one-more={oneMore.id} className="relative mb-4 text-sm font-semibold leading-5 text-brass-200">
                  {oneMore.line}
                </p>
              )}
              {brawl && !brawl.throwDown && (
                <div className="relative mb-4">
                  <p className="mb-3 text-sm text-plush-200">The ladder takes the finish. The till keeps its hands to itself.</p>
                  <LeaveLine onLeave={leaveLine} />
                </div>
              )}
              {brawl?.throwDown && (
                <p className="relative mb-4 text-sm text-plush-200">A throw-down. The sitting was paid when you sat. The finish is yours.</p>
              )}
              {!neverDealt && (
                <NightSlip
                  mvp={mvp}
                  recap={recap}
                  onWatch={keptNight && (() => openReplay(keptNight))}
                  share={gameOver && !practice && !nightlyShareable ? { won, turn: turnCount, health: won ? playerHealth : 0 } : null}
                />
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
                    {nudgeLine}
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
            </ResultPanel>
          </GameOverDialog>
        )}
      </AnimatePresence>

      <div className="relative z-10 flex h-full flex-col">
        {/* Opponent's rail. pl-28 leaves room for the "← Menu" control; the
            safe-area padding keeps it out from under a notch when the game is
            installed full-screen (the viewport is viewport-fit=cover). */}
        <div className="hud-opponent relative z-20 shrink-0 h-[calc(3.5rem+env(safe-area-inset-top))] sm:h-[calc(4rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] flex items-center gap-3 pl-28 pr-3 sm:pr-5">
          <HeroPlate
            side="opponent"
            face={foeFace}
            hp={opponentHealth}
            max={opponentMaxHealth}
            low={opponentHealth > 0 && opponentHealth <= LAST_CALL_HP}
            label={`${foeName} health: ${opponentHealth} of ${opponentMaxHealth}`}
            name={foeName}
            hidden={undealt}
            meta={(
              <div data-foe-deck="" className={`ml-auto shrink-0 whitespace-nowrap text-[11px] text-red-200/80 ${undealt}`}>
                Deck: {opponentDeck.length}
                {opponentDeck.length === 0 && (
                  <span className="text-brass-200" data-fatigue="opponent"> · next {opponentFatigue + 1}</span>
                )}
              </div>
            )}
            chip={practice ? (
              <div data-practice="" className="truncate text-[11px] font-semibold leading-[14px] text-brass-200">{PRACTICE.chip}</div>
            ) : daily ? (
              <div data-daily="" className="truncate text-[11px] font-semibold leading-[14px] text-brass-200">{daily.modifier.name}</div>
            ) : null}
          />
          {/* What he just said, beside the mouth that said it. Decoration: the
              log is the accessible record. From lg up only, where the rail has
              the room; narrower, the line goes on the table's centre line. */}
          <div className="hidden min-w-0 flex-1 lg:block" aria-hidden="true">
            <AnimatePresence>
              {oppQuip && (
                <motion.div
                  key={oppQuip.id}
                  data-speech="opponent"
                  initial={{ opacity: 0, x: -10, scale: 0.94 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.94 }}
                  transition={{ type: 'spring', stiffness: 350, damping: 22 }}
                  className="speech-bubble speech-foe pointer-events-none"
                >
                  {oppQuip.text}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          {/* Opponent's draw pile, face down on the table */}
          {opponentDeck.length > 0 && (
            <div className="relative ml-auto mr-1 w-8 h-11 shrink-0 hidden sm:block" aria-hidden="true">
              <div className="absolute inset-0 rotate-6"><CardBack className="w-8 h-11" mini /></div>
              <div className="absolute inset-0 -rotate-3"><CardBack className="w-8 h-11" mini /></div>
              <CardBack className="w-8 h-11" mini />
            </div>
          )}
          {/* Nobody is in the way, so the blow can land on him: his whole
              side of the rail is the target, and it takes no place on the
              table, so picking an attacker never moves a card. */}
          {directTargets && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.15 }}
              className={`face-target cursor-crosshair ${FOCUS_OUTLINE}`}
              {...pressable(attackOpponentDirectly, springsTrap ? 'Strike (springs trap)' : 'Attack opponent directly')}
              data-face-attack=""
              data-aimed={aimId === 'face' || undefined}
              aria-describedby={faceLine ? faceAimId : undefined}
              onPointerEnter={() => setAimId('face')}
              onPointerLeave={() => setAimId((id) => (id === 'face' ? null : id))}
              onFocus={() => setAimId('face')}
            >
              <span className="face-target-tag">
                <Crosshair className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {springsTrap ? 'Strike (springs trap)' : 'Attack Directly'}
              </span>
              {faceLine && <span id={faceAimId} className="sr-only">{faceLine}</span>}
            </motion.div>
          )}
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
              {/* Where the bears stand: a lane printed on the cloth for each
                  side, there before anybody is on it. With nobody left to stop
                  the blow, Chuck's lights up and takes the tap as well; the
                  button that says so is his side of the rail. */}
              {feltGeom && ['opponent', 'player'].map((side) => (
                <div
                  key={side}
                  aria-hidden="true"
                  data-lane={side}
                  data-open={(side === 'opponent' && directTargets) || undefined}
                  data-drop={side === 'player' && draggedCard ? (dragged.over ? 'over' : 'wait') : undefined}
                  className="felt-lane"
                  style={laneBox(feltGeom, side)}
                  {...(side === 'opponent' && directTargets ? {
                    onClick: attackOpponentDirectly,
                    onPointerEnter: () => setAimId('face'),
                    onPointerLeave: () => setAimId((id) => (id === 'face' ? null : id)),
                  } : {})}
                />
              ))}
              <ClothPrint geom={feltGeom} />

              {/* Chuck's half. No wider than his cards: the lane beside them is
                  a way to his face, and this lies over it. */}
              <div ref={foeRowRef} data-coach-scroll="" className="self-center justify-self-center flex justify-center items-start gap-2 sm:gap-3" style={{ zoom: fieldZoom }}>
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
                  // a legal target uses when the outcome failed to render. A
                  // Blackout swings at one of the legal ones whichever is
                  // pressed, and every name says so.
                  const attackName = mark?.label ?? blindSwing ?? blockedAttackLabel(card, opponentField);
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
                      initial={{ y: -56, opacity: 0, scale: 1.14 }}
                      animate={{ y: 0, opacity: 1, scale: 1 }}
                      transition={{ type: 'spring', stiffness: 420, damping: 30 }}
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
                        {/* Only the card dims for stealth; its tag and the
                            chips stay at full strength so they keep their
                            contrast. The face is said in words (CardWords). */}
                        <div aria-hidden="true" className={card.stealthActive ? 'in-shadow' : ''}>
                          <TeddyCard
                            teddy={card}
                            lift={false}
                            wearRing={false}
                            variant="board"
                            side="opponent"
                            tauntActive={card.ability === 'taunt' && !card.stealthActive}
                            attackDelta={effectiveAttack(card, opponentField, { health: opponentHealth }) - card.attack}
                            raisedNote={attackAuraNote(card, opponentField, { health: opponentHealth }) || 'a Royal ally'}
                            move={moveFace(card, { playing: true })}
                            nameless={fieldZoom < NAMELESS_BELOW}
                            zoom={fieldZoom}
                            artLoading="eager"
                            {...sharperArt(fieldZoom)}
                          />
                        </div>
                        {card.stealthActive && <StealthVeil zoom={fieldZoom} />}
                        {/* Tells the player which of Chuck's teddies can
                            actually swing at them next turn — without it,
                            summoning sickness is only legible on their own
                            half of the table. */}
                        {card.hungover && <StatusChip zoom={fieldZoom}>Hungover</StatusChip>}
                        {card.summoningSick && !card.hungover && (
                          <StatusChip zoom={fieldZoom}>{arrivalChip(card)}</StatusChip>
                        )}
                        <CardWords id={`desc-field-${card.instanceId}`} card={card} press={press}>
                          {describeCard(card, { attack: effectiveAttack(card, opponentField, { health: opponentHealth }), aura: attackAuraNote(card, opponentField, { health: opponentHealth }), move: describeMove(card, { playing: true }) })}
                        </CardWords>
                        {hittable && mark.badge && (
                          <span
                            data-target-mark=""
                            data-strike-outcome={aimed.gone ? 'kill' : 'hit'}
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
              </div>

              {/* The centre line: momentum, the turn plaque, and a second line
                  that is always reserved — the targeting prompt; else, below
                  xl, the last thing said (Chuck's quip or your emote); else,
                  below md, the latest event — so nothing appearing there
                  moves the rows. */}
              <div ref={centreRef} className="relative flex flex-col items-center gap-1.5">
                <div className="flex w-full items-center gap-2 sm:gap-3">
                  <div className="flex min-w-fit flex-1 basis-0 items-center gap-2 sm:gap-3">
                    <span className="hidden h-px flex-1 bg-gradient-to-r from-transparent to-brass-300/45 lg:block" aria-hidden="true" />
                    <MomentumMeter value={playerMomentum} glow={!gameOver} covered={!!banner} />
                    <span className="h-px flex-1 bg-gradient-to-r from-brass-300/10 to-brass-300/45 lg:w-12 lg:flex-none" aria-hidden="true" />
                  </div>
                  {dealt ? (
                    <div
                      data-turn-plaque=""
                      data-side={playerTurn ? 'player' : 'opponent'}
                      className={`turn-plaque relative z-50 shrink-0 px-3 sm:px-5 py-1 font-display font-extrabold text-sm sm:text-base lg:text-lg whitespace-nowrap ${banner || showAbilityPopup || (previewShown && previewPlacement.overCentre) ? 'invisible' : ''}`}
                    >
                      Turn {turnCount}
                      <span className="mx-1.5 opacity-60" aria-hidden="true">·</span>
                      {playerTurn
                        ? <>You<span className="hidden min-[360px]:inline">r move</span></>
                        // A rival's name runs to 24 characters, and the meter
                        // beside the plaque needs its room on a phone.
                        : <><span className="inline-block max-w-[4rem] truncate align-bottom sm:max-w-[10rem]">{foeName}</span><span className="hidden min-[360px]:inline">&apos;s turn</span></>}
                    </div>
                  ) : (
                    <div
                      role="status"
                      data-dealing=""
                      className={`turn-plaque shrink-0 px-3 sm:px-5 py-1 font-display font-extrabold text-sm sm:text-base lg:text-lg whitespace-nowrap ${gameOver ? 'invisible' : ''}`}
                    >
                      {DEALING.plaque}
                    </div>
                  )}
                  <span className="h-px flex-1 basis-0 bg-gradient-to-l from-transparent to-brass-300/45" aria-hidden="true" />
                </div>

                {/* Two lines tall below lg, where Chuck's lines show here:
                    they run to 63 characters, and one line at 390px holds
                    about 42, which cut most of them before the punchline. */}
                <div className="flex min-h-8 lg:min-h-[1.5rem] max-w-full items-center justify-center">
                  {!dealt ? (
                    /* Here from the first moment, empty, so that a screen
                       reader hears the line when it comes. */
                    <p
                      role="status"
                      data-dealing-slow=""
                      className={slowDeal ? 'max-w-full rounded-2xl bg-night-950/80 ring-1 ring-white/5 px-3 py-0.5 text-balance text-center text-xs leading-[14px] text-plush-200' : ''}
                    >
                      {slowDeal ? DEALING.slow : ''}
                    </p>
                  ) : targetingMode ? (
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
                  ) : pickedMove ? (
                    /* Picked for its move alone, so what the button does goes
                       where the victim would have been asked for. */
                    <div
                      data-move-prompt=""
                      className="line-clamp-2 max-w-full rounded-2xl bg-night-950/90 px-3 py-0.5 text-center text-xs leading-[14px] text-plush-100 ring-1 ring-brass-300/60"
                    >
                      <span className="font-bold text-brass-300">{pickedMove.name}</span> {moveRules(pickedMove)}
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
                      className={`lg:hidden max-w-full line-clamp-2 break-words rounded-2xl px-3 py-0.5 text-center text-xs leading-[14px] font-semibold text-night-900 pointer-events-none ${banner ? 'invisible' : ''} ${speech.who === 'opponent'
                        ? 'bg-plush-100 ring-1 ring-red-300/70'
                        : 'bg-brass-200 ring-1 ring-brass-400/70'}`}
                    >
                      {speech.who === 'opponent' && (
                        <BearMark className="mr-1 inline-block h-3.5 w-3.5 align-[-2px] text-night-900" />
                      )}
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
              <div ref={ownRowRef} data-coach-scroll="" className="self-center flex justify-center items-start gap-2 sm:gap-3" style={{ zoom: fieldZoom }}>
                <AnimatePresence key={gameId}>
                {playerField.map((card) => {
                  const selected = selectedCard?.instanceId === card.instanceId;
                  // A ready creature is an attacker the player can pick at
                  // any point in their turn; nothing else on their side is.
                  const swings = playerMove && canAttack(card);
                  // One that cannot swing is still one to pick while its own
                  // move is there to press.
                  const moves = movable.has(card.instanceId);
                  const ready = swings || moves;
                  const face = moveFace(card, { playing: true });
                  const resting = card.type === 'action' && !canAttack(card);
                  /* Only a ready creature is a button: a warming-up or spent
                     one with no move to press, or a trap, would be a "Select …
                     to attack" that cannot attack, and its chip ("Warming Up", "Exhausted")
                     already says why. A tap on one still reaches
                     selectCardForAttack, which owns the rejection messages,
                     so a pointer player who tries is told the rule rather
                     than met with silence. */
                  const press = ready
                    ? describedPress(pressable(() => selectCardForAttack(card), swings ? `Select ${card.name} to attack` : `Select ${card.name} for its move, ${face.name}`), `desc-field-${card.instanceId}`)
                    : (playerMove ? { onClick: () => selectCardForAttack(card) } : {});
                  const inspect = inspectHandlers({ id: card.instanceId, from: 'player' }, { hold: 'preview' });
                  return (
                    <FieldSlot
                      key={card.instanceId}
                      cardId={card.instanceId}
                      side="player"
                      // One played from the hand flies in from there.
                      initial={liftsRef.current.has(card.instanceId) ? false : { y: 30, opacity: 0, scale: 0.88 }}
                      animate={{ y: 0, opacity: 1, scale: 1 }}
                      transition={{ type: 'spring', stiffness: 380, damping: 26 }}
                      whileHover={ready ? { y: -5 } : undefined}
                      whileFocus={ready ? { y: -5 } : undefined}
                      className={`relative rounded-[10px] ${FOCUS_OUTLINE} ${ready ? 'cursor-pointer' : ''}`}
                      press={press}
                      data-field="player"
                      data-ready={ready ? '' : undefined}
                      {...inspect}
                      onPointerDown={(e) => {
                        inspect.onPointerDown(e);
                        if (ready) dragPress({ kind: 'attack', id: card.instanceId }, e);
                      }}
                    >
                      <div
                        data-target-ring={selected || ready ? '' : undefined}
                        className={`relative rounded-[10px] transition-shadow ${selected
                          ? 'ring-2 ring-brass-300 shadow-[0_0_24px_4px_rgba(251,191,36,0.55)]'
                          : swings ? 'shadow-[0_0_18px_2px_rgba(52,211,153,0.5)]'
                            : moves ? 'shadow-[0_0_16px_1px_rgba(251,191,36,0.4)]' : ''}`}
                      >
                        {/* Resting dims the art alone: the Taunt frame, the
                            name and the stats keep their strength. The face
                            is said in words (CardWords). */}
                        <div aria-hidden="true" className={card.stealthActive ? 'in-shadow' : ''}>
                          <TeddyCard
                            teddy={card}
                            cosmeticBorder={cosmeticBorder}
                            lift={false}
                            variant="board"
                            side="player"
                            resting={resting}
                            tauntActive={card.ability === 'taunt' && !card.stealthActive}
                            attackDelta={effectiveAttack(card, playerField, { health: playerHealth }) - card.attack}
                            raisedNote={attackAuraNote(card, playerField, { health: playerHealth }) || 'a Royal ally'}
                            move={face && { ...face, state: moves ? 'ready' : card.moveUsed ? 'spent' : null }}
                            nameless={fieldZoom < NAMELESS_BELOW}
                            zoom={fieldZoom}
                            artLoading="eager"
                            {...sharperArt(fieldZoom)}
                          />
                        </div>
                        {card.stealthActive && <StealthVeil zoom={fieldZoom} />}
                        {card.hungover && <StatusChip zoom={fieldZoom}>Hungover</StatusChip>}
                        {card.hasAttacked && !card.hungover && <StatusChip zoom={fieldZoom}>Exhausted</StatusChip>}
                        {card.summoningSick && !card.hasAttacked && !card.hungover && (
                          <StatusChip zoom={fieldZoom}>{arrivalChip(card)}</StatusChip>
                        )}
                        <CardWords id={`desc-field-${card.instanceId}`} card={card} press={press}>
                          {describeCard(card, { attack: effectiveAttack(card, playerField, { health: playerHealth }), aura: attackAuraNote(card, playerField, { health: playerHealth }), move: describeMove(card, { playing: true }) })}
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

              {/* Ability callout — names the rule a card just brought to the
                  table. Inside the felt so it centres on the table, not the
                  window (they differ by the log column at md+). Centred by a
                  plain wrapper: Framer Motion writes an inline transform for
                  y/scale, which silently replaced the -translate-x-1/2 this
                  used to carry, so the callout hung off to the right. The turn
                  plaque stands on the same spot, above it, and steps aside
                  while it is up, as it does for the turn banner. */}
              <AnimatePresence>
                {showAbilityPopup && (
                  <div
                    key={`${showAbilityPopup.name}-${showAbilityPopup.ability || showAbilityPopup.move.name}`}
                    data-ability-callout=""
                    className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-30 w-max max-w-[calc(100%-1rem)] pointer-events-none"
                  >
                    <motion.div
                      initial={{ opacity: 0, y: -16, scale: 0.85 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.9 }}
                      className="dialog-panel rounded-xl px-5 py-3 text-center"
                    >
                      {showAbilityPopup.move ? (
                        <>
                          <div className="label-caps text-brass-300">{showAbilityPopup.name}</div>
                          <div className="font-display text-lg font-extrabold text-white">{showAbilityPopup.move.name}</div>
                          <div className="text-sm text-plush-200">{moveRules(showAbilityPopup.move)}</div>
                        </>
                      ) : (
                        <>
                          <div className="label-caps text-brass-300">{abilityLabel(showAbilityPopup.ability)}</div>
                          <div className="font-display text-lg font-extrabold text-white">{showAbilityPopup.name}</div>
                          <div className="text-sm text-plush-200">{abilityRules(showAbilityPopup.ability)}</div>
                        </>
                      )}
                    </motion.div>
                  </div>
                )}
              </AnimatePresence>

              {/* The card being read, at full size (see CardPreview). */}
              {previewShown && (
                <CardPreview
                  card={previewCard}
                  placement={previewPlacement}
                  text={feltGeom.text}
                  rules={previewPlacement.kept.rules ? previewRules : ''}
                  move={previewPlacement.kept.move ? previewCaption.move : null}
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
                    : (attackAuraNote(previewCard, previewTarget.from === 'player' ? playerField : opponentField, { health: previewTarget.from === 'player' ? playerHealth : opponentHealth }) || 'a Royal ally')}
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
                    className={`btn-glass flex-none grid place-items-center h-11 w-11 rounded-xl text-brass-200 ${FOCUS_OUTLINE}`}
                  >
                    {emote.effect === 'confetti'
                      ? <PartyPopper aria-hidden="true" className="h-5 w-5" strokeWidth={2.2} />
                      : <MessageCircle aria-hidden="true" className="h-5 w-5" strokeWidth={2.2} />}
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
            {/* One line under the felt on a phone. In the log column, which is
                224px wide, the longest takes two, and their room is always
                kept: the log above would step up and down with the words. */}
            <p
              data-turn-slip=""
              className={`max-w-full truncate px-2 text-center text-[11px] leading-4 text-plush-200 md:line-clamp-2 md:h-8 md:whitespace-normal md:px-0 ${undealt}`}
            >
              {foeTally || shownRound(turnSlip, foeNote)}
            </p>
            {/* While a bear is picked up, a phone's row gives the log's place, a
                Rally's and Concede's to what the bear can do: Cancel, its own
                move when it has one to press, and End Turn, on one line. */}
            <div role="group" aria-label="Battle actions" className={`flex min-h-11 w-full flex-row items-center gap-1.5 min-[360px]:gap-2 md:flex-col md:items-stretch ${pickedMove ? '' : 'flex-wrap'}`}>
              <button
                type="button"
                className={`${ACTION} btn-glass order-1 w-11 !px-0 md:hidden ${holding && !logOpen ? 'hidden' : ''}`}
                aria-expanded={logOpen}
                aria-controls="battle-log-phone"
                aria-label={logOpen ? 'Hide battle log' : 'Battle log'}
                onClick={() => setLogOpen((open) => !open)}
              >
                <ScrollText className="h-4 w-4" aria-hidden="true" />
              </button>
              {!gameOver && !playerTurn && (
                <span
                  className="order-2 line-clamp-2 min-w-0 flex-1 text-center text-xs italic leading-4 text-plush-300 md:order-none md:flex-none"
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
                  title={hurryWords}
                  data-hurry=""
                  className={`${ACTION} btn-glass order-6 min-w-11 !px-3 text-xs sm:!px-4 md:order-none`}
                  onKeyDown={ignoreKeyRepeat}
                  onClick={hurryFoe}
                >
                  <FastForward className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">{hurryWords}</span>
                </button>
              )}
              {pickedMove && (
                <MoveButton
                  bear={liveAttacker}
                  move={pickedMove}
                  title={moveRules(pickedMove)}
                  ready={movable.has(liveAttacker.instanceId)}
                  primary={!targetingMode}
                  className={`${ACTION} order-5 md:order-none`}
                  onPress={(e) => pressMove(liveAttacker, e)}
                />
              )}
              {holding && (
                <button
                  type="button"
                  data-coach-id="cancel"
                  className={`${ACTION} btn-glass order-2 min-w-11 shrink-0 !px-3 md:order-none md:!px-4`}
                  onClick={(e) => {
                    if (viaKeys(e) && selectedCard) refocusRef.current = { kind: 'select', id: selectedCard.instanceId };
                    cancelTargeting();
                  }}
                >
                  <X className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className={pickedMove ? 'max-md:sr-only' : 'max-[359px]:sr-only'}>Cancel</span>
                </button>
              )}
              {/* Below md the way out of things stands at the left and the
                  things to do at the right, End Turn hard against the edge:
                  it never moves under a thumb, whatever comes and goes beside
                  it. In the log column they simply stack. */}
              {(gameOver || playerTurn) && <span className="order-3 flex-1 md:hidden" aria-hidden="true" />}
              {/* Only with a teddy to rally (canRally): with none, a full
                  gauge would buy nothing, and a brass Rally sat beside the
                  brass End Turn that no-moves-left lights. */}
              {!gameOver && playerTurn && canRally(moveState) && (
                <button
                  type="button"
                  data-coach-id="rally"
                  className={`${ACTION} btn-brass foil relative order-5 !px-3 md:order-none md:!px-4 ${holding ? 'max-md:hidden' : ''}`}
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
                      className={`${ACTION} btn-glass order-5 !px-3 md:order-none md:!px-4`}
                      onClick={() => finishMulligan(mulliganPicks)}
                    >
                      Swap {mulliganPicks.size}
                    </button>
                  )}
                  <button
                    type="button"
                    data-coach-id="keep"
                    className={`${ACTION} btn-brass order-6 !px-3 min-[360px]:!px-4 md:order-none`}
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
                  className={`${ACTION} order-6 min-w-[7rem] shrink-0 !px-3 max-[359px]:min-w-0 md:order-none md:!h-14 md:!text-lg ${outOfMoves ? 'btn-brass end-turn-ready' : 'btn-glass'}`}
                  data-out-of-moves={outOfMoves ? '' : undefined}
                  onClick={endTurn}
                >
                  End Turn
                </button>
              )}
              {dealt && !gameOver && playerTurn && (
                <button
                  type="button"
                  title="Concede"
                  className={`${ACTION} btn-glass order-2 min-w-11 !px-3 text-xs text-plush-300 hover:text-white sm:!px-4 md:order-none md:mt-1 ${holding ? 'max-md:hidden' : ''}`}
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
              press: movable.size > 0 ? coachPress(moveTable) : null,
              heldId: liveAttacker?.instanceId ?? null,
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
                const inspect = inspectHandlers(
                  { id: card.instanceId, from: 'hand' },
                  mulliganOpen ? { hold: 'pin', hover: false } : { hold: 'raise' },
                );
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
                    data-dragged={dragged?.id === card.instanceId ? '' : undefined}
                    className={`relative shrink-0 rounded-[10px] ${FOCUS_OUTLINE} ${playable || mulliganOpen ? 'cursor-pointer' : ''} ${picked ? 'ring-2 ring-brass-300' : ''} ${!mulliganOpen && !affordable
                      ? 'opacity-50 saturate-50'
                      : lit ? 'shadow-[0_0_16px_1px_rgba(251,191,36,0.4)]' : ''}`}
                    {...inspect}
                    onPointerDown={(e) => {
                      inspect.onPointerDown(e);
                      if (playable && !mulliganOpen) dragPress({ kind: 'play', id: card.instanceId }, e);
                    }}
                    press={press}
                  >
                    {/* The face is said in words (CardWords). */}
                    <div aria-hidden="true">
                      <TeddyCard
                        teddy={card}
                        cosmeticBorder={cosmeticBorder}
                        lift={false}
                        costDelta={cost - card.cost}
                        move={moveFace(card, { playing: true })}
                        hideName={index < playerHand.length - 1 && handFit.step < 88}
                        artLoading="eager"
                        {...sharperArt(handFit.zoom)}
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
                      {`${describeCard(card, { cost, move: describeMove(card, { playing: true }) })}${playable && !affordable ? ' Not enough energy.' : ''}`}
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
        <div className="hud-player relative z-10 shrink-0 h-[calc(3.5rem+env(safe-area-inset-bottom))] sm:h-[calc(4rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] flex items-center gap-2 sm:gap-5 px-3 sm:px-5">
          <HeroPlate
            side="player"
            face={captain}
            avatar={avatarId(equippedAvatar)}
            hp={playerHealth}
            max={PLAYER_MAX_HEALTH}
            low={playerHealth > 0 && playerHealth <= LAST_CALL_HP}
            label={`Your health: ${playerHealth} of ${PLAYER_MAX_HEALTH}`}
            name={playerName}
            hidden={undealt}
            meta={(
              /* Words from sm up; below it an icon and a number each, since
                 "Deck: 4 | Hand: 5" did not fit a 320px rail and ran under
                 the sound button. The words a screen reader hears follow
                 what is shown. */
              <div data-rail-counts="" className={`ml-auto flex shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap text-[11px] text-emerald-200/80 ${undealt}`}>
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
            )}
          />
          {/* The player's own remark (Teddy Emote cosmetic), as Chuck's. */}
          <div className="hidden min-w-0 flex-1 lg:block" aria-hidden="true">
            <AnimatePresence>
              {playerQuip && (
                <motion.div
                  key={playerQuip.id}
                  data-speech="player"
                  initial={{ opacity: 0, x: -10, scale: 0.94 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.94 }}
                  transition={{ type: 'spring', stiffness: 350, damping: 22 }}
                  className="speech-bubble speech-you pointer-events-none"
                >
                  {playerQuip.text}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          <EnergyRow energy={playerEnergy} max={energyMax} cost={pouring} hidden={undealt} />
          {/* The sound switch, here because the only other one is in
              Settings, and getting there means leaving the battle. It
              used to be a picture of a speaker that looked like this
              button and did nothing. 44px to tap around a 28-32px chip:
              the negative margin spends the extra on the gaps either side,
              so the rail's layout does not move. No material on the button
              itself, so FOCUS_RING. */}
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
          {/* Player's draw pile */}
          {playerDeck.length > 0 && (
            <div className="relative mr-1 w-8 h-11 shrink-0 hidden sm:block" aria-hidden="true">
              <div className="absolute inset-0 -rotate-6"><CardBack className="w-8 h-11" mini /></div>
              <div className="absolute inset-0 rotate-3"><CardBack className="w-8 h-11" mini /></div>
              <CardBack className="w-8 h-11" mini />
            </div>
          )}
        </div>
      </div>
      {targetingMode && selectedCard && !gameOver && (
        <AimThread boardRef={boardRef} from={selectedCard.instanceId} aim={aimId} pointer={pointerRef} />
      )}
      {draggedCard && (
        <DragGhost
          card={draggedCard}
          zoom={handFit.zoom}
          cosmeticBorder={cosmeticBorder}
          costDelta={effectiveCost(draggedCard, playerField) - draggedCard.cost}
          pointer={pointerRef}
          over={dragged.over}
        />
      )}
      </FxContext.Provider>
    </div>
  );
});

export default GameBoard;
