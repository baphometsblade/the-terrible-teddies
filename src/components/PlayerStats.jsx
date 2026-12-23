import { useState, useEffect, useRef } from 'react';
import BackRoom from './BackRoom';
import { motion } from 'framer-motion';
import {
  Pencil, Coins, Gem, BarChart3, Trophy, Gamepad2, HeartCrack, TrendingUp, Flame, Star,
  CalendarDays, LibraryBig, Bomb, HeartPulse, Sparkles, Check, Lock,
} from 'lucide-react';
import { Progress } from "@/components/ui/progress";
import { useGameStore, ACHIEVEMENTS, ALL_CARDS } from '../stores/gameStore';
import { wardrobeItem } from '@/lib/wardrobe';
import { useDialog } from '@/hooks/useDialog';
import { setPlayerUsername, setHouseTitle } from '../utils/supabaseClient';
import { rehydrateSave } from '@/lib/saveBinding';
import { titleForAchievement } from '@/lib/titles';
import { RARITY_METAL } from '@/lib/rarity';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';
import { BalanceChip, DialogClose } from '@/components/ui/game-chrome';
import { achievementIcon } from '@/lib/achievementIcons';
import { houseRank, rankLevels } from '@/lib/houseRank';
import { openReplay } from '@/lib/replay/client';
import { useReplayNights } from '@/lib/replay/mine';
import { nightTitle } from '@/lib/replay/nightTitle';
import HeightChart, { rungHeight } from './stats/HeightChart';
import Slate from './stats/Slate';

// What a rename says when the server gave no ruling (offline, or an answer that
// was not about the name). The name stays on this device, so the line says that
// and that it has not arrived. It says nothing about what other players see:
// Pub Brawl and the replays print this device's name, the leaderboard prints
// the server's.
const NAME_NOT_SENT = 'Name saved on this device. It has not reached the leaderboard yet. Save it again in a moment to try once more.';

// An achievement's badge: brass once unlocked, a dimmed outline before.
const AchievementBadge = ({ achievement, unlocked }) => {
  const Icon = achievementIcon(achievement);
  return (
    <Icon
      className={`h-6 w-6 ${unlocked ? 'text-brass-300' : 'text-plush-300 opacity-60'}`}
      strokeWidth={2}
    />
  );
};

// Module scope (not inside PlayerStats), so a re-render updates the tiles in
// place instead of remounting them. The icon carries the colour; the number
// stays white so the grid reads as one set.
const StatTile = ({ icon: Icon, label, value, tone = 'text-plush-200', bar, className = '' }) => (
  // From sm the four-across tiles share one row, and a taller panel centres
  // its pencil under the corner toast. The sm sizes keep that row short.
  <div className={`panel-glass rounded-xl p-3.5 sm:p-3 ${className}`}>
    <span
      aria-hidden="true"
      className={`grid h-8 w-8 place-items-center rounded-lg bg-white/5 ring-1 ring-inset ring-white/10 sm:h-7 sm:w-7 ${tone}`}
    >
      <Icon className="h-4 w-4 sm:h-3.5 sm:w-3.5" strokeWidth={2.2} />
    </span>
    <div className="mt-3 font-display text-2xl font-extrabold leading-none tabular-nums text-white sm:mt-2 sm:text-2xl">{value}</div>
    <div className="label-caps mt-1.5 text-plush-300 sm:mt-1">{label}</div>
    {/* The meter repeats the number above it, so it is hidden from a screen
        reader rather than announced a second time. */}
    {bar != null && (
      <div aria-hidden="true" className="mt-3 h-1.5 overflow-hidden rounded-full bg-night-950/70">
        <div
          className="h-full rounded-full bg-gradient-to-r from-brass-300 to-brass-500"
          style={{ width: `${Math.min(100, Math.max(0, bar))}%` }}
        />
      </div>
    )}
  </div>
);

const Section = ({ title, note = null, children }) => (
  <section>
    <div className="mb-3 flex items-center gap-3">
      <h3 className="label-caps shrink-0 text-plush-300">{title}</h3>
      <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-white/10 to-transparent" />
      {note && <span className="shrink-0 text-xs text-plush-300">{note}</span>}
    </div>
    {children}
  </section>
);

