import { motion } from 'framer-motion';
import { Check, Coins } from 'lucide-react';
import { useGameStore, ACHIEVEMENTS, ALL_CARDS } from '@/stores/gameStore';
import { achievementIcon } from '@/lib/achievementIcons';
import { wallOf } from '@/lib/achievementProgress';
import { titleForAchievement } from '@/lib/titles';
import { RARITY_METAL } from '@/lib/rarity';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { setHouseTitle } from '@/utils/supabaseClient';

const rise = (order) => ({
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  transition: { delay: Math.min(order, 6) * 0.04, duration: 0.25 },
});

const EMPTY_RING = 'rgba(255, 255, 255, 0.1)';
// The brass-300 token: the ring fills towards the full brass a finished one wears.
const FILLED_RING = '#fbbf24';

// The badge its unlock toast draws (achievementIcons). The ring round it is
// the progress: it fills clockwise, and turns to brass metal with a tick on it
// when the entry is done. Decoration, all of it: the count and the state are in
// words beside it.
const Medal = ({ achievement, done, ratio, small = false, className = '' }) => {
  const Icon = achievementIcon(achievement);
  const filled = `${Math.round(ratio * 100)}%`;
  return (
    <div
      aria-hidden="true"
      data-ring={done ? 'done' : filled}
      className={`relative shrink-0 rounded-full p-[3px] ${small ? 'h-10 w-10' : 'h-12 w-12'} ${className}`}
      style={{ background: done ? RARITY_METAL.legendary : `conic-gradient(${FILLED_RING} ${filled}, ${EMPTY_RING} ${filled})` }}
    >
      <div className="grid h-full w-full place-items-center rounded-full bg-night-900">
        {/* Only the badge dims on a locked row, never the row itself, which
            would take its words below AA with it. */}
        <Icon className={`${small ? 'h-5 w-5' : 'h-6 w-6'} ${done ? 'text-brass-300' : 'text-plush-300 opacity-70'}`} strokeWidth={2} />
      </div>
      {done && (
        <span className="absolute -bottom-0.5 -right-0.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-emerald-400 text-night-950 ring-2 ring-night-900">
          <Check className="h-3 w-3" strokeWidth={3.5} />
        </span>
      )}
    </div>
  );
};

const Reward = ({ coins, done = false, className = '' }) => (
  <div
    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-display text-sm font-extrabold tabular-nums ring-1 ring-inset ${
      done ? 'bg-brass-400/10 text-brass-300 ring-brass-300/30' : 'bg-white/[0.04] text-plush-200 ring-white/10'
    } ${className}`}
  >
    +{coins.toLocaleString()}
    <Coins aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2.4} />
    <span className="sr-only">coins</span>
  </div>
);

const WearTitle = ({ title }) => {
  const wearing = useGameStore((s) => s.equippedTitle) === title.id;
  const equipTitle = useGameStore((s) => s.equipTitle);
  return (
    <button
      type="button"
      aria-pressed={wearing}
      onClick={() => {
        const next = wearing ? null : title.id;
        equipTitle(next);
        // The account keeps the same title. Offline, or before the migration is
        // applied, the save stands.
        setHouseTitle(next);
      }}
      className={`col-span-2 col-start-2 h-11 justify-self-start rounded-lg max-[359px]:col-span-3 max-[359px]:col-start-1 max-[359px]:justify-self-stretch px-3 font-display text-sm font-bold ${FOCUS_OUTLINE} ${wearing ? 'btn-brass' : 'btn-glass'}`}
    >
      {wearing ? `Wearing ${title.name}` : `Wear ${title.name}`}
    </button>
  );
};

const Row = ({ row: { achievement, done, progress } }) => {
  const title = titleForAchievement(achievement.id);
  const counted = !done && progress.text;
  const wearable = done && title;
  return (
    <li
      data-achievement={achievement.id}
      // Two to a line from md, each as tall as its neighbour: a count sits at
      // the foot of its row, and a row without one is centred.
      className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-xl p-3 ring-1 ring-inset ${
        done ? 'bg-brass-400/[0.06] ring-brass-300/20' : 'bg-white/[0.03] ring-white/[0.06]'
      } ${counted ? 'grid-rows-[1fr_auto]' : 'content-center'}`}
    >
      <Medal achievement={achievement} done={done} ratio={progress.ratio} className={wearable ? 'row-span-2' : ''} />
      <div className={`min-w-0 ${counted ? 'col-span-2 self-start' : 'max-[359px]:col-span-2'}`}>
        <div className="font-display font-bold leading-tight text-plush-100">
          {achievement.name}
          <span className="sr-only">, {done ? 'unlocked' : 'locked'}</span>
        </div>
        <div className="mt-0.5 text-sm leading-snug text-plush-200">{achievement.description}</div>
        {/* The House's caption, only while the row is locked. */}
        {!done && achievement.locked && (
          <div data-locked-caption="" className="mt-0.5 text-sm italic leading-snug text-plush-300">{achievement.locked}</div>
        )}
        {title && !done && (
          <div className="mt-0.5 text-sm leading-snug text-brass-200">Title: “{title.name}”</div>
        )}
      </div>
      {counted && (
        // Under the badge as well on a narrow phone, where the text column
        // alone would break it over two lines beside the reward.
        <div data-progress="" className="col-span-2 text-[13px] font-bold tabular-nums text-plush-100 min-[360px]:text-sm min-[390px]:col-span-1 min-[390px]:col-start-2">{progress.text}</div>
      )}
      {/* Beside the words, except where a 320px phone would squeeze a caption
          to three lines: there it goes under them. */}
      <Reward
        coins={achievement.reward}
        done={done}
        className={`col-start-3 justify-self-end ${counted ? '' : 'max-[359px]:col-start-2 max-[359px]:justify-self-start'}`}
      />
      {/* On a line of its own: beside the reward the longer titles broke in two.
          At 320 they need the badge's column as well. */}
      {wearable && <WearTitle title={title} />}
    </li>
  );
};

