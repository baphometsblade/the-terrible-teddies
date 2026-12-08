> **BUILT AND LIVE (2026-12-08):** this plan was built in the cloud and shipped to main as
> 1bc5e34 ("Let a player share a sat Nightly, and give the ladder card a link"), with the
> OVERRIDE's share counting and shareLink tags, deployed to terribleteddies.vercel.app.
> Do not build it again. This branch is kept only as a record.

# Share the Nightly: a spoiler-free result card and a link back in, plus ladder brags that carry the dare

## Player-facing summary
After a Nightly sitting, the result panel gets a glass "Share" button in the same row as Menu. Menu keeps the focus and the panel gets no taller. The briefing shows the same button once tonight is sat. Sharing sends a no-art 720x960 card and one plain line with a link, for example: "Nightly, 8 Dec. Still standing on turn 7, 12 health left. Streak 4. Best 6. Same crew, same rules, for everyone that night. Terrible Teddies. 18+." The link is https://terribleteddies.vercel.app/?nightly. That address shows the site's normal SFW link preview, and a friend lands on the public landing page and then the age door. A player who is already signed in and opens it gets tonight's briefing straight away. The modifier's name, flavour and rules, the crew names and the card names never leave the game. The card adds a row of squares showing progress to the next paying night, with the existing line "Win 7 nights running: 2 card packs. 3 to go." Without a share sheet, the text and link are copied instead. Rider: the ladder's "Show it off" card now carries the player's dare link (/duel/<code>) when they have a deck on the bar. Without a share sheet it copies the dare instead of only downloading the picture. Nothing new is saved, nothing touches money or odds, and no number is claimed for the effect.

## Build plan
Read CLAUDE.md first. Everything here is frontend only. Do not touch Shop.jsx, tillWatch.js, productEvents.js, utils/analytics.js, .env, CLAUDE.md, supabase/, api/ or vercel.json. The plan adds no initialState field and no store writes.

GROUNDING: what exists today (main at e7f32e1)
- Share plumbing lives in src/lib/social/victoryCard.js:
  - victorySpec, lines 17-41.
  - drawVictoryCard, lines 47-90.
  - canvasBlob, lines 105-127.
  - shareCard, lines 134-156. It sends `url` only when spec.url is set. The comment at 137-139 says "Ladder cards leave it off".
  - saveBlob, lines 159-171.
  - copyText, lines 178-205.
- src/lib/social/pullShare.js:
  - pullSpec puts url = `${PUBLIC_SITE_ORIGIN}/` (line 52).
  - pullWords, lines 59-63.
  - sharePull (shareCard, then copy `${shareText} ${url}`), lines 119-124.
- src/components/PullShare.jsx has the pre-render pattern (lines 44-61), a module-local canPaint (9-26) and NOTE (28-33).
- Unfurl routes:
  - api/duel.js plus vercel.json rewrite /duel/:code. renderDuelPage (src/lib/social/duelPage.js) is SFW and links to /?duel=code.
  - api/slip.js (/slip/:id) needs a server match row (slip_preview), so it cannot carry a Nightly, which is client-only.
  - "/" is index.html, whose OG tags the build's social-meta plugin writes (vite.config.js:131).
  - Decision: the Nightly link is `${PUBLIC_SITE_ORIGIN}/?nightly`. No new api route.
  - showPublicLanding (src/lib/publicPaths.js:26-40) only skips the landing for ?action, so a friend on /?nightly meets the landing and then the door.
- src/lib/dailyFight.js already has the pure helpers this plan reuses:
  - localDateKey (7), previousLocalDate (14), MODIFIERS (28-78), CREWS (82-89).
  - nightlyMilestone (127), nextNightlyMilestone (136), liveNightlyStreak (150), packWords (158), nightlyNextLine (161).
  - NIGHTLY_NEXT_MAX (121), nextDailyRecord (207).
- The season crew is NAUGHTY_CREW (src/data/naughtyList.js:36), passed as seasonCrew in App.jsx:327.
- GameBoard.jsx:
  - Store destructure at 597-600 has dailyKey/dailyResult/dailyStreak but not dailyBest.
  - nightlyLine, 611-614.
  - turnCount (718) and playerHealth (721) are React state.
  - `const won` is at 2541.
  - Result button row, 3279-3319. A nightly has no Play Again (3298). Menu carries data-autofocus for brawl/daily (3315).
  - ACTION (82-84) includes md:w-full, so the row must not get flex-wrap.
  - Concede sets playerHealth 0 (2459), which runs the normal defeat flow and shows the Defeat panel.
