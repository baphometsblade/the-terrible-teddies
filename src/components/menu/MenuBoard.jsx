import { motion } from 'framer-motion';
import {
  Beer, DoorOpen, Layers, LibraryBig, Medal, Moon, Package, Palette, Store, Target, Trophy,
} from 'lucide-react';
import { pressable } from '@/lib/a11y';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { menuRows, neighborInRows } from '@/lib/menuKeys';
import { MENU_GROUPS, TILE_LINES } from '@/lib/menuLines';
import { useMediaQuery } from '@/hooks/useMediaQuery';

const TILES = {
  nightly: { title: 'Nightly', icon: Moon },
  pub: { title: 'Pub Brawl', icon: Beer },
  backroom: { title: 'Back Room', icon: DoorOpen },
  challenges: { title: 'Challenges', icon: Target },
  packs: { title: 'Card Packs', icon: Package },
  collection: { title: 'Collection', icon: LibraryBig },
  deck: { title: 'Deck Builder', icon: Layers },
  shop: { title: 'Shop', icon: Store },
  battlepass: { title: 'Battle Pass', icon: Trophy },
  leaderboard: { title: 'Rankings', icon: Medal },
  wardrobe: { title: 'Wardrobe', icon: Palette },
};

const DRAWN = MENU_GROUPS.map((group) => ({ count: group.tiles.length, columns: group.columns, half: !group.quiet }));

// The hover lift, handed down by the cell that is hovered (see below).
const LIFT = { lift: { y: -3 } };

const Tile = ({ id, order, quiet, badge, accent = false, action }) => {
  const { title, icon: Icon } = TILES[id];
  return (
    <motion.div
      initial={{ y: 14, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ delay: 0.35 + order * 0.04, duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
      // The cell is what is hovered, and the tile inside it is what lifts.
      // Lifting the hovered element itself made a pointer on its bottom 3px
      // fall off it, so it dropped back under the pointer and was hovered
      // again, every frame: the tile shook.
      whileHover="lift"
      className="min-w-0"
    >
      <motion.div
        {...pressable(action, title)}
        // App hands the focus back here on the way back from the screen this
        // tile opened.
        data-dest={id}
        variants={LIFT}
        // The name stays the bare title (the e2e suite and players' muscle
        // memory use it); the badge is read as its description.
        aria-describedby={badge ? `menu-badge-${id}` : undefined}
        className={`panel-glass sheen relative flex h-full cursor-pointer items-center transition-[filter] hover:brightness-110 ${FOCUS_OUTLINE} ${accent ? 'trim-brass' : ''} ${quiet
          ? 'min-h-[4.25rem] flex-col justify-center gap-1 rounded-xl px-1 py-2 text-center md:min-h-[3.25rem] md:flex-row md:justify-start md:gap-3 md:px-4 md:text-left lg:min-h-[3.75rem]'
          : 'min-h-[4.25rem] gap-1.5 rounded-2xl p-2 text-left min-[360px]:gap-3 min-[360px]:p-3 md:max-lg:gap-2.5 lg:min-h-[5.5rem] lg:gap-4 lg:px-4'}`}
      >
        {quiet ? (
          <Icon aria-hidden="true" className={`h-5 w-5 shrink-0 ${accent ? 'text-brass-300' : 'text-plush-300'}`} strokeWidth={2} />
        ) : (
          <span
            aria-hidden="true"
            className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ring-1 min-[360px]:h-10 min-[360px]:w-10 md:max-lg:h-9 md:max-lg:w-9 lg:h-12 lg:w-12 ${accent ? 'bg-brass-400/15 ring-brass-300/40' : 'bg-white/5 ring-white/10'}`}
          >
            <Icon className={`h-5 w-5 lg:h-6 lg:w-6 ${accent ? 'text-brass-300' : 'text-plush-200'}`} strokeWidth={2} />
          </span>
        )}
        <span className={quiet ? 'min-w-0 md:flex-1' : 'min-w-0 flex-1'}>
          <span className={`flex items-center gap-x-2 gap-y-1 ${quiet ? 'flex-col md:flex-row' : 'flex-wrap'}`}>
            <span className={`font-display font-extrabold leading-tight text-white ${quiet ? 'text-[13px] md:text-[15px]' : 'text-[13px] min-[360px]:text-[15px] lg:text-base'}`}>{title}</span>
            {/* In the flow beside the title, or under it where the tile is too
                narrow: pinned to the corner it sat on the icon, and the tile
                clips anything hung over its edge (the sheen needs overflow
                hidden). Tighter below 375px, where the longest one, a
                Nightly streak's, has 80-odd pixels, and 70 at 360 with the
                text set larger (nightly.spec.js). */}
            {badge && (
              <span id={`menu-badge-${id}`} className="whitespace-nowrap rounded-full bg-brass-400 px-1.5 py-[1px] text-[10px] font-extrabold leading-tight text-night-950 min-[375px]:px-2">
                {badge}
              </span>
            )}
          </span>
          <span className="mt-0.5 hidden text-[11px] leading-snug text-plush-300 lg:block">{TILE_LINES[id]}</span>
        </span>
      </motion.div>
    </motion.div>
  );
};

/**
 * Everywhere but Battle, in three groups (MENU_GROUPS): what there is to play,
 * the cards, and, quieter, what is only for show. Each group fills its own
 * grid at every width (four tiles two to a row, three to a row of three), so
 * no row ends in a hole; from md the first two stand side by side, their rows
 * the same height (auto-rows-fr in a stretched cell) whatever a tile holds.
 *
 * One material and one accent: a tile that is asking for attention gets the
 * brass trim and a badge saying why, instead of a colour each. An older
 * eight-colour rainbow gave Rankings the same weight as the thing you came
 * to do.
 *
 * `actions` and `badges` are keyed by the tile's id (badges: tonight.js).
 */
const MenuBoard = ({ actions, badges }) => {
  // Arrow keys follow what is drawn; Tab still visits every tile.
  const wide = useMediaQuery('(min-width: 768px)');
  const onKeyDown = (event) => {
    const tiles = [...event.currentTarget.querySelectorAll('[data-dest]')];
    const index = tiles.indexOf(event.target.closest?.('[data-dest]'));
    const next = neighborInRows(menuRows(DRAWN, wide), index, event.key);
    if (next == null) return;
    event.preventDefault();
    tiles[next].focus();
  };

  let order = 0;
  return (
    <nav className="relative z-10 mx-auto mt-5 grid w-full max-w-6xl gap-x-6 gap-y-5 md:grid-cols-2" aria-label="Main menu" onKeyDown={onKeyDown}>
      {MENU_GROUPS.map((group) => (
        <div key={group.id} role="group" aria-labelledby={`menu-group-${group.id}`} data-menu-group={group.id} className={`flex flex-col ${group.quiet ? 'md:col-span-2' : ''}`}>
          <h2 id={`menu-group-${group.id}`} className="label-caps mb-2 px-1 text-plush-300">{group.heading}</h2>
          <div className={`grid flex-1 auto-rows-fr gap-2.5 md:gap-3 ${group.columns === 3 ? 'grid-cols-3' : 'grid-cols-2'}`} data-menu-grid="">
            {group.tiles.map((id) => {
              order += 1;
              return <Tile key={id} id={id} order={order} quiet={group.quiet} action={actions[id]} {...(badges[id] ?? {})} />;
            })}
          </div>
        </div>
      ))}
    </nav>
  );
};

export default MenuBoard;
