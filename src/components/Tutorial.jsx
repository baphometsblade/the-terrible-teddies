import { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ChevronLeft, ChevronRight, Swords, Target, RefreshCw, Layers, Zap, ScrollText, Rocket, Trophy,
  Bomb, Sparkles,
} from 'lucide-react';
import TeddyCard from './TeddyCard';
import { MOVE_ICONS, MoveIcon } from './MoveMark';
import { ALL_CARDS, FRESH_START } from '../stores/gameStore';
import { useDialog } from '@/hooks/useDialog';
import { RARITY_METAL } from '@/lib/rarity';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';
import { BrassCoin } from '@/components/ui/coin';
import { DialogClose } from '@/components/ui/game-chrome';
import { useGameStore } from '@/stores/gameStore';
import { pulse } from '@/lib/haptics';
import { askForCoach, coachDue } from '@/lib/coach';
import { ABILITY_LABELS } from '@/lib/abilities';
import { KIND_LABELS, moveFor, moveKind } from '@/lib/moves';
import { moveCaption } from '@/lib/moveWords';
import RapSheets from './RapSheets';

// Presentation only — every `content` string is the copy as written, and
// Tutorial.test.js reads it from this file.
//
// `{attack}`, `{hp}`, `{cost}`, `{energy}` and `{press}` in the copy draw small
// twins of the marks the card and the board actually show — the red and blue
// stat badges, the brass cost disc, the brass energy bolt, the face of a move's
// button — so the words point at what the player will see. The copy used to say
// "Attack (⚔️) and HP (🛡️)", and no card draws either: the badges are bare
// numbers on red and blue, and a shield on a card means Taunt. The twins are
// aria-hidden; the words round them say the same thing.
//
// `icon` is the step's medallion (`mascot` puts the bear himself in it). A
// `list` step draws one row per line of its content, the words before the
// line's first em dash as the row's heading; its `icons` run in the same order
// as those lines. A `sheets` step is the abilities: each line is the name the
// card prints (with the rules' older word for it in brackets where a rule still
// says it), then the joke. RapSheets draws them, a drawer at a time, with the
// plain rule from abilities.js over each joke. The `moves` step is what follows
// it: a line of introduction, a row for each kind of move, how to press and read
// one, and the House's aside. Its examples are not in the copy: they come out of
// the table the fight reads (MOVE_EXAMPLES).
//
// Nine steps, and the browser specs count them.
export const TUTORIAL_STEPS = [
  {
    title: "Welcome to Terrible Teddies",
    content: `The bears were regulars before the bar had a license, or a fire exit. Now they settle everything with cards, fists, and language you can't repeat at work. Try not to get banned on night one.\n\n(You were carded at the door. Act like it.)`,
    mascot: true,
  },
  {
    title: "The Job",
    content: "Beat the stuffing out of Chuck, the smuggest teddy alive, by getting his HP to 0 before your 30 hits the floor. He brings more HP on higher difficulty, because of course he does. He also owes the bar money, and nobody mentions it. He WILL talk trash the entire time. Ignore him. Or don't. He hates both.",
    icon: Target,
  },
  {
    title: "How a Turn Works",
    content: "1. Draw — take a card. It's probably a bad one. Play it anyway.\n2. Your move — play teddies, traps and specials, and send ready teddies swinging, in any order, for as long as your energy lasts. Nobody is judging your stamina. Chuck is.\n3. End Turn — Chuck's turn to embarrass himself.",
    icon: RefreshCw,
    list: true,
  },
  {
    title: "The Regulars",
    content: "Action Cards — your goons. Attack {attack} is the red badge, bottom left; HP {hp} is the blue one, bottom right (it goes red once they're hurt), and it's how many beatings they can absorb before going back to fluff. Fresh off the barstool they're Warming Up — no swinging until your next turn. Same rule for Chuck's lot.\nTrap Cards — spring-loaded regret for whoever swings at you.\nSpecial Cards — back-alley healing and questionable card advantage.",
    icon: Layers,
    list: true,
    icons: [Swords, Bomb, Sparkles],
    showCards: true,
  },
  {
    title: "Energy",
    content: "Cards cost energy: the number on the brass disc {cost} in a card's top-left corner. What you have left is the brass bolt {energy} beside your health. Your first turn gets 3, and it climbs by one every other turn, up to 10 — just like a real bar tab.",
    icon: Zap,
  },
  {
    title: "Rap Sheets (Abilities)",
    content: "Catcall (Taunt) — talks so much shit, enemies HAVE to hit them first.\nUncut (Piercing) — cuts straight through Shield. No foreplay.\nRubber (Shield) — takes 50% less damage, the coward.\nPeep (Stealth) — untargetable for a turn (currently hiding in your hamper).\nWhiskey (Fury) — every hit they survive is +1 Attack, up to +3. After that they've peaked, like everyone else in here.\nWingman (Protect) — while they're upright, nothing else on their side can be touched. Getting them horizontal comes first.\nPile-on (Swarm) — costs 1 less once you've already got someone on the table, and its cost disc turns green to say so. Bad decisions are cheaper in groups.\nPatron (Royal) — struts around giving everyone ELSE +1 Attack. Never itself.\nQuickie (Rush) — they can go the moment they sit down, but only with the other bears. The face is a second round.\nHungover — one good swing, then they spend the next turn apologising to the floor.\nSmitten — hits harder once somebody else is on the table. They need an audience.\nBlackout — they pick the bear. You just send them.\nPour — while they are behind the bar, your heals come back 2 HP stronger. He tops you up.\nLast Orders — last call, and suddenly everybody at the bar is flexible. The night gets honest.\nCutoff — he takes the bottle, the stool, and whatever they were about to whisper in your ear.\nTab — she is writing it down. She licks the pencil first, every single time.\nEggnog — goes down warm. So does whoever drew Naughty.\nEncore (Strip) — it all comes off by the second number. The Shield goes first.\nRegift — gives as good as he got, and it was well used when he got it.\nMistletoe — one kiss, some tongue, and they both wake up on the wrong side of the bed.\nNaughty or Nice — both sides of this coin are a good night. One of them ends on somebody's face.\nThe Sack — Sleazy Santa reaches in without looking. He always comes out with a handful.",
    icon: ScrollText,
    sheets: true,
  },
  {
    title: "Signature Moves",
    content: "Every bear has one, Chuck's included. Three kinds.\n\nPassive — always on, or goes off by itself: each turn, each swing, each time it is hit.\nConditional — waits for its moment: sitting down, putting a bear down, or you running low on health.\nActivated — waits for you to press it, and costs energy.\n\nTo press one, pick up your bear, then press the button with the price on it {press}. It finds its own target, and never a bear in hiding. It takes the same energy your cards do. Once a turn each, before or after it swings (a few are once a fight, and say so). Not on the turn it sits down, and not while it is hungover or kissed.\n\nTo read one, hold the card or hover over it. The Collection has every one you can own. Chuck's regulars keep theirs quiet until they are on you.\n\nFind the button, press it once, then give it a minute. Half this bar is still waiting for somebody who can find the button.",
    icon: MOVE_ICONS.activated,
    moves: true,
  },
  {
    title: "Violence 101",
    content: "Swinging — pick your teddy, then a victim. Damage comes off the target's HP — they stay on the table until it hits 0, and any leftover damage tramples straight into their owner's face. Every teddy Chuck has standing is a bouncer, big or small (one hiding in Stealth doesn't count): clear them off the table before you can deck Chuck directly. Piercing does NOT walk you past a bouncer — it just carves through the Shielded ones.\nMomentum & Rally — playing cards and throwing hands builds Momentum. Fill the gauge to 10 with a teddy on the table and the Rally button turns up — cash it in and your whole squad gets +1 Attack and a full restuff. It's the comeback button, and Chuck thinks it should be illegal.",
    icon: Swords,
    list: true,
    icons: [Swords, Rocket],
  },
  {
    title: "Go Ruin Chuck's Day",
    content: "That's everything. Get out there, say something unforgivable, and remember the house rule: no biting. (Biting is fine.)",
    icon: Trophy,
  },
];

