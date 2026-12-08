> **BUILT AND LIVE (2026-12-08):** this plan was built in the cloud and shipped to main as
> dd5ea5f ("Say why a pack will not open past the day's limit, and list the Nightly as a free pack"),
> deployed to terribleteddies.vercel.app. Do not build it again. This branch is kept only as a record.

# Pack table truth: say when the day's opens are used up, and list the Nightly streak as a pack source

## Player-facing summary
Card Packs stops pretending. Today, once you have opened 10 packs in a day (EARNED_OPENS_PER_DAY) you still get the Open button. Press it and the pack strains, tears and pops back unopened, and nothing on screen says why. Only a screen reader hears the reason. After this change the dead Open button is gone. In its place is a plain House panel: "Cut off till midnight / You've used today's 10 pack opens. / More at midnight, in 3h 12m. Your packs keep." The countdown is to your own local midnight and refreshes every 30 seconds. At midnight the Open button comes back by itself. There is no gem offer and no button in the panel. When your 10th open of the day finishes, "Open Another" is replaced by one line under Done: "That was today's last open. More at midnight, in …". Screen readers hear the same words.

The empty "No packs to open" table also gets a fifth source, the Nightly streak, which has paid ordinary card packs since PR #83. The row reads, for example, "Nightly streak of 3 · 1 pack". Under it is what is left: "Win tonight's fight for it.", "Win 3 nights running, starting tonight." or, once tonight's seat is taken, "…from tomorrow." While tonight's seat is still open, an "Open the Nightly" button closes Card Packs and opens the Nightly briefing. It works the same way as the existing Battle Pass and Daily Rewards routes. Every number comes from NIGHTLY_MILESTONES / NIGHTLY_EVERY, so retuning the streak rewrites the row. No prices, odds, payouts or save fields change.