- DailyFight.jsx: the sat block is 56-66, and `record` comes from App.jsx:1102.
- App.jsx: the action effect is 645-666 (session-gated, strips with replaceState at 665). setShowDaily is at 325. dailyFight is imported at line 40, which is on the boot path. Do not import any social module there.
- SocialHouse.jsx:
  - Canvas effect builds victorySpec without the code (82-97).
  - challengeUrl(mine?.code) is already used in onCopy (135-140).
  - onShare awaits canvasBlob inside the click and only downloads on fallback (173-181).
- productEvents.js has an EVENT_NAMES allowlist (lines 25-28), owned by another session. Add NO trackProduct calls; unknown names are dropped anyway.

STEP 1. src/lib/dailyFight.js
Add `export const NIGHTLY_PARAM = 'nightly';` with a one-line comment: the share link's query flag, read by App.jsx's action effect. This keeps App's import on the already-loaded boot module.

STEP 2. src/lib/social/victoryCard.js (shared plumbing, no behaviour change for pulls)
a) victorySpec({ ..., code }):
   - Import challengeUrl from './ladder.js'. That file is already imported for safeName and tierAt.
   - `const url = challengeUrl(code);` then spread `...(url ? { url } : {})` into the returned object.
   - Update the comment at 137-139: a ladder card carries the dare when the player has a deck on the bar, and a pull or a Nightly carries the front door.
b) `export const shareTextOf = (spec) => spec.shareText || `${spec.name} · ${spec.tier} · ${spec.rating}. Terrible Teddies. Your move.`;` and use it inside shareCard (same text as today).
c) `export async function shareOrCopy(blob, spec, nav)`:
   - Run `const how = await shareCard(blob, spec, nav)`.
   - If how !== 'download' or there is no spec.url, return how.
   - Otherwise return `(await copyText(`${shareTextOf(spec)} ${spec.url}`)) ? 'copied' : 'download'`.
d) Move PullShare's canPaint here as `export const canPaint = () => ...`, with the same module-level cache and the jsdom user-agent check.
e) Move its NOTE here as `export const SHARE_NOTES = Object.freeze({ shared: 'Sent. They meet the door first.', 'shared-text': 'Sent. They meet the door first.', copied: 'Link copied. They meet the door first.', download: 'Could not share that. The link is the front door.' })`. The strings are verbatim, because packs.spec asserts "They meet the door first".
f) Update the header comment at lines 1-4 to mention the copy fallback.

STEP 3. Mechanical de-dup, same behaviour
- src/lib/social/pullShare.js: `export async function sharePull(spec, blob, nav) { return shareOrCopy(blob, spec, nav); }`. pullShare.test.js must pass unchanged.
- src/components/PullShare.jsx: delete the local canPaint and NOTE. Import canPaint and SHARE_NOTES from '@/lib/social/victoryCard', and use SHARE_NOTES where NOTE was. No markup change.
- If review time is tight, this step can be skipped and NightlyShare imports straight from victoryCard. PullShare then keeps its private copies.

STEP 4. New src/lib/social/nightlyShare.js
Pure module. Relative imports only, because e2e imports it under node:
- ../publicCopy.js (PUBLIC_SITE_ORIGIN)
- ../dailyFight.js (liveNightlyStreak, nightlyMilestone, nextNightlyMilestone, nightlyNextLine, NIGHTLY_PARAM, NIGHTLY_NEXT_MAX)
- ./victoryCard.js (shareOrCopy, canvasBlob)
It never receives the modifier, crew or deck, so nothing about the fight can leak by construction.