// `onFight` (from App) closes the file and sits the player down against Chuck:
// the clean slate's one button. Without it the button is not drawn.
const PlayerStats = ({ onClose, onFight = null, session = null }) => {
  const {
    playerName, setPlayerName, level, xp, getXPForNextLevel, equippedLine,
    coins, gems, totalWins, totalLosses, currentWinStreak, bestWinStreak,
    totalDamageDealt, totalHealingDone, totalBattles, ownedCards,
    completedAchievements, consecutiveLogins, equippedTitle, equipTitle, equippedAvatar,
  } = useGameStore();
  // No session: the list stays empty and replay_mine is not called. Sign-in
  // refetches; sign-out clears. App passes the session it already holds.
  const nights = useReplayNights(session);

  const [editingName, setEditingName] = useState(false);
  const [newName, setNewName] = useState(playerName);
  const [activeTab, setActiveTab] = useState('stats');
  const dialogRef = useDialog(onClose);
  const bodyRef = useRef(null);
  const editButtonRef = useRef(null);
  const refocusEdit = useRef(false);

  // Saving swaps the rename field back for the name and its pencil, so the
  // control that had focus is gone and focus fell to <body>; the next Tab
  // then restarted at the top of the dialog. Hand it to the pencil instead,
  // the control that opened the field.
  useEffect(() => {
    if (!editingName && refocusEdit.current) {
      refocusEdit.current = false;
      editButtonRef.current?.focus();
    }
  }, [editingName]);

  // Each tab opens at its top: both share one scroller, so without this the
  // achievements list opened wherever the statistics had been scrolled to.
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [activeTab]);

  const xpForNext = getXPForNextLevel();
  const xpProgress = (xp / xpForNext) * 100;
  const rank = houseRank(level);
  const levels = rankLevels(level);
  const winRate = totalBattles > 0 ? ((totalWins / totalBattles) * 100).toFixed(1) : 0;
  const completion = (ownedCards.length / ALL_CARDS.length) * 100;

  const [nameError, setNameError] = useState(null);
  const [backRoom, setBackRoom] = useState(false);
  // One rename out at a time. Saving closes the field at once, so the pencil
  // can open it again while the request is still out (supabase-js sets no
  // fetch timeout, so a stalled network keeps one out a long while). A second
  // save then took the first's unsettled name for "the name before", and an
  // older answer landed on a newer save: a refusal could leave the store
  // holding a name the server had refused, or a stale line under an accepted
  // one. Waiting keeps `previous` a settled name and every answer for the
  // save it belongs to; the Save key shows it is waiting. The ref is the
  // guard (it is true at once, where state is not until the next render) and
  // the state is only what the key draws.
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const handleSaveName = async () => {
    if (savingRef.current) return;
    const trimmed = newName.trim();
    refocusEdit.current = true;
    if (!trimmed) { setEditingName(false); return; }

    // Apply locally first so the rename still feels instant.
    const previous = playerName;
    setPlayerName(trimmed);
    setEditingName(false);
    setNameError(null);
    savingRef.current = true;
    setSaving(true);

    try {
      // ...but settle it by what the server says. Only the write made here is
      // undone or rewritten: a name that has moved on since (another save, an
      // account's save taken by the cloud sync) is left alone, and the edit
      // field is only brought into step while it still holds what was applied,
      // so it never shows a name the store no longer holds. (The field is
      // seeded from the store whenever the pencil opens it, which is why what
      // it holds then is the trimmed name, never the raw text typed.)
      const mine = () => useGameStore.getState().playerName === trimmed;
      const result = await setPlayerUsername(trimmed);
      // Every write below is a write after an await, and persist serialises this
      // tab's whole save on each one: a reply that lands in a tab that was in
      // the background while the request was out would put its older save over
      // what the tab in front has earned since (see Two tabs in CLAUDE.md). So
      // the save is re-read first, and `mine()` then asks about the name as the
      // other tabs left it.
      rehydrateSave();
      if (result.ok) {
        // The server trims and may return a normalised form; adopt it so local
        // and public names cannot drift apart.
        if (result.name !== trimmed && mine()) {
          setPlayerName(result.name);
          setNewName((typed) => (typed === trimmed ? result.name : typed));
        }
        return;
      }
      if (result.refused) {
        // A rule said no ("That name is spoken for", "Username must be 2 to 20
        // characters"). It is not a name the game keeps anywhere, so the old
        // one comes back, in the field too, and the server's own line says why.
        if (mine()) {
          setPlayerName(previous);
          setNewName((typed) => (typed === trimmed ? previous : typed));
        }
        setNameError(result.message);
        return;
      }
      // No ruling, offline or otherwise: the name stays on this device, and the
      // line says that and no more.
      setNameError(NAME_NOT_SENT);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const TABS = [
    { id: 'stats', icon: BarChart3, label: 'Statistics' },
    { id: 'achievements', icon: Trophy, label: 'Achievements', done: completedAchievements.length, total: ACHIEVEMENTS.length },
  ];

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Player stats"
      // The scrim scrolls and the panel centres with my-auto (not
      // items-center: a centred flex item taller than its box overflows at
      // both ends).
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      {/* Capped to the viewport, with the profile and the tabs pinned and only
          the tab content scrolling, only where the screen is tall enough to
          spare that. The pinned chrome is about 300px when the profile
          stacks, so on a short screen — a landscape phone, or a laptop at
          200% zoom (about 640x400) — a capped panel left the stats a window of
          0-60px, and the rest could not be scrolled into view at all. Below
          600px the panel takes its natural height instead and the scrim
          scrolls the whole of it.

          From lg the panel is two columns: the player down the left, like the
          photograph on the front of a file, and the tabs with their content
          beside it, which is where a desktop's width goes. Below lg the same
          pieces stack in the same order. */}
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        className="relative my-auto flex w-full max-w-3xl flex-col overflow-hidden rounded-2xl dialog-panel lg:grid lg:max-w-6xl lg:grid-cols-[19.5rem_minmax(0,1fr)] xl:grid-cols-[17rem_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)] [@media(min-height:600px)]:max-h-[calc(100dvh-1.5rem)] sm:[@media(min-height:600px)]:max-h-[calc(100dvh-3rem)]"
      >
        {/* Lamplight over the profile. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-[radial-gradient(ellipse_60%_90%_at_50%_0%,rgba(251,191,36,0.12),transparent_70%)] lg:right-auto lg:h-72 lg:w-[19.5rem] xl:w-[17rem] lg:bg-[radial-gradient(ellipse_80%_80%_at_50%_0%,rgba(251,191,36,0.16),transparent_70%)]"
        />

        {/* Profile. It stacks and centres, so the name — and the rename field,
            which needs room for twenty characters and a Save button — gets the
            full width rather than what is left beside the avatar and the
            balances. It was one row from md, but the panel fills a tablet's
            height now, and that put the pencil under a toast, which over a
            dialog takes the top left corner (index.css). From lg it is the
            left-hand column, and wider below xl for the same reason: the first
            tab starts clear of where a toast ends. The close control comes
            after it in the markup and sits in the panel's corner, so the
            dialog's first focus still lands on the name's edit button, as it
            did. */}
        <div className="relative px-4 pb-4 pt-5 sm:px-6 lg:row-span-2 lg:flex lg:flex-col lg:overflow-y-auto lg:border-r lg:border-white/[0.06] lg:bg-night-950/25 lg:px-5 lg:pb-6">
          <div className="flex flex-col items-center gap-3 text-center lg:flex-1">
            {/* From lg the avatar stands on its rung of the height chart,
                which takes what height the column has to spare. The top rung
                has no room over it, so there the bear is held inside. On a
                short screen the panel is as tall as its figures, and a chart
                that grew with it put the name's pencil, which has the first
                focus, a screen down: it opened scrolled past its own Close. */}
            <div className="shrink-0 lg:relative lg:min-h-[15rem] lg:max-h-[15rem] lg:[@media(min-height:600px)]:max-h-[47rem] lg:w-full lg:flex-1 lg:rounded-xl lg:bg-gradient-to-b lg:from-night-700 lg:to-night-900 lg:ring-1 lg:ring-inset lg:ring-white/10">
              <HeightChart rank={rank} />
              <div
                aria-hidden="true"
                style={{ '--rung': rungHeight(rank) }}
                className="avatar-ring relative h-16 w-16 shrink-0 rounded-full p-[3px] shadow-[0_8px_20px_-8px_rgba(0,0,0,0.8)] md:h-[72px] md:w-[72px] lg:absolute lg:bottom-[min(calc(1rem+(100%-1.5rem)*var(--rung)),calc(100%-6rem))] lg:left-3 lg:h-[88px] lg:w-[88px]"
                data-avatar={equippedAvatar}
              >
                <div className="grid h-full w-full place-items-center rounded-full bg-night-800 text-3xl md:text-4xl lg:text-5xl">🧸</div>
              </div>
            </div>

            <div className="w-full min-w-0">
              {editingName ? (
                <div className="mx-auto flex w-full max-w-xs items-center gap-2">
                  {/* A plain input, so its focus may be a ring. */}
                  <input
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    aria-label="Player name"
                    className="h-11 min-w-0 flex-1 rounded-xl bg-night-950/70 px-3 font-display text-lg font-bold text-white ring-1 ring-inset ring-white/15 shadow-[inset_0_2px_4px_rgba(0,0,0,0.4)] focus:outline-none focus:ring-2 focus:ring-brass-300"
                    maxLength={20}
                    autoFocus
                    // preventDefault, because saving hands focus to the pencil
                    // before this key's keypress is dispatched — and a keypress
                    // Enter on a button clicks it, reopening the field.
                    //
                    // Escape cancels the edit, not the dialog: the old name
                    // comes back and the pencil gets the focus, as after a
                    // save. It used to reach useDialog's document listener and
                    // close Player Stats, typed name and all. React listens at
                    // its root, below the document, and its stopPropagation
                    // stops the native event too, so the dialog never hears it.
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        refocusEdit.current = true;
                        setNewName(playerName);
                        setEditingName(false);
                        return;
                      }
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      handleSaveName();
                    }}
                  />
                  <button
                    type="button"
                    onClick={handleSaveName}
                    disabled={saving}
                    className={`btn-brass inline-flex h-11 shrink-0 items-center rounded-xl px-4 font-display font-bold disabled:cursor-wait disabled:opacity-60 ${FOCUS_OUTLINE}`}
                  >
                    Save
                  </button>
                </div>
              ) : (
                <div className="flex min-w-0 items-center justify-center gap-2">
                  {/* text-xl on the narrowest phones, where it keeps a
                      twenty-character name on one line beside its pencil. */}
                  <h2 className="min-w-0 break-words font-display text-xl font-extrabold leading-tight text-white min-[360px]:text-2xl">{playerName}</h2>
                  <button
                    ref={editButtonRef}
                    type="button"
                    // The field opens on the name the store holds now: the one
                    // it was last closed on can be stale (the account's save
                    // taken by the cloud sync, a refused name put back, a
                    // normalised one adopted), and a raw typed text with a
                    // space after it is not what the store holds either.
                    onClick={() => { setNewName(playerName); setEditingName(true); }}
                    aria-label="Edit player name"
                    className={`btn-glass grid h-11 w-11 shrink-0 place-items-center rounded-xl text-plush-200 hover:text-white ${FOCUS_OUTLINE}`}
                  >
                    <Pencil aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
                  </button>
                </div>
              )}
              {/* role=alert so the failure is announced, not merely drawn —
                  a rename that silently did not reach the leaderboard is
                  precisely the thing a player cannot otherwise discover. */}
              {nameError && (
                <p role="alert" className="mx-auto mt-1.5 max-w-xs text-xs text-amber-300">{nameError}</p>
              )}
              {/* The house rank for the level, under the name: the rank in
                  brass, then the levels it covers. Worked out from the level
                  (lib/houseRank), so it follows a level-up with nothing to
                  save. A line of small print, never a control. The levels
                  are drawn with the en dash and read out in words. */}
              <p data-house-rank="" className="label-caps mt-1 flex flex-wrap items-baseline justify-center gap-x-2">
                <span className="text-brass-200">{rank.name}</span>
                <span aria-hidden="true" className="text-plush-300">{levels.label}</span>
                <span className="sr-only">, {levels.spoken}</span>
              </p>
              {/* The rank's roomy line (promotedLong): the House's remark on
                  where the player now stands. Plain small print. */}
              <p data-house-rank-line="" className="mx-auto mt-0.5 max-w-xs text-xs text-plush-300">{rank.promotedLong}</p>
              <p data-profile-line="" className="sr-only">{wardrobeItem(equippedLine)?.blurb}</p>
              <div className="mx-auto mt-2 w-full max-w-[16rem]">
                <div className="flex items-center justify-center gap-2 text-xs text-plush-200">
                  <span className="btn-brass whitespace-nowrap rounded-md px-1.5 py-[3px] text-[11px] font-extrabold leading-none">Lv. {level}</span>
                  <span className="whitespace-nowrap tabular-nums">{xp.toLocaleString()} / {xpForNext.toLocaleString()} XP</span>
                </div>
                <Progress
                  value={xpProgress}
                  className="mt-1.5 h-1.5 bg-night-950/70 [&>div]:bg-gradient-to-r [&>div]:from-brass-300 [&>div]:to-brass-500"
                  aria-label={`Level ${level} XP progress: ${xp.toLocaleString()} of ${xpForNext.toLocaleString()}`}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <BalanceChip icon={Coins} value={coins.toLocaleString()} tone="text-brass-300" noun="coins" />
              <BalanceChip icon={Gem} value={gems.toLocaleString()} tone="text-fuchsia-300" noun="gems" />
            </div>
          </div>

        </div>
        <DialogClose label="Close stats" onClick={onClose} className="absolute right-4 top-4 z-10 sm:right-6" />

        {/* Tabs: the segmented control's recessed well, the selected tab
            raised out of it as a glass key with a lit brass lip. */}
        <div className="relative px-4 pb-4 sm:px-6 lg:pr-20 lg:pt-4">
          {/* Equal halves where they fit, and never narrower than the tab's
              one line (flex-1 with min-w-fit): at 320 "Achievements" and its
              count need more than half the switch, so that segment takes it
              from "Statistics", which needs less. The count used to wrap
              under the label in parentheses (at 390 as well as below 360),
              which made the tab taller than its neighbour and off-centre. It
              is the pill Challenges' tabs use now. The icons join from sm
              up, where there is room. Below 360 the tabs and the pill pad
              tighter: with a two-digit count ("10/16") the two tabs' one-line
              widths came to a pixel more than the well, and the pill sat on
              its rim. */}
          <div className="seg-well flex gap-1">
            {TABS.map((tab) => {
              const on = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-pressed={on}
                  data-tab={tab.id}
                  className={`flex min-h-11 min-w-fit flex-1 items-center justify-center gap-x-1 whitespace-nowrap rounded-lg px-1 py-1.5 min-[360px]:px-1.5 text-[13px] font-semibold leading-tight transition-colors sm:gap-x-2 sm:px-2 sm:text-sm ${FOCUS_OUTLINE} ${
                    on ? 'seg-on' : 'seg-off'
                  }`}
                >
                  <tab.icon aria-hidden="true" className="hidden h-4 w-4 shrink-0 sm:block" strokeWidth={2.2} />
                  <span>{tab.label}</span>
                  {tab.total !== undefined && (
                    <>
                      <span
                        aria-hidden="true"
                        data-count=""
                        className={`rounded-full px-1.5 py-0.5 text-[11px] leading-tight tabular-nums min-[360px]:px-2 ${
                          on ? 'bg-brass-400/15 text-brass-200' : 'bg-white/5 text-plush-300'}`}
                      >
                        {tab.done}/{tab.total}
                      </span>
                      <span className="sr-only"> ({tab.done} of {tab.total} unlocked)</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Focusable, because neither tab's content holds a control: without a
            tab stop a keyboard user could not scroll it. A plain element, so
            its focus may be an (inset) ring. On a short screen the panel is
            not capped, so this never overflows and the scrim scrolls instead. */}
        <div
          ref={bodyRef}
          role="region"
          aria-label={activeTab === 'stats' ? 'Statistics' : 'Achievements'}
          tabIndex={0}
          className="relative min-h-0 flex-1 overflow-y-auto border-t border-white/[0.06] px-4 pb-6 pt-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brass-300/70 sm:px-6"
        >
          {activeTab === 'stats' && (
            <div className="space-y-5">
              <Slate onFight={onFight} />
              {nights.length > 0 && (
                <Section title="The nights">
                  <ul className="max-h-40 space-y-2 overflow-y-auto">
                    {nights.slice(0, 50).map((row) => (
                      <li key={row.id}>
                        <button type="button" onClick={() => openReplay({ id: row.id })} className={`flex min-h-11 w-full items-center justify-between rounded-xl px-3 btn-glass ${FOCUS_OUTLINE}`}>
                          <span className="truncate text-sm text-plush-100">{nightTitle(row.names)}</span>
                          <span className="shrink-0 text-xs font-bold text-brass-200">Watch it back</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}
              <Section title="Rap Sheet" note="All time">
                {totalBattles === 0 && <p data-stats-empty="" className="-mt-1 mb-3 text-sm text-plush-300">No priors. Give it a night.</p>}
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <StatTile icon={Gamepad2} label="Battles" value={totalBattles.toLocaleString()} />
                  <StatTile icon={Trophy} label="Victories" value={totalWins.toLocaleString()} tone="text-emerald-300" />
                  <StatTile icon={HeartCrack} label="Defeats" value={totalLosses.toLocaleString()} tone="text-red-300" />
                  <StatTile icon={TrendingUp} label="Win Rate" value={`${winRate}%`} tone="text-brass-300" bar={Number(winRate)} />
                </div>
              </Section>

              <Section title="Bad Habits">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <StatTile icon={Flame} label="Current" value={currentWinStreak.toLocaleString()} tone="text-orange-300" />
                  <StatTile icon={Star} label="Best Streak" value={bestWinStreak.toLocaleString()} tone="text-brass-300" />
                  <StatTile icon={CalendarDays} label="Login Streak" value={consecutiveLogins.toLocaleString()} tone="text-sky-300" />
                  <StatTile icon={LibraryBig} label={`Cards (${ALL_CARDS.length})`} value={ownedCards.length} tone="text-sky-300" />
                </div>
              </Section>

              <Section title="Performance Review">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                  <StatTile icon={Bomb} label="Total Damage" value={totalDamageDealt.toLocaleString()} tone="text-red-300" />
                  <StatTile icon={HeartPulse} label="Total Healing" value={totalHealingDone.toLocaleString()} tone="text-emerald-300" />
                  <StatTile
                    icon={Sparkles}
                    label="Completion"
                    value={`${completion.toFixed(0)}%`}
                    tone="text-purple-300"
                    bar={completion}
                    className="col-span-2 md:col-span-1"
                  />
                </div>
              </Section>

              <button
                type="button"
                onClick={() => setBackRoom(true)}
                className={`btn-glass h-11 w-full rounded-xl font-display text-sm font-bold ${FOCUS_OUTLINE}`}
              >
                The back room
              </button>
            </div>
          )}

          {activeTab === 'achievements' && (
            <Section title="The Little Black Book">
              {/* The House's line under the heading: while the book is empty,
                  and once every page is used. In between the pill already
                  counts. */}
              {completedAchievements.length === 0 && (
                <p data-book-line="" className="-mt-1 mb-3 text-sm text-plush-300">Blank pages. Go make some mistakes.</p>
              )}
              {completedAchievements.length >= ACHIEVEMENTS.length && (
                <p data-book-line="" className="-mt-1 mb-3 text-sm text-plush-300">Every page used. We’re worried.</p>
              )}
            <ul className="space-y-2">
              {ACHIEVEMENTS.map((achievement, i) => {
                const isCompleted = completedAchievements.includes(achievement.id);
                const title = titleForAchievement(achievement.id);
                const wearing = Boolean(title) && equippedTitle === title.id;
                return (
                  <motion.li
                    key={achievement.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
                    // Medal | text | reward from sm up; on a phone the reward
                    // drops under the text, which keeps the row's full width.
                    className={`grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-xl p-3 ring-1 ring-inset sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-4 sm:px-4 ${
                      isCompleted
                        ? 'bg-emerald-500/[0.07] ring-emerald-400/25'
                        : 'bg-white/[0.03] ring-white/[0.06]'
                    }`}
                  >
                    {/* Only the badge dims on a locked achievement — never the
                        row, which would take its text below AA with it. */}
                    {/* The badge its unlock toast draws (achievementIcons). */}
                    <div
                      aria-hidden="true"
                      className="row-span-2 h-12 w-12 rounded-full p-[2px] sm:row-span-1"
                      style={{ background: isCompleted ? RARITY_METAL.legendary : 'rgba(255, 255, 255, 0.1)' }}
                    >
                      <div className="grid h-full w-full place-items-center rounded-full bg-night-900">
                        <AchievementBadge achievement={achievement} unlocked={isCompleted} />
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="font-display font-bold leading-tight text-plush-100">
                        {achievement.name}
                        {/* The tick and the lock are the only marks of
                            state, so each carries its word for a screen
                            reader. */}
                        {isCompleted ? (
                          <span className="ml-1.5 inline-grid h-4 w-4 place-items-center rounded-full bg-emerald-400 align-[-2px] text-night-950">
                            <Check aria-hidden="true" className="h-3 w-3" strokeWidth={3.5} />
                            <span className="sr-only">Unlocked</span>
                          </span>
                        ) : (
                          <span className="ml-1.5 inline-block align-[-2px] text-plush-300">
                            <Lock aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2.4} />
                            <span className="sr-only">Locked</span>
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-sm text-plush-300">{achievement.description}</div>
                      {/* The House's caption, only while the row is locked. */}
                      {!isCompleted && achievement.locked && (
                        <div data-locked-caption="" className="mt-0.5 text-sm italic text-plush-300">{achievement.locked}</div>
                      )}
                      {title && isCompleted && (
                        <button
                          type="button"
                          aria-pressed={wearing}
                          onClick={() => {
                            const next = wearing ? null : title.id;
                            equipTitle(next);
                            // The account keeps the same title. Offline, or
                            // before the migration is applied, the save stands.
                            setHouseTitle(next);
                          }}
                          className={`mt-2 h-11 rounded-lg px-3 font-display text-sm font-bold ${FOCUS_OUTLINE} ${
                            wearing ? 'btn-brass' : 'btn-glass'
                          }`}
                        >
                          {wearing ? `Wearing ${title.name}` : `Wear ${title.name}`}
                        </button>
                      )}
                      {title && !isCompleted && (
                        <div className="mt-0.5 text-sm text-plush-300">
                          Unlocks “{title.name}”.
                        </div>
                      )}
                    </div>
                    <div
                      className={`col-start-2 inline-flex items-center gap-1 justify-self-start rounded-full px-2.5 py-1 font-display text-sm font-extrabold tabular-nums ring-1 ring-inset sm:col-start-3 sm:row-start-1 sm:justify-self-end ${
                        isCompleted ? 'bg-brass-400/10 text-brass-300 ring-brass-300/30' : 'bg-white/[0.04] text-plush-300 ring-white/10'
                      }`}
                    >
                      +{achievement.reward.toLocaleString()}
                      <Coins aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2.4} />
                      <span className="sr-only">coins</span>
                    </div>
                  </motion.li>
                );
              })}
            </ul>
            </Section>
          )}
        </div>
      </motion.div>
      {backRoom && <BackRoom onClose={() => setBackRoom(false)} />}
    </div>
  );
};

export default PlayerStats;
