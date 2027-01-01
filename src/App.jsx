import { useState, useEffect, useRef, useCallback, Suspense } from 'react';
// House faces for the signed-in game and a practice hand. Loaded with App, not
// the age-gate entry, so the landing and the door keep Baloo 2.
import '@fontsource/fraunces/latin-600.css';
import '@fontsource/fraunces/latin-700.css';
import '@fontsource/fraunces/latin-800.css';
import '@fontsource/source-sans-3/latin-400.css';
import '@fontsource/source-sans-3/latin-600.css';
import { useSupabaseAuth } from './hooks/useSupabaseAuth';
import BearMark from './components/ui/BearMark';
import Auth from './components/Auth';
import MainMenu from './components/MainMenu';
import { StarterOffer } from './components/StarterOffer';
import { paymentProvider } from './lib/paymentProvider';
import { tillNews, tillAnnouncementDue, markTillAnnounced, TILL_OPEN_TOAST } from './lib/tillWatch';
import { Toaster } from "@/components/ui/toaster";
import { clearAnnouncements, useToast } from "@/components/ui/use-toast";
import ErrorBoundary from './components/ErrorBoundary';
import DialogErrorBoundary from './components/DialogErrorBoundary';
// Static, not lazy: this IS the boot path, so a chunk for it would be a
// round-trip in front of the screen whose entire job is covering a round-trip.
import BootScreen, { HINT_AFTER_MS } from './components/BootScreen';
import { motion, AnimatePresence } from 'framer-motion';
import { LookPrefs, MotionPreference } from './components/MotionPreference';
import { refreshPartyDoor } from './hooks/usePartyDoor';
import { applyPageTitle } from './lib/pageTitle';
import { useGameStore, ALL_CARDS } from './stores/gameStore';
import { ensurePlayerProfile, isSupabaseConfigured } from './utils/supabaseClient';
import { useRehydrateOnFocus } from './hooks/useRehydrateOnFocus';
import { useSocialDialog } from './hooks/useSocialDialog';
import { useFriendInvite } from './hooks/useFriendInvite';
import { useAnalyticsIdentity } from './hooks/useAnalyticsIdentity';
import { useHouseRewards } from './hooks/useHouseRewards';
import { bindSaveToUser } from './lib/saveBinding';
import { fetchAndApplyServerGems, applyPartyDoor } from './lib/applyServerBalances';
import { settlePastAchievements } from './lib/settleAchievements';
import { grandfatherRewardClaims } from './lib/rewardClaimClient';
import { purchaseReturn, createPaymentWatch } from './lib/purchaseReturn';
import { tapOpensRoom } from './lib/notificationTap';
// The schedule, not the purchase screen it was written for: that is a lazy
// chunk, and importing it from there would put the whole screen in the entry.
import { pendingPollDelay } from './utils/pendingPurchase';
import { lazyRetry } from './lib/lazyRetry';
import { prefetchChunk } from './lib/prefetchChunk';

// The cloud save's controller (the decision, the sending, Settings' status)
// loads with the sign-in it serves rather than on first paint, as the dialogs
// do: it is about 12 kB (5 kB gzip), and its first job is a network round-trip
// anyway. Only the bind step, which must run the moment a session appears, is
// static.
// `cloudSave` is the module once loaded, so that signing out can stop it
// synchronously: stopping through a second import() raced the sign-in's own,
// and the stop that was asked first (at boot, before the session restored)
// could land after the start and switch the cloud save off.
let cloudSave = null;
const loadCloudSave = () => import('./lib/cloudSave').then((m) => { cloudSave = m; return m; });
import { FOCUS_OUTLINE } from './lib/focus';
import { SCREEN_PAD, SCRIM_PAD } from './lib/safeArea';
import { holdBack } from './lib/historyGuard';
import { onReplayOpen } from './lib/replay/client';
import { NIGHTLY_PARAM, dailyFightFor, resolveCrew } from './lib/dailyFight';
import { seasonCrew } from './lib/seasons';
import { useSeasonSnapshot } from './hooks/useSeasonSnapshot';
import { focusWhenReady } from './lib/screenFocus';
import { achievementToasts } from './lib/achievementAnnouncements';
import { levelUpToast } from './lib/levelUpToast';
import { preloadCardThumbs } from './lib/preloadArt';
import { loadingTip } from './lib/loadingTips';
import { tutorialDue } from './lib/firstNight';
import { practiceGate } from './lib/practice';
import { addressBackTo, arrivalVia, settledAddress } from './lib/arrival';
import { hasPubSeat } from './lib/pubSeat';
import { scheduleAudioRuntime } from './lib/audioBoot';
import { presenceForScreen } from './lib/social/friends';

// lazyRetry is React.lazy that can be asked again: a chunk that did not arrive
// is fetched afresh by the notice's Try again and by the next tap.
//
// GameBoard is lazy for the same reason the dialogs are: it is only reachable
// after tapping Battle, but a static import put it — and its dependency tail,
// including canvas-confetti — on the boot path for every visitor.
// Measured: this moves 83 kB (25 kB gzip) off first paint, because it also
// drops the whole `effects` chunk out of index.html's modulepreload list.
const GameBoard = lazyRetry(() => import('./components/GameBoard/GameBoard'));
// The two card screens likewise: each is one tile tap away, and imported
// statically they carried their whole UI (and its icons) in the entry chunk.
const DeckBuilder = lazyRetry(() => import('./components/DeckBuilder'));
const TeddyCollection = lazyRetry(() => import('./components/TeddyCollection'));
const Tutorial = lazyRetry(() => import('./components/Tutorial'));
const CardPackOpening = lazyRetry(() => import('./components/CardPackOpening'));
const PlayerStats = lazyRetry(() => import('./components/PlayerStats'));
const Settings = lazyRetry(() => import('./components/Settings'));
const DailyRewards = lazyRetry(() => import('./components/DailyRewards'));
const Shop = lazyRetry(() => import('./components/Shop'));
const BattlePass = lazyRetry(() => import('./components/BattlePass'));
const Leaderboard = lazyRetry(() => import('./components/Leaderboard'));
const SocialHouse = lazyRetry(() => import('./components/SocialHouse'));
const Challenges = lazyRetry(() => import('./components/Challenges'));
const DailyFight = lazyRetry(() => import('./components/DailyFight'));
const BackRoom = lazyRetry(() => import('./components/BackRoom'));
const PurchaseSuccess = lazyRetry(() => import('./components/PurchaseSuccess'));
const Wardrobe = lazyRetry(() => import('./components/Wardrobe'));
const PubBrawl = lazyRetry(() => import('./components/PubBrawl'));
const ReplayPlayer = lazyRetry(() => import('./components/ReplayPlayer'));
const ThrowDownDialog = lazyRetry(() => import('./components/ThrowDownDialog'));

// Shown for the moment a lazy dialog or the board chunk is in flight. A CSS
// spin (transform only, on the compositor) rather than the Framer Motion
// repeat: Infinity it used to be, which ran on the main thread — the thread
// the arriving chunk needs. Stops with the Animations switch or reduced
// motion; the word says "loading" either way.
//
// In front of a dialog it looks like that dialog on its way, so Back and
// Escape mean what they will once it is up: close it (`onCancel`). Nothing
// held Back until the dialog mounted, so on a slow connection Back, the
// natural way to give up on a spinner, left the game from under it. The
// chunk still arrives, and the dialog it brings does not open. A screen's
// loader takes `onLeave` instead: the screen already holds Back (App's screen
// layer).
//
// Either way a slow one (as slow as BootScreen's own hint) grows a button that
// leaves. A connection that stalls refuses nothing, so lazyRetry has nothing
// to report, and the loader covers the "← Menu" of the screen it stands for.
// The purchase check takes neither, because it must not be cancelled.
const DialogLoader = ({ onCancel, onLeave = onCancel }) => {
  // Through a ref: App's closeAllDialogs is a new function every render,
  // and holding Back again for each one would step the history each time.
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const cancellable = Boolean(onCancel);
  const [tip] = useState(() => loadingTip());
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(setSlow, HINT_AFTER_MS, true);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!cancellable) return undefined;
    const cancel = () => cancelRef.current?.();
    const onKeyDown = (e) => { if (e.key === 'Escape') cancel(); };
    document.addEventListener('keydown', onKeyDown);
    const releaseBack = holdBack(cancel);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      releaseBack();
    };
  }, [cancellable]);
  return (
    <div className="fixed inset-0 z-50 dialog-scrim flex items-center justify-center" role="status">
      <div className="relative flex flex-col items-center gap-3">
        <div className="relative h-16 w-16">
          <div className="absolute inset-0 rounded-full border-2 border-white/10 border-t-brass-300 motion-safe:animate-spin" aria-hidden="true" />
          <div className="absolute inset-0 flex items-center justify-center text-brass-300" aria-hidden="true">
            <BearMark className="h-7 w-7" />
          </div>
        </div>
        <span className="label-caps text-plush-300">Loading</span>
        <p className="max-w-[18rem] px-4 text-center text-sm leading-snug text-plush-200">{tip}</p>
        {/* Hung below the column, so the spinner does not jump as it comes. */}
        {slow && onLeave && (
          <button
            type="button"
            onClick={onLeave}
            className={`btn-glass absolute top-full mt-5 h-11 rounded-xl px-6 text-sm font-semibold ${FOCUS_OUTLINE}`}
          >
            Not now
          </button>
        )}
      </div>
    </div>
  );
};