Copy table (House voice, no exclamation marks; the kicker is the same wordmark pullSpec and victorySpec print):
```js
export const NIGHTLY_SHARE = Object.freeze({
  kicker: 'TERRIBLE TEDDIES', button: 'Share', name: 'Nightly',
  title: Object.freeze({ win: 'Still standing', loss: 'Tapped out' }),
  streakLabel: 'Streak',
  same: 'Same crew, same rules, for everyone that night.',
  footer: 'The rest of the night stayed inside.',
  brand: 'Terrible Teddies', mark: '18+', fileName: 'terrible-teddies-nightly.png',
});
export const MONTHS = Object.freeze(['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']);
export const NIGHTLY_W = 720; export const NIGHTLY_H = 960;
export const NIGHTLY_TITLE_MAX = 16;      // 54px canvas title
export const NIGHTLY_CARD_LINE_MAX = 30;  // label, fight line, best (26-30px)
export const NIGHTLY_SMALL_LINE_MAX = 50; // same, footer (20-24px, shrink loop)
export const NIGHTLY_SHARE_TEXT_MAX = 200; // leaves room for a t.co link under 280
export const NIGHTLY_ARIA_MAX = 120;
```
Do NOT write "same fight": the player brings their own deck and shuffleDeck uses Math.random (GameBoard.jsx:1238-1245). Only the modifier and crew are keyed on the local date (dailyFightFor, 91-97), so the copy says crew and rules.

Functions:
- `nightLabel(key)`: matches /^(\d{4})-(\d{2})-(\d{2})$/ and returns `Nightly, ${Number(d)} ${MONTHS[m-1]}`, or null.
- `nightlyPips(streak)`:
  - n = whole(streak); { night, left } = nextNightlyMilestone(n).
  - prev = n; while (prev > 0 && !nightlyMilestone(prev)) prev -= 1.
  - Return { span: night - prev, filled: n - prev }. Built from the table, so filled + left === span always.
