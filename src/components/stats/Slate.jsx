import { useMemo, useState } from 'react';
import TeddyCard, { CardBack } from '@/components/TeddyCard';
import { SectionHeading } from '@/components/ui/game-chrome';
import { ALL_CARDS, useGameStore } from '@/stores/gameStore';
import {
  busiestNight, currentRun, deckKey, deckRecord, FIGHT_DIFFICULTIES, FIGHT_MODES, normalizeFightLog, splitBy, tally, winningBear,
} from '@/lib/fightLog';
import {
  bearLine, DIFFICULTY_LABELS, EMPTY_SLATE, formLine, MODE_LABELS, nightWords, NO_BEAR_LINE, runWords, SLATE_HEADINGS, SPLIT_CAPTIONS,
} from '@/lib/slateLines';
import { FOCUS_OUTLINE } from '@/lib/focus';
import FightList from './FightList';
import SplitPanel from './SplitPanel';

// The Slate: how the player has been doing, read off the fight log
// (src/lib/fightLog.js). Lifetime totals are the Rap Sheet's; everything here
// is about the last thirty fights at most, and says so.

const PIPS = 10;

// The board behind the bar: dark slate in a wooden frame, with a little chalk
// dust left on it. Flat paint, no pseudo-element and nothing that moves.
const BOARD = {
  backgroundColor: '#1b2321',
  backgroundImage: [
    'radial-gradient(ellipse 60% 70% at 18% 12%, rgba(255,255,255,0.055), transparent 70%)',
    'radial-gradient(ellipse 50% 60% at 88% 92%, rgba(255,255,255,0.04), transparent 70%)',
  ].join(', '),
  boxShadow: 'inset 0 2px 10px rgba(0,0,0,0.55), 0 0 0 1px #1a100a, 0 0 0 5px #5a3b24, 0 0 0 6px #2a1a10, 0 16px 30px -14px rgba(0,0,0,0.8)',
};

// Chalked by hand: no two marks quite straight.
const TILT = [-3, 2, -1, 3, -2, 1, -3, 2, -1, 2];

const Pips = ({ rows }) => {
  const blank = PIPS - rows.length;
  return (
    <div>
      <ol aria-label="Your last ten fights, oldest first" data-pips="" className="grid grid-cols-10 gap-1 sm:gap-1.5">
        {rows.map((row, i) => (
          <li
            key={`${row.t}-${i}`}
            data-pip={row.w ? 'won' : 'lost'}
            style={{ rotate: `${TILT[i]}deg` }}
            className={`grid aspect-square place-items-center rounded-md font-display text-xs font-extrabold leading-none sm:text-base ${row.w
              ? 'bg-emerald-300 text-night-950'
              : 'border-2 border-red-300/80 text-red-200'}`}
          >
            <span aria-hidden="true">{row.w ? 'W' : 'L'}</span>
            <span className="sr-only">{row.w ? 'Won' : 'Lost'}</span>
          </li>
        ))}
        {Array.from({ length: blank }, (_, i) => (
          <li key={`blank-${i}`} aria-hidden="true" className="aspect-square rounded-md border-2 border-dashed border-white/20" />
        ))}
      </ol>
      {rows.length > 1 && (
        <div aria-hidden="true" className="mt-1.5 flex justify-between text-[11px] text-plush-300">
          <span>Oldest</span>
          <span>{blank > 0 ? '' : 'Latest'}</span>
        </div>
      )}
    </div>
  );
};

// A figure chalked up with what it counts over it and what is behind it under.
// Below 360px two of these abreast broke every label in half, so each is a row
// there: the label on the left, the figure and its count on the right.
const Chalked = ({ label, value, note, big = false }) => (
  <div data-figure={label} className="min-w-0 max-[359px]:grid max-[359px]:grid-cols-[auto_minmax(0,1fr)] max-[359px]:items-baseline max-[359px]:gap-x-3">
    <dt className="label-caps text-plush-300">{label}</dt>
    <dd className={`font-display font-extrabold leading-tight text-white max-[359px]:text-right min-[360px]:mt-1 ${big ? 'text-2xl tabular-nums' : 'text-lg'}`}>{value}</dd>
    <dd className="text-xs text-plush-200 max-[359px]:col-span-2 max-[359px]:text-right">{note}</dd>
  </div>
);

// "64%", with "14 won of 22" under it. Too few fights for a rate shows the
// count in its place.
const rated = (t) => (t.rate === null
  ? { value: `${t.won} of ${t.fights}`, note: 'won, too few for a rate' }
  : { value: `${t.rate}%`, note: `${t.won} won of ${t.fights}` });