// The three drains below raise announcements (use-toast's `queue: true`):
// they arrive in bursts, and each used to replace the last, so all but one
// were cut short. Queued, they show one after another, each for its reading
// time. A battle's achievements arrive in the same moment as the board's
// game-over clear, in either order; the line survives that clear and picks
// up over the result dialog (use-toast's dismissToast).
const announceAll = (toast, items) => {
  items.forEach((t) => toast({ queue: true, ...t }));
};

// The longest the game waits for the account's save (cloudSave's first
// decision) before going on without it, counted while the tab is in view: a
// hidden tab's decision waits for it to come back, and the count starts over
// when it does. The decision settles on
// its own when the backend refuses or cannot be reached; this covers a
// request that simply hangs. Under BootScreen's "still trying" hint
// (HINT_AFTER_MS, 6 s), so the hint never flashes up just as the menu
// replaces it.
const SAVE_WAIT_MS = 5000;

// "Season 4" out of a season's name ("Season 4: Damp January", as
// src/utils/season.js writes it), or the whole name if it is ever written
// another way.
const seasonNumber = (name) => /^Season \d+/.exec(name)?.[0] ?? name;

// Just before the reload a failure notice offers: what a link had opened is
// off the address by then (settledAddress), and the reload landed on the bare
// menu with the dare gone. The words only open a screen, so following a link
// twice is safe.
const comeBackTo = (words) => {
  window.history.replaceState({}, '', addressBackTo(words, window.location.href));
};

// Hoisted to module scope for a stable identity. Declared inside App it was a
// fresh component type on every render, so any toast (which re-renders App)
// remounted the "← Menu" control mid-screen, replaying its mount and dropping
// keyboard focus. Takes its navigate handler as a prop.
// A plain button on the glass material (the shadcn Button's bg-primary is a
// utility and would beat it). Offset by --top-room so it clears a notch when
// the game is installed full-screen, and the outage line while that is up, as
// the screen's content does (its SCREEN_PAD), so the two keep their spacing.
// 44px tall, the smallest comfortable touch target, and the content starts
// 12px below it (pt-14).
const BackButton = ({ onClick }) => (
  <button
    type="button"
    className={`btn-glass absolute top-[calc(1rem+var(--top-room))] left-[calc(1rem+env(safe-area-inset-left))] z-40 inline-flex h-11 items-center rounded-xl px-4 text-sm font-semibold ${FOCUS_OUTLINE}`}
    onClick={onClick}
  >
    ← Menu
  </button>
);

