import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Swords, Gift, CircleHelp, Settings, Coins, Gem, Flame, ChevronRight } from 'lucide-react';
import BearMark from './ui/BearMark';
import { Progress } from "@/components/ui/progress";
import SeasonBanner from './SeasonBanner';
import { titleById } from '@/lib/titles';
import { useGameStore, ALL_CARDS } from '../stores/gameStore';
import { pressable } from '@/lib/a11y';
import { useVisibleSeasons } from '@/hooks/useSeasonSnapshot';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { MENU_PAD } from '@/lib/safeArea';
import { RARITY_ORDER } from '@/lib/rarity';
import { bestOwnedBorder } from '@/lib/cosmetics';
import { signFor, subtitleFor, partOfDay, CLOSED_NOTES } from '@/lib/barClock';
import { houseRank } from '@/lib/houseRank';
import { pickLine } from '@/lib/mgmtNotes';
import { chuckTip } from '@/lib/chuckTips';
import { pulse } from '@/lib/haptics';
import { streakLine, heroLineForVisit, footerLineForVisit, recordMenuVisit, SHIPPED_FOOTER } from '@/lib/menuLines';
import { firstNightSteps } from '@/lib/firstNight';
import { focusWhenReady } from '@/lib/screenFocus';
import { menuFacts, tileBadges, tonightList } from '@/lib/tonight';
import { evergreenCards } from '@/data/seasonsCatalog';
import { pictureIsOut } from '@/data/picturesOut';
import CardFan from './CardFan';
import NeonSign from './NeonSign';
import FirstNight from './FirstNight';
import HomeScreenOffer from './HomeScreenOffer';
import MenuBoard from './menu/MenuBoard';
import Tonight from './menu/Tonight';
import { useNightClock } from './menu/useNightClock';
import { TILL_BADGE } from '@/lib/tillWatch';

// What the album counts: a visiting party's cards have a page of their own.
const ALBUM_CARDS = evergreenCards(ALL_CARDS);

// Scatter/timing for the drifting background teddies. Hoisted to module scope
// and made deterministic: these were Math.random() calls inside the render
// body, so every re-render rebuilt all 12 animations with fresh values.
const DRIFTERS = Array.from({ length: 12 }, (_, i) => ({
  id: i,
  left: `${(i * 8.37 + (i % 5) * 2.6) % 96}%`,
  duration: `${15 + ((i * 7) % 10)}s`,
  delay: `${((i * 1.7) % 5).toFixed(2)}s`,
}));

// Small icon button for the header. lucide icons, not emoji: emoji render
// differently on every platform and read as stickers next to the card art.
//
// 44px at every size, the smallest comfortable touch target; below sm it was
// 40. Focus is the shared FOCUS_OUTLINE, not a ring: a Tailwind ring is a
// box-shadow, and it would replace the material's own (its rim light and
// depth). The press is the materials' own :active (index.css), not Framer
// Motion's whileTap, which this codebase does not use (see CLAUDE.md). One
// with something waiting wears the brass trim, as the tiles do: a brass fill
// is Battle's alone.
const HeaderButton = ({ icon: Icon, label, onClick, glow = false, children }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    className={`relative grid place-items-center w-11 h-11 rounded-xl btn-glass ${FOCUS_OUTLINE} ${glow ? 'trim-brass' : ''}`}
  >
    <Icon aria-hidden="true" className={`w-5 h-5 ${glow ? 'text-brass-300' : 'text-plush-200'}`} strokeWidth={2.2} />
    {children}
  </button>
);

// The icon carries the meaning visually; the sr-only noun carries it for a
// screen reader. (aria-label on a role-less div is prohibited in ARIA 1.2.)
// As tall as the header buttons beside it, so the row stays one line of chips.
const Currency = ({ icon: Icon, value, tone, noun }) => (
  <div className="panel-glass rounded-xl h-11 pl-2 pr-2.5 sm:pl-2.5 sm:pr-3.5 flex items-center gap-1.5 sm:gap-2">
    <Icon aria-hidden="true" className={`w-4 h-4 sm:w-[18px] sm:h-[18px] ${tone}`} strokeWidth={2.4} />
    <span className={`font-display font-extrabold text-[14px] sm:text-[15px] tabular-nums ${tone}`}>{value}</span>
    <span className="sr-only">{noun}</span>
  </div>
);

// The hover lift, as a variant the hovered wrapper hands down (see Battle).
const LIFT_2 = { lift: { y: -2 } };