// The few open ones nearest done, across the whole book. Each is a row further
// down as well, so these are not list items: the lists say how many there are.
const Closest = ({ rows }) => (
  <motion.div {...rise(0)} role="group" aria-labelledby="wall-closest" data-closest="" className="panel-glass rounded-xl p-3 sm:p-4">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <h4 id="wall-closest" className="font-display text-base font-extrabold leading-tight text-brass-200">Closest</h4>
      <p className="text-sm text-plush-300">Finish what you started. For once.</p>
    </div>
    {/* Three across from md. A third of the panel is too narrow for the reward
        beside the name, and so is a 320px phone: it goes under the count. */}
    <div className="mt-3 grid gap-3 md:grid-cols-3">
      {rows.map(({ achievement, progress }) => (
        <div
          key={achievement.id}
          data-close={achievement.id}
          className="grid grid-cols-[auto_minmax(0,1fr)] content-start items-center gap-x-3 gap-y-1.5 min-[360px]:max-md:grid-cols-[auto_minmax(0,1fr)_auto]"
        >
          <Medal small achievement={achievement} done={false} ratio={progress.ratio} />
          <div className="min-w-0">
            <div className="font-display text-sm font-bold leading-tight text-plush-100">{achievement.name}</div>
            <div className="mt-0.5 text-sm tabular-nums leading-snug text-plush-200">{progress.text}</div>
          </div>
          <Reward coins={achievement.reward} className="col-start-2 justify-self-start min-[360px]:max-md:col-start-3" />
        </div>
      ))}
    </div>
  </motion.div>
);

/**
 * The Little Black Book's pages: every achievement in its group, how far along
 * each one is, what it pays and the title it brings. In a group the open ones
 * come first, nearest done at the top, and the finished ones hang below them.
 */
const AchievementWall = () => {
  const state = useGameStore();
  const { done, total, closest, groups } = wallOf(ACHIEVEMENTS, state, ALL_CARDS);
  const paid = groups.flatMap((g) => g.rows).filter((row) => row.done).reduce((sum, row) => sum + row.achievement.reward, 0);
  const left = ACHIEVEMENTS.reduce((sum, a) => sum + a.reward, 0) - paid;
  return (
    <div className="space-y-6">
      {/* The House's line under the heading while the book is empty and once
          every page is used; in between, what it has paid and what is left. */}
      <div className="-mt-1">
        {done === 0 && <p data-book-line="" className="text-sm text-plush-300">Blank pages. Go make some mistakes.</p>}
        {done >= total && <p data-book-line="" className="text-sm text-plush-300">Every page used. We’re worried.</p>}
        {done > 0 && done < total && (
          <p data-book-sum="" className="text-sm tabular-nums text-plush-300">
            {paid.toLocaleString()} coins paid out. {left.toLocaleString()} still behind the bar.
          </p>
        )}
      </div>
      {closest.length > 0 && <Closest rows={closest} />}
      {groups.map((group, i) => (
        <motion.section key={group.id} {...rise(i + 1)} aria-labelledby={`wall-${group.id}`}>
          <div className="mb-2 flex items-end justify-between gap-3">
            <div className="min-w-0">
              <h4 id={`wall-${group.id}`} className="font-display text-base font-extrabold leading-tight text-plush-100">{group.name}</h4>
              <p className="text-sm leading-snug text-plush-300">{group.line}</p>
            </div>
            <p className="shrink-0 text-sm font-bold tabular-nums text-plush-200">{group.done} of {group.total}</p>
          </div>
          <ul className="grid gap-2 md:grid-cols-2">
            {group.rows.map((row) => <Row key={row.achievement.id} row={row} />)}
          </ul>
        </motion.section>
      ))}
    </div>
  );
};

export default AchievementWall;