// "1. Draw — take a card…" → { number: '1', term: 'Draw', text: 'Take a card…' }
// The heading and its sentence are drawn apart, so the sentence gets a capital.
export const parseLine = (line) => {
  const m = line.match(/^(?:(\d+)\.\s*)?(.+?) — (.+)$/);
  return m ? { number: m[1], term: m[2], text: m[3].charAt(0).toUpperCase() + m[3].slice(1) } : { text: line };
};

// "Encore (Strip) — it all…" → { key: 'strip', name: 'Encore', engine: 'Strip', joke }
// Keyed by the label on the card, so a heading no card prints has no key and
// RapSheets.test.jsx fails on it.
const KEY_BY_LABEL = new Map(Object.entries(ABILITY_LABELS).map(([key, label]) => [label, key]));
export const sheetsFrom = (content) => content.split('\n').map((line) => {
  const { term, text } = parseLine(line);
  const [, name, engine] = term.match(/^(.+?)(?: \((.+)\))?$/);
  return { key: KEY_BY_LABEL.get(name), name, engine, joke: text };
});
export const ABILITY_SHEETS = sheetsFrom(TUTORIAL_STEPS.find((s) => s.sheets).content);

// One real bear for each kind of move, out of the deck everybody starts with
// where it has one. Its words are the ones the card itself carries.
const KIND_BY_LABEL = new Map(Object.entries(KIND_LABELS).map(([kind, label]) => [label, kind]));
const starters = FRESH_START.cardIds.map((id) => ALL_CARDS.find((c) => c.id === id)).filter(Boolean);
export const MOVE_EXAMPLES = Object.fromEntries(Object.keys(KIND_LABELS).map((kind) => (
  [kind, [...starters, ...ALL_CARDS].find((c) => moveKind(moveFor(c)) === kind)]
)));