- `nightlySpecFor(record, key, { turn, health } = {})`. Returns null unless key is valid and record.dailyKey === key and dailyResult is 'win' or 'loss'. Otherwise:
  - result = record.dailyResult; streak = liveNightlyStreak(record, key) (the same number the briefing's Streak cell shows); best = whole(record.dailyBest).
  - t = whole(turn) (only if ≥1); h = whole(health) (negatives clamp to 0; a simultaneous lethal counts as a win at 0).
  - line (card) = win&&t ? `Turn ${t}, ${h} health left` : loss&&t ? `On turn ${t}` : ''.
  - headline = win&&t ? `Still standing on turn ${t}, ${h} health left` : loss&&t ? `Tapped out on turn ${t}` : title.
  - streakSentence = win ? `Streak ${streak}.` + (best > streak ? ` Best ${best}.` : '') : (best > 0 ? `Best ${best}.` : '').
  - shareText = [`${label}.`, `${headline}.`, streakSentence, same, `${brand}.`, `${mark}.`].filter(Boolean).join(' ').
  - url = `${PUBLIC_SITE_ORIGIN}/?${NIGHTLY_PARAM}`.
  - aria = `Share this Nightly. ${headline}. ${streakSentence}`.trim() + ' 18 plus.' It starts with the visible label "Share", for WCAG 2.5.3.
  - next = nightlyNextLine(record, key); pips = nightlyPips(streak).
  - Also returns kicker, title, best line (`Best ${best}` or ''), same, footer, mark, shareTitle: 'Terrible Teddies', fileName.
- `nightlyWords(spec)`: every string the sheet, image or clipboard can carry, joined with \n.
- `drawNightlyCard(ctx, spec, w, h)`:
  - Returns false without ctx. Background and frame are copied from drawPullCard.
  - Fixed positions, with the measureText shrink loop from drawPullCard for the long lines:
    - kicker at 88 (22px)
    - label at 140 (30px)
    - title at 200 (54px)
    - line at 290 (28px)
    - streak plaque 380-540 (label 22px at 400, figure 72px at 432)
    - best at 570 (26px)
    - pip row at 630: span squares, 40px each with 12px gaps, filled in brass, rest outline
    - next at 700 (22px)
    - same at 770 (24px)
    - 18+ at 820 (28px)
    - footer at h-120 (20px)
- `shareNightly(spec, blob, nav) => shareOrCopy(blob, spec, nav)`. Re-export canvasBlob.

STEP 5. New src/components/NightlyShare.jsx
Mirror PullShare.
- Props: nightKey, dailyKey, dailyResult, dailyStreak, dailyBest, turn, health, className (default the PullShare ACTION plus btn-glass), onNote (optional).
- `spec = useMemo(() => nightlySpecFor({dailyKey, dailyResult, dailyStreak, dailyBest}, nightKey, {turn, health}), [primitives])`.
- Pre-render effect on [spec]: if canPaint(), draw to a NIGHTLY_W x NIGHTLY_H canvas, then canvasBlob into prepared.current, with a dead-flag guard for StrictMode. The tap must not wait on toBlob, or the share gesture expires.
- A busy ref guards the click. onClick: `how = await shareNightly(spec, prepared.current)`; text = SHARE_NOTES[how] || ''; then onNote ? onNote(text) : setNote(text).
- All hooks run before `if (!spec) return null`.
- Button markup:
  - `<button type="button" data-share-nightly="" aria-label={spec.aria} onKeyDown={ignoreKeyRepeat} className={className}>`
  - Inside it: `<Share2 aria-hidden className="hidden min-[360px]:block h-5 w-5"/>{NIGHTLY_SHARE.button}`
- When there is no onNote, render `<p role="status" className={note ? 'mt-2 text-center text-xs leading-snug text-plush-300' : 'sr-only'}>{note}</p>`.
- No motion, no transform, no backdrop-filter. h-11 meets the 44px target.

STEP 6. src/components/GameBoard/GameBoard.jsx (keep the diff small; this file is hot)
- Import NightlyShare from '../NightlyShare'.
- Add dailyBest to the useGameStore() destructure (597-600).
- After `const won` (2541): `const nightlyShareable = Boolean(daily) && gameOver && dailyKey === daily.key && dailyResult === (won ? 'win' : 'loss');`. The share appears only when the booked night is this fight's result. If another tab booked a different result first, the share is hidden rather than mixing that result with this fight's turn and health.
- Add `const [nightlyNote, setNightlyNote] = useState('');` near the other result state (~779). It is UI state only, never stored.
- In the row (3279-3319), AFTER the Menu button so Tab goes from the focused Menu to Share:
  `{nightlyShareable && <NightlyShare nightKey={daily.key} dailyKey={dailyKey} dailyResult={dailyResult} dailyStreak={dailyStreak} dailyBest={dailyBest} turn={turnCount} health={playerHealth} className={`${ACTION} btn-glass min-w-[6rem]`} onNote={setNightlyNote} />}`
- Do not add flex-wrap: ACTION's md:w-full would stack them.
- After the row's closing div: `{daily && <p role="status" data-nightly-share-note="" className={nightlyNote ? 'relative mt-3 text-xs leading-snug text-plush-300 [@media(max-height:620px)]:sr-only' : 'sr-only'}>{nightlyNote}</p>}`. It sits below the buttons, so it never moves Menu down and adds no height until after a tap.
- Menu keeps data-autofocus. Width check at 320: content is 248px, and 96 + 12 + 96 fits.
- Turn and health are read from live state at render. They are fixed once gameOver is set, and are never stored.

STEP 7. src/components/DailyFight.jsx
- Import NightlyShare.
- In the `sat` branch (56-61), wrap the existing status <p> in a fragment and add `<NightlyShare nightKey={fight.key} dailyKey={record.dailyKey} dailyResult={record.dailyResult} dailyStreak={record.dailyStreak} dailyBest={record.dailyBest} className={`${ACTION} btn-glass mt-3 w-full`} />`. No turn or health: they are not stored.
- Extend the doc comment (lines 9-15): once tonight is sat, the night can be shared.
- The first focus stays on DialogClose.

STEP 8. src/App.jsx (action effect, 645-666)
- Import NIGHTLY_PARAM alongside dailyFightFor at line 40.
- `const nightly = params.has(NIGHTLY_PARAM);`
- Early return becomes `if (!action && !duel && social !== 'room' && !nightly) return;`
- Add `if (nightly) setShowDaily(true);`
- The existing replaceState at 665 strips it. Update the comment at 645-646.
- Daily Rewards and the tutorial already wait for a bare menu (onBareMenu, 775-776), so they do not stack on the briefing.

STEP 9. src/components/SocialHouse.jsx (rider)
- Effect at 85-91: add `code: mine.code` to victorySpec(...).
- In the same effect, after drawVictoryCard, pre-render: `blobRef.current = null; canvasBlob(canvas).then((b) => { if (specRef.current === spec) blobRef.current = b; });`. Add `const blobRef = useRef(null);`.
- Pull 'Dare copied. Send it to someone with terrible judgment.' (line 139) into a module const DARE_COPIED and use it in onCopy.
- onShare (173-181):
```js
const blob = blobRef.current || await canvasBlob(canvasRef.current);
if (!spec || !blob) { setNotice('The card could not be drawn.'); return; }
const how = await shareOrCopy(blob, spec);
if (how === 'shared' || how === 'shared-text') setNotice('Sent. Let them squirm.');
else if (how === 'copied') setNotice(DARE_COPIED);
else if (how === 'download') { saveBlob(blob, spec.fileName); setNotice('Press and hold the card if it did not save.'); }
```
- Import shareOrCopy and drop shareCard if unused.
- No code means no url, so the card falls back to the current download path.
- onSave may use blobRef.current || await canvasBlob(...).

STEP 10. Unit tests (Vitest)

src/lib/social/nightlyShare.test.js (new):
1. Nothing about the night leaves the game.
   - Inputs: 60 consecutive local dates (assert every MODIFIERS id was seen; loop further if not) × win/loss × with and without turn/health.
   - For each, lowercase nightlyWords and assert it contains none of:
     - any MODIFIERS name, flavour or rules
     - the name of any crew in [...CREWS, NAUGHTY_CREW]
     - the name, flavor or description of any card in resolveCrew(crew, ALL_CARDS); note that 'Chuck' and 'Still Standing Sal' are card names
     - any card in ALL_CARDS
     - any TIER_ASIDES line
   - It must not match the EXPLICIT regex copied from pullShare.test.js, and must contain '18+'.
2. Claims against reality.
   - patch = nextDailyRecord({ dailyKey: previousLocalDate(key), dailyResult: 'win', dailyStreak: 2, dailyBest: 2 }, true, key).
   - spec = nightlySpecFor(patch, key, { turn: 7, health: 12 }).
   - spec.streak === String(liveNightlyStreak(patch, key)), and shareText contains 'Streak 3.' and 'Still standing on turn 7, 12 health left.'
   - The loss patch gives 'Tapped out on turn 5.' and 'Best 2.', with no 'Streak'.
   - An open night, a dead streak from two nights ago, or a key mismatch each gives null.
   - Health -3 on a win reads '0 health left'. Turn 0 or NaN drops the turn.
3. Date label: for each m, key = localDateKey(new Date(2026, m, 8)) gives `Nightly, 8 ${MONTHS[m]}`. A bad key gives null.
4. url === `${PUBLIC_SITE_ORIGIN}/?${NIGHTLY_PARAM}` and new URL(url).searchParams.has(NIGHTLY_PARAM).
5. Pips and next line follow the table. For n = 0..100:
   - nightlyPips(n).filled + nextNightlyMilestone(n).left === span
   - 0 ≤ filled < span ≤ NIGHTLY_EVERY.every
   - spec.next === nightlyNextLine(record, key)
6. Budgets and voice, measured with the longest inputs: '2026-09-30', turn 99, health 30, streak 99999, best 100000.
   - title ≤ NIGHTLY_TITLE_MAX; label, line and best ≤ NIGHTLY_CARD_LINE_MAX; same and footer ≤ NIGHTLY_SMALL_LINE_MAX; next ≤ NIGHTLY_NEXT_MAX; shareText ≤ NIGHTLY_SHARE_TEXT_MAX; aria ≤ NIGHTLY_ARIA_MAX.
   - No '!' anywhere. No all-caps word longer than one letter except the kicker, which must equal pullSpec([]).kicker.
7. The "same crew, same rules" claim holds. Two Dates on the same local day give dailyFightFor with equal modifier.id and crew.id, with and without NAUGHTY_CREW.
8. drawNightlyCard paints only public lines.
   - Use a stub ctx that captures fillText, with measureText = chars*size*0.6 read from ctx.font.
   - The painted text includes the title, label and '18+', and no modifier or crew name. Every painted line fits in w-140 after the shrink loop.
   - At least pips.span squares are drawn. A null ctx returns false.
9. shareNightly:
   - With a sheet: the payload carries url and title 'Terrible Teddies'.
   - Without one: clipboard gets `${shareText} ${url}` and the result is 'copied'.
   - AbortError gives 'dismissed' with no copy.

src/lib/social/victoryCard.test.js:
- victorySpec({ code: 'abcdef1234' }).url === challengeUrl('abcdef1234'). With no code, or code 'nope', url is undefined.
- shareOrCopy:
  - A sheet gets the url.
  - With no sheet, copyText receives `${shareTextOf(spec)} ${spec.url}` and the result is 'copied'.
  - No sheet and no url gives 'download' and copies nothing.
  - AbortError gives 'dismissed'.
- SHARE_NOTES has no '!'. canPaint() is false under jsdom.

src/components/DailyFight.test.jsx:
- An open night renders no [data-share-nightly].
- A sat win record { dailyKey: fight.key, dailyResult: 'win', dailyStreak: 2, dailyBest: 4 } renders a button whose text is 'Share' and whose aria-label starts 'Share this Nightly'.
- Stub `Object.defineProperty(navigator, 'share', { value: vi.fn(() => Promise.resolve()), configurable: true })`, then click.
- The payload text === nightlySpecFor(record, fight.key).shareText, url ends '/?nightly', and the text does not contain fight.modifier.name or fight.crew.name.
- A sat loss shows Share too. Clean up the stub in afterEach.

src/components/GameBoard/GameBoard.test.jsx (reuse the concede flow at 198-217):
- A nightly concede renders [data-share-nightly] in the same parent as Menu. Menu still hasAttribute('data-autofocus'), and Play Again is undefined.
- A stubbed share receives text containing 'Tapped out on turn ' and a url ending '/?nightly'.
- Pre-book tonight as a win (useGameStore.setState({ dailyKey: key, dailyResult: 'win', dailyStreak: 3 })), then concede: no [data-share-nightly].
- An ordinary battle's result has no [data-share-nightly].

STEP 11. e2e (Playwright)

e2e/nightly.spec.js. Reuse seed/NIGHT/TONIGHT/LIVE. Import nightlySpecFor from '../src/lib/social/nightlyShare.js', plus MODIFIERS, CREWS, NIGHTLY_PARAM, and NAUGHTY_CREW from '../src/data/naughtyList.js'.

a) A lost sitting shares the date, the result and the best, beside a focused Menu, at the shortest phones. Loop over 320x568 and 375x553:
   1. Set the viewport, seed LIVE.
   2. page.evaluate to stub navigator.share into window.__shared, with canShare = () => false.
   3. Nightly, then Take the seat. Read turn = Number(/Turn (\d+)/ from [data-turn-plaque]). Concede.
   4. The Defeat panel shows; Menu is focused.
   5. Share (getByRole('button', { name: /^Share this Nightly/ })) and Menu are both inside the viewport, have |y diff| ≤ 1, and are ≥44 both ways. No sideways scroll.
   6. Click Share, then poll window.__shared.url === `${PUBLIC_SITE_ORIGIN}/?nightly`.
   7. Text === nightlySpecFor({ dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: 0, dailyBest: SHORT }, TONIGHT, { turn, health: 0 }).shareText. It contains no MODIFIERS name, flavour or rules and no crew name, all looped from the tables.
   8. Run axe (AXE_TAGS) on the settled panel.
