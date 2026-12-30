import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { ABILITY_ICONS } from './TeddyCard';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';
import { abilityRules } from '@/lib/abilities';
import { FOCUS_OUTLINE } from '@/lib/focus';

// How to play's ability page. It was one list of twenty-two lines, most of
// them about cards a new player will not see for weeks, and the two that are
// in their own hand tonight were somewhere in it. So it opens on those two (or
// however many the deck carries), and the rest are sorted by what they do to a
// fight, a handful to a drawer.
//
// The jokes are the tutorial's own copy, passed in (`sheets`). The plain rule
// above each is abilities.js's, the one the board and the card preview print,
// so the page and the table cannot teach two different rules.

// Which drawer each ability is in. RapSheets.test.jsx fails if one the catalog
// carries is in none, or in two.
export const DRAWERS = [
  { id: 'guards', label: 'Guards', line: 'They decide who gets touched.', keys: ['taunt', 'protect', 'shield', 'stealth'] },
  {
    id: 'hitters',
    label: 'Hitters',
    line: 'How hard, how soon, and who with.',
    keys: ['piercing', 'fury', 'rush', 'smitten', 'orders', 'blackout', 'strip', 'hungover'],
  },
  { id: 'helpers', label: 'Helpers', line: 'Better in company. Most of us are.', keys: ['royal', 'swarm', 'pour', 'tab', 'cutoff'] },
  { id: 'tricks', label: 'Tricks', line: 'They make an entrance. Then a mess.', keys: ['eggnog', 'regift', 'mistletoe', 'naughty', 'sack'] },
];

const MINE = {
  label: 'Yours',
  line: 'What your own deck is wanted for tonight.',
  empty: 'Nothing on file. A clean deck, which nobody here will believe.',
};

// A move is one bear's alone, so there is no filing them here by the drawer.
export const ALSO = 'Every bear has a move of its own as well. The next page explains them, and the Collection has every one you can own.';

const cardById = new Map(ALL_CARDS.map((card) => [String(card.id), card]));

/** The abilities in this deck, in deck order, each with the bears that have it. */
export const sheetsInDeck = (deck) => {
  const held = new Map();
  for (const id of deck || []) {
    const card = cardById.get(String(id));
    if (!card?.ability || card.ability === 'none') continue;
    const names = held.get(card.ability) || [];
    if (!names.includes(card.name)) names.push(card.name);
    held.set(card.ability, names);
  }
  return held;
};

const Sheet = ({ sheet, bears }) => {
  const Icon = ABILITY_ICONS[sheet.key] || Sparkles;
  return (
    <li data-ability={sheet.key} className="flex gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5 ring-1 ring-inset ring-white/[0.06]">
      <span
        aria-hidden="true"
        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brass-400/10 ring-1 ring-inset ring-brass-300/30"
      >
        <Icon className="h-[18px] w-[18px] text-brass-300" strokeWidth={2.2} />
      </span>
      <div className="min-w-0">
        <h4 className="font-display font-bold leading-tight text-brass-200">
          {sheet.name}
          {sheet.engine && <span className="ml-1.5 font-sans text-xs font-medium text-plush-300">{sheet.engine}</span>}
        </h4>
        <p className="mt-0.5 text-sm font-medium leading-snug text-plush-100">{abilityRules(sheet.key)}.</p>
        <p className="mt-1 text-xs leading-snug text-plush-300">{sheet.joke}</p>
        {bears && <p className="mt-1 text-xs font-semibold leading-snug text-brass-200">On {bears.join(', ')}</p>}
      </div>
    </li>
  );
};

/** `sheets`: `[{ key, name, engine, joke }]`, one for every ability there is. */
const RapSheets = ({ sheets }) => {
  const deck = useGameStore((s) => s.currentDeck);
  const mine = sheetsInDeck(deck);
  const [drawer, setDrawer] = useState(mine.size > 0 ? 'mine' : 'guards');
  const open = DRAWERS.find((d) => d.id === drawer);
  const byKey = new Map(sheets.map((sheet) => [sheet.key, sheet]));
  const keys = (open ? open.keys : [...mine.keys()]).filter((key) => byKey.has(key));

  return (
    <div className="text-left">
      <div role="group" aria-label="Whose rap sheet" className="seg-well grid grid-cols-5 gap-0.5 min-[360px]:gap-1">
        {[{ id: 'mine', label: MINE.label }, ...DRAWERS].map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={drawer === id}
            onClick={() => setDrawer(id)}
            className={`h-11 min-w-0 rounded-lg px-0.5 text-[11px] font-bold min-[360px]:text-xs sm:text-sm ${FOCUS_OUTLINE} ${drawer === id ? 'seg-on' : 'seg-off'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="mb-3 mt-2.5 text-center text-xs italic text-plush-300">
        {open ? open.line : (keys.length > 0 ? MINE.line : MINE.empty)}
      </p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {keys.map((key) => <Sheet key={key} sheet={byKey.get(key)} bears={open ? null : mine.get(key)} />)}
      </ul>
      <p className="mt-3 text-center text-xs leading-snug text-plush-200">{ALSO}</p>
    </div>
  );
};

export default RapSheets;