// Real cards from the set, resolved by name so ids (and therefore shipped
// card art) stay canonical.
const exampleCards = ['Shit-Talk Sally', 'Honey Trap', 'Emergency Fluff Job']
  .map((name) => ALL_CARDS.find((c) => c.name === name))
  .filter(Boolean);
// The creature shown under The Regulars: the twins in the copy carry her numbers,
// so the words and the card below them agree.
const SAMPLE = exampleCards.find((c) => c.type === 'action');

// The stat badges' faces, as TeddyCard paints them (its ATTACK_TONE and
// HP_TONE; Tutorial.test.js fails if the two drift apart).
const ATTACK_DISC = 'linear-gradient(180deg, #dc2626, #7f1d1d)';
const HP_DISC = 'linear-gradient(180deg, #0369a1, #0c4a6e)';

// The same enamel pin as the card's StatBadge, at text size and in the line
// rather than pinned to a corner.
const StatDisc = ({ tone, value }) => (
  <span
    aria-hidden="true"
    data-twin=""
    className="mx-0.5 inline-grid h-[18px] min-w-[18px] place-items-center rounded-full px-[3px] align-[-4px] font-display text-[10px] font-extrabold leading-none tabular-nums text-white ring-[1.5px] ring-night-950 shadow-[0_1px_2px_rgba(0,0,0,0.6)]"
    style={{
      background: `radial-gradient(ellipse 70% 32% at 50% 0%, rgba(255,255,255,0.4), transparent 100%), ${tone}`,
      textShadow: '0 1px 1px rgba(0,0,0,0.6)',
    }}
  >
    {value}
  </span>
);

const TWINS = {
  attack: () => <StatDisc tone={ATTACK_DISC} value={SAMPLE?.attack} />,
  hp: () => <StatDisc tone={HP_DISC} value={SAMPLE?.defense} />,
  cost: () => (
    <span aria-hidden="true" data-twin="" className="mx-0.5 inline-block align-[-4px]">
      <BrassCoin size="card">{SAMPLE?.cost}</BrassCoin>
    </span>
  ),
  // The board's energy plaque: a bolt struck on brass.
  energy: () => (
    <span aria-hidden="true" data-twin="" className="mx-0.5 inline-block align-[-4px]">
      <BrassCoin size="card"><Zap className="h-[11px] w-[11px]" fill="currentColor" strokeWidth={2} /></BrassCoin>
    </span>
  ),
  // What a move's button carries beside its name, with the example's own price.
  press: () => (
    <span aria-hidden="true" data-twin="" className="mx-0.5 inline-flex items-center gap-0.5 align-[-4px]">
      <MoveIcon kind="activated" className="h-3.5 w-3.5 text-brass-300" />
      <BrassCoin size="card">{moveFor(MOVE_EXAMPLES.activated).cost}</BrassCoin>
    </span>
  ),
};