b) A sat night shares from the briefing.
   - Seed { dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 4, dailyBest: 6 } and stub share.
   - Open Nightly: there is no 'Take the seat', and Share is ≥44px.
   - Click: text === nightlySpecFor(record, TONIGHT).shareText.
   - Run axe on the sat briefing. Escape returns focus to the tile.
c) /?nightly opens tonight's briefing and leaves the address clean: `page.goto('/?' + NIGHTLY_PARAM)`, the dialog 'Nightly' is visible, and poll that new URL(page.url()).search === ''.

e2e/social.spec.js (reuse the stubs; standing.code is 'abcdef1234'):
d) The brag carries the dare.
   - page.evaluate to stub navigator.share and canShare = () => false.
   - Open Rankings, then The ladder, then click 'Show it off'.
   - Poll window.__shared.url === challengeUrl('abcdef1234'), imported from '../src/lib/social/ladder.js'.
e) Without a sheet, the brag copies the dare.
   - Use `Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })`. A plain delete does not remove the prototype property on Windows Chromium.
   - Stub navigator.clipboard.writeText into window.__copied.
   - Click 'Show it off'. __copied contains the dare url and 'Your move.', and the dialog status says 'Dare copied'.

STEP 12. Verify
- npm run lint; npx vitest run for the files above plus src/lib/dailyFight.test.js and src/lib/social/pullShare.test.js; then the full npm test.
- Run the e2e specs listed.
- npm run build. Check that index.html's modulepreload list is unchanged, and that no nightlyShare, victoryCard or NightlyShare code appears in index-*.js. Only NIGHTLY_PARAM is added to the boot path.
- The PR body says this is virality and retention plumbing, with no numeric lift claimed and no analytics added. Counting shares and ?nightly arrivals needs a new name in productEvents.js's EVENT_NAMES, which is a follow-up for that file's owner.

