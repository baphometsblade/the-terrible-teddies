import { HOUSE_RANKS } from '@/lib/houseRank';

// How far up the wall a rank's mark is, from 0 at the floor. The chart's marks
// share its height equally, and the avatar is stood on this one.
export const rungHeight = (rank) => HOUSE_RANKS.indexOf(rank) / HOUSE_RANKS.length;

// The wall a player is photographed against, on a desktop's Player Stats: the
// house ranks as the marks of a height chart, with the player's own lit. The
// rungs above it show the level they start at and not their names, which are
// the promotion's to tell. A picture of what the rank line under the name
// already says in words, so it is hidden from a screen reader.
//
// The padding is half of where the avatar stands (PlayerStats: 1rem up, and its
// share of the rest). The bare wall at the top is the bear's own height, so that
// the top rung holds one too: with less, it was drawn a rung short of its rank.
const HeightChart = ({ rank }) => {
  const mine = HOUSE_RANKS.indexOf(rank);
  return (
    <div data-height-chart="" aria-hidden="true" className="absolute inset-0 hidden flex-col-reverse px-3 pb-4 pt-[4.75rem] text-right text-[11px] leading-none lg:flex">
      {HOUSE_RANKS.map((row, i) => (
        <div
          key={row.min}
          data-mark={i === mine ? 'mine' : i < mine ? 'passed' : 'ahead'}
          className={`flex min-h-0 flex-1 items-end justify-end border-b pb-1 ${i === mine
            ? 'border-brass-300 font-bold text-brass-200' : i < mine ? 'border-white/15 text-plush-200' : 'border-dashed border-white/15 text-plush-300'}`}
        >
          {i <= mine ? row.name : `Level ${row.min}`}
        </div>
      ))}
    </div>
  );
};

export default HeightChart;