const Bear = ({ rows, seed }) => {
  const best = winningBear(rows);
  const card = best && ALL_CARDS.find((c) => String(c.id) === String(best.id));
  return (
    <div data-slate-bear="" className="mt-4 flex items-center gap-4 border-t border-white/10 pt-4 md:mt-0 md:w-44 md:flex-col md:justify-center md:gap-2.5 md:border-l md:border-t-0 md:pl-5 md:pt-0 md:text-center">
      {/* The card is drawn, not read: the words beside it say which it is. */}
      <div aria-hidden="true" className="shrink-0 lg:[zoom:1.1]">
        {card ? <TeddyCard teddy={card} lift={false} artVariant="responsive" /> : <CardBack />}
      </div>
      <div className="min-w-0">
        <h4 className="label-caps text-plush-300">Your closer</h4>
        {card ? (
          <>
            <p className="mt-1 break-words font-display text-lg font-extrabold leading-tight text-white">{card.name}</p>
            <p className="mt-0.5 text-xs text-plush-200">{best.wins === 1 ? 'Best bear in 1 win' : `Best bear in ${best.wins} wins`}</p>
            <p data-bear-line="" className="mt-1.5 text-xs italic text-plush-300">{bearLine(seed)}</p>
          </>
        ) : (
          <p className="mt-1.5 text-sm text-plush-200">{NO_BEAR_LINE}</p>
        )}
      </div>
    </div>
  );
};

const Slate = ({ onFight = null }) => {
  const stored = useGameStore((s) => s.fightLog);
  const currentDeck = useGameStore((s) => s.currentDeck);
  const savedDecks = useGameStore((s) => s.savedDecks);
  const totalBattles = useGameStore((s) => s.totalBattles);
  const log = useMemo(() => normalizeFightLog(stored), [stored]);
  // One "now" for the whole visit, so "Today" cannot turn over between rows.
  const [now] = useState(() => new Date());

  if (!log.length) {
    return (
      <section>
        <SectionHeading>{SLATE_HEADINGS.slate}</SectionHeading>
        <div data-slate="empty" className="mx-1.5 rounded-lg p-4 sm:p-5" style={BOARD}>
          <Pips rows={[]} />
          <p className="mt-4 font-display text-xl font-extrabold leading-tight text-white">{EMPTY_SLATE.title}</p>
          <p className="mt-0.5 text-sm italic text-plush-300">{EMPTY_SLATE.joke}</p>
          <p className="mt-2 text-sm text-plush-100">{EMPTY_SLATE.plain}</p>
          {totalBattles > 0 && <p data-slate-older="" className="mt-1 text-sm text-plush-100">{EMPTY_SLATE.older}</p>}
          {onFight && (
            <button type="button" onClick={onFight} className={`btn-brass mt-4 h-12 w-full rounded-xl px-6 font-display text-base font-extrabold sm:w-auto ${FOCUS_OUTLINE}`}>
              {EMPTY_SLATE.go}
            </button>
          )}
        </div>
      </section>
    );
  }

  const seed = log[log.length - 1].t;
  const ten = log.slice(-PIPS);
  const run = currentRun(log);
  const all = tally(log);
  const played = deckRecord(log, currentDeck);
  const deck = played ? rated(played) : { value: 'Untried', note: 'not in these fights' };
  const deckName = savedDecks.find((d) => deckKey(d.cards) === deckKey(currentDeck))?.name;
  const night = busiestNight(log);

  return (
    <div className="space-y-5">
      <section>
        <SectionHeading action={<span className="text-xs text-plush-300">{log.length === 1 ? 'Your last fight' : `Your last ${log.length} fights`}</span>}>
          {SLATE_HEADINGS.slate}
        </SectionHeading>
        <div data-slate="" className="mx-1.5 rounded-lg p-4 sm:p-5 md:flex md:gap-5" style={BOARD}>
          <div className="min-w-0 md:flex-1">
            <Pips rows={ten} />
            <p data-form-line="" className="mt-3 text-sm italic text-plush-200">
              {formLine({ fights: log.length, run, tenWon: tally(ten).won, ten: ten.length }, seed)}
            </p>
            <dl className="mt-4 grid gap-x-4 gap-y-2.5 min-[360px]:grid-cols-2 min-[360px]:gap-y-4">
              <Chalked label="Win rate" big {...rated(all)} />
              <Chalked label="Your deck now" big value={deck.value} note={deckName ? `${deck.note}. ${deckName}` : deck.note} />
              <Chalked label="Form" value={runWords(run)} note={`${tally(ten).won} of the last ${ten.length} won`} />
              <Chalked
                label="Busiest night"
                value={night ? nightWords(night.night, now) : 'None yet'}
                note={night ? `${night.fights} fights, ${night.won} won` : 'no night with two fights'}
              />
            </dl>
          </div>
          <Bear rows={log} seed={seed} />
        </div>
      </section>

      <div className="space-y-5 xl:grid xl:grid-cols-[minmax(0,16.5rem)_minmax(0,1fr)] xl:gap-6 xl:space-y-0">
        <div className="grid content-start gap-5 md:grid-cols-2 xl:grid-cols-1">
          <SplitPanel
            title={SLATE_HEADINGS.difficulty}
            caption={SPLIT_CAPTIONS.difficulty}
            labels={DIFFICULTY_LABELS}
            parts={splitBy(log, 'd', FIGHT_DIFFICULTIES)}
          />
          <SplitPanel
            title={SLATE_HEADINGS.mode}
            caption={SPLIT_CAPTIONS.mode}
            labels={MODE_LABELS}
            parts={splitBy(log, 'm', FIGHT_MODES)}
          />
        </div>
        <FightList rows={log} now={now} />
      </div>
    </div>
  );
};

export default Slate;