CLOUD SAVE
- No new initialState field. The plan reads dailyKey, dailyResult, dailyStreak and dailyBest, which are already in the save. Turn and health come from GameBoard's React state and are never stored.
- (a) DEVICE_FIELDS and BOOKKEEPING are unchanged.
- (b) No mount-time store write, so ROLLOVERS is unchanged.
- (c) and (e): nothing new decides or writes. A share sheet hiding the tab triggers only the existing hide-time send and focus rehydrate, and the result panel lives in component state.
- (d) is untouched. normalizeSave is untouched.

## Files
src/lib/dailyFight.js
src/lib/social/nightlyShare.js
src/lib/social/nightlyShare.test.js
src/components/NightlyShare.jsx
src/lib/social/victoryCard.js
src/lib/social/victoryCard.test.js
src/lib/social/pullShare.js
src/components/PullShare.jsx
src/components/GameBoard/GameBoard.jsx
src/components/GameBoard/GameBoard.test.jsx
src/components/DailyFight.jsx
src/components/DailyFight.test.jsx
src/App.jsx
src/components/SocialHouse.jsx
e2e/nightly.spec.js
e2e/social.spec.js

## E2E specs
e2e/nightly.spec.js
e2e/social.spec.js
e2e/packs.spec.js
e2e/a11y.spec.js
e2e/targets.spec.js
e2e/responsive.spec.js
e2e/smoke.spec.js
e2e/meta-screens.spec.js
e2e/door.spec.js