// The time of day the bar's sign and the Battle button's line go by (see
// src/lib/barClock.js): the player's own clock, read when the menu opens and
// again each time the tab comes back into view, and never on a timer. A menu
// left open is a menu nobody is looking at, and a timer on it would be work
// for nothing; the one that matters is the player who left it open overnight,
// and they return through a visibility change. (What there is to do is another
// matter, and has a clock of its own: menu/useNightClock.js.) The clock is
// kept as the time it was read, and only replaced when that moves the bar into
// another part of the night, so a tab that comes back at the same hour
// re-renders nothing.
const useBarClock = () => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const reread = () => {
      if (document.visibilityState === 'hidden') return;
      const next = new Date();
      setNow((prev) => (partOfDay(prev) === partOfDay(next) ? prev : next));
    };
    document.addEventListener('visibilitychange', reread);
    return () => document.removeEventListener('visibilitychange', reread);
  }, []);
  return now;
};

const MainMenu = ({
  onStartGame,
  onDeckBuilder,
  onCollection,
  onAlbum = onCollection,
  onTutorial,
  onCardPacks,
  onPlayerStats,
  onSettings,
  onDailyRewards,
  onShop,
  shopNews = false,
  onBattlePass,
  onLeaderboard,
  onChallenges,
  onNightly,
  onWardrobe,
  onSeason,
  onPub,
  onBackRoom,
}) => {
  const save = useGameStore();
  const {
    playerName, level, xp, getXPForNextLevel,
    coins, gems, gemDebt, unlockedCosmetics,
    totalWins, currentWinStreak, animationsEnabled,
    equippedTitle, syncPeriods, ownedCards, syncSeason,
    equippedAvatar, hapticsEnabled,
  } = save;
  const [aside] = useState(() => chuckTip(useGameStore.getState()));
  const startFight = () => {
    pulse('fight', hapticsEnabled);
    onStartGame();
  };

  const clock = useBarClock();
  const sign = signFor(clock);
  const closed = sign.state === 'closed';

  // What the menu says around the button (src/lib/menuLines.js): each picked
  // once per visit, in an initializer, never per render. The closed sign's
  // note is a pick of its own; while that note is up the footer is the shipped
  // one, so there is only one note from management in view.
  const [heroLine] = useState(() => heroLineForVisit());
  const [footerPick] = useState(() => footerLineForVisit({ closed }));
  const [closedNote] = useState(() => pickLine(CLOSED_NOTES));
  const footerLine = closed ? SHIPPED_FOOTER : footerPick;
  // Recorded once the menu is up (not while choosing: see menuLines.js).
  useEffect(() => { recordMenuVisit(heroLine, footerPick); }, [heroLine, footerPick]);

  // What day it is, which night is on and which season the pass is in: the menu
  // is drawn again when one changes, however long it has been left open.
  const night = useNightClock();

  // Roll the day and the week over BEFORE counting. The boards are dealt by
  // the date, so at midnight they are a fresh set, but the counters they are
  // scored against (todayWins, todayDamageDealt, …) are only zeroed by
  // syncPeriods. Yesterday's five wins therefore scored today's brand-new
  // challenges, and the tile badged "4 ready"; tapping it ran Challenges' own
  // syncPeriods on mount, which zeroed the counters, and the panel showed
  // 0/target with no Claim buttons anywhere.
  //
  // The season is rolled first, as the pass does on open, or a save from an
  // ended season badges tiers the pass would deliver and wipe the moment it
  // opened. (This is usually where a returning player's rollover happens, and
  // App announces what it delivered.) The cloud save's rollForward runs the
  // two in this order as well.
  //
  // A layout effect, so neither stale count is ever painted.
  useLayoutEffect(() => {
    syncSeason();
    syncPeriods();
  }, [syncSeason, syncPeriods, night]);

  // Everything waiting for this player, worked out once (src/lib/tonight.js)
  // from the helpers the screens themselves use. The tiles badge from it and
  // the strip under Battle picks its three from it, so none of them can say
  // what another denies, or what the screen would then refuse.
  const seasons = useVisibleSeasons();
  const facts = menuFacts(save, { now: new Date(), seasons, cards: ALBUM_CARDS });
  const badges = tileBadges(facts);
  // "Now open" from the gem shop's opening night until the Shop is opened (tillWatch, via App).
  if (shopNews) badges.shop = { badge: TILL_BADGE, accent: true };
  // Both of what Daily Rewards pays: the gift, and a round the morning after.
  const dailyAvailable = facts.gift || facts.nightstand;
  // On the first night the crib sheet stands where the strip does: one thing
  // at a time telling a new player where to go.
  const steps = firstNightSteps(save);
  const firstNight = steps !== null;
  // A step done in a dialog is a tick by the time the dialog closes, so there is
  // no button to hand the focus back to. It goes to the next step, or to the
  // strip that takes the sheet's place. Asked here, not in FirstNight, which is
  // gone with its last step.
  const stepsLeft = steps?.filter((step) => !step.done).length ?? 0;
  const stepsDrawn = useRef(stepsLeft);
  useEffect(() => {
    const fewer = stepsLeft < stepsDrawn.current;
    stepsDrawn.current = stepsLeft;
    if (!fewer || !document.documentElement.hasAttribute('data-dialog')) return undefined;
    return focusWhenReady(stepsLeft ? '[data-first-night] button' : '[data-tonight-slot="0"], [data-tonight-quiet]');
  }, [stepsLeft]);

  const wornTitle = titleById(equippedTitle);

  const xpForNext = getXPForNextLevel();
  const xpProgress = (xp / xpForNext) * 100;

  // Rarest three the player owns; rank is RARITY_ORDER's index, so legendary
  // sorts first. Stable on equal rarity, by catalogue order. A card whose
  // picture is away (picturesOut.js) stands behind any that has one: the fan
  // is the first thing a player sees, and it should not be a bare card back.
  const heroCards = useMemo(() => {
    const owned = new Set(ownedCards ?? []);
    return ALL_CARDS
      .filter((c) => owned.has(c.id))
      .map((c, i) => ({ c, i }))
      .sort((a, b) => (pictureIsOut(a.c.id) - pictureIsOut(b.c.id))
        || (RARITY_ORDER.indexOf(b.c.rarity) - RARITY_ORDER.indexOf(a.c.rarity)) || a.i - b.i)
      .slice(0, 3)
      .map(({ c }) => c);
  }, [ownedCards]);
  // Centre slot gets the rarest card.
  const fanned = heroCards.length === 3 ? [heroCards[1], heroCards[0], heroCards[2]] : heroCards;
  // The player's Battle Pass frame, as on their cards everywhere else.
  const cosmeticBorder = bestOwnedBorder(unlockedCosmetics);

  const go = {
    daily: onDailyRewards,
    nightly: onNightly,
    pub: onPub,
    backroom: onBackRoom,
    challenges: onChallenges,
    packs: onCardPacks,
    collection: onCollection,
    // The same screen, open at the book the sets are claimed from.
    album: onAlbum,
    deck: onDeckBuilder,
    shop: onShop,
    battlepass: onBattlePass,
    leaderboard: onLeaderboard,
    wardrobe: onWardrobe,
  };

  return (
    <div className={`game-surface relative min-h-screen bar-backdrop flex flex-col ${MENU_PAD} overflow-x-hidden overflow-y-auto`}>
      {/* Animated background — CSS-driven, and skipped entirely when the
          player has turned Animations off. See the .teddy-drift note in
          index.css for why this is not Framer Motion. */}
      {animationsEnabled && (
        <div className="fixed inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
          {DRIFTERS.map((d) => (
            <div
              key={d.id}
              className="teddy-drift absolute text-brass-200 opacity-[0.07]"
              style={{ left: d.left, animationDuration: d.duration, animationDelay: d.delay }}
            >
              <BearMark className="h-10 w-10" />
            </div>
          ))}
        </div>
      )}
      <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />

      {/* Top bar */}
      <header className="relative z-10 flex flex-wrap justify-between items-center gap-2 sm:gap-3">
        <motion.div
          initial={{ x: -24, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          {...pressable(onPlayerStats, 'View player stats')}
          // The name above is the control's; this reads out what it shows.
          aria-describedby="menu-player-summary"
          // It asks for the basis when the row is laid out, so a long name does
          // not push the controls onto a line of their own, and then grows into
          // whatever the row has left, up to its own content.
          className={`panel-glass sheen relative flex min-w-0 max-w-max grow basis-[14.25rem] items-center gap-3 rounded-2xl pl-2 pr-4 py-2 cursor-pointer ${FOCUS_OUTLINE}`}
        >
          <div className="avatar-ring relative w-12 h-12 shrink-0 rounded-full p-[2px]" data-avatar={equippedAvatar}>
            <div className="w-full h-full rounded-full bg-night-800 grid place-items-center text-brass-200">
              <BearMark className="h-7 w-7" />
            </div>
          </div>
          <div className="min-w-0" id="menu-player-summary">
            <div className="text-white font-display font-extrabold leading-tight truncate" title={playerName}>{playerName}</div>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="rounded-md bg-brass-400 px-1.5 py-[1px] text-[11px] font-extrabold leading-none text-night-950">Lv {level}</span>
              <div className="w-20">
                <Progress
                  value={xpProgress}
                  className="h-1.5 bg-night-950/70 [&>div]:bg-gradient-to-r [&>div]:from-brass-300 [&>div]:to-brass-500"
                  aria-label={`Level ${level} XP progress: ${xp} of ${xpForNext}`}
                />
              </div>
            </div>
            <div className="text-plush-300 text-[11px] mt-1">
              {houseRank(level).name} · {totalWins.toLocaleString()} {totalWins === 1 ? 'win' : 'wins'}
            </div>
            {wornTitle && (
              <div className="mt-0.5 truncate text-[11px] font-semibold text-brass-200">
                {wornTitle.name}
              </div>
            )}
          </div>
        </motion.div>

        <motion.div
          initial={{ x: 24, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          // Tighter below sm, so the row of 44px controls fits one line from
          // 360px with a five-digit balance (and at 320 with a starting one);
          // and it wraps below that rather than running off the edge, as it
          // did — taking Settings with it, hidden, not scrollable, behind the
          // root's overflow-x-hidden.
          className="flex flex-wrap items-center justify-end gap-1 sm:gap-2"
        >
          <HeaderButton
            icon={Gift}
            onClick={onDailyRewards}
            glow={dailyAvailable}
            // Its only content is an icon, so it needs a label — unlike before,
            // when the accessible name was the gift emoji character itself.
            label={dailyAvailable ? 'Daily rewards — a reward is ready to claim' : 'Daily rewards'}
          >
            {dailyAvailable && (
              <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-red-500 ring-2 ring-night-900" aria-hidden="true" />
            )}
          </HeaderButton>
          <Currency icon={Coins} value={coins.toLocaleString()} tone="text-brass-300" noun="coins" />
          {/* Gems owed after a reversed payment read as what they are, as in
              the stores' WalletChips: "0" said a purchase's gems had gone
              missing, when they had paid what was owed. */}
          {gemDebt > 0
            ? <Currency icon={Gem} value={`−${gemDebt.toLocaleString()}`} tone="text-rose-300" noun="gems owed after a reversed payment" />
            : <Currency icon={Gem} value={gems.toLocaleString()} tone="text-fuchsia-300" noun="gems" />}
          <HeaderButton icon={CircleHelp} onClick={onTutorial} label="How to play" />
          <HeaderButton icon={Settings} onClick={onSettings} label="Settings" />
        </motion.div>
      </header>

      {/* The page's main landmark: the hero and the destinations. The header
          above is the banner; without a main, the h1 and the Battle button
          sat outside every landmark a screen reader can jump to. */}
      <main className="relative z-10 flex-1 flex flex-col">
      {/* Hero: title, the player's own cards, and the one big button. */}
      <section className="relative flex-1 flex flex-col items-center justify-center py-6 md:py-8 [@media(max-height:700px)]:py-3">
        {/* The bar's sign, hung in the hero's top-right corner: decoration,
            absolutely placed, so it takes no layout and Battle's place above
            the fold on a phone cannot move (responsive.spec.js). From lg only:
            below it the 72px title spans nearly the whole width and leaves the
            corner nothing but a strip that made the sign read as a label on
            the settings gear, so a phone or a tablet in portrait has the clock
            as the Battle button's line instead. Keyed by the part of the
            night, so a sign that changes while the menu is open switches on
            afresh. */}
        <NeonSign
          key={sign.state}
          text={sign.text}
          tone={sign.tone}
          lit={sign.lit}
          flicker={sign.flicker}
          note={closed ? closedNote : sign.note}
          className="hidden lg:block absolute right-[3%] top-3 -rotate-3 text-xl xl:right-[5%] xl:text-2xl"
        />
        <motion.div
          initial={{ y: -16, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
          className="text-center"
        >
          {/* text-5xl wraps below 375px, and a gradient clipped to text then
              stretches over both lines: one word pale, the other dark. */}
          {/* Sized by the screen on a phone. A rem size wraps once the type
              is set larger, and a gradient clipped to two lines paints one
              word pale and the other dark. The wrap also pushed Battle
              below the fold at 320 and 375. */}
          <h1 className="whitespace-nowrap font-display font-extrabold text-[min(2.5rem,11.4vw)] min-[375px]:text-[min(3rem,12.4vw)] md:text-7xl leading-none tracking-tight text-brass-gradient">
            Terrible Teddies
          </h1>
          <p className="label-caps text-plush-300 mt-3">{heroLine}</p>
        </motion.div>

        {/* On short screens (a phone with its browser toolbars, a landscape
            phone) the fan shrinks, so the Battle button stays above the fold. */}
        <div className="mt-6 md:mt-8 flex flex-col md:flex-row items-center gap-8 md:gap-14 [@media(max-height:700px)]:mt-2 [@media(max-height:700px)]:gap-3">
          {/* The fan: the player's own three rarest cards, so the hero shows
              what they actually have and improves as their collection does. */}
          <CardFan
            cards={fanned}
            cosmeticBorder={cosmeticBorder}
            className="w-[230px] h-[200px] md:w-[270px] md:h-[236px] [@media(max-height:700px)]:!h-[148px]"
            cardClassName="scale-[1.3] md:scale-[1.5] [@media(max-height:700px)]:!scale-100"
            artLoading="eager"
          />

          {/* Battle: the primary action, and the only brass button on screen. */}
          <motion.div
            initial={{ y: 16, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.3, duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            // Above the fan: the cards' drop shadow fell across the top of the
            // button on phones.
            className="relative z-10 flex flex-col items-center md:items-start gap-3"
          >
            {/* Hovered on a wrapper that holds still, lifted inside it: when the
                lift moved the hover target itself, a pointer resting on its
                bottom edge fell off it, it dropped back under the pointer, and
                the button shook. The lift is a plain wrapper of its own, and
                the brass inside it is never animated, because the press is
                the brass's own :active translate and Framer's inline
                transform on the same element replaced it: the button did
                not move when pressed. */}
            <motion.div whileHover="lift">
              <motion.div variants={LIFT_2} className="rounded-2xl">
                <div
                  {...pressable(startFight, 'Battle')}
                  // The name stays "Battle"; the clock's line under it is its
                  // description, so a screen reader hears it too.
                  aria-describedby="menu-battle-line"
                  data-dest="game"
                  className="btn-brass sheen relative cursor-pointer rounded-2xl pl-6 pr-5 py-4 flex items-center gap-4 min-w-[260px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brass-200"
                >
                  <Swords aria-hidden="true" className="w-9 h-9 shrink-0" strokeWidth={2.2} />
                  <div className="flex-1 text-left">
                    <div className="font-display font-extrabold text-3xl leading-none">Battle</div>
                    {/* The bar's clock again (src/lib/barClock.js): 20
                        characters at most, one line. Below 360px, where the
                        button can grow no wider than the screen (a 152px
                        column at 320), a step smaller, so the longest lines
                        still fit it in the widest font a device falls back
                        to (e2e/responsive.spec.js measures every row of the clock table). */}
                    <div id="menu-battle-line" className="text-[13px] min-[360px]:text-sm font-semibold mt-1 text-night-950/75">{subtitleFor(clock)}</div>
                  </div>
                  <ChevronRight aria-hidden="true" className="w-6 h-6 shrink-0" strokeWidth={2.6} />
                </div>
              </motion.div>
            </motion.div>
            {currentWinStreak > 0 && (
              <div className="flex items-center gap-1.5 text-orange-300 text-sm font-semibold">
                <Flame aria-hidden="true" className="w-4 h-4" /> {streakLine(currentWinStreak)}
              </div>
            )}
          </motion.div>
        </div>
      </section>

      {/* What to do about it: under Battle, over everything else. */}
      {firstNight
        ? <FirstNight onFight={startFight} onStool={onDailyRewards} onPacks={onCardPacks} />
        : <Tonight items={tonightList(facts)} go={go} />}

      <SeasonBanner onOpen={onSeason} />

      <MenuBoard actions={go} badges={badges} />

      <HomeScreenOffer />
      </main>

      <motion.p
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.9 }}
        className="relative z-10 text-center text-plush-400 text-[11px] mt-5"
      >
        {footerLine}
      </motion.p>
      <p className="relative z-10 mx-auto mt-1 max-w-sm px-4 text-center text-[11px] leading-snug text-plush-400">{aside}</p>
    </div>
  );
};

export default MainMenu;