// Copy with its twins drawn in. Splitting on a capture group keeps the token
// names at the odd indices.
const Rich = ({ text }) => text.split(/\{(attack|hp|cost|energy|press)\}/).map((part, i) => {
  if (i % 2 === 0) return part;
  const Twin = TWINS[part];
  return <Twin key={i} />;
});

// Plain <button>s, not the shadcn Button: its bg-primary is a utility and
// would beat the component-layer btn-brass / btn-glass materials.
const NAV = `inline-flex h-11 items-center justify-center gap-1.5 rounded-xl font-display font-bold whitespace-nowrap ${FOCUS_OUTLINE}`;

const ListRow = ({ line, icon: Icon, children }) => {
  const { number, term, text } = parseLine(line);
  return (
    <li className="flex gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5 ring-1 ring-inset ring-white/[0.06]">
      {number ? (
        <span
          aria-hidden="true"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-gradient-to-b from-brass-200 to-brass-400 font-display text-sm font-extrabold text-night-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.6),0_4px_10px_-6px_rgba(217,119,6,0.9)]"
        >
          {number}
        </span>
      ) : Icon ? (
        <span
          aria-hidden="true"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-brass-400/10 ring-1 ring-inset ring-brass-300/30"
        >
          <Icon className="h-4 w-4 text-brass-300" strokeWidth={2.2} />
        </span>
      ) : null}
      <div className="min-w-0">
        {/* The number badge is drawn, so it is said here instead. */}
        {term && <div className="font-display font-bold leading-tight text-brass-200">{number && <span className="sr-only">{number}. </span>}{term}</div>}
        <p className="mt-0.5 text-sm leading-snug text-plush-200"><Rich text={text} /></p>
        {children}
      </div>
    </li>
  );
};

// Blocks of copy in a fixed order: the introduction, the kinds, the notes on
// pressing and reading one, and the House's aside, which carries no rule.
const MovesPage = ({ content }) => {
  const [intro, kinds, ...notes] = content.split('\n\n');
  const aside = notes.pop();
  return (
    <div className="mx-auto max-w-xl">
      <p className="mb-3 text-center text-sm leading-snug text-plush-200">{intro}</p>
      <ul className="grid gap-2 text-left">
        {kinds.split('\n').map((line) => {
          const kind = KIND_BY_LABEL.get(parseLine(line).term);
          const bear = MOVE_EXAMPLES[kind];
          const move = moveCaption(bear);
          return (
            <ListRow key={line} line={line} icon={MOVE_ICONS[kind]}>
              <p data-move-example={kind} className="mt-1 text-xs leading-snug text-plush-300">
                <span className="font-semibold text-brass-200">{move.name}</span> ({bear.name}). {move.text}
              </p>
            </ListRow>
          );
        })}
      </ul>
      {notes.map((note) => (
        <p key={note} className="mt-3 text-sm leading-snug text-plush-200"><Rich text={note} /></p>
      ))}
      <p className="mt-3 text-center text-xs italic leading-snug text-plush-300">{aside}</p>
    </div>
  );
};