function AppScreens() {
  const { session, loading } = useSupabaseAuth();

  // Pick up anything another tab saved while this one was in the background,
  // before the player can act on a stale snapshot. See the hook for why focus
  // rather than the storage event.
  useRehydrateOnFocus();
  // The screen, and the one it was reached from (where the focus goes back
  // to). One state, so the two can never disagree.
  const [nav, setNav] = useState({ screen: 'menu', from: null });
  const currentScreen = nav.screen;
  // A hand dealt before an account exists. The door has already been passed
  // (App only mounts inside it). The fight writes the local save; signing up
  // adopts it. A session appearing underneath ends the hand.
  const [practicing, setPracticing] = useState(false);
  const [practiceReturns, setPracticeReturns] = useState(0);
  // The address a sign-up is waiting on a confirmation for. Held here, not
  // in Auth, because a hand played while the email is on its way unmounts
  // Auth: the "Check your email" panel (Open it, then sign in) is there again
  // when the hand ends, and neither the hand's result nor the form asks a
  // player who has signed up to sign up. A session ends the wait.
  const [pendingSignUp, setPendingSignUp] = useState(null);
  const navigateTo = useCallback((screen) => {
    setNav((n) => (n.screen === screen ? n : { screen, from: n.screen }));
    // The board chunk and the card pictures start together, on the tap,
    // rather than when the first hand paints.
    if (screen === 'game') preloadCardThumbs(useGameStore.getState().currentDeck);
  }, []);
  const startPractice = useCallback(() => {
    // Counted (with consent) so practice-first can be judged: whether this
    // device had played a hand before. Lazy, like the rest of productEvents,
    // so the sign-in screen's chunk does not carry it.
    const first = practiceGate(useGameStore.getState()) === 'offer';
    import('./lib/productEvents').then((mod) => mod.trackProduct('practice_start', { first, via: arrivalVia() })).catch(() => {});
    preloadCardThumbs(useGameStore.getState().currentDeck);
    setPracticing(true);
  }, []);
  const leavePractice = useCallback(() => {
    setPracticing(false);
    setPracticeReturns((n) => n + 1);
  }, []);
  // The Deck Builder's and the battle board's leave guards (each one's
  // requestLeave): "← Menu" and the system's Back go through them.
  const deckBuilderRef = useRef(null);
  const gameBoardRef = useRef(null);
  const signedIn = !!session;

  // Whether the save in play is settled for this sign-in: the account's save
  // has been taken or kept (cloudSave's first decision), or it could not be
  // had. Until then a new device is playing the wiped save bindToUser left:
  // the menu read "Lv 1 · 500 coins", Daily Rewards and the first-run
  // tutorial opened on it, and Daily Rewards then flipped to the account's
  // "claimed today" under the player as the save arrived. The account it was
  // settled for, so another account signing in waits afresh.
  const [readyUid, setReadyUid] = useState(null);
  const userId = session?.user?.id;
  const saveReady = signedIn && readyUid === userId;
  // A device that has never synced this account holds nothing of its own to
  // show meanwhile: BootScreen stays up (below), so neither Lv 1 nor Battle is
  // offered on the wiped save. One that has synced shows its own save, which
  // the decision at most brings up to date. Another account's save counts as
  // nothing (the first render of a new sign-in comes before the bind).
  const neverSynced = useGameStore((s) => s.ownerUserId !== userId || s.cloudSyncedHash === null);
  const awaitingSave = signedIn && !saveReady && neverSynced;
  const booting = loading || awaitingSave;

  // The system's Back on any screen but the menu returns to the menu, as its
  // "← Menu" does: through the Deck Builder's unsaved-changes question, and
  // through the battle's leave question while a game is live (each screen's
  // requestLeave decides; before its chunk has loaded there is nothing to
  // ask about). It used to leave the game, from the middle of a battle
  // included. Dialogs hold Back above this (useDialog), so it reaches the
  // screen once they are closed. See src/lib/historyGuard.js.
  useEffect(() => {
    if (practicing) {
      return holdBack(() => {
        if (gameBoardRef.current) gameBoardRef.current.requestLeave();
        else leavePractice();
      });
    }
    if (!signedIn || currentScreen === 'menu') return undefined;
    const guard = { game: gameBoardRef, deck: deckBuilderRef, pub: pubRef }[currentScreen];
    return holdBack(() => {
      if (guard?.current) guard.current.requestLeave();
      else navigateTo('menu');
    });
  }, [practicing, leavePractice, signedIn, currentScreen, navigateTo]);

  useEffect(() => {
    if (!session) return;
    setPracticing(false);
    setPendingSignUp(null);
  }, [session]);

  useEffect(() => {
    applyPageTitle({ signedIn, screen: currentScreen, practicing });
  }, [signedIn, currentScreen, practicing]);

  // The mixer is a lazy chunk, fetched after first paint. Nothing of it, and
  // no clip, is on the entry or on App's first render.
  useEffect(() => {
    scheduleAudioRuntime();
  }, []);

  // Battle is the next tap from the menu. Fetch the board chunk once the
  // menu is idle, so the tap is not the thing that begins the download.
  // Auth already does this for a practice hand; a signed-in menu did not.
  // Fetch, never import(): Safari remembers a failed module load, and a
  // swallowed warm-up would make Battle reuse that failure after the
  // network recovered. The pictures wait for the tap (navigateTo): asking
  // on the menu fetched the deck twice once Collection opened. Playwright
  // sets navigator.webdriver, and those specs abort or delay the chunk to
  // prove a failed load; a warm start would hide that.
  useEffect(() => {
    if (!saveReady || currentScreen !== 'menu' || practicing) return undefined;
    if (typeof navigator !== 'undefined' && navigator.webdriver) return undefined;
    let dead = false;
    const warm = () => {
      if (dead) return;
      try {
        prefetchChunk(import.meta.resolve('./components/GameBoard/GameBoard'));
      } catch {
        /* Safari 15 has no resolve. The production build writes the hashed
           address in its place; a miss here just leaves the tap to fetch. */
      }
    };
    let cancel = () => {};
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(warm, { timeout: 1800 });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = setTimeout(warm, 400);
      cancel = () => clearTimeout(id);
    }
    return () => {
      dead = true;
      cancel();
    };
  }, [saveReady, currentScreen, practicing]);

  useEffect(() => {
    if (!practicing) return undefined;
    return focusWhenReady('[data-screen-root="game"] h1');
  }, [practicing]);

  // The pre-JS loader (index.html) fades out over whatever React draws first.
  // Over BootScreen that is a matched cross-fade: the same medallion and
  // wordmark in the same place. But a session that restores at once takes
  // the app straight past BootScreen, and the loader's wordmark and medallion
  // then ghosted over the menu's cards for the half-second fade. Once past
  // BootScreen they go at once (index.html's .to-app), and only the backdrop,
  // which matches the screens', fades. A no-op once the loader has gone.
  // BootScreen covers the wait for the account's save too, so a session that
  // restores at once on a device new to the account is still over BootScreen.
  useEffect(() => {
    if (!booting || !isSupabaseConfigured) {
      document.getElementById('initial-loader')?.classList.add('to-app');
    }
  }, [booting]);

  // The focus follows the player between screens: onto the new screen's
  // heading, and back on the menu onto the tile (or the Battle button) they
  // left it by. Only when it has been lost on the way (see screenFocus.js).
  useEffect(() => {
    if (!signedIn || !nav.from) return undefined;
    return focusWhenReady(nav.screen === 'menu'
      ? `[data-screen-root="menu"] [data-dest="${nav.from}"]`
      : `[data-screen-root="${nav.screen}"] h1`);
  }, [signedIn, nav]);

  const [showTutorial, setShowTutorial] = useState(false);
  const [showCardPacks, setShowCardPacks] = useState(false);
  const [showPlayerStats, setShowPlayerStats] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showDailyRewards, setShowDailyRewards] = useState(false);
  const [showShop, setShowShop] = useState(false);
  // The tab the Shop opens on: its Card Packs tab, unless a route to gems
  // (the Battle Pass confirm, the empty Card Packs table) sent the player.
  const [shopTab, setShopTab] = useState('packs');
  const [showBattlePass, setShowBattlePass] = useState(false);
  const [showLeaderboard, setShowLeaderboard] = useState(false);
  // The ladder, and what this opening of it is for (a dare link's challenger,
  // the room, a brawl's receipt): closed through closeSocial, which forgets it
  // (a receipt only once it has been read).
  const {
    showSocial, duelCode, socialTab, socialReceipt, openSocial, closeSocial, setSocialReceipt, noteReceiptShown,
  } = useSocialDialog(userId);
  const [brawl, setBrawl] = useState(null);
  const [showChallenges, setShowChallenges] = useState(false);
  const [showDaily, setShowDaily] = useState(false);
  const seasonSnap = useSeasonSnapshot();
  const nightlyCrew = seasonCrew(seasonSnap);
  const [showWardrobe, setShowWardrobe] = useState(false);
  const [showBackRoom, setShowBackRoom] = useState(false);
  const [throwCode, setThrowCode] = useState(null);
  // Whether this visit to the Collection opens at its sets (the menu's
  // Tonight strip) or at the cards (its tile).
  const [albumFirst, setAlbumFirst] = useState(false);
  const [dailySpec, setDailySpec] = useState(null);
  const [pubCode, setPubCode] = useState(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('pub') || '';
  });
  const pubRef = useRef(null);
  const [replayTarget, setReplayTarget] = useState(null);
  useEffect(() => onReplayOpen((target) => setReplayTarget(target)), []);
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('replay');
    if (code) setReplayTarget({ code });
    try {
      const raw = sessionStorage.getItem('tt-replay');
      if (raw) setReplayTarget({ log: JSON.parse(raw) });
    } catch {
      /* a bad tape stays closed */
    }
  }, []);

  // Close every dialog at once — used by DialogErrorBoundary to return the app
  // to a usable state when a dialog chunk fails to load. The flags also key
  // the boundary's reset, so opening any dialog asks for its chunk again.
  const dialogFlags = [
    showTutorial, showCardPacks, showPlayerStats, showSettings, showDailyRewards,
    showShop, showBattlePass, showLeaderboard, showSocial, showChallenges, showDaily, showWardrobe,
    showBackRoom,
  ];
  const closeAllDialogs = () => {
    setShowTutorial(false); setShowCardPacks(false); setShowPlayerStats(false);
    setShowSettings(false); setShowDailyRewards(false); setShowShop(false);
    setShowBattlePass(false); setShowLeaderboard(false); closeSocial(); setShowChallenges(false); setShowDaily(false);
    setShowWardrobe(false); setShowBackRoom(false);
  };
  const [purchaseSessionId, setPurchaseSessionId] = useState(null);

  const openShop = (tab = 'packs') => { setShopTab(tab); setShowShop(true); };

  // A ladder result is attested once. The import stays off the boot path.
  // A locked deal is already paid by the replay; that receipt is shown here
  // and is not reported again. dealBrawl takes both of these as the brawl
  // starts, so `userId` is the account that fought it, whoever is here by the
  // time the receipt is.
  const reportBrawl = useCallback((matchId, won) => import('./lib/social/client')
    .then(({ reportLadderResult }) => reportLadderResult(matchId, won))
    .catch(() => ({ ok: false, reason: 'unreachable' }))
    .then((receipt) => { setSocialReceipt(receipt, userId); return receipt; }), [setSocialReceipt, userId]);
  // A fight with Chuck. Every way into a battle says which fight it is (this,
  // dealBrawl, the Nightly's onStart), because one whose board never opened
  // can still be in state: Battle once dealt the ranked brawl just turned
  // down, and leaving that was a loss on the ladder.
  const fightChuck = useCallback(() => {
    setDailySpec(null);
    setBrawl(null);
    navigateTo('game');
  }, [navigateTo]);
  const dealBrawl = useCallback((spec) => {
    // The ladder reopens as this brawl ends, a moment before its receipt
    // arrives. An older one still unread would be taken for it.
    setSocialReceipt(null, userId);
    setShowLeaderboard(false);
    setDailySpec(null);
    setBrawl({
      ...spec,
      // The dare the ladder was open on, if any: a reload the board needs
      // goes back there, where the server has this fight as half-finished.
      dare: duelCode,
      onSettled: (won) => reportBrawl(spec.matchId, won),
      onVerified: (receipt) => { if (receipt) setSocialReceipt({ ...receipt, match_id: spec.matchId }, userId); },
      onLine: (id) => import('./lib/social/client').then(({ leaveLine }) => leaveLine(spec.matchId, id)),
      // It was over before the board could deal it. The ladder says so.
      onOver: () => {
        setSocialReceipt({ ok: false, reason: 'closed' }, userId);
        setBrawl(null);
        navigateTo('menu');
        openSocial();
      },
    });
    navigateTo('game');
  }, [navigateTo, openSocial, setSocialReceipt, userId, reportBrawl, duelCode]);
  const startBrawl = useCallback((spec) => {
    closeSocial();
    const pub = pubRef.current;
    // Another screen would drop a Pub Brawl in play without a word, and with it
    // the match. The pub asks first, as "← Menu" does.
    if (pub?.inMatch()) {
      pub.requestLeave();
      return;
    }
    // A stool in its queue has to be given up before the fight starts, or a
    // rival sits down to nobody. The pub says so when the bar did not hear, and
    // a player who has left it since has turned the fight down.
    if (pub?.seated()) {
      pub.standUp().then((up) => { if (up && pubRef.current) dealBrawl(spec); });
      return;
    }
    dealBrawl(spec);
  }, [closeSocial, dealBrawl]);
  const leaveBrawl = useCallback(() => {
    const wasBrawl = Boolean(brawl);
    setBrawl(null);
    setDailySpec(null);
    navigateTo('menu');
    if (wasBrawl && !brawl?.throwDown) openSocial();
  }, [brawl, navigateTo, openSocial]);

  // A route from one dialog to another: close the first, and open the next
  // once the first has finished leaving (the dialogs' AnimatePresence reports
  // that below). Opened together, the next dialog noted the leaving one's
  // button as the place to hand focus back to, and the leaving one's own
  // cleanup then moved focus out from under the new one, onto the menu.
  // Sequenced, the first hands focus back to its menu tile and the next
  // takes it from there, so closing it lands the player where they began.
  const pendingRoute = useRef(null);
  const routeTo = (closeFrom, open) => {
    pendingRoute.current = open;
    closeFrom(false);
  };
  const runPendingRoute = () => {
    const open = pendingRoute.current;
    pendingRoute.current = null;
    open?.();
  };
  const toGems = (closeFrom) => routeTo(closeFrom, () => openShop('gems'));

  const { tutorialCompleted, totalBattles, setTutorialCompleted, lastLoginDate, pendingAchievements, dailyKey, dailyResult, dailyStreak, dailyBest } = useGameStore();
  const { toast } = useToast();

  // A return from a checkout that names no payment (CCBill's Approval URL is
  // one fixed address, so the buyer comes back to a bare ?purchase=success):
  // there is no purchase screen to open, so the account's gems are watched for
  // instead (src/lib/purchaseReturn.js). Decided here, from the address as the
  // page loaded it, before the effect below cleans it; and started from the
  // sign-in's reconcile, below, never ahead of it. Stripe's return names its
  // payment and has its screen, so only the id-less one is given a watch.
  const signedInUid = useRef(null);
  signedInUid.current = session?.user?.id ?? null;
  const [paymentWatch] = useState(() => {
    if (typeof window === 'undefined' || purchaseReturn(window.location.search)?.kind !== 'paid') return null;
    return createPaymentWatch({
      check: fetchAndApplyServerGems,
      say: (notice) => toast({ queue: true, ...notice }),
      delayAfter: pendingPollDelay,
      account: () => signedInUid.current,
      inView: () => document.visibilityState !== 'hidden',
    });
  });
  // A check put off while the tab was hidden runs when it is shown again.
  useEffect(() => {
    if (!paymentWatch) return undefined;
    const onShown = () => { if (document.visibilityState === 'visible') paymentWatch.resume(); };
    document.addEventListener('visibilitychange', onShown);
    return () => document.removeEventListener('visibilitychange', onShown);
  }, [paymentWatch]);

  // Show achievement unlock toasts — every queued achievement, one after another.
  //
  // Dedupe by id rather than cancelling timers in the effect cleanup. Draining
  // the queue below calls setState, which re-renders and re-runs this effect;
  // the old cleanup (`() => timers.forEach(clearTimeout)`) then fired on that
  // re-render and cancelled every toast timer it had just scheduled — so the
  // toasts NEVER appeared. The same cleanup also fired on StrictMode's
  // double-invoke. An id Set makes the drain idempotent instead: each
  // achievement is earned exactly once, so a second pass over the same batch
  // (StrictMode, or the drain re-render) schedules nothing and cancels nothing.
  const shownAchievementIds = useRef(new Set());

  // The Set is what makes the drain idempotent, but it outlives the data it
  // mirrors: App never unmounts (the auth gate swaps a subtree, it does not
  // remount the root), so after Settings' "reset progress" — or an account
  // switch on the same device, which bindToUser handles by wiping the save —
  // the store's completedAchievements is empty while this Set still holds every
  // id from the previous life. Re-earning them then schedules no toast at all.
  // Clear it whenever the ledger shrinks, which is exactly the wipe signal.
  const completedAchievementCount = useGameStore((s) => s.completedAchievements.length);
  const lastCompletedCount = useRef(completedAchievementCount);
  useEffect(() => {
    if (completedAchievementCount < lastCompletedCount.current) {
      shownAchievementIds.current = new Set();
    }
    lastCompletedCount.current = completedAchievementCount;
  }, [completedAchievementCount]);
  useEffect(() => {
    if (!pendingAchievements || pendingAchievements.length === 0) return;

    const fresh = pendingAchievements.filter((a) => !shownAchievementIds.current.has(a.id));
    useGameStore.setState({ pendingAchievements: [] });

    fresh.forEach((achievement) => shownAchievementIds.current.add(achievement.id));
    if (fresh.length === 0) return;
    // Each badge on a medallion and the coin icon, as the level-up toast
    // below; drawn by a chunk that loads with the first unlock.
    achievementToasts(fresh).then((items) => announceAll(toast, items));
  }, [pendingAchievements, toast]);

  // Level-ups earned away from a battle's result screen — a challenge's XP
  // reward, or a battle abandoned through "← Menu" — get a toast. Not while
  // the battle screen is up: its game-over panel shows the level-up and its
  // bonus coins itself, and takes the entry off the queue as it does, so the
  // player is never told twice. Deduped by id, like the achievements above,
  // so StrictMode's second effect pass (which still sees the old queue)
  // schedules nothing. Drawn by lib/levelUpToast, as the result panel draws
  // it (LevelUpRow), with the new house rank's line when the level reaches one.
  const pendingLevelUps = useGameStore((s) => s.pendingLevelUps);
  const shownLevelUpIds = useRef(new Set());
  useEffect(() => {
    if (currentScreen === 'game' || pendingLevelUps.length === 0) return;
    const fresh = pendingLevelUps.filter((l) => !shownLevelUpIds.current.has(l.id));
    useGameStore.setState({ pendingLevelUps: [] });
    fresh.forEach((levelUp) => shownLevelUpIds.current.add(levelUp.id));
    announceAll(toast, fresh.map((levelUp) => levelUpToast(levelUp)));
  }, [pendingLevelUps, currentScreen, toast]);

  // What a season's end delivered (syncSeason hands over every Battle Pass
  // tier reached but not claimed, rather than dropping it as it used to). The
  // rollover runs on whichever screen notices the new season first — the
  // menu on launch, as a rule — so it is said here, once, deduped by id for
  // StrictMode's second pass.
  //
  // Short, because it can land over a dialog, where the toast sits in the
  // corner above the dialog's controls with room for a one-line title and
  // two lines of description. The whole name ("Season 4: Damp January
  // rewards delivered") took the title to two lines on any phone, and the
  // preamble the description had ("Unclaimed when the season ended:") said
  // again what the title says; with both, the toast covered Challenges' tabs
  // and the tutorial's step bar. "Season 12 rewards delivered" then wrapped
  // too, once the dialogs' Close grew to 44px and the corner narrowed by
  // 12px: at 320 it took two lines and the toast ended 3px into the step
  // bar. So the title is the season's number and "rewards", one line at any
  // width, and "Sent over:" leads the list.
  const pendingSeasonDeliveries = useGameStore((s) => s.pendingSeasonDeliveries);
  const shownDeliveryIds = useRef(new Set());
  // Whose news the announcement line holds (the sign-in effect clears it).
  const announcedTo = useRef(null);
  useEffect(() => {
    if (pendingSeasonDeliveries.length === 0) return;
    const fresh = pendingSeasonDeliveries.filter((d) => !shownDeliveryIds.current.has(d.id));
    useGameStore.setState({ pendingSeasonDeliveries: [] });
    fresh.forEach((delivery) => shownDeliveryIds.current.add(delivery.id));
    announceAll(toast, fresh.map((delivery) => ({
      title: `${seasonNumber(delivery.season)} rewards`,
      description: `Sent over: ${delivery.summary}.`,
      // Over a dialog the list stops at two lines (index.css), which every
      // dialog's controls clear; the whole of it is still read out.
      className: 'toast-clamp',
    })));
  }, [pendingSeasonDeliveries, toast]);

  // Tie analytics events to the signed-in user, once auth has settled (see
  // the hook), so purchases and funnels are measured per-user.
  useAnalyticsIdentity(session, loading);

  // A fight whose result never reached the server is sent now (see the hook).
  useHouseRewards(session);

  // Sign-in: claim the save, sync it with the account's, then credit gems.
  // Re-runs on every session change (supabase-js replaces the session on each
  // return to the tab and each token refresh), which re-checks the account's
  // save at most every RECHECK_MIN_MS (src/lib/cloudSave.js).
  useEffect(() => {
    if (!session) {
      // Not loaded means never started; a start still loading checks
      // `current` below and gives up.
      cloudSave?.stopCloudSync();
      setReadyUid(null);
      // Nobody's screen is left for whoever signs in next. A brawl that was
      // up was theirs to sit down to: the last player's, on their ladder.
      setBrawl(null);
      setDailySpec(null);
      setNav((n) => (n.screen === 'menu' ? n : { screen: 'menu', from: null }));
      // Nor is what was still to be announced to them. With nobody signed in
      // yet there was no them, and a launch's own news ("Checkout cancelled",
      // raised while the session is still being read) is for whoever this is.
      if (announcedTo.current) clearAnnouncements();
      announcedTo.current = null;
      return undefined;
    }
    const uid = session.user?.id;
    // Another tab can hand this one a new account with no signed-out moment.
    if (announcedTo.current && announcedTo.current !== uid) clearAnnouncements();
    announcedTo.current = uid;
    // Claim the save for this account FIRST, synchronously. The persisted
    // store is one device-wide key, so a different account signing in here
    // must not inherit the previous player's progress — or their
    // lastSyncedServerGems mark, which would make their next purchase credit
    // nothing. bindSaveToUser is gameStore's bindToUser, plus: the save it
    // replaces is parked if its account has not got it yet, and comes back
    // when that account signs in here again.
    bindSaveToUser(uid);

    // Ensure the player profile exists. Pass NO username: the server then
    // uses its anonymous 'Player_<8 uuid chars>' default rather than the email
    // local part, which used to be published to every player on the
    // leaderboard permanently. A chosen name is set explicitly via
    // set_player_username (PlayerStats rename). Handed the id we have, so it
    // costs no auth.getUser() round-trip, and independent of the save.
    ensurePlayerProfile(null, uid).catch((err) => console.error('Profile sync failed:', err));

    // The account's save, THEN the gems. The reconcile credits the server's
    // purchase total above the save's lastSyncedServerGems mark, and taking
    // the account's save replaces that mark with the one matching its gems —
    // the reconcile must see the mark of the save that is going to be played.
    // On a fresh profile the mark is 0, so reconciling first re-credited every
    // gem the account had ever bought, however many were spent elsewhere.
    // That is one round-trip after the save's rather than beside it, and the
    // balance is read after the save on purpose: a balance from before it
    // could be lower than the mark it brings, which reads as a refund and
    // takes gems away. onSettled runs after each decision; while the account
    // cannot be reached, no decision means no reconcile, rather than a guess.
    const reconcile = () => {
      // Credit any gems purchased since the save's mark (on another device,
      // or a checkout whose success screen never loaded) without restoring
      // gems already spent. Pass the id this balance was read FOR: if the
      // account has changed while the request was in flight (sign out, sign
      // in as someone else on a shared device), the store drops it rather
      // than crediting the new player with the previous one's purchases.
      //
      // Both replies are applied through applyServerBalances, which re-reads
      // the save before it writes: a reply can land in a tab that went to the
      // background while the request was out, and that tab's store holds a
      // snapshot older than what the tab in front has saved since.
      //
      // The gems' answer also goes to the watch for a return from a checkout
      // that named no payment, if the page was loaded as one. That is where it
      // starts: after the decision, as the credit itself must be, so that a
      // device new to the account does not read its wiped save's mark as "every
      // gem the account ever bought is news".
      fetchAndApplyServerGems(uid)
        .then((credit) => paymentWatch?.observe(uid, credit))
        .catch((err) => console.error('Gem reconcile failed:', err));
      // The party-door purse, after the save that will be played is the one
      // in the store. A door claimed on another device credits the rise
      // above this save's mark and nothing already counted.
      refreshPartyDoor(uid)
        .then((door) => {
          if (door) applyPartyDoor(uid, door.purse);
        })
        .catch((err) => console.error('Party door reconcile failed:', err));
      // What this player had already done before it counted for anything. Here
      // for the same reason: it pays, so it waits for the save to be settled.
      settlePastAchievements(uid);
      grandfatherRewardClaims(uid);
      useGameStore.getState().recoverServerRewards();
    };
    // A session that has changed again (or ended) before the chunk arrived is
    // left to the effect run that replaced it.
    let current = true;
    // The save is settled (saveReady) by the sign-in's first decision, not by
    // what startCloudSync answers this time: a token refresh while it is out
    // answers 'recent' at once. A decision put off because the tab was hidden
    // settles with the one the tab's return brings (onSettled). And after
    // SAVE_WAIT_MS in view the game goes on regardless, so a backend that
    // never answers never keeps the player out.
    let settled = false;
    const ready = () => {
      settled = true;
      if (current) setReadyUid(uid);
    };
    // The fallback counts only time in view. It stops when the tab hides,
    // and starts again in full when the tab comes back, which is when the
    // decision put off meanwhile asks for the save afresh. Left running in
    // the background it went ahead without the save, and the player came back
    // to Daily Rewards open on the wiped one (Day 1, Lv 1).
    let fallback = null;
    const countWait = () => {
      if (settled) return;
      clearTimeout(fallback);
      fallback = document.visibilityState === 'hidden' ? null : setTimeout(ready, SAVE_WAIT_MS);
    };
    countWait();
    document.addEventListener('visibilitychange', countWait);
    loadCloudSave()
      .then(({ startCloudSync, whenFirstDecision }) => {
        if (!current) return;
        startCloudSync({
          userId: uid,
          accessToken: session.access_token,
          onSettled: () => { reconcile(); ready(); },
        });
        whenFirstDecision(uid).then((outcome) => { if (outcome !== 'deferred') ready(); });
      })
      .catch((err) => {
        // No cloud save without its code: reconcile as the game did before
        // cloud saves, rather than not at all, and play the save in hand.
        console.error('Cloud save failed to load:', err);
        if (current) { reconcile(); ready(); }
      });
    return () => {
      current = false;
      clearTimeout(fallback);
      document.removeEventListener('visibilitychange', countWait);
    };
  }, [session, paymentWatch]);

  // Detect a return from a checkout. Stripe's names its payment, and the
  // purchase screen looks it up; a cancelled one says so; one that names no
  // payment (CCBill's) has only its address cleaned here, and is picked up by
  // paymentWatch from the sign-in's reconcile. The address is read when the
  // effect runs, not from state, so StrictMode's second pass finds it already
  // cleaned and announces nothing twice.
  useEffect(() => {
    const back = purchaseReturn(window.location.search);
    if (!back) return;
    if (back.kind === 'stripe') {
      setPurchaseSessionId(back.sessionId);
    } else if (back.kind === 'cancelled') {
      // Short enough for one line under its title at 320: as two it reached
      // the first-run tutorial's step bar, which opens over the menu here.
      // Queued, so a launch's other announcements do not cut it short.
      toast({
        queue: true,
        title: 'Checkout cancelled',
        description: 'You weren’t charged.',
      });
    }
    // Clean URL without triggering a reload. What a share's campaign tags say
    // stays in the address (settledAddress), which analytics reads and cuts.
    window.history.replaceState({}, '', settledAddress(window.location));
  }, [toast]);

  // The room a notification points at (?social=room). A cold start gets there
  // by the launch address below; a game window that is already open, by the
  // service worker's message further down.
  const openSocialRoom = useCallback(() => openSocial({ tab: 'room' }), [openSocial]);

  // Handle the manifest's app shortcuts (long-press the installed icon ->
  // Battle / Shop / Daily Rewards), which land here as ?action=<name>, and a
  // shared Nightly's link (?nightly), which opens tonight's briefing. The
  // night shared may have been an earlier one; the link offers tonight's.
  // A Pub Brawl invite (?pub=CODE) goes to the pub, where the code is in its
  // box and the host is named: somebody is sitting at that table waiting, and
  // the link used to stop at the menu, under Daily Rewards.
  useEffect(() => {
    if (!session) return;
    const params = new URLSearchParams(window.location.search);
    const action = params.get('action');
    const duel = params.get('duel');
    const social = params.get('social');
    const nightly = params.has(NIGHTLY_PARAM);
    const pub = params.get('pub');
    const thrown = params.get('throw');
    if (!action && !duel && social !== 'room' && !nightly && !pub && !thrown) return;
    if (action === 'battle') fightChuck();
    else if (action === 'shop') openShop();
    else if (action === 'rewards') setShowDailyRewards(true);
    else if (nightly) setShowDaily(true);
    else if (pub) navigateTo('pub');
    if (duel) openSocial({ code: duel });
    if (social === 'room') openSocial({ tab: 'room' });
    if (thrown) setThrowCode(thrown);
    window.history.replaceState({}, '', settledAddress(window.location));
  }, [session, fightChuck, openSocial, navigateTo]);

  // A page reloaded in the middle of a Pub Brawl goes back to its table: the
  // match is still on, and its clock did not stop for the reload.
  useEffect(() => {
    if (userId && hasPubSeat(userId)) navigateTo('pub');
  }, [userId, navigateTo]);

  // A notification tapped while the game is open. The worker brings this
  // window forward and says where the notification pointed (public/sw.js); it
  // cannot take the window there itself, because navigating a window reloads
  // it, and a reload in the middle of a battle books a loss. So the page opens
  // the place, as the launch address above would have; what it will open, and
  // when, is tapOpensRoom's to say.
  useEffect(() => {
    if (!signedIn || !('serviceWorker' in navigator)) return undefined;
    const onMessage = (event) => {
      const page = {
        origin: window.location.origin,
        screen: document.documentElement.dataset.screen,
        inMatch: pubRef.current?.inMatch(),
      };
      if (tapOpensRoom(event.data, page)) openSocialRoom();
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [signedIn, openSocialRoom]);

  // Presence is a separate chunk. It publishes only after the pals migration
  // answers, and only to friends.
  const presenceRef = useRef({ screen: 'menu', social: false });
  presenceRef.current = { screen: currentScreen, social: showSocial };
  useEffect(() => {
    if (!session?.user?.id || !session.access_token) return undefined;
    let stop = () => {};
    let dead = false;
    import('./lib/social/presence.js')
      .then(({ watchPresence }) => {
        if (dead) return;
        stop = watchPresence({
          userId: session.user.id,
          accessToken: session.access_token,
          readStatus: () => presenceForScreen(
            presenceRef.current.screen,
            presenceRef.current.social,
          ),
        });
      })
      .catch(() => {});
    return () => {
      dead = true;
      stop();
    };
  }, [session?.user?.id, session?.access_token]);

  // Pings: focus, "I walked in", and in-app toasts. No permission prompt here.
  useEffect(() => {
    if (!session?.user?.id || !session.access_token) return undefined;
    let stop = () => {};
    let dead = false;
    import('./lib/push/runtime.js')
      .then(({ startPushRuntime }) => {
        if (dead) return;
        stop = startPushRuntime({
          userId: session.user.id,
          accessToken: session.access_token,
          readStatus: () => presenceForScreen(
            presenceRef.current.screen,
            presenceRef.current.social,
          ),
          onToast: (row) => toast({
            queue: true,
            title: row.title,
            description: row.body,
          }),
        });
      })
      .catch(() => {});
    return () => {
      dead = true;
      stop();
    };
  }, [session?.user?.id, session?.access_token, toast]);

  // After a Discord link returns, hash the guild list and drop the raw ids.
  useEffect(() => {
    if (!session?.provider_token) return undefined;
    let pending = '';
    try { pending = window.sessionStorage.getItem('terrible-teddies-pending-link') || ''; } catch { pending = ''; }
    if (pending !== 'discord') return undefined;
    let dead = false;
    import('./lib/social/links.js')
      .then(({ syncDiscordGuilds, syncLinks }) => syncLinks().then(() => syncDiscordGuilds(session.provider_token)))
      .finally(() => {
        if (dead) return;
        try { window.sessionStorage.removeItem('terrible-teddies-pending-link'); } catch { /* private mode */ }
      });
    return () => { dead = true; };
  }, [session]);

  // Daily Rewards and the first-run tutorial open by themselves, and only
  // onto a bare menu: never over a battle (a day that turns over mid-match,
  // the Battle shortcut on a new day, a new player tapping Battle the moment
  // Daily Rewards closed) or over another dialog, which would fight it for
  // the keyboard. Not over a purchase being checked either (PurchaseSuccess
  // renders outside the dialog flags). And not before the save is settled
  // (saveReady): on a new device they opened on the wiped save, Daily Rewards
  // offering a Day 1 the account had already claimed. Whatever holds them
  // back, they open once it has gone: each effect re-runs as the screen, the
  // dialogs and the save change.
  const anyDialogOpen = dialogFlags.some(Boolean);
  const onBareMenu = saveReady && currentScreen === 'menu' && !anyDialogOpen && !purchaseSessionId;

  // A friend invite that has gone through opens the ladder on the room, where
  // the new pal is (useFriendInvite). It waits for the bare menu as those two
  // do, because the answer can come at any time: a request that did not get
  // through is sent again when the connection or the tab comes back, which can
  // be in the middle of a battle. They wait for it in turn: counting from the
  // same bare menu, it and Daily Rewards opened one on top of the other.
  const welcomeFriend = useCallback(() => {
    openSocial({ tab: 'room' });
    toast({
      queue: true,
      title: 'You are in',
      description: 'Their deck is one tap away.',
    });
  }, [openSocial, toast]);
  const welcomeDue = useFriendInvite(userId, onBareMenu, welcomeFriend, toast);
  const menuIsFree = onBareMenu && !welcomeDue;

  // Daily Rewards opens by itself once per player per day in a tab, claimed or
  // not. The reward waits for a tap now, so closing the panel unclaimed leaves
  // lastLoginDate behind, and this effect re-runs whenever the session object
  // changes, which supabase-js replaces on every return to the tab and every
  // hourly token refresh. After the first time, the menu's glowing Daily
  // rewards button carries it. The day is marked when the panel shows, not
  // when this would open it: one held back still opens when the player is
  // next on the menu, and one the player opened first (the Daily Rewards
  // shortcut, or its menu button before this fired) counts as today's. Marked
  // only by this timer, that panel reopened by itself the moment it closed.
  const dailyAutoOpened = useRef(null);
  useEffect(() => {
    if (showDailyRewards && userId) dailyAutoOpened.current = `${userId}|${new Date().toDateString()}`;
  }, [showDailyRewards, userId]);
  useEffect(() => {
    const today = new Date().toDateString();
    const key = `${userId}|${today}`;
    if (menuIsFree && lastLoginDate !== today && dailyAutoOpened.current !== key) {
      const timer = setTimeout(() => setShowDailyRewards(true), 500);
      return () => clearTimeout(timer);
    }
  }, [userId, session, lastLoginDate, menuIsFree]);

  // The gem shop's opening night (tillWatch): a device that met the shop
  // closed hears once, on the bare menu, that card payments are open, and the
  // Shop tile says "Now open" until the Shop is opened. Read in render: App
  // re-renders as the Shop closes, which is when the badge must go.
  const paymentsOpen = paymentProvider() !== 'none';
  const shopNews = saveReady && tillNews(paymentsOpen);
  useEffect(() => {
    if (!onBareMenu || !tillAnnouncementDue(paymentsOpen)) return;
    markTillAnnounced();
    toast({ queue: true, ...TILL_OPEN_TOAST });
  }, [onBareMenu, paymentsOpen, toast]);

  // The tutorial, for a player who has neither finished it nor sat a fight
  // (tutorialDue), a beat after the menu is bare (after Daily Rewards, as a
  // rule). A player who has sat one (a practice hand before signing up, or
  // Battle tapped first) gets the First Night checklist instead, while it
  // lasts: it retires a regular (three fights, or level 3; firstNight.js), so
  // a guest who sat three practice hands gets neither by itself. The menu's
  // help button still opens the tutorial for anyone. Opened this way it
  // closes again if the save turns out not to owe it: the account's save
  // arriving late, or another tab's.
  //
  // Once per account in a page load, marked when it shows, as Daily Rewards
  // is. Closing it finishes it, but giving up on one that did not load does
  // not, and its failure notice came back a second after every "Not now". A
  // save that no longer owes it clears the mark, so a reset (which says
  // "shown again") brings it back.
  const tutorialOwed = tutorialDue({ tutorialCompleted, totalBattles });
  const tutorialShownTo = useRef(new Set());
  useEffect(() => {
    if (!tutorialOwed) tutorialShownTo.current.delete(userId);
    else if (showTutorial) tutorialShownTo.current.add(userId);
  }, [showTutorial, tutorialOwed, userId]);
  const tutorialAutoOpened = useRef(false);
  useEffect(() => {
    if (menuIsFree && tutorialOwed && !tutorialShownTo.current.has(userId)) {
      const timer = setTimeout(() => {
        tutorialAutoOpened.current = true;
        setShowTutorial(true);
      }, 1000);
      return () => clearTimeout(timer);
    }
  }, [menuIsFree, tutorialOwed, userId]);
  useEffect(() => {
    if (!showTutorial) tutorialAutoOpened.current = false;
    else if (!tutorialOwed && tutorialAutoOpened.current) setShowTutorial(false);
  }, [showTutorial, tutorialOwed]);

  if (!isSupabaseConfigured) {
    return (
      <div className="relative min-h-screen bar-backdrop flex items-center justify-center p-6">
        <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />
        <div className="relative max-w-md text-center dialog-panel rounded-2xl p-8">
          <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-full bg-night-950/60 text-brass-300 ring-1 ring-brass-300/40" aria-hidden="true">
            <BearMark className="h-9 w-9" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-white mb-2">Setup needed</h1>
          <p className="text-plush-200">
            The game isn&apos;t connected to its backend yet. Set
            <code className="mx-1 px-1.5 py-0.5 rounded bg-black/40 text-brass-200 text-sm">VITE_SUPABASE_URL</code>
            and
            <code className="mx-1 px-1.5 py-0.5 rounded bg-black/40 text-brass-200 text-sm">VITE_SUPABASE_ANON_KEY</code>
            in the environment, then reload.
          </p>
          <p className="text-plush-300 text-sm mt-3">See <code>.env.example</code> and <code>DEPLOYMENT.md</code>.</p>
        </div>
      </div>
    );
  }

  // The session, then (on a device new to the account) the account's save.
  // One BootScreen for both, so its hint and Reload count the whole wait.
  if (booting) {
    return <BootScreen />;
  }

  // The board did not come, or is too slow in coming: the fight goes with it.
  const giveUpFight = () => { setDailySpec(null); setBrawl(null); navigateTo('menu'); };

  const renderScreen = () => {
    switch (currentScreen) {
      case 'game':
        return (
          <div className="relative">
            {/* No BackButton here: the board draws its own "← Menu", because
                leaving a live battle books a loss and the board is what knows
                whether one is live (and asks first if so).

                Same Suspense + error-boundary treatment the lazy dialogs get.
                The board chunk is fetched on the tap that navigates here, so
                the spinner is typically a single frame.

                The boundary is not optional: Suspense catches the *pending*
                import promise, never a *rejected* one, so a battle chunk that
                fails to arrive (flaky network, stale hash after a deploy)
                would throw all the way to the app-level ErrorBoundary and
                replace the entire app with the fatal crash screen. Scoped
                here, a failed Battle tap is a notice that tries again, or
                gives the fight up and drops the player back on the menu.
                Tapping Battle again from there asks for the chunk afresh too
                (lazyRetry), instead of being stuck on the failure. */}
            <DialogErrorBoundary
              resetKey={currentScreen}
              onDismiss={giveUpFight}
              onReload={() => comeBackTo({ duel: brawl?.dare, [NIGHTLY_PARAM]: dailySpec && '1' })}
            >
              <Suspense fallback={<DialogLoader onLeave={giveUpFight} />}>
                <GameBoard
                  key={brawl?.matchId ?? (brawl?.throwDown ? 'throw' : 'house')}
                  ref={gameBoardRef}
                  daily={dailySpec}
                  brawl={brawl}
                  onBackToMenu={brawl ? leaveBrawl : () => { setDailySpec(null); navigateTo('menu'); }}
                  // The result panel's nudge names the Shop tab it means:
                  // Card Packs, or Buy Gems (where a closed till lists the
                  // gems that are still free).
                  onOpenShop={(tab) => { setDailySpec(null); setBrawl(null); navigateTo('menu'); openShop(tab); }}
                />
              </Suspense>
            </DialogErrorBoundary>
          </div>
        );
      case 'deck':
        return (
          <div className={`relative min-h-screen bar-backdrop ${SCREEN_PAD}`}>
            <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />
            {/* The builder guards its own way out: with edits that are not
                the battle deck yet it asks before they are dropped. Until its
                chunk has loaded (or if it failed to) there is nothing to
                lose, and the button just leaves. */}
            <BackButton
              onClick={() => (deckBuilderRef.current ? deckBuilderRef.current.requestLeave() : navigateTo('menu'))}
            />
            <div className="relative pt-14">
              <DialogErrorBoundary resetKey={currentScreen} onDismiss={() => navigateTo('menu')}>
                <Suspense fallback={<DialogLoader onLeave={() => navigateTo('menu')} />}>
                  <DeckBuilder ref={deckBuilderRef} onBackToMenu={() => navigateTo('menu')} />
                </Suspense>
              </DialogErrorBoundary>
            </div>
          </div>
        );
      case 'pub':
        return (
          <div className={`relative min-h-screen bar-backdrop ${SCREEN_PAD}`}>
            <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />
            <BackButton onClick={() => (pubRef.current ? pubRef.current.requestLeave() : navigateTo('menu'))} />
            <div className="relative pt-14">
              <DialogErrorBoundary
                resetKey={currentScreen}
                onDismiss={() => navigateTo('menu')}
                onReload={() => comeBackTo({ pub: pubCode })}
              >
                <Suspense fallback={<DialogLoader onLeave={() => navigateTo('menu')} />}>
                  <PubBrawl
                    ref={pubRef}
                    initialCode={pubCode}
                    onLeave={() => { setPubCode(''); navigateTo('menu'); }}
                    // A ghost fight leaves the pub as well: the invite the
                    // player arrived with goes, as onLeave has it.
                    onGhost={(ticket) => { setPubCode(''); startBrawl(ticket); }}
                    onMatch={closeSocial}
                  />
                </Suspense>
              </DialogErrorBoundary>
            </div>
          </div>
        );
      case 'collection':
        return (
          <div className={`relative min-h-screen bar-backdrop ${SCREEN_PAD}`}>
            <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />
            <BackButton onClick={() => navigateTo('menu')} />
            <div className="relative pt-14">
              <DialogErrorBoundary resetKey={currentScreen} onDismiss={() => navigateTo('menu')}>
                <Suspense fallback={<DialogLoader onLeave={() => navigateTo('menu')} />}>
                  <TeddyCollection openBook={albumFirst} />
                </Suspense>
              </DialogErrorBoundary>
            </div>
          </div>
        );
      case 'menu':
      default:
        return (
          <MainMenu
            onStartGame={fightChuck}
            onDeckBuilder={() => navigateTo('deck')}
            onCollection={() => { setAlbumFirst(false); navigateTo('collection'); }}
            onAlbum={() => { setAlbumFirst(true); navigateTo('collection'); }}
            onTutorial={() => setShowTutorial(true)}
            onCardPacks={() => setShowCardPacks(true)}
            onPlayerStats={() => setShowPlayerStats(true)}
            onSettings={() => setShowSettings(true)}
            onDailyRewards={() => setShowDailyRewards(true)}
            onShop={() => openShop()}
            shopNews={shopNews}
            onSeason={() => openShop('season')}
            onBattlePass={() => setShowBattlePass(true)}
            onLeaderboard={() => setShowLeaderboard(true)}
            onChallenges={() => setShowChallenges(true)}
            onNightly={() => setShowDaily(true)}
            onWardrobe={() => setShowWardrobe(true)}
            onPub={() => navigateTo('pub')}
            onBackRoom={() => setShowBackRoom(true)}
          />
        );
    }
  };

  return (
    <ErrorBoundary>
      <div className="App min-h-screen" data-house={session || practicing ? '' : undefined}>
        {session ? (
          <>
            <AnimatePresence mode="wait">
              <motion.div
                key={currentScreen}
                // What the focus hand-off above looks for.
                data-screen-root={currentScreen}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                {renderScreen()}
              </motion.div>
            </AnimatePresence>
            {onBareMenu && <StarterOffer />}

            <DialogErrorBoundary
              resetKey={dialogFlags.join()}
              onDismiss={closeAllDialogs}
              onReload={() => comeBackTo({ duel: duelCode, social: socialTab, [NIGHTLY_PARAM]: showDaily && '1' })}
            >
            <Suspense fallback={<DialogLoader onCancel={closeAllDialogs} />}>
              {/* Keyed, so AnimatePresence can tell one dialog from another: keyless,
                  every dialog had the key "" and one leaving as another arrived
                  (a route) read as the same child staying. */}
              <AnimatePresence onExitComplete={runPendingRoute}>
                {showTutorial && (
                  <div key="tutorial" data-keep-look="">
                  <Tutorial
                    onClose={() => {
                      setShowTutorial(false);
                      setTutorialCompleted(true);
                    }}
                    onStartGame={() => {
                      setShowTutorial(false);
                      setTutorialCompleted(true);
                      fightChuck();
                    }}
                    onReplayLesson={() => {
                      useGameStore.getState().replayFirstFight();
                      setShowTutorial(false);
                      setTutorialCompleted(true);
                      fightChuck();
                    }}
                  />
                  </div>
                )}

                {/* The empty table names where packs come from; these are the
                    routes there that exist. */}
                {showCardPacks && (
                  <CardPackOpening
                    key="card-packs"
                    onClose={() => setShowCardPacks(false)}
                    onGetGems={() => toGems(setShowCardPacks)}
                    onBattlePass={() => routeTo(setShowCardPacks, () => setShowBattlePass(true))}
                    onDailyRewards={() => routeTo(setShowCardPacks, () => setShowDailyRewards(true))}
                    onNightly={() => routeTo(setShowCardPacks, () => setShowDaily(true))}
                  />
                )}
                {showPlayerStats && <PlayerStats key="player-stats" session={session} onClose={() => setShowPlayerStats(false)} onFight={() => { setShowPlayerStats(false); fightChuck(); }} />}
                {showSettings && <Settings key="settings" onClose={() => setShowSettings(false)} />}
                {showWardrobe && <Wardrobe key="wardrobe" onClose={() => setShowWardrobe(false)} />}
                {showBackRoom && <BackRoom key="back-room" onClose={() => setShowBackRoom(false)} />}
                {showDailyRewards && <DailyRewards key="daily-rewards" onClose={() => setShowDailyRewards(false)} />}
                {/* The closed gem shop's routes to free gems: each closes the
                    Shop and opens where those gems are paid. */}
                {showShop && (
                  <Shop
                    key="shop"
                    initialTab={shopTab}
                    onClose={() => setShowShop(false)}
                    onChallenges={() => routeTo(setShowShop, () => setShowChallenges(true))}
                    onDailyRewards={() => routeTo(setShowShop, () => setShowDailyRewards(true))}
                    onBattlePass={() => routeTo(setShowShop, () => setShowBattlePass(true))}
                  />
                )}
                {showBattlePass && (
                  <BattlePass
                    key="battle-pass"
                    onClose={() => setShowBattlePass(false)}
                    onGetGems={() => toGems(setShowBattlePass)}
                  />
                )}
                {showLeaderboard && (
                  <Leaderboard
                    key="leaderboard"
                    onClose={() => setShowLeaderboard(false)}
                    onOpenLadder={() => routeTo(setShowLeaderboard, () => openSocial())}
                  />
                )}
                {showSocial && (
                  <SocialHouse
                    key="house-ladder"
                    onClose={closeSocial}
                    onStartBrawl={startBrawl}
                    initialCode={duelCode}
                    initialTab={socialTab}
                    receipt={socialReceipt}
                    onReceiptShown={noteReceiptShown}
                  />
                )}
                {/* Take a fight closes the dialog and opens the battle in
                    one go, as the tutorial's last step does, so the dialog's
                    hold on Back is gone before the battle takes its own. */}
                {showChallenges && (
                  <Challenges
                    key="challenges"
                    onClose={() => setShowChallenges(false)}
                    onFight={() => {
                      setShowChallenges(false);
                      fightChuck();
                    }}
                  />
                )}
                {throwCode && (
                  <ThrowDownDialog
                    key="throw-down"
                    code={throwCode}
                    onClose={() => setThrowCode(null)}
                    onSit={(spec) => {
                      setThrowCode(null);
                      setDailySpec(null);
                      setBrawl({
                        ...spec,
                        throwDown: true,
                        onSettled: () => {},
                        onOver: () => { setBrawl(null); navigateTo('menu'); },
                      });
                      navigateTo('game');
                    }}
                  />
                )}
                {showDaily && (
                  <DailyFight
                    key="nightly"
                    fight={dailyFightFor(new Date(), nightlyCrew)}
                    record={{ dailyKey, dailyResult, dailyStreak, dailyBest }}
                    onClose={() => setShowDaily(false)}
                    onStart={() => {
                      const fight = dailyFightFor(new Date(), nightlyCrew);
                      setDailySpec({
                        key: fight.key,
                        modifier: fight.modifier,
                        crewName: fight.crew.name,
                        deck: resolveCrew(fight.crew, ALL_CARDS),
                      });
                      setBrawl(null);
                      setShowDaily(false);
                      navigateTo('game');
                    }}
                  />
                )}
              </AnimatePresence>
            </Suspense>
            </DialogErrorBoundary>
          </>
        ) : practicing ? (
          <div data-screen-root="game" className="relative">
            <DialogErrorBoundary resetKey="practice" onDismiss={leavePractice}>
              <Suspense fallback={<DialogLoader onCancel={leavePractice} />}>
                <GameBoard
                  ref={gameBoardRef}
                  practice
                  signUpPending={Boolean(pendingSignUp)}
                  onBackToMenu={leavePractice}
                />
              </Suspense>
            </DialogErrorBoundary>
          </div>
        ) : (
          <Auth
            onPractice={startPractice}
            practiceReturns={practiceReturns}
            pendingSignUp={pendingSignUp}
            onSignUpPending={setPendingSignUp}
          />
        )}

        {/* Purchase verification renders whether or not a session was
            restored: returning from Stripe is a full page navigation, so a
            buyer whose session restore failed still gets the purchase screen
            and its order reference over the login screen, rather than losing
            the payment's trail. It can confirm only once they sign in: a
            purchases row is readable by its owner alone, so until then it
            shows the payment as unconfirmed. It does not show over BootScreen
            (the early return above), which covers the session check and the
            account's save. session_id is already off the URL and in state by
            then, so the screen appears when the boot ends. A buyer who
            reloads first loses the screen and what only it starts (the
            pending-purchase marker, so the sale's analytics event and any
            refund or duplicate notice), but not the gems: the login
            reconcile credits them. */}
        {purchaseSessionId && (
          <DialogErrorBoundary
            resetKey={purchaseSessionId}
            onDismiss={() => setPurchaseSessionId(null)}
            // The address Stripe returned the buyer to, so the payment is
            // checked again.
            onReload={() => comeBackTo({ purchase: 'success', session_id: purchaseSessionId })}
          >
            <Suspense fallback={<DialogLoader />}>
              <PurchaseSuccess
                sessionId={purchaseSessionId}
                onDone={() => setPurchaseSessionId(null)}
              />
            </Suspense>
          </DialogErrorBoundary>
        )}

        <Toaster />
        {replayTarget && (
          <DialogErrorBoundary resetKey={replayTarget.id || replayTarget.code || 'tape'} onDismiss={() => setReplayTarget(null)}>
            <div className={`dialog-scrim fixed inset-0 z-50 overflow-y-auto ${SCRIM_PAD}`}>
              <div className="mx-auto max-w-3xl dialog-panel rounded-2xl p-4">
                <Suspense fallback={<DialogLoader onLeave={() => setReplayTarget(null)} />}>
                  <ReplayPlayer target={replayTarget} onClose={() => setReplayTarget(null)} />
                </Suspense>
              </div>
            </div>
          </DialogErrorBoundary>
        )}
      </div>
    </ErrorBoundary>
  );
}

function App() {
  useEffect(() => {
    import('./lib/productEvents').then((mod) => mod.installProductObservers()).catch(() => {});
  }, []);
  return (
    <MotionPreference>
      <LookPrefs />
      <AppScreens />
    </MotionPreference>
  );
}

export default App;
