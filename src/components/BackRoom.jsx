import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { BookOpen, DoorOpen, Footprints, Hammer, Martini } from 'lucide-react';
import { ALL_CARDS, useGameStore } from '../stores/gameStore';
import { displayEvent } from '@/lib/houseEvents';
import { CRAWL_SKIP, CRAWL_SKIP_REFUSED, CRAWL_SKIPS_PER_DAY, crawlBoard } from '@/lib/convenience';
import { crawlFacing } from '@/lib/barCrawl';
import { useVisibleSeasons } from '@/hooks/useSeasonSnapshot';
import { questState, questsFor } from '@/lib/seasonQuests';
import { chapterInPlay, storyChapters } from '@/lib/storyCampaign';
import { STORY_LINES, scriptFor } from '@/lib/storyScript';
import { partyOf, payoutWords, roomClaims, takeClaim, takenLine } from '@/lib/backRoomClaims';
import { levelMark, trackRow } from '@/lib/levelTrack';
import { hasAuthSession } from '@/lib/coinGrants';
import { rehydrateSave } from '@/lib/saveBinding';
import {
  claimBarCrawlOnServer, claimCatchUpOnServer, claimLevelRewardOnServer, claimPlaqueOnServer,
  claimSeasonQuestOnServer, claimStoryOnServer, serverPaid, serverUnavailable,
} from '@/lib/rewardClaimClient';
import { nailedUp } from '@/lib/plaques';
import { houseUnlocks } from '@/lib/milestones';
import { isRetentionMark } from '@/lib/retentionMarks';
import { claimRetentionMark } from '@/utils/supabaseClient';
import { celebrate } from '@/lib/celebrate';
import { useDialog } from '@/hooks/useDialog';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';
import { useToast } from '@/components/ui/use-toast';
import { DialogClose, Medallion, WalletChips } from '@/components/ui/game-chrome';
import { useGemConfirm } from './StoreTile';
import { PayoutFloat } from './backroom/bits';
import { ClaimTray } from './backroom/ClaimTray';
import { Chapter, ChapterWall } from './backroom/Story';
import { Crawl, PartyQuests, TonightEvent } from './backroom/Tonight';
import { HouseTab, Plaques, StillLocked } from './backroom/Wall';

// The Back Room: the story, tonight, and the wall. Below lg they are three
// corners of the room behind three keys; from lg they are all in view and the
// keys go. What can be taken is on the tray at the top of any of them.
//
// Every claim is the store's own action and pays by the store's own rules:
// the tray only gathers them (backRoomClaims.js), and "Take all" presses each
// one in turn.

const CORNERS = [
  { id: 'story', label: 'Story', Icon: BookOpen },
  { id: 'tonight', label: 'Tonight', Icon: Martini },
  { id: 'wall', label: 'The wall', Icon: Hammer },
];

const cardById = (id) => ALL_CARDS.find((card) => String(card.id) === String(id));

const noteMark = (mark) => {
  if (isRetentionMark(mark)) claimRetentionMark(mark);
};
// The account keeps a mark for a level and a plaque. It pays nothing and a
// refusal is not a failure: the save holds the claim either way.
const markFor = { level: (row) => levelMark(row.id), plaque: (row) => row.id };
const noteClaim = (row) => { if (markFor[row.kind]) noteMark(markFor[row.kind](row)); };

// A burst from the button that was pressed, not from the middle of nowhere.
const burst = (from, particleCount) => {
  const box = from?.getBoundingClientRect?.();
  const origin = box && box.width
    ? { x: (box.left + box.width / 2) / window.innerWidth, y: (box.top + box.height / 2) / window.innerHeight }
    : { y: 0.6 };
  celebrate({ particleCount, spread: 75, startVelocity: 32, origin, colors: ['#fbbf24', '#fde68a', '#ff2f86', '#34d399'] });
};