## Backend dependencies
None new. No migration, edge function, RPC, table or api route. Each dependency below is already live, used by a shipped feature:
1) The Nightly result is client-only:
   - dailyFightFor, nextDailyRecord and liveNightlyStreak in src/lib/dailyFight.js.
   - gameStore.recordDailyResult (src/stores/gameStore.js:2232).
   - The persisted fields dailyKey, dailyResult, dailyStreak and dailyBest (gameStore.js:452-455), shipped in PR #83.
2) The Nightly link is the existing front door https://terribleteddies.vercel.app/ (PUBLIC_SITE_ORIGIN, src/lib/publicCopy.js:9).
   - Its link preview is the build-time OG tags from the social-meta plugin (vite.config.js:131), already used by pull shares (pullSpec url, pullShare.js:52; asserted in e2e/packs.spec.js).
   - The ?nightly param is read client-side in App's existing session-gated action effect (App.jsx:645-666).
3) The ladder rider uses challengeUrl (src/lib/social/ladder.js:164) and the shipped /duel/:code rewrite:
   - The rewrite is in vercel.json, pointing at api/duel.js, which calls the challenge_preview RPC from supabase/migrations/20261107130000_social_ladder.sql and renders src/lib/social/duelPage.js. It is already reachable via "Copy the dare" (SocialHouse.jsx:135-140).
   - The player's code comes from the shipped my_social RPC (same migration, line 368) via loadSocial, already shown at SocialHouse.jsx:457.
4) No analytics: productEvents.js and utils/analytics.js are not touched or called.