## Build plan
VERIFIED CURRENT BEHAVIOUR (main @ e7f32e1)
- The cap is client-only. packEconomy.js:22 sets EARNED_OPENS_PER_DAY = 10. openAllowed (packEconomy.js:85-89) counts earnedOpensToday only when earnedOpensDay === today (Date#toDateString, local day), and `instant` (instantOpen) skips it. The store checks it in openCardPack (gameStore.js:1910-1940, atomic, returns {blocked:'cap'} without taking a pack) and before any server roll in openCardPackFromServer (gameStore.js:2021-2034). The server has no open cap: settle_pack_open in 20261205191100_pack_spend_races.sql has only the 'slow down' rate limit. Its PT429 'daily cap' belongs to buy_convenience SKUs (streak_shield / quest_reroll / crawl_skip, UTC day) and has nothing to do with opens.
- CardPackOpening.jsx shows the brass Open button whenever totalPacks > 0 (line 764). The hero pack is clickable whenever canOpen (lines 511 and 603-604). "Open Another" shows whenever totalPacks > 0 after a reveal (line 833). So a capped player who presses either one runs handleOpenPack (326-399): isOpening, the ceremony line, the 1.2 s tear, and focus parked on the stage. openCardPackFromServer then returns blocked. The branch at 353-361 resets the view and writes 'Today’s free opens are used up. Instant open skips that wait. The cards stay the same.' only into the sr-only role=status at 553. A sighted player sees the pack tear and come back with no words.
- The empty table is PackSources (CardPackOpening.jsx:900-1030). It has rows for coin, gem, pass and daily, read from packSources.js (nextCoinPack, nextGemPack, nextPassPack, nextDailyPack), with routes `{ onGetGems, onBattlePass, onDailyRewards }` passed at line 807. App.jsx:1034-1041 wires each route as routeTo(setShowCardPacks, () => open other dialog). routeTo/runPendingRoute (App.jsx:393-405, AnimatePresence onExitComplete at 1008) sequence the close and open so focus returns to the menu tile.
- App already has the Nightly briefing: showDaily state (App.jsx:325) renders <DailyFight> (App.jsx:1098-1117, aria-label "Nightly", Close label "Close nightly"). The menu opens it with onNightly={() => setShowDaily(true)} (App.jsx:974).
- Nightly payout tables: dailyFight.js:110-115 (NIGHTLY_MILESTONES [{3,1},{7,2}], NIGHTLY_EVERY {every:7, packs:2}), nextNightlyMilestone (136-143) and liveNightlyStreak (150-156). recordDailyResult (gameStore.js:2232-2238) adds nightlyMilestone(streak).packs to cardPacks (regular packs).
- resetTimer.js:23 getTimeUntilReset(false, now) gives "Xh Ym" to local midnight. That is the same day boundary as earnedOpensDay.

NO STORE / SAVE CHANGES
No new initialState field, no new store action, no automatic store write. The only new state is a component-local `now` clock. Cloud-save invariants (a)-(e), DEVICE_FIELDS, ROLLOVERS and normalizeSave are untouched. earnedOpensToday / earnedOpensDay / instantOpen / dailyKey / dailyResult / dailyStreak already exist and are repaired in normalizeSave (gameStore.js:669, 675, 684). packEconomy.js, convenience.js, packSync.js, dailyFight.js and gameStore.js are read, not edited.

STEP 1: copy table, tests first: src/lib/packLines.js (+ packLines.test.js)
Retitle the header comment to "The Card Packs table's words" and keep the reveal-chip section as it is. Add an import with a RELATIVE path, because e2e imports this file and '@/' does not resolve there:
  import { EARNED_OPENS_PER_DAY } from './packEconomy';
Add (typographic ’ as in the existing lines; House voice; no '!'; the only number comes from the table):
  // The table once the day's opens are used (packEconomy's EARNED_OPENS_PER_DAY,
  // per local day). A rule and a time, said plainly: no offer, no hurry.
  // {resetIn} is resetTimer.js's getTimeUntilReset(false, now), to local midnight.
  export const OPENS_CAP_TITLE = 'Cut off till midnight';
  export const opensCapRule = () => `You’ve used today’s ${EARNED_OPENS_PER_DAY} pack opens.`;
  export const opensCapBack = (resetIn) => `More at midnight, in ${resetIn}. Your packs keep.`;
  export const opensCapAfter = (resetIn) => `That was today’s last open. More at midnight, in ${resetIn}.`;
  export const OPENS_CAP_TITLE_MAX = 28;
  export const OPENS_CAP_LINE_MAX = 60;
  // The empty table's Nightly row, from packSources.nextNightlyPack.
  export const nightlySource = ({ night, packs, left, open }) => ({
    title: `Nightly streak of ${night} · ${packs} pack${packs === 1 ? '' : 's'}`,
    detail: left === 1
      ? (open ? 'Win tonight’s fight for it.' : 'Win tomorrow’s fight for it.')
      : `Win ${left} nights running, ${open ? 'starting tonight' : 'from tomorrow'}.`,
  });
  export const NIGHTLY_SOURCE_TITLE_MAX = 36;
  export const NIGHTLY_SOURCE_LINE_MAX = 48;
packLines.test.js additions:
 (a) Every cap line fits OPENS_CAP_LINE_MAX with the widest countdown '24h 59m' (a DST fall-back day). The title fits OPENS_CAP_TITLE_MAX. getTimeUntilReset(false, new Date(2026,11,8,21,0)) === '3h 0m' is passed through verbatim.
 (b) Claims: opensCapRule() contains String(EARNED_OPENS_PER_DAY), and that is its only digit run (the test imports the constant, so a retune moves both). No line matches /gem|instant|buy|skip|\$|price/i, which pins "no offer".
 (c) House voice, as in the dailyFight.test.js:184-189 helper: no '!', and no ALL-CAPS word longer than one letter.
 (d) Nightly row: for streaks 0..60 plus 99, 100, 999 and 9999, with records 'open, live' (yesterday win), 'open, dead' (two nights back), 'booked win' (tonight) and 'booked loss', build next = nextNightlyPack(record, TONIGHT) (or nextNightlyMilestone + open). Assert the title and detail fit their budgets and pass the House check. The title contains String(next.night) and the pack count from next.packs. The detail contains String(next.left) when left > 1. It says 'tonight' iff open, and 'tomorrow' iff !open.

STEP 2: data: src/lib/packSources.js (+ packSources.test.js)
Add `import { liveNightlyStreak, nextNightlyMilestone } from '@/lib/dailyFight';` (dailyFight.js is already in the entry chunk through gameStore, so this adds no weight to firstNight.js, which imports this file). Then:
  /** The Nightly's next paying night (dailyFight.js: NIGHTLY_MILESTONES, then every
   *  NIGHTLY_EVERY.every-th night), the wins still to go, and whether tonight's seat
   *  is open. The live streak, as the briefing reads it. Never null. */
  export const nextNightlyPack = (record = {}, tonightKey) => ({
    ...nextNightlyMilestone(liveNightlyStreak(record, tonightKey)),
    open: !(record?.dailyKey === tonightKey && record?.dailyResult),
  });
packSources.test.js, new describe('nextNightlyPack'). Every expectation is derived from NIGHTLY_MILESTONES / NIGHTLY_EVERY (const first = NIGHTLY_MILESTONES[0]):
 - {} gives {night:first.night, packs:first.packs, left:first.night, open:true}.
 - Yesterday's win at first.night-1 gives left 1, open.
 - Tonight's booked win at first.night gives NIGHTLY_MILESTONES[1], left = second.night - first.night, open false.
 - Tonight's loss gives first, left first.night, open false.
 - A dead streak counts from 0.
 - Yesterday's win at 8 gives night 2*NIGHTLY_EVERY.every, packs NIGHTLY_EVERY.packs.
 - Agreement with the store's payout, which makes "Win tonight's fight for it" a true claim. For s in 0..30 with record {dailyKey: previousLocalDate(T), dailyResult:'win', dailyStreak:s}: if nextNightlyPack(record,T).left === 1, then nightlyMilestone(nextDailyRecord(record, true, T).dailyStreak) equals {night, packs}; otherwise it is null.

STEP 3: src/components/CardPackOpening.jsx
3a Imports:
 - line 1: add useId.
 - line 3: add Moon.
 - line 18: add OPENS_CAP_TITLE, opensCapRule, opensCapBack, opensCapAfter, nightlySource.
 - line 23: add nextNightlyPack.
 - New: import { openAllowed } from '@/lib/packEconomy'; import { getTimeUntilReset } from '@/lib/resetTimer'; import { localDateKey } from '@/lib/dailyFight'.
3b Props (66-68): add onNightly to the comment and the signature. Store destructure (69): add earnedOpensToday, earnedOpensDay.
3c The clock (after line 102), the DailyRewards.jsx:228-232 pattern, paused mid-reveal:
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { if (isOpening) return undefined; setNow(new Date()); const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, [isOpening]);
  Also add `const capRef = useRef(null); const capTitleId = useId();`
3d Derived values (near 509-511):
  const capped = !openAllowed({ earnedOpensToday, earnedOpensDay, today: now.toDateString(), instant: instantOpen === true });
  const resetIn = getTimeUntilReset(false, now);
  const canOpen = totalPacks > 0 && !isOpening && !capped;
  HeroPack at 618 becomes dimmed={totalPacks === 0 || capped}. The pulse and the click already follow canOpen (603, 613, 617).
3e Pre-open actions (764): the Open button condition becomes `!pulledCards && !isOpening && totalPacks > 0 && !capped`. Directly after it, add the cap panel. Static (no motion, so axe reads resting colours), with no controls inside:
  {!pulledCards && !isOpening && totalPacks > 0 && capped && (
    <div ref={capRef} tabIndex={-1} role="group" aria-labelledby={capTitleId} data-opens-cap="" className="panel-glass w-full max-w-md rounded-xl p-4 text-left outline-none">
      <h2 id={capTitleId} className="font-display text-lg font-extrabold leading-tight text-white">{OPENS_CAP_TITLE}</h2>
      <p className="mt-0.5 text-sm text-plush-300">{opensCapRule()}</p>
      <p className="mt-1 text-sm text-plush-300">{opensCapBack(resetIn)}</p>
    </div>)}
  These are the same classes as the PackSources panel and heading, which already pass axe.
3f The fallback branch (353-361) is kept for the two-tab race and for a clock up to 30 s stale at midnight. It calls setNow(new Date()), and the announcement becomes `${opensCapRule()} ${opensCapBack(getTimeUntilReset(false, new Date()))}`. This intentionally drops "Instant open skips that wait" so that what is spoken and what is shown match, with no gem offer.
3g Focus fallbacks for when the Open button is not there:
 - line 425: `const next = pulledCards ? (openAnotherRef.current || doneRef.current) : (openRef.current || capRef.current);`
 - PackSources onBuy (802-806): `(openRef.current || capRef.current)?.focus({ preventScroll: true })`. A pack bought while capped lands focus on the panel that explains why it cannot be opened yet.
3h Post-reveal (828-849):
 - "Open Another" condition (833) becomes `totalPacks > 0 && !capped`.
 - After Done (847), add as the last child, so it wraps to its own row below the buttons and never pushes Done down:
   {totalPacks > 0 && capped && <p data-opens-cap-line="" className="w-full text-center text-sm leading-snug text-plush-200">{opensCapAfter(resetIn)}</p>}
   The existing focus effect then lands on Done.
3i The summary announcement (420-443): append the same line. Compute it inside the effect from useGameStore.getState() and `new Date()`, never from `capped`/`resetIn`: adding them to the deps would re-run the effect and re-announce, and leaving them out fails exhaustive-deps (lint runs with --max-warnings 0).
  const s = useGameStore.getState(); const at = new Date();
  const held = (s.cardPacks||0)+(s.premiumPacks||0)+(s.legendaryPacks||0);
  const capNote = held > 0 && !openAllowed({ earnedOpensToday: s.earnedOpensToday, earnedOpensDay: s.earnedOpensDay, today: at.toDateString(), instant: s.instantOpen === true }) ? opensCapAfter(getTimeUntilReset(false, at)) : '';
  Push capNote as the last element of the array that is joined.
3j PackSources:
 - Comment (891-899): add the Nightly and its route ("while tonight's seat is open: a win there is the only way its streak moves").
 - Call site (800-808): pass `now={now}` and `routes={{ onGetGems, onBattlePass, onDailyRewards, onNightly }}`.
 - Signature: `({ onBuy, routes = {}, now = new Date() })`. Add dailyKey, dailyResult, dailyStreak to the useGameStore() destructure (902).
 - Compute `const nightly = nextNightlyPack({ dailyKey, dailyResult, dailyStreak }, localDateKey(now)); const nightlyWords = nightlySource(nightly);`
 - Optional, one line: pass `now` to nextDailyPack (916), so both day rows turn over on the same tick.
 - After the daily <li> (1004-1026), add:
   <li className="flex gap-3" data-pack-source="nightly">
     <span aria-hidden="true" className={DISC}><Moon className="h-4 w-4 text-violet-300" strokeWidth={2.4} /></span>
     <div className="min-w-0 flex-1">
       <p className="text-sm font-semibold text-white">{nightlyWords.title}</p>
       <p className="mt-0.5 text-xs text-plush-300">{nightlyWords.detail}</p>
       {nightly.open && routes.onNightly && (<button type="button" onClick={routes.onNightly} className={ROUTE}><Moon aria-hidden="true" className="h-4 w-4 text-violet-300" strokeWidth={2.4} />Open the Nightly</button>)}
     </div>
   </li>
   ROUTE is the sibling routes' class. ACTION's h-11 wins over h-10 in Tailwind's generated order (checked in a built CSS: .h-10 comes before .h-11), so the button is 44px. violet is Tailwind's built-in palette, which tailwindShades.test does not check, and the icon is aria-hidden.

STEP 4: src/App.jsx (one line)
In the <CardPackOpening> block (1034-1041), add:
  onNightly={() => routeTo(setShowCardPacks, () => setShowDaily(true))}
Also update the comment at 1031-1032 if it lists routes. DailyFight already renders from showDaily with the live record, so nothing else is needed.

STEP 5: unit tests: src/components/CardPackOpening.test.js
Imports: EARNED_OPENS_PER_DAY, PACK_SLOTS, getTimeUntilReset, the packLines exports, nextNightlyPack, localDateKey, previousLocalDate and NIGHTLY_MILESTONES.
- 'the empty Card Packs table' gets a new test: it names the Nightly's next payout from its table. With the beforeEach store (no dailyKey), text contains nightlySource(nextNightlyPack({}, localDateKey())).title and .detail, and the title contains `${NIGHTLY_MILESTONES[0].night}`.
- "the empty table's routes": extend routes() with onNightly. New test: it opens the Nightly only while tonight's seat is open.
  - Open: click 'Open the Nightly', then onNightly is called once.
  - Unmount, then set dailyKey: localDateKey(), dailyResult: 'win', dailyStreak: 1. Now there is no 'Open the Nightly' button, and the text has nightlySource(...).detail containing 'tomorrow'.
- New describe("the day's open limit"). Freeze Date with vi.useFakeTimers({ toFake: ['Date'] }) and vi.setSystemTime(new Date(2026,11,8,21,0)).
  - At the limit (earnedOpensToday: EARNED_OPENS_PER_DAY, earnedOpensDay: that toDateString, cardPacks: 2): no button matches /^Open /. [data-opens-cap] text equals OPENS_CAP_TITLE + opensCapRule() + opensCapBack('3h 0m') (compute with getTimeUntilReset). It contains no button and nothing matching /gem/i. Claims against reality: useGameStore.getState().openCardPack() returns {blocked:'cap'} and cardPacks is still 2.
  - One short of the limit: the Open button is present and there is no panel.
  - instantOpen: true at the limit: no panel. earnedOpensDay of yesterday with 10 used: no panel.
  - The 10th open ends on the line. Set earnedOpensToday N-1, cardPacks 2, animationsEnabled false, and globalThis.__TEDDIES_PACK_SCRIPT = ids of length PACK_SLOTS.regular.size, so the real store path is used, not a stub. Click Open, then await a 5 ms tick as openFaceUp does. Expect: no /^Open / button, Done present, [data-opens-cap-line] equal to opensCapAfter('3h 0m'), the role=status text containing it, and the store's earnedOpensToday === EARNED_OPENS_PER_DAY.
  - Midnight lifts it. Fake Date and setInterval/clearInterval, set the time to 23:59:50 with the cap stamped that day, render (panel present), then act(() => vi.advanceTimersByTime(30000)). The panel is gone and the Open button is back. If framer-motion objects to the faked Date, fake only setInterval and call vi.setSystemTime before advancing.
  - The fallback (race) path: stub openCardPackFromServer to set earnedOpensToday to N, as another tab's write would, and return {blocked:'cap', cards:[], dupeCoins:0}. Click Open with animations off and await a tick. The panel is shown, role=status equals `${opensCapRule()} ${opensCapBack(...)}`, and document.activeElement is the panel.

STEP 6: e2e
- e2e/packs.spec.js, two tests. Use the nightly.spec.js pattern: const NIGHT = new Date(2026, 11, 8, 21, 0) and page.clock.setFixedTime(NIGHT) BEFORE the reloading seed(). Put lastLoginDate: NIGHT.toDateString() and earnedOpensDay: NIGHT.toDateString() explicitly in the patch: the boot's seed init script may run before the clock's, and Daily Rewards must not auto-open. Import EARNED_OPENS_PER_DAY ('../src/lib/packEconomy.js'), the cap copy ('../src/lib/packLines.js') and getTimeUntilReset ('../src/lib/resetTimer.js').
  (1) At 320x640, "at the day's open limit the table says so, and when opens come back". Seed cardPacks 2, earnedOpensToday N. Expect: no /^Open Pack/ button; [data-opens-cap] with heading OPENS_CAP_TITLE, opensCapRule() and opensCapBack(getTimeUntilReset(false, NIGHT)); panel.getByRole('button') count 0; panel box inside 0..320 wide.
  (2) "the last open of the day ends on the limit, not on Open Another". Seed earnedOpensToday N-1, cardPacks 2, animationsEnabled false. Click /^Open Pack/. Expect: Done visible and focused; no /^Open Pack/ button; [data-opens-cap-line] toHaveText(opensCapAfter(...)); Done and the line both within the 640px viewport (expect.poll). Then Done, reopen Card Packs, and the panel is there.
- e2e/shell.spec.js, beside the Daily Rewards route test (870-904): "the empty Card Packs table names the Nightly's next payout and opens the briefing". page.clock.setFixedTime(NIGHT) before bootToMainMenu. Seed cardPacks/premium/legendary 0 and {dailyKey: previousLocalDate(localDateKey(NIGHT)), dailyResult:'win', dailyStreak: NIGHTLY_MILESTONES[0].night-1}. Expect: [data-pack-source="nightly"] has nightlySource({...nextNightlyMilestone(SHORT), open:true}) title and detail ("Win tonight’s fight for it."); the 'Open the Nightly' box is at least 44 in each direction (targets.spec skips .game-surface, so measure it here). Click it: dialog 'Nightly' visible, Card packs count 0, [data-nightly-next] contains '1 to go'. Escape: the Card Packs tile is focused.
- e2e/a11y.spec.js:
  - New test "the Card Packs table at the day's open limit has no WCAG 2.1 A/AA violations". In-browser seed (earnedOpensDay: new Date().toDateString(), earnedOpensToday: 10, cardPacks: 1), expect [data-opens-cap] visible, expectNoViolations.
  - In the existing empty-table test (536-550), add expect(dialog.getByRole('button', { name: 'Open the Nightly' })).toBeVisible() so the audit is known to cover the new row.
- targets.spec.js and responsive.spec.js need no edits; run them.

STEP 7: verify. Run npm run lint (max-warnings 0), npm test (packLines, packSources, CardPackOpening, shopCopy, dailyFight, tailwindShades, then the full suite) and npm run build. Check that index.html's modulepreload list gained nothing: resetTimer.js is now shared by three lazy chunks, which is fine. Then run the e2e specs listed.

## Files
src/lib/packLines.js
src/lib/packLines.test.js
src/lib/packSources.js
src/lib/packSources.test.js
src/components/CardPackOpening.jsx
src/components/CardPackOpening.test.js
src/App.jsx
e2e/packs.spec.js
e2e/shell.spec.js
e2e/a11y.spec.js

## E2E specs
e2e/packs.spec.js
e2e/shell.spec.js
e2e/a11y.spec.js
e2e/targets.spec.js
e2e/responsive.spec.js
e2e/battlepass.spec.js
e2e/nightly.spec.js

## Backend dependencies
None new. No migration, edge function, RPC, table or api/ route is added or changed. The plan relies only on shipped code paths:
(1) The daily open cap is client-only. openAllowed (src/lib/packEconomy.js:85-89) is enforced in gameStore.openCardPack (gameStore.js:1910-1940) and openCardPackFromServer (2021-2034), and has been live since the pack economy shipped.
(2) settle_pack_open (latest definition supabase/migrations/20261205191100_pack_spend_races.sql:49) is untouched and has no open cap, only a 'slow down' rate limit. When it gives no answer the client already falls back to the local roll.
(3) The Nightly payout is client-side recordDailyResult (gameStore.js:2232-2238), shipped in PR #83 (1962e35) and used by the menu badge, the DailyFight briefing and the GameBoard result panel.
(4) The DailyFight dialog and App's showDaily / routeTo plumbing (App.jsx:325, 393-405, 1098-1117) are shipped and already used by the menu tile.
No Supabase call is added: the Nightly row reads the local save, and the cap panel reads the local save and the local clock.

## Risks
1) Clock edges. The panel uses a component clock that ticks every 30 s and pauses mid-reveal; it is refreshed when a reveal ends and in the fallback branch. In the first 30 s after midnight, or during a two-tab race, the store can still refuse an open that the render allowed. That is why the blocked branch (CardPackOpening.jsx:353-361) stays as a fallback. It now shows the same panel and says the same words, and focus lands on the panel through capRef.
2) The day boundary is the player's local midnight (toDateString). The copy says "midnight" and uses getTimeUntilReset, which is local too. The UTC caps on buy_convenience SKUs are unrelated and must not be mentioned.
3) Removing "Instant open skips that wait" from the fallback announcement is deliberate: there is no gem offer, and spoken and shown words should match. Instant open is still sold in the Shop's Shortcuts. Shop.jsx and BarTab are not touched, and Shop.jsx is owned by another session.
4) A capped player with 0 packs can still buy a coin pack (PackSources' Buy, QUICK_SHOP tiles) that will not open until midnight. Afterwards the panel explains this and focus goes to it. Warning before the buy would mean touching StoreTile/Shop copy, so it is left as a follow-up.
5) targets.spec skips controls inside .game-surface (the pack stage), so the new route is measured in the shell e2e instead. It reuses ROUTE, which is 44px because h-11 is generated after h-10. Do not edit ROUTE.
6) packLines.js gets imported by e2e, so its import of packEconomy must be relative ('./packEconomy'), not '@/'.
7) e2e clock: page.clock.setFixedTime is called after the beforeEach boot in packs.spec. The patch therefore sets lastLoginDate and earnedOpensDay explicitly from NIGHT, so the order of init scripts cannot let Daily Rewards auto-open. Faking Date in vitest next to framer-motion: fall back to faking only setInterval if needed.
8) The summary-effect cap note must be computed from getState() inside the effect. Using component values would either re-announce or fail exhaustive-deps (lint uses --max-warnings 0).
9) Merge overlap with the parallel "share the Nightly" session (tt-a, currently clean). It plans to edit App.jsx (the ?action effect, about lines 632-650), DailyFight.jsx and possibly PullShare. This plan touches App.jsx only at about line 1040, and consumes dailyFight.js exports without editing them. Expect at most a trivial rebase, and avoid e2e/nightly.spec.js, which that session may extend.
10) Copy is House voice only. Every number comes from EARNED_OPENS_PER_DAY, NIGHTLY_MILESTONES/NIGHTLY_EVERY and getTimeUntilReset, pinned by budget and claims tests. No revenue or retention figure is claimed anywhere.