const Tutorial = ({ onClose, onStartGame, onReplayLesson }) => {
  const [currentStep, setCurrentStep] = useState(0);
  const step = TUTORIAL_STEPS[currentStep];
  const dialogRef = useDialog(onClose);
  const bodyRef = useRef(null);
  // A new player's next fight comes with the coach (src/lib/coach.js), so the
  // way past these nine pages is the brass button and says who it takes them
  // to. Everybody else gets the plain seat, and the lesson only if they ask.
  // Asked once, as the dialog opens.
  const [coached] = useState(() => coachDue({ save: useGameStore.getState() }));
  const replay = () => {
    askForCoach();
    onReplayLesson();
  };
  const sit = () => {
    pulse('fight', useGameStore.getState().hapticsEnabled);
    onStartGame();
  };

  // Each step starts at its top: the body is a scroller, and without this a
  // long step read to the bottom left the next one opening half-way down. On
  // a short screen the scrim is what scrolls (see the panel), so it goes back
  // to the top too.
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    if (dialogRef.current) dialogRef.current.scrollTop = 0;
  }, [currentStep, dialogRef]);

  // Whether the step runs on below the frame. The densest steps (The Regulars,
  // the abilities) are taller than the frame on most screens, and the body
  // used to stop at its edge with nothing to say there was more: three of the
  // eight abilities sat below the fold on a phone. While there is more, the
  // body fades out along its foot (see the scroller), and the fade goes once
  // it is read to the end. Measured whenever the scroller or the step in it
  // changes size (a new step mounting, a rotation, a late font) and on every
  // scroll. Only words count: a step whose overflow is its own bottom
  // padding (the abilities at 768, by 2px) has nothing more to show.
  const [more, setMore] = useState(false);
  const resizeRef = useRef(null);
  const shownStepRef = useRef(null);
  const measure = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const step = shownStepRef.current;
    const pad = step ? parseFloat(getComputedStyle(step).paddingBottom) || 0 : 0;
    setMore(el.scrollHeight - el.clientHeight - el.scrollTop - pad > 1);
  }, []);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    resizeRef.current = ro;
    if (bodyRef.current) ro.observe(bodyRef.current);
    if (shownStepRef.current) ro.observe(shownStepRef.current);
    return () => { ro.disconnect(); resizeRef.current = null; };
  }, [measure]);
  // The step's own element, as AnimatePresence mounts each one.
  const stepRef = useCallback((node) => {
    if (shownStepRef.current) resizeRef.current?.unobserve(shownStepRef.current);
    shownStepRef.current = node;
    if (node) {
      resizeRef.current?.observe(node);
      measure();
    }
  }, [measure]);

  const nextStep = () => {
    if (currentStep < TUTORIAL_STEPS.length - 1) {
      setCurrentStep(currentStep + 1);
    }
  };

  // Previous stays enabled at the first step (aria-disabled, and this does
  // nothing there). Disabled, it dropped the focus to <body> the moment a
  // keyboard user stepped back onto step 1, and the next Tab restarted at
  // Close; DailyRewards holds its waiting button the same way.
  const prevStep = () => {
    if (currentStep > 0) {
      setCurrentStep(currentStep - 1);
    }
  };

  const isLastStep = currentStep === TUTORIAL_STEPS.length - 1;
  const StepIcon = step.icon;
  // The two pages with the most on them, which give up their trimmings first.
  const dense = step.sheets || step.moves;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="How to play"
      // The scrim scrolls and the panel centres with my-auto (not
      // items-center: a centred flex item taller than its box overflows at
      // both ends).
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        // A fixed frame: the header, the progress bar and the Previous/Next
        // row stay put and only the step itself scrolls, so the controls are
        // always in reach on a phone.
        //
        // Fixed in height too, not only capped. With max-h alone the panel
        // took each step's natural height and my-auto re-centred it, so Next
        // moved by up to 190px between steps on a phone and a player tapping
        // through landed on the scrim or the step instead. Now every step
        // gets the same frame, the body scroller takes up the difference,
        // and a short step is centred inside it (see the body). On a phone
        // the frame is the whole screen less the scrim's padding: a 44rem
        // cap there left the scrim empty above and below while the densest
        // steps ran 240-350px past the frame. From sm it is 48rem, or the
        // screen when that is smaller.
        //
        // Except on a short screen (500px or less: a landscape phone, a laptop
        // at 200% zoom). There that frame is 180px of a 340px panel, and the
        // medallion and title filled the rest, so every step opened showing
        // not one line of itself. Below 500px the panel takes its natural
        // height and the scrim scrolls the whole step; the header and the
        // progress bar scroll away with it, the Previous/Next row sticks to
        // the bottom of the screen (overflow-clip, not -hidden: a hidden
        // overflow is a scroll container, and the row would stick to the
        // panel instead), and the step's own header tightens.
        className="relative my-auto flex max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl dialog-panel sm:max-h-[calc(100dvh-3rem)] [@media(min-height:501px)]:h-[calc(100dvh-1.5rem)] sm:[@media(min-height:501px)]:h-[min(48rem,calc(100dvh-3rem))] [@media(max-height:500px)]:max-h-none [@media(max-height:500px)]:overflow-clip"
      >
        {/* The light the step's medallion sits in. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(ellipse_50%_70%_at_50%_15%,rgba(251,191,36,0.12),transparent_70%)]"
        />

        {/* Header. 16px under it, so the step bar starts below the deepest
            toast over a dialog (the longest achievement's, 86px down on a
            phone and 98px from sm): with the frame now reaching the top of
            a phone, and of a short desktop window, the bar sat 5px into it. */}
        <div className="relative flex items-center gap-3 px-4 pb-4 pt-4 sm:px-6 sm:pt-5 [@media(max-height:500px)]:pb-1 [@media(max-height:500px)]:pt-3">
          <h2 className="min-w-0 flex-1 font-display text-xl font-extrabold leading-tight text-white">How to Play</h2>
          <DialogClose label="Close tutorial" onClick={onClose} />
        </div>

        {/* Progress: one segment per step. Each is a button around a thin
            bar, so the target is bigger than it looks: 44px tall, the size
            every control is held to, with the bar along its top and the
            extra reaching down (a toast over the dialog ends above the bar,
            so the target may not grow upward), and no gaps between the nine,
            so the row is all target (the bars keep their 6px gaps as
            padding). Nine across a phone cannot each be 44px wide; at 390
            each is 37px. Plain elements, so their focus may be a ring: on
            the bar's own 24px band, not round the whole tall button.

            Each state has a shape as well as a colour, and every bar clears
            3:1 against the panel even under the lamp (#473640, the panel top
            with the light's full 0.12): a step still to come is an empty
            plush-400 capsule (3.6:1), a step done is filled brass-500 (3.5:1),
            and the current one is the brightest and stands taller than both.
            The future steps were white/15 (1.6:1), all but invisible, and the
            current one differed from those done by brightness alone. */}
        <div className="relative flex px-[13px] sm:px-[21px]">
          {TUTORIAL_STEPS.map((_, index) => (
            <button
              key={index}
              type="button"
              onClick={() => setCurrentStep(index)}
              // These dots render no text and had no label, so they were nine
              // anonymous buttons — "button, button, button" — with no way to
              // tell which step was current. axe reports an unnamed button, but
              // e2e/a11y.spec.js never opened the Tutorial, so it never saw
              // them; that gap is closed in the same change as this.
              aria-label={`Go to step ${index + 1} of ${TUTORIAL_STEPS.length}`}
              aria-current={index === currentStep ? 'step' : undefined}
              data-step-dot=""
              className="group flex h-11 min-w-0 flex-1 items-start px-[3px] focus-visible:outline-none"
            >
              <span
                aria-hidden="true"
                className="flex h-6 w-full items-center rounded-full group-focus-visible:ring-2 group-focus-visible:ring-brass-300"
              >
                <span
                  className={`w-full rounded-full transition-colors ${
                    index === currentStep
                      ? 'h-2.5 bg-gradient-to-r from-brass-200 to-brass-400 shadow-[0_0_10px_rgba(251,191,36,0.65)]'
                      : index < currentStep
                      ? 'h-1.5 bg-brass-500'
                      : 'h-1.5 ring-1 ring-inset ring-plush-400 group-hover:bg-plush-400/40'
                  }`}
                />
              </span>
            </button>
          ))}
        </div>

        {/* Content. Focusable, because most steps hold no control: without a
            tab stop a keyboard user could not scroll a long one. A plain
            element, so its focus may be an (inset) ring.

            A flex column whose step takes my-auto, so a short step sits in
            the middle of the fixed frame. Not justify-center: a centred item
            taller than its box overflows at both ends and its top could not
            be scrolled to, whereas auto margins collapse to 0 once the step
            overflows, and a long one scrolls from its top as before.

            While the step runs on below, its foot fades out (a mask on the
            scroller, so it stays put as the step scrolls under it): the
            Collection's filter row says "more this way" the same way.

            Its focus ring is drawn by the span after it, over it, not on
            it: a mask fades everything its element paints, and a ring on
            the scroller faded out along the foot with the words. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={bodyRef}
            role="region"
            aria-labelledby="tutorial-step-title"
            tabIndex={0}
            onScroll={measure}
            data-more={more ? '' : undefined}
            className={`peer relative flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden focus-visible:outline-none ${
              more ? '[mask-image:linear-gradient(to_bottom,#000_calc(100%-3rem),transparent)]' : ''}`}
          >
            <AnimatePresence mode="wait">
              <motion.div
                ref={stepRef}
                key={currentStep}
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                className="my-auto w-full px-4 pb-6 pt-3 sm:px-10 [@media(max-height:500px)]:pt-1"
              >
                {/* Decoration, so it is the first thing a short screen gives
                    up, and a dense page gives it up on any phone: on the
                    shortest it left half of one rap sheet in view. */}
                <div
                  aria-hidden="true"
                  className={`mx-auto mb-3 h-14 w-14 rounded-full p-[3px] shadow-[0_0_30px_rgba(251,191,36,0.28),0_12px_24px_-10px_rgba(0,0,0,0.85)] sm:h-16 sm:w-16 [@media(max-height:500px)]:hidden ${dense ? '[@media(max-height:900px)]:hidden' : ''}`}
                  style={{ background: RARITY_METAL.legendary }}
                >
                  <div className="grid h-full w-full place-items-center rounded-full bg-night-900">
                    {step.mascot
                      ? <span className="text-[28px] leading-none sm:text-[32px]">🧸</span>
                      : <StepIcon className="h-6 w-6 text-brass-300 sm:h-7 sm:w-7" strokeWidth={1.8} />}
                  </div>
                </div>

                {/* plush-200, not -300: it sits in the medallion's light. */}
                <div className="label-caps mb-1.5 text-center text-plush-200 [@media(max-height:500px)]:mb-1">
                  Step {currentStep + 1} of {TUTORIAL_STEPS.length}
                </div>
                {/* The gradient is on an inline span cloned per line box, so a
                    title that wraps on a phone gets the whole gradient on each
                    line instead of one gradient stretched over both — which
                    left the top line pale and the bottom one dark. */}
                <h3
                  id="tutorial-step-title"
                  className={`text-center font-display text-[22px] font-extrabold leading-tight min-[360px]:text-2xl sm:text-3xl [@media(max-height:500px)]:mb-3 [@media(max-height:500px)]:text-2xl ${dense ? 'mb-3' : 'mb-5'}`}
                >
                  <span className="text-brass-gradient [-webkit-box-decoration-break:clone] [box-decoration-break:clone]">{step.title}</span>
                </h3>

                {step.sheets ? <RapSheets sheets={ABILITY_SHEETS} /> : step.moves ? <MovesPage content={step.content} /> : step.list ? (
                  <ul className="grid gap-2 text-left">
                    {step.content.split('\n').map((line, i) => (
                      <ListRow key={line} line={line} icon={step.icons?.[i]} />
                    ))}
                  </ul>
                ) : (
                  <div className="mx-auto max-w-lg space-y-4 text-center">
                    {step.content.split('\n\n').map((para) => (
                      <p key={para} className="leading-relaxed text-plush-200"><Rich text={para} /></p>
                    ))}
                  </div>
                )}

                {/* Show example cards for card types step. Below 360px three
                    hand-size cards are wider than the row, so the card (not its
                    caption) is zoomed down — zoom rather than a transform, so it
                    takes the room it appears to. */}
                {step.showCards && (
                  <div className="mt-5 flex justify-center gap-2 min-[360px]:gap-3 sm:gap-5">
                    {exampleCards.map(card => (
                      <figure key={card.id} className="flex flex-col items-center">
                        <div className="drop-shadow-[0_12px_18px_rgba(0,0,0,0.6)] [zoom:0.8] min-[360px]:[zoom:1]">
                          <TeddyCard teddy={card} />
                        </div>
                        <figcaption className="label-caps mt-2 text-plush-300">
                          {card.type.charAt(0).toUpperCase() + card.type.slice(1)}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
          <span
            aria-hidden="true"
            data-region-ring=""
            className="pointer-events-none absolute inset-0 peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-brass-300/70"
          />
        </div>

        {/* Navigation. Glass both ways: the brass is the way to the table,
            above them. Below 360px Previous keeps its name for a screen reader
            but shows only its chevron, so its neighbour can take the row. On a
            short screen it sticks to the
            bottom of the screen over the scrolling step, on the panel's own
            bottom colour (night-900), so it is opaque there and seamless at
            the panel's foot. A sticky box keeps clear of its scroller's
            padding, so the offset is minus the scrim's (p-3 / sm:p-6): at 0
            the row stopped 12-24px short of the edge, with the step scrolling
            past beneath it. */}
        <div className="relative flex flex-col gap-2 border-t border-white/[0.06] px-4 py-4 sm:px-6 [@media(max-height:500px)]:sticky [@media(max-height:500px)]:-bottom-3 sm:[@media(max-height:500px)]:-bottom-6 [@media(max-height:500px)]:z-10 [@media(max-height:500px)]:bg-night-900 [@media(max-height:500px)]:py-2.5 [@media(max-height:500px)]:shadow-[0_-16px_24px_-16px_rgba(0,0,0,0.9)]">
          <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={prevStep}
            aria-disabled={currentStep === 0 || undefined}
            className={`${NAV} btn-glass w-11 shrink-0 px-0 min-[360px]:w-auto min-[360px]:px-4 aria-disabled:cursor-not-allowed aria-disabled:opacity-40`}
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4 min-[360px]:-ml-1" strokeWidth={2.6} />
            <span className="max-[359px]:sr-only">Previous</span>
          </button>

          {isLastStep ? (
            <button
              type="button"
              onClick={sit}
              className={`${NAV} btn-brass min-w-0 flex-1 px-5 min-[360px]:min-w-[8.5rem] min-[360px]:flex-none`}
            >
              Start Playing!
              <Swords aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
            </button>
          ) : (
            <button
              type="button"
              onClick={nextStep}
              className={`${NAV} btn-glass min-w-0 flex-1 px-5 min-[360px]:min-w-[8.5rem] min-[360px]:flex-none`}
            >
              Next
              <ChevronRight aria-hidden="true" className="-mr-1 h-4 w-4" strokeWidth={2.6} />
            </button>
          )}
          </div>
          {/* Painted above Previous, but after it in the tab order. Shift+Tab
              from Previous has to reach the step: the focus ring is measured
              there, and a stop between them stole it. order-first is visual
              only. It is the one brass button until the last step, whose own
              is the same door, so Next is glass. */}
          {!isLastStep && (coached ? (
            <button
              type="button"
              onClick={sit}
              aria-label="Skip the lecture. Sit on Chuck's lap. The coach comes too. Start the fight"
              className={`${NAV} btn-brass order-first w-full flex-col !gap-0 px-2 leading-none`}
            >
              <span className="text-[15px] leading-[1.125rem]">Skip the lecture</span>
              <span className="font-sans text-[11px] font-semibold leading-[0.875rem]">Sit on Chuck&apos;s lap. The coach comes too.</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={sit}
              aria-label="Start the fight. Sit on Chuck's lap"
              className={`${NAV} btn-brass order-first w-full px-3`}
            >
              Sit on Chuck&apos;s lap
            </button>
          ))}
          {/* After Previous in the tab order, so Shift+Tab from Previous still
              reaches the step. In the footer, not the header: a toast over a
              dialog owns the top-left corner, and this button sat in it. Not
              for a player whose next fight is coached anyway: it is the same
              fight as the button above. */}
          {onReplayLesson && !coached && (
            <button type="button" onClick={replay} className={`${NAV} btn-glass w-full px-3 text-xs sm:text-sm`}>
              Replay the lesson
            </button>
          )}
        </div>
      </motion.div>
    </div>
  );
};

export default Tutorial;