## Risks
- **GameBoard.jsx is a 4208-line hot file** that several sessions touched today (#83, #85, e4a3789, 9221c4d). Keep the diff to about 15 lines: one import, dailyBest in the destructure, nightlyShareable, nightlyNote state, the button, and the note line. Expect a rebase.

- **Layout trap.** GameBoard's ACTION includes md:w-full (GameBoard.jsx:82-84). With flex-wrap on the result row, Share and Menu would stack at md+ and the panel would grow. The plan leaves the row unwrapped and prints the status note in a separate line below the buttons, via onNote. A NightlyShare placed directly in a wrapping row would also break.

- **Copy accuracy.** The proposal's "Same fight for everyone" overclaims:
  - The player brings their own deck.
  - shuffleDeck uses Math.random (GameBoard.jsx:1238-1245), despite dailyFight.js:80-81's comment about a seeded order.
  - Only the modifier and crew are keyed on the local date.
  The copy says "Same crew, same rules, for everyone that night", and a test pins that dailyFightFor agrees for two times on the same date. The share text names the date rather than "tonight", so a share read the next day or in another time zone stays true.

- **Some share targets drop the link when a file is attached.** Pull shares have the same trade-off today (shareCard sends files plus url). The copy fallback always includes the link. Appending the url to the text is a possible follow-up, but it duplicates the link on targets that honour url.

- **Gesture timing.** The blob is pre-rendered on mount. A tap before toBlob resolves shares text and link without the image (same as PullShare). SocialHouse gets the same pre-render, because its onShare currently awaits canvasBlob inside the click.

- **Canvas text.** Fixed positions with Georgia and serif fallbacks, plus drawPullCard's shrink loop and per-line character budgets, so a missing font still fits. The image's next-payout line is nightlyNextLine, which is already budgeted at NIGHTLY_NEXT_MAX 48.

- **SFW leak guard.** nightlySpecFor never receives the modifier, crew or deck. The unit test still loops MODIFIERS, CREWS, NAUGHTY_CREW, every crew card, ALL_CARDS and TIER_ASIDES, case-insensitive on full names. "Chuck" and "Still Standing Sal" are card names, so the copy must avoid them; the test enforces this.

- **Public reward copy.** The card prints "Win N nights running: ... card packs. N to go." from the live table. It is accurate, carries no odds, and changes automatically if NIGHTLY_MILESTONES is retuned. The pip test fails if a retune breaks the progress window.

- **Mismatched booking.** If another tab booked tonight with a different result, GameBoard hides Share instead of mixing that result with this fight's turn and health. The existing nightly return line still shows.

- **?nightly arrival.**
  - Signed-out visitors see the public landing, then the door, then sign-in. The briefing opens only once a session appears in that tab.
  - An email-confirmation sign-up returning via the email link loses the param. That is acceptable: the link's job is the front door.
  - The briefing holds Daily Rewards and the tutorial back until it closes (onBareMenu), which is existing behaviour.

- **SocialHouse behaviour change.** Without Web Share (desktop Firefox, Linux Chrome), "Show it off" now copies the dare text and link instead of auto-downloading the PNG; "Keep the picture" still downloads. With no deck on the bar there is no url, so the old download path is unchanged.

- **Bundle.** victoryCard, ladder and the data chain become a chunk shared by GameBoard, DailyFight, CardPackOpening and SocialHouse. None of these is on the boot path. App only gains NIGHTLY_PARAM from the already-loaded dailyFight.js. Verify with npm run build that index.html's modulepreload list and index-*.js do not grow.

- **No measurement.** The productEvents.js EVENT_NAMES allowlist belongs to another session, so shares and arrivals go uncounted in this PR. No lift is claimed.

- **Optional de-dup.** Step 3 (PullShare and pullShare onto the shared canPaint, SHARE_NOTES and shareOrCopy) touches the pack reveal. It is covered by packs.spec 'shares a finished pull' and the a11y 'finished pack' test, and can be skipped if review time is short.

## OVERRIDE (from the session that owns analytics; supersedes anything above that conflicts)
- main now includes 9716cc6 (share counting) — the worktree has been fast-forwarded to it. Re-read src/lib/arrival.js, src/lib/productEvents.js and src/lib/social/pullShare.js before editing.
- Count every Nightly share and ladder brag with `trackProduct('share', { surface: 'nightly' | 'ladder', outcome })`, `import { trackProduct } from '@/lib/productEvents'` (static import is fine inside lazy chunks; keep it off the boot path — check with coin.test.js-style reasoning that nothing on src/main.jsx's static import graph gains it). `outcome` is exactly what shareCard/sharePull returned ('shared', 'shared-text', 'dismissed', 'download'), or 'copied' when this code copies a link itself, 'shown' when a link is left on screen, 'failed' when the server refuses. Do NOT edit src/lib/productEvents.js.
- Any link that points at the front door uses `shareLink('nightly')` or `shareLink('ladder')` from '@/lib/arrival' (it adds ?utm_source=share&utm_medium=<surface>), never a bare origin. Links that already carry ?replay=, ?slip=, ?pub= or ?duel= need nothing. If you touch src/lib/social/pullShare.js keep its shareLink('pull').
- Shared text and images carry NO card names, jokes, flavour lines or card art (the pull and ladder share cards are the pattern; the link is the public front door). A Wordle-style result uses neutral glyphs/numbers only.
- Do not edit Shop.jsx, tillWatch.js, productEvents.js, analytics.js, .env, PullShare.jsx or ReplayPlayer.jsx.