const BackRoom = ({ onClose }) => {
  const dialogRef = useDialog(onClose);
  const store = useGameStore();
  // The crawl reads this week's counters. A week that turned while the menu
  // sat open still has last week's numbers until the period sync runs.
  useEffect(() => { useGameStore.getState().syncPeriods(); }, []);
  const [said, setSaid] = useState('');
  // Once a minute, so a walk that is over says so and its price falls on time,
  // and a week that turns with the room open takes its counters with it: left
  // standing, they put last week's crawl back on the bar, and it pays nothing.
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      useGameStore.getState().syncPeriods();
      tick((n) => n + 1);
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  const now = new Date();
  const seasons = useVisibleSeasons();
  const live = displayEvent(now, seasons);
  const party = partyOf(seasons);
  const crawl = crawlFacing(crawlBoard(store, now), party);
  const quests = party ? questsFor(party.id) : [];
  const partyOn = quests.length > 0;
  const chapters = storyChapters(store);
  const spent = Boolean(live) && store.eventSpent === `${now.toDateString()}|${live.id}`;
  const armed = Boolean(live) && store.eventArmed === live.id;
  const claims = roomClaims(store, { now, party });

  const say = (line) => setSaid(line);

  // --- the tray ---------------------------------------------------------
  const [last, setLast] = useState(null);
  const [paidNow, setPaidNow] = useState(null);
  const lastRef = useRef(null);
  // A claimed row leaves with its button, and the focus would leave with it.
  // It goes to the next row's button that is laid out, or to the line that
  // says what was paid.
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const next = [...(dialogRef.current?.querySelectorAll('[data-take]') ?? [])].find((el) => el.offsetParent !== null);
    (next ?? lastRef.current)?.focus({ preventScroll: true });
  });

  const float = (paid) => setPaidNow((prev) => ({ at: (prev?.at ?? 0) + 1, coins: paid.coins, packs: paid.packs }));
  const paidOut = (line, paid) => {
    setLast({ line });
    float(paid);
    say(line);
  };
  const askServer = async (row) => {
    const owner = useGameStore.getState().ownerUserId;
    if (row.kind === 'level') return claimLevelRewardOnServer(trackRow(row.id)?.mark ?? row.id, owner);
    if (row.kind === 'plaque') return claimPlaqueOnServer(row.id, owner);
    if (row.kind === 'crawl') return claimBarCrawlOnServer(owner);
    if (row.kind === 'catchup') return claimCatchUpOnServer(owner);
    if (row.kind === 'quest') return claimSeasonQuestOnServer(row.id, owner);
    return { unavailable: true };
  };
  const take = async (row, from) => {
    let paid = null;
    if (hasAuthSession()) {
      const owner = useGameStore.getState().ownerUserId;
      const receipt = await askServer(row);
      rehydrateSave();
      if (owner && useGameStore.getState().ownerUserId && useGameStore.getState().ownerUserId !== owner) return;
      if (serverPaid(receipt)) {
        useGameStore.getState().applyServerReward(receipt);
        paid = { coins: receipt.coins || 0, packs: receipt.packs || 0 };
      } else if (!serverUnavailable(receipt)) {
        say('Not yet.');
        return;
      }
    }
    if (!paid) {
      paid = takeClaim(useGameStore.getState(), row);
      if (!paid) { say('Not yet.'); return; }
    }
    refocus.current = from === document.activeElement;
    noteClaim(row);
    burst(from, 80);
    paidOut(takenLine(row, paid), paid);
  };
  const takeAll = async (e) => {
    const from = e.currentTarget;
    const total = { coins: 0, packs: 0 };
    for (const row of roomClaims(useGameStore.getState(), { now: new Date(), party })) {
      let paid = null;
      if (hasAuthSession()) {
        const owner = useGameStore.getState().ownerUserId;
        const receipt = await askServer(row);
        rehydrateSave();
        if (owner && useGameStore.getState().ownerUserId && useGameStore.getState().ownerUserId !== owner) return;
        if (serverPaid(receipt)) {
          useGameStore.getState().applyServerReward(receipt);
          paid = { coins: receipt.coins || 0, packs: receipt.packs || 0 };
        } else if (!serverUnavailable(receipt)) {
          continue;
        }
      }
      if (!paid) paid = takeClaim(useGameStore.getState(), row);
      if (!paid) continue;
      noteClaim(row);
      total.coins += paid.coins;
      total.packs += paid.packs;
    }
    if (!total.coins && !total.packs) { say('Not yet.'); return; }
    refocus.current = from === document.activeElement;
    burst(from, 140);
    paidOut(`The bar is clear. ${payoutWords(total)}.`, total);
  };

  // --- the story --------------------------------------------------------
  // The chapter in play, until another is picked off the wall. A chapter that
  // has just been closed stays up, or its ending would go by unread.
  const [picked, setPicked] = useState(null);
  const [fresh, setFresh] = useState(null);
  const shownId = picked ?? chapterInPlay(chapters).id;
  const at = chapters.findIndex((chapter) => chapter.id === shownId);
  const chapter = chapters[at];
  const scroller = useRef(null);
  const headingRef = useRef(null);
  const closingRef = useRef(null);
  const stopRef = useRef(null);
  const focusOn = useRef(null);
  useLayoutEffect(() => {
    const ref = focusOn.current;
    if (!ref) return;
    const el = ref.current;
    // A claim can settle after the press, so the line that should take the
    // focus may not be mounted on the first pass. Keep the request until it is.
    if (!el) return;
    focusOn.current = null;
    el.focus({ preventScroll: true });
    // Moves the page only when the line that has the focus is out of view:
    // picked off the wall on a phone, a chapter opens above the finger.
    const box = el.getBoundingClientRect();
    const view = scroller.current.getBoundingClientRect();
    if (box.top < Math.max(0, view.top) || box.bottom > Math.min(window.innerHeight, view.bottom)) {
      el.closest('article')?.scrollIntoView?.({ block: 'start' });
    }
  });

  const pick = (id) => {
    setPicked(id);
    setFresh(null);
    focusOn.current = headingRef;
  };
  const closeChapter = async (row, from) => {
    let paid = null;
    if (hasAuthSession()) {
      const owner = useGameStore.getState().ownerUserId;
      const receipt = await claimStoryOnServer(row.id, owner);
      rehydrateSave();
      if (owner && useGameStore.getState().ownerUserId && useGameStore.getState().ownerUserId !== owner) return;
      if (serverPaid(receipt)) {
        useGameStore.getState().applyServerReward(receipt);
        paid = { coins: receipt.coins || 0, packs: receipt.packs || 0 };
      } else if (!serverUnavailable(receipt)) {
        say('Not yet.');
        return;
      }
    }
    if (!paid) paid = store.claimStory(row.id);
    if (!paid) { say('Not yet.'); return; }
    noteMark(row.id);
    setPicked(row.id);
    setFresh(row.id);
    focusOn.current = closingRef;
    // The claim waited on the server, so the closing line is not in the tree
    // until this render. Focus it once that line is there.
    requestAnimationFrame(() => closingRef.current?.focus({ preventScroll: true }));
    burst(from, 120);
    float(paid);
    say(`${row.name} is closed. ${payoutWords(paid)}.`);
  };

  // --- the walk ---------------------------------------------------------
  // Skipping the walk spends gems, and gems are bought with real money and a
  // spend cannot be undone: the press only asks, in the store's own gem
  // confirm, and only the confirm's button spends. The price is the board's
  // at the press, since it falls by the hour. A press the store would refuse
  // (the walk over, the day's skips used, too few gems) is answered at once,
  // with nothing to confirm, and so is a refusal after the confirm.
  const { toast } = useToast();
  const { request: requestSpend, confirmNode } = useGemConfirm();
  const refuseSkip = (reason) => toast({
    title: 'Purchase Failed',
    description: CRAWL_SKIP_REFUSED[reason],
    variant: 'destructive',
  });
  const skipWalk = () => {
    const state = useGameStore.getState();
    const when = new Date();
    const price = crawlBoard(state, when).skipGems;
    const used = state.skipDay === when.toDateString() ? state.skipsToday : 0;
    const refused = price <= 0 ? 'clear'
      : used >= CRAWL_SKIPS_PER_DAY ? 'cap'
        : state.gems < price ? 'short' : null;
    requestSpend({
      ask: !refused,
      item: {
        verb: CRAWL_SKIP.verb,
        name: CRAWL_SKIP.name,
        description: CRAWL_SKIP.blurb,
        price,
        art: <Medallion icon={Footprints} size="lg" />,
      },
      perform: refused
        ? () => refuseSkip(refused)
        : () => {
          const skipped = store.skipCrawlTimer();
          if (!skipped.ok) { refuseSkip(skipped.reason); return; }
          // The skip goes with the walk, so the focus goes to the stop it was
          // at, or to the line that says the crawl is done.
          focusOn.current = stopRef;
          say(`Walk skipped. ${skipped.gems} gems. The stops did not get easier.`);
        },
    });
  };

  const arm = () => {
    const armedNow = store.armHouseEvent();
    say(armedNow ? `${live.name} is on. One fight, then it is spent.` : 'Not tonight.');
  };

  // --- the room ---------------------------------------------------------
  const [corner, setCorner] = useState('story');
  const closed = chapters.filter((row) => row.claimed).length;
  // A dot on a key: something behind it is waiting for the player.
  const waiting = {
    story: chapters.some((row) => row.ready && !row.claimed) && 'a chapter to close',
    tonight: Boolean(live) && !live.preview && !spent && !armed && `${live.name} is on`,
    wall: false,
  };
  const goTo = (id) => {
    setCorner(id);
    scroller.current?.scrollTo?.({ top: 0 });
  };
  // Below lg only the open corner is drawn. From lg the keys are gone and all
  // three are.
  const shownIn = (id) => (corner === id ? '' : 'max-lg:hidden');
  const plaques = (stacked) => <Plaques level={store.level} claimed={nailedUp(store.claimedPlaques, store.nailedPlaques)} stacked={stacked} />;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="The back room"
      className={`fixed inset-0 z-[60] dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      {/* Two frames by height, as Challenges has: capped to the screen with
          the room scrolling under its header, or, on a screen too short for
          that, the whole dialog scrolling in the scrim. Below lg it hangs from
          the top rather than the middle: the corners are not one height, and
          centred, the keys moved from under the finger that pressed them. */}
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        className="relative my-auto flex max-h-[calc(100dvh-1.5rem)] max-lg:mt-0 w-full max-w-2xl flex-col overflow-hidden rounded-2xl dialog-panel
          sm:max-h-[calc(100dvh-3rem)] lg:max-w-6xl [@media(max-height:500px)]:!max-h-none"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-36 bg-[radial-gradient(ellipse_55%_100%_at_0%_0%,rgba(251,191,36,0.14),transparent_70%)]"
        />

        <div className="relative flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 pb-3 pt-4 sm:px-6 sm:pt-5">
          <Medallion icon={DoorOpen} />
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-xl font-extrabold leading-none text-brass-gradient min-[360px]:text-[1.75rem] sm:text-3xl">The back room</h2>
            <p className="mt-1 hidden text-sm leading-snug text-plush-200 lg:block">What the house keeps for people who stay.</p>
          </div>
          <DialogClose label="Close the back room" onClick={onClose} className="sm:order-last" />
          <div className="relative w-full sm:w-auto">
            <WalletChips
              coins={store.coins}
              gems={store.gems}
              gemDebt={store.gemDebt}
              packs={{ regular: store.cardPacks, premium: store.premiumPacks, legendary: store.legendaryPacks }}
            />
            <PayoutFloat paid={paidNow} />
          </div>
        </div>

        <div role="group" aria-label="Corners of the room" className="seg-well relative mx-4 mb-3 flex gap-1 sm:mx-6 lg:hidden">
          {CORNERS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => goTo(id)}
              aria-pressed={corner === id}
              className={`relative flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-1.5 font-display text-[15px] font-bold leading-tight ${FOCUS_OUTLINE} ${corner === id ? 'seg-on' : 'seg-off'}`}
            >
              <Icon aria-hidden="true" className="hidden h-4 w-4 shrink-0 min-[360px]:block" strokeWidth={2.2} />
              {label}
              {waiting[id] && (
                <>
                  <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-brass-300" />
                  <span className="sr-only">{`, ${waiting[id]}`}</span>
                </>
              )}
            </button>
          ))}
        </div>

        <div
          ref={scroller}
          role="region"
          aria-label="In the back room"
          tabIndex={0}
          className="relative flex flex-1 flex-col gap-3 overflow-y-auto px-4 pb-5 pt-1 sm:px-6 sm:pb-6 lg:gap-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brass-300
            [@media(max-height:500px)]:flex-none [@media(max-height:500px)]:overflow-visible"
        >
          <ClaimTray
            ref={lastRef}
            rows={claims}
            last={last}
            quiet={corner === 'story' && chapter.ready && !chapter.claimed}
            onTake={take}
            onTakeAll={takeAll}
          />

          <div className={`shrink-0 lg:grid lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] lg:gap-4 ${corner === 'wall' && partyOn ? 'max-lg:hidden' : ''}`}>
            <div data-corner="story" className={`panel-glass relative overflow-hidden rounded-2xl p-3 sm:p-5 lg:flex ${shownIn('story')}`}>
              {/* The picture light, spilling onto the wall. */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_60%_22rem_at_50%_0%,rgba(251,191,36,0.13),transparent_70%)] sm:bg-[radial-gradient(ellipse_24rem_26rem_at_9rem_2rem,rgba(251,191,36,0.16),transparent_70%)]"
              />
              <div className="relative min-w-0 flex-1 lg:flex lg:flex-col lg:justify-between">
                <Chapter
                  key={chapter.id}
                  chapter={chapter}
                  page={scriptFor(chapter.id)}
                  card={cardById(scriptFor(chapter.id).regular)}
                  total={chapters.length}
                  before={chapters[at - 1]}
                  next={chapters[at + 1]}
                  fresh={fresh === chapter.id}
                  onClose={closeChapter}
                  onNext={() => pick(chapters[at + 1].id)}
                  headingRef={headingRef}
                  closingRef={closingRef}
                />
                <div className="mt-5 border-t border-white/10 pt-4">
                  <div className="mb-3 flex items-baseline justify-between gap-3">
                    <h4 className="font-display text-base font-extrabold text-white">The regulars</h4>
                    <p className="text-sm font-semibold tabular-nums text-plush-200">{`${closed} of ${chapters.length} closed`}</p>
                  </div>
                  <ChapterWall
                    chapters={chapters}
                    cards={chapters.map((row) => cardById(scriptFor(row.id).regular))}
                    picked={chapter.id}
                    onPick={pick}
                  />
                  {closed === chapters.length && <p className="mt-3 text-sm text-plush-200">{STORY_LINES.done}</p>}
                </div>
              </div>
            </div>

            <div className="lg:space-y-4">
              <div data-corner="tonight" className={`space-y-3 lg:space-y-4 ${shownIn('tonight')}`}>
                <TonightEvent live={live} spent={spent} armed={armed} onArm={arm} />
                <Crawl crawl={crawl} onSkip={skipWalk} hereRef={stopRef} />
                {partyOn && <PartyQuests party={party} quests={quests} progress={questState(store.seasonQuest, party)} />}
              </div>
              {/* With no party on, this column has the room for the plaques. */}
              {!partyOn && <div data-corner="wall" className={shownIn('wall')}>{plaques(true)}</div>}
            </div>
          </div>

          <div data-corner="wall" className={`shrink-0 space-y-3 lg:space-y-4 ${shownIn('wall')}`}>
            {partyOn && plaques(false)}
            <HouseTab level={store.level} claimed={store.claimedLevelRewards} />
            <StillLocked unlocks={houseUnlocks(store)} />
          </div>
        </div>

        <div role="status" className="sr-only">{said}</div>
      </motion.div>
      {confirmNode}
    </div>
  );
};

export default BackRoom;
