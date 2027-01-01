# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Development Commands

```bash
npm run dev            # Start dev server on port 8080
npm run build          # Production build to dist/
npm run build:dev      # The same build in Vite's development mode
npm run preview        # Preview production build locally
npm run lint           # ESLint check (js,jsx files), zero warnings allowed
npm run typecheck      # tsc over three files only (see below)
npm test               # Run the Vitest suite once
npm run test:watch     # Vitest in watch mode
npm run test:e2e       # Playwright end-to-end suite
npm run ci:local       # Every CI job on this machine (scripts/ci-local.sh)
npm run deploy:supabase  # Apply pending migrations, then deploy the edge functions
npm run art:generate   # Regenerate card art (see public/cards/README.md)
npm run art:fooocus    # Render plates on a local Fooocus-API (docs/ART_DIRECTION.md)
npm run art:inpaint    # Repaint part of an existing plate there
npm run art:manifest   # Rebuild art/fooocus-manifest.json from the catalog
npm run art:monitor    # Live dashboard for an art-generation run
npm run art:thumbs     # Rebuild the card thumbnails and mid-size variants
npm run art:quality    # Score those variants against their masters (SSIMULACRA2)
npm run art:unique     # Check that every bear's art signature is distinct
npm run art:tokens     # Check every art prompt against CLIP's 77-token limit
npm run art:og         # Render public/og-image.jpg (the link preview) and the two install screenshots
npm run art:icons      # Render the favicons, app icons and apple-touch-icon
npm run sounds:battle  # Regenerate the battle clips (scripts/make-battle-sounds.py)
```

`typecheck` is `tsc --noEmit -p tsconfig.json` with `checkJs` and `strict` on,
but `tsconfig.json` lists three files in `include` (`src/lib/network.js`,
`menuKeys.js`, `safeStorage.js`). A new file is not type-checked until it is
added there. `ci:local` runs the CI steps in order (install, lint, typecheck,
build, unit, e2e, e2e-prod, migrations; Lighthouse only with `--lighthouse`)
and takes `--no-install`, `--quick`, `--skip-e2e` and `--step NAME`
(`docs/LOCAL_CI.md`). `deploy:supabase` is described under Deploy and drift
guards.

`art:tokens` needs `pip install 'tokenizers<1'` and is not in CI (it downloads a
model). Run it after editing any `scene` in `src/data/cardArt.js`: CLIP
silently discards everything past 77 tokens, and what it drops is the tail of
the prompt — exactly where the staging and the visual punchline live. The
script pins the text encoding as UTF-8 on purpose; decoding the em-dash each
prompt uses as cp1252 inflates counts by ~4 tokens and invents overruns that
are not there. `art:generate`, `art:manifest` and `cards:catalog` run through
`vite-node`, a dev dependency.

`art:og` and `art:icons` draw from the game itself (index.css's backdrop, the
Baloo 2 wordmark, shipped card art; `scripts/brand/`), photographed in
Playwright's Chromium and encoded with sharp. Re-run them when the wordmark,
the backdrop or those cards' art change. `art:og` renders three pictures:
`public/og-image.jpg` (1200x630; the script fails if it goes over 200 kB, past
what every unfurler accepts) and the two install screenshots the manifest
lists, `public/screenshot-wide.jpg` (1280x720) and `public/screenshot-narrow.jpg`
(720x1280), each held to 280 kB. The alt text of the first lives in
`src/lib/siteMeta.js`. `src/appIcons.test.js` checks every icon index.html and
the manifest declare against the files on disk.

Tests use **Vitest** (jsdom) and live next to the code as `*.test.js`, or
`*.test.jsx` for the ones that render a component (vitest.config.js sets
`esbuild: { jsx: 'automatic' }`, since the source never imports React for
JSX). The suite focuses on the pure, high-stakes logic — the `gameStore`
economy/money paths, `battleUtils` damage math, the opponent AI, the
deck/season helpers, the cloud save's decision table, and a `gemBundles`
guard that fails if any of the six gem price tables (the checkout, Stripe
webhook, CCBill checkout and CCBill webhook functions, the Shop UI and the
analytics value) drift. The edge functions' pure decision modules
(`supabase/functions/**/*.js`) are collected too, since there is no Deno in CI.
Run a single file with `npx vitest run src/stores/gameStore.test.js`. A
throwaway probe suite goes under a dunder directory (`src/__probe__/`):
vitest.config.js excludes `src/__*__/**`, and anywhere else the include glob
collects it into the real run.

A second family of tests pins **claims against reality**, because prose and
data drift apart silently while code keeps compiling. Each derives what it
expects from the live tables rather than restating a number, so retuning the
game fails the build until the copy is retuned with it:
`Tutorial.test.js` (the tutorial must name every ability a card can actually
carry), `abilityNames.test.jsx` (an ability is said by the word its card prints,
`ABILITY_LABELS`, never by the engine's key), `shopCopy.test.js` (no advertising
exclusivity the pack pool does not enforce; BEST VALUE must sit on the cheapest
tier; no hand-written odds — the
store files are scanned, and every odds percentage on a rendered store screen
must come from `PACK_ODDS`), `cosmetics.test.js` (every `exclusive` the Battle
Pass sells must be renderable, or players pay for a no-op),
`supportCopy.test.js` (copy that sends a player to support must come with the
way there, `src/lib/support.js`), `tailwindShades.test.js` (a
class naming a shade the palette lacks generates no CSS and no error),
`csp.test.js` (vercel.json's script-src hash must match index.html's one
inline script, or the loader never leaves), `cacheHeaders.test.js` (the
document and the service worker are `no-cache`, hashed assets are immutable,
nothing whose name is not hashed is, and a missing file is a 404 nobody keeps),
`migrations.test.js` +
`scripts/check-migrations.sh` (the SQL must apply to a real Postgres and the
security properties must hold), `stubs/supabase-stubs.test.js`,
`stubs/realtimeChunks.test.js` and `lib/entryBudget.test.js` (see Code
Splitting), `RapSheets.test.jsx` (every ability a card carries is filed in
exactly one drawer of the tutorial's ability page, under the word the card
prints), `landing/landing.test.js` and `PublicLanding.test.jsx` (every figure on
the front page is worked out from the card list, the house engine and the turn
rules, the drawn fight is replayed on `applyHouseIntent`, and index.html's
`#seo-landing` says the same words), `levelTrack.test.js` (every level reward
stays within reach, and its marks match the SQL), `nightlyPoster.test.js`,
`deckTools.test.js`, `deckCode.test.js` and `deck/deckCopy.test.js`,
`storyCampaign.test.js` and `storyScript.test.js`, and `backRoomClaims.test.js`
and `backRoomReady.test.js` (every row the Back Room offers, and every one its
badge counts, is paid by the store for what it said, once).

The newer ones guard what is easy to drift between two files that must agree;
each is described where its subject is: `utils/bootstrapDrift.test.js`,
`utils/deployScripts.test.js` and `utils/envGuard.test.js` (Deploy and drift
guards); `appWiring.test.js` (what App may call); `purchaseReturn.test.js`;
`_shared/pvpOwnership.test.js`, `pvp/authority.test.js` and `pvp/decks.test.js`
(Pub Brawl); `shortcutReceipts.test.js` and `BarTab.test.jsx` (Store &
progression); the key inventory in `cloudSave.test.js`; `sentry.test.js` and
`sentry.sdk.allowed.test.js` / `sentry.sdk.refused.test.js` (the door and crash
reporting).

For the server's economy (see The server's economy): `houseBattle.test.js`,
`houseBattle.events.test.js` (recording what happened changes no result),
`houseEngine.test.js`, `ladderReplay.test.js` and `houseSim.test.js` (the
replay, its versions, the ghost's deal, and a floor under the new-player Easy
win rate), `GameBoard.rules.test.jsx` (the board's own rules against the same
table), `verify-house-reward/index.test.js`, `engines.test.js` and
`tickets.test.js` beside it (which version a page is dealt, and on which ticket),
`houseDeal.test.js` (a deal is of the fight that was asked for),
`fightLedger.test.js` and `fightBook.test.js` (a finished fight is kept until the
account holds it, and is counted once), `coinGrants.test.js`,
`saveEconomy.test.js`, `gemCharge.test.js` and `stores/gemReceipts.test.js` (the
client's rules, and every order a gem receipt can arrive in) and
`edgeImportGraph.test.js` (`verify-house-reward`'s imports are relative paths
with the extensions Deno loads). Four read the migrations and hold the client's
tables to the SQL: `houseRewardSql.test.js` (a fight's coins and XP),
`ladderRewardSql.test.js`, `coinGrantSql.test.js` (the daily table, the
morning gift, the Doubler's price) and `saveEconomySql.test.js` (the allowance
and `TILL_REACH`), all in `src/lib/`. `scripts/check-migrations.sh` applies
every file and asserts the save economy, the allowance, the battle brakes, the
export and the idle clock against a real Postgres, but it does not call
`apply_verified_house_reward`, `lock_reward_deal` or the daily, morning and
Doubler claims: those bodies are held by the four tests above, which read the
SQL as text. `scripts/house-reward-smoke.sql` looks at a real database, run by
hand once the migration is applied, but only at `apply_verified_house_reward`,
`lock_reward_deal` and `issue_reward_ticket` (who may execute each, and a few
probes of what the first, `record_pack_win` and `sync_battle_result` contain); it
never touches the three claims, whose grants only the text matches of
`coinGrantSql.test.js` hold.

For what a player reads on a control: `Settings.labels.test.jsx` (each of
Settings' controls is named for what it does, and the choice that is in shows).

For Social and Push: `social/hiddenCharacters.test.js`, `AccountData.test.jsx`,
`social/refusalCopy.test.js`, `accountData.test.js` and
`social/inviteNotice.test.js` (Social identity and data export);
`send-push/deliver.test.js`, `push/client.test.js`, `Settings.pings.test.jsx`,
`Settings.signout.test.jsx` and `auth.logout.test.jsx` (Push and sign-out). Five
of them (`refusalCopy`, `accountData`, `inviteNotice`, `push/client`,
`Settings.pings`) read the migrations through `src/lib/migrationSql.js`, a
test-only helper with its own test, so a figure or a switch in the copy is held
to the SQL it describes. A test is the only gate for a claim a document makes:
when a document and a table disagree, the fix goes in the same change as the test
that would have caught it.

End-to-end tests (`npm run test:e2e`, Playwright, `e2e/`; 39 specs, list them
with `ls e2e/*.spec.js`) boot the real app hermetically (fake session seeded in
localStorage, the fake Supabase project and PostHog stubbed or aborted; the
shared boot lives in `e2e/helpers/session.js`, whose context fixture also seeds
the age door's pass in every spec: the `doorPassed` option, default true, is
turned off by `door.spec.js` and the door blocks of the others).

The ones the rest of this file leans on: `smoke` (boot, a full battle turn
including an attack/exhaustion cycle, game over → Play Again,
shop/deck-builder/challenges, nested-dialog Escape, the cross-tab pickup),
`a11y` (axe-core, WCAG 2.1 A/AA, against every screen and dialog; fails on any
violation), `responsive` (no sideways scroll on any screen at 390px; the
menu's header controls on screen and Battle above the fold at 320x568,
360x640 and 375x553; the board fitted at phone sizes; every dialog within a
phone's width; the menu, toasts and the board's "← Menu" clear of an
installed iPhone's status bar), `targets` (every control a finger can meet is
44px either way, measured by what a finger meets rather than the box), `boot`
(BootScreen's escalation and recovery), `board`, `packs`, `battlepass`,
`collection-deck`, `meta-screens`, `money`, `cloud-save`, `password-reset`,
`door` (the first-launch age check, below) and `shell` (Back, titles, focus
between screens, the loader hand-off). The rest are named for the feature they
exercise (`social`, `friends`, `pub-brawl`, `replay`, `nightly`, `party-door`,
`practice`, `retention`, `season-banner`, `season-live`, `back-room`,
`combat-feel`, `card-drag` (a hand card pulled onto the table and a bear pulled
at a target, by mouse and by finger), `result-panel`, `card-art`, `house-rules`, `achievements`, `menu` (no hole in a row of tiles from 320 to
1920, every line the Tonight strip can say measured at 320, each item gone once
done), `house-reward` (a fight dealt
from the server's ticket: the request it sends, a round told in the log and
hurried by pointer and keyboard, leaving mid-swing; the replay itself is left to
the unit tests), `public-meta` (the front page at every phone size, with and
without motion, JavaScript and its lazy half; what a crawler and a link unfurler
read; and the install offer, which waits until a player has played), `platform`,
`polish`, `csp-worker`). `pub-brawl` runs both seats on the real engine
(`e2e/helpers/pubRoom.js`) and holds every stage to axe and 44px itself, because
`a11y`, `responsive` and `targets` do not visit the pub.

Playwright runs them as the `chromium` project, except `house-preview.spec.js`:
that one belongs to the `desktop` and `mobile` projects and runs against a
`vite build` plus `vite preview` on port 8091 which Playwright starts itself,
so a full `npm run test:e2e` also builds `dist/`. The dev-server specs use port
8090 (`E2E_PORT`), and the config bakes in the fake Supabase project and blanks
`VITE_SENTRY_DSN` and `VITE_POSTHOG_KEY`, so a key in `.env` cannot reach them.
A spec that keeps a screenshot for a look writes it through `artifactPath`
(`e2e/helpers/artifacts.js`): Playwright's own per-test output directory, or
under `E2E_ARTIFACTS` when that is set. `src/lib/e2eArtifacts.test.js` fails if
an e2e file names a machine-specific directory or a spec makes its own folders.

Three rules for writing them. **Motion is off by default**: playwright.config.js
sets `contextOptions: { reducedMotion: 'reduce' }`. A bare
`use.reducedMotion` is not a Playwright Test option and was silently ignored,
so for a long time the suite ran with motion on while its comment said
otherwise; a spec that needs motion opts back in with `contextOptions` or
`page.emulateMedia`. **Measure the settled page**: axe composites colours, so
an element caught mid-fade reports a blended colour rather than its resting
one, and an overlap check (a toast over a dialog's controls) is polled
(`expect.poll`) until the entrance has settled, since on a loaded machine the
first visible frame can still be moving. An overlap that persists still fails. **A seeded save is paid what it is owed**: the sign-in pays any
achievement the seed has earned and does not list, so a spec that counts coins
lists it in `completedAchievements`.

CI (`.github/workflows/node.js.yml`, on every push to and pull request against
`main`) calls `scripts/ci-local.sh --step <name>` once per step it runs, so a
laptop and GitHub run the same commands: the `build` job runs
install, lint, typecheck, build and unit that way; `e2e`, `e2e-prod` and
`lighthouse` run install and then their own step; `migrations` is that step
alone. `e2e-prod` reruns the smoke spec against a real `vite preview` of `dist/`
(a prod-only break — chunking, minification, a stale CSP hash — is invisible to
the dev-server run). **One Node, everywhere**: package.json's `engines` names a
single major (24.x), because Vercel builds the site and runs `api/` on the newest
one a range allows. The CI jobs, `netlify.toml` and the documents name the same
one, held by `src/utils/nodeVersion.test.js`: move them together.

`migrations` replays every SQL file against a postgres:16
service container and asserts the resulting grants, then runs
`scripts/check-bootstrap.sh` against what they built, because a migration
Postgres refuses to apply is invisible to every other gate. `lighthouse`
audits the production page a crawler meets against `lighthouserc.json`.
GitHub Actions on this account may be billing-locked (`docs/LOCAL_CI.md`
records that it was; look at the repository's Actions tab for what is true
now): when it is, `npm run ci:local` is the gate that has to pass before a
merge. The script's steps are chained with `&&` and `|| return 1` rather than
left to `set -e`, because bash ignores `set -e` for everything an `if`
condition runs and every step runs inside one; `deployScripts.test.js` holds
that.

## Architecture Overview

### Core Stack
- **React 18** + Vite (SPA, no SSR)
- **Zustand** with `persist` middleware for all game state (localStorage); the
  account keeps a copy of the save (see Cloud save), but the game always plays
  from the local store
- **Supabase** for auth + edge functions + database
- **Framer Motion** for animations, **Howler.js** for sounds, **canvas-confetti** for effects
- **Sentry** (`@sentry/react`) for crash reports and **PostHog** for analytics,
  both lazy chunks behind the age door, and PostHog behind the cookie choice
  too (see Code Splitting)
- **The door, the account and the game are separate chunks.** `src/main.jsx`
  mounts the legal pages, the landing and the door; `GameShell` (the account
  provider and its notices) is a lazy chunk, and the game, `App`, another, which
  the shell renders and the door fetches beside it (see Authentication Flow and
  Code Splitting)

Battle sound effects live in `src/utils/sounds.js`, served from
`public/sounds/` — **never hotlinked**. They used to point at a third-party
CDN, and three of those URLs silently started returning 403, killing four of
the eight sounds with no error anyone could see: a `Howl` that fails to load
does not throw, it just never makes a noise. `sounds.test.js` now fails if a
spec points at an external URL or at a file that does not exist on disk.

The four events that used to share a sibling (`cardPlay`, `heal`, `victory`,
`trap`) have their own clips, made by `scripts/make-battle-sounds.py`
(`npm run sounds:battle`) in the same short, dry pocket as the four originals.

The `Howl` objects are built on first play, never at module scope — Howler
preloads on construction, so an eager table fetched every clip as soon as the
battle chunk loaded, including for players with sound switched off. Each Howl
also carries an `onloaderror` that evicts it from the cache, because Howler
queues every `play()` against a still-loading instance and a clip that never
loads would grow that queue for the whole session. `playSound(name, enabled)`
is the only entry point.

### State Management

All game state lives in `src/stores/gameStore.js`:
- Exports: `useGameStore`, `ALL_CARDS`, `ACHIEVEMENTS`, `DAILY_REWARDS`,
  `SHOP_ITEMS`, `PACK_ODDS` / `PACK_SLOTS` / `rollRarity` (the pack roll),
  `BATTLE_XP`, `getXPForLevel`, `coinsForDuplicate`, `dailyClaimDay`, and for
  the cloud save and the reset: `SAVE_FIELDS`, `STARTING_GEMS`, `FRESH_START`,
  `keptThroughReset`, `normalizeSave`, `creditGems`, `serverCreditAt`,
  `scratchGameStore`
- Key fields: `coins`, `gems`, `gemDebt`, `xp`, `level`, `ownedCards`, `currentDeck`, `totalWins`, `currentWinStreak`,
  `completedAchievements`, `feats`, `fightLog`, and `claimedLevelRewards` /
  `claimedPlaques` / `nailedPlaques` (see Store & progression)
- Daily/weekly challenge stats roll over by date comparison, inline in
  `recordBattleResult()` and in `syncPeriods()` (on the menu's mount and each
  time its clock turns, and on a 60 s tick while Challenges is open); the Battle Pass season in `syncSeason()`
  (from `addXP()` and every pass action, on the menu's mount and clock, and when
  Card Packs or the Battle Pass opens). The cloud save runs the same two on a save
  it has just put in the store
- Three queues, none persisted (`partialize` drops them): `pendingAchievements`,
  `pendingLevelUps` (from `addXP`) and `pendingSeasonDeliveries` (from
  `syncSeason`). App drains each into a toast, deduped by id for StrictMode's
  second pass; the battle's result panel shows its own level-up and takes it
  off the queue (`dismissLevelUp`), so it is never said twice

The store is the single source of truth. Components read via hooks and dispatch
actions; no prop drilling for game state. `DAILY_REWARDS` is declared once, in
`src/lib/dailyRewardTable.js` (pure data with no imports, because the server's
ownership check cannot import the store); the store imports and re-exports that
same array, not a copy. `_shared/pvpOwnership.test.js` pins the identity and
`gameStore.test.js` that no claim changes a row (see Pub Brawl).

`SAVE_FIELDS` is `Object.keys(initialState)`, and everything that copies a
save is built from it: the cloud save, the parked save, the backup. A field
added to `initialState` therefore travels to the account without anyone
remembering to add it — so a field that belongs to this device only goes in
`DEVICE_FIELDS` (`src/lib/saveBinding.js`), and any field with a shape gets a
repair in `normalizeSave`. That runs on a save stored under an earlier persist
`version` (its `migrate`) and on every save taken from the server, the
backup or a parked save.

**Two tabs.** persist serialises the whole partialized state on every `set`, so
tabs last-writer-wins over each other's entire save rather than per field — a
tab holding a stale snapshot reverted everything another had earned on its next
write, and the cloud save would then send that stale save to the account as an
ordinary change. `useRehydrateOnFocus` (`src/hooks/`) re-reads the save on
`focus` and `visibilitychange`, which necessarily precedes any interaction
that could write, and then runs `settlePendingPurchase()` (see Monetization)
so its reconcile lands on the fresh save. When localStorage still holds
exactly what this tab last wrote, the rehydrate is skipped: persist's
rehydrate replaces every array and object with a freshly parsed copy, so
running it as a "no-op" re-rendered every subscriber and changed every
array's identity. The cloud save does its own re-read before each decision
(invariant (e) under Cloud save), since a decision can also start without a
return to the tab (a retry timer, a token refresh, coming back online).
Deliberately *not* the `storage` event: that fires the moment the other tab
writes, which can land mid-render and swap state under a screen being read.
Safe mid-battle — the battle lives in GameBoard's React state, not the store,
and is dealt from a snapshot (see Battle System) — and `e2e/smoke.spec.js` pins
both that and the cross-tab pickup.

A reply that lands in a background tab has no focus event behind it, so
`rehydrateSave()` (`src/lib/saveBinding.js`, skipped on the same own-save test)
is the same re-read for code that writes after an await: `bindSaveToUser` calls
it first, `src/lib/applyServerBalances.js` calls it before it applies a
server balance (`applyServerGems`, `applyPartyDoor`; see Monetization), and
Player Stats calls it between a rename's answer and the write that adopts the
server's spelling or puts the old name back (`PlayerStats.test.jsx` plays
another tab's earnings in while the call is out). **Any
write a late reply makes to the store has this exposure** and goes through
there or calls `rehydrateSave` first. Direct callers of the reconcile actions
remain in `settlePendingPurchase.js`, `PurchaseSuccess.jsx` and
`usePartyDoor.js` (each passes the account its read was made for, where the
save has an owner), and in `DailyRewards.jsx`, which credits the server's daily
and morning purse with `reconcileCoinGrants` when a claim's answer arrives. That
one meets the rule: it notes the account the claim was started for, re-reads the
save when the answer lands (`rehydrateSave`), drops an answer for an account the
save no longer belongs to (the store was wiped for the newcomer, and the purse
is the first account's) and passes the account on, so the store's own owner
check is live. The others run after a focus or an awaited read and carry the
same exposure. A Shortcut's receipt is not one of them: it settles by the amount
it charged (see Store & progression).

### Cloud save

The account keeps a copy of the save (`player_saves`, through
`get_player_save` / `put_player_save`;
`supabase/migrations/20261023000000_cloud_saves_and_rank.sql`, redefined since
by `20261215200000` and `20261222120000`, which make the server correct what a
write stores: see Amounts below and The server's economy).
`src/lib/saveBinding.js` is on the boot path, because binding the store to an
account must happen the moment a session appears; `src/lib/cloudSave.js` (the
decision, the sending, Settings' status) is a lazy chunk, loaded with the
sign-in it serves. App keeps the loaded module in a variable so that sign-out
can stop it synchronously: a stop through a second `import()` raced the
sign-in's own and could land after the start.

**The sign-in order is load-bearing** (App's session effect, re-run on every
session change): `bindSaveToUser(uid)` first and synchronously (a different
account's save is parked if its account has not got it, then the store is
wiped for the newcomer, and a parked save of the newcomer's comes back), then
`ensurePlayerProfile` (independent of the save), then `startCloudSync`, whose
`onSettled` — and only that — runs App's `reconcile()` (the gem balance through
`fetchAndApplyServerGems`, the party door's purse through `applyPartyDoor`, then
achievements already earned through `settlePastAchievements`; App never calls
`reconcileServerGems` itself). The reconcile credits the server's
purchase total above the save's `lastSyncedServerGems` mark, and taking the
account's save replaces that mark with the one matching its gems, so it must see
the mark of the save that will be played: reconciled first, a fresh device
(mark 0) re-credited every gem the account had ever bought. `appWiring.test.js`
pins the order: `reconcile()` is reached from `onSettled` and from the path
where the cloud-save chunk failed to load, and nowhere else.

`decideSync` (rules in order, `cloudSave.test.js` pins each):
1. The account has no save: send this one (base rev 0).
2. The two are the same save: in step.
3. The account's save is one this device already has (last synced at that
   rev, or sent or taken since — the "seen" lineage): send this one.
4. This device has not changed since its last sync and the account has: take
   the account's. The calendar's own changes (`rollForward`) are not changes.
5. This device's save was never synced and holds nothing (no progress past a
   new save and nothing paid for, `isFreshSave`): take the account's.
6. Both changed: keep the one with more progress (`progressOf`: lifetime XP,
   plus a won battle's XP per different card owned, plus one per battle; this
   device's on a tie), let it take over what only grows from the other, and
   keep the other on this device as a backup Settings can switch to.

A decision that takes the account's save (rule 4 or 5, or rule 6 when the
account's has more progress), or keeps a backup (rule 6 either way), says so
in one queued toast, however many refusals it takes to land; an in-step check
or a plain send is silent.

**What the kept save takes over (rule 6)** is `takeOver` in
`src/lib/saveMerge.js`, pure: owned cards, the most stars of each, cosmetics,
the sold flags, a running Doubler, this season's Premium Pass, and achievements.
Coins, gems, XP and packs stay the kept save's own, because both sides earned
theirs from one starting point and a sum would pay it twice. The claim ledgers
follow: a reward the other save took in amounts stays claimable, while a Battle
Pass tile or a login day whose card or cosmetic has just come across is marked
claimed with it, and an achievement the merged save meets is left for the
sign-in to pay, once. Both are brought up to today first (`mergeInto`), or a season
that had turned on one of them alone left the new Premium Pass behind. Nothing is
taken over when `resetCount` differs.
Before it, a card opened on the losing device was in the backup alone, and the
next mismatch overwrote that. A new field that can only grow joins `takeOver`; a
new reward that pays a card or a cosmetic needs its claim carried there.
`BACKUPS_KEPT` (3) saves are kept per account, newest first; a fourth drops the
oldest whose cards the kept save all holds, and a toast says so when none does.
Settings lists them with their time (`useCloudSave`'s `backups`), and switching
swaps, taking nothing over.

Every write is a compare-and-swap on `rev`: a device that is behind is
refused, re-reads, and decides again (three refusals in a row back off).
Changes are sent `PUSH_DEBOUNCE_MS` (3 s) after the last one, and at once as
a keepalive request when the tab hides or the page goes. The client refuses
to send over 48 KiB of compact JSON (`CLOUD_SAVE_MAX_BYTES`); the server caps
at 64 KiB of its own JSON text (PT413), which prints wider. 'unavailable' —
the functions missing (404, PGRST202/205, 42883, 42P01), 42501 refusing the
user's own token (403; a 401 is the anon role, a session that a later
request will have), or an answer of the wrong shape — switches the cloud save
off for the rest of that sign-in: the game is exactly as local-only as it was
before, Settings says "Saved on this device only", and the gems are
reconciled on every session change as they were before cloud saves. If the
chunk itself fails to load, App reconciles and plays the save in hand.

**Amounts: the account holds less than the player.** The server corrects every
upload to what its own ledgers can explain
(`20261215200000_server_save_economy.sql`), and those know battles, purchases,
daily grants and pack receipts. They have never heard of a Battle Pass tile, a
challenge, a level or plaque reward, an achievement or a card's stars. The
client used to lay that answer over the store, which took those rewards away
three seconds after they were earned. So now (`src/lib/saveEconomy.js`):
- **The device keeps its own amounts** (`settleTill`) and gives up only a gain
  no play could make since the last save the two agreed on (`TILL_REACH`, set
  above every reward in the game put together; `saveEconomy.test.js` adds them
  up). The one-off coin rewards stand at 49,495 of its 50,000, so there is almost
  no room for a new one without moving the SQL allowance and it together. The claim dates, the season and the gem books are always its own. What
  the answer can add is a shortcut the server has sold (`SOLD_FLAGS`): a device
  that took the account's save before its own had gone up has paid for one and
  lost it, and that is how it comes back.
- **It remembers what the account's copy lacks** (`shortfall`, in the
  `cloud-synced:<uid>` record), and when it takes the account's save after
  play on another device, puts that back on top (`addShortfall`): never more
  than it still holds itself (`stillOwed`), or what was spent since would come
  back; and after a reset (`resetCount` moved on), only what a reset keeps.
  Rewards the account lacks do not reach a *second* device until the server
  keeps them (`20261222120000_save_allowance.sql`).
- **An older open copy of the game drops what it does not know.** It repairs a save
  against its own fields and tables, so a field added since comes back missing from
  the account after a fight on a device whose tab predates the deploy. When a save
  being taken lacks any of `NEWEST_FIELDS` (`cloudSave.js`; `older` in
  `describeServer`), `droppedByOlderCopy` puts them and the chapters claimed back
  from the last save this device synced, unless a reset came after. A new field
  joins `NEWEST_FIELDS` in the change that adds it.
- **Whose write is on the account is asked of the write, not the content.**
  Every upload carries a `writeId`, noted as seen before it is sent, because
  the server's corrected copy no longer matches the fingerprint of what was
  sent. A page that closes mid-battle never hears its answer: its last sends
  wait in `cloud-sent:<uid>`, and when the server lists one among its `writes`
  (same migration) `landedUnheard` counts it as synced. Without that the
  player was told "Two saves didn't match" and the held rewards were paid
  again. When the same write is there and this device has nothing newer, the
  decision is `keep`: both stay as they are.
- **Bought gems are counted by whoever says so.** A server with the allowance
  migration settles gems and mark together and answers `gems_settled`. The
  older one counts every purchase in the gems but hands back a stale mark, so
  taking its save sets the mark to the balance (`countedGems`). Apply that
  migration before opening the gem till.

Invariants that are easy to break:
- **(a)** A new `initialState` field travels unless it is in `DEVICE_FIELDS`
  or `BOOKKEEPING` (saveBinding.js). See State Management.
- **(b)** Any automatic store write that can run before the first decision (a
  mount effect, a rollover, the sign-in paying backdated achievements) must be one
  `rollForward` reproduces — add it to
  `ROLLOVERS` (cloudSave.js). Otherwise a device that is only behind looks
  like one that moved on: it is told "Two saves didn't match", and on a
  progress tie sends its old save over the account's.
- **(c)** No decision runs while a battle is in play
  (`html[data-screen="battle"]`, `battleInPlay()`) or while the tab is hidden;
  it waits for the battle's result or the tab's return. Mid-battle the
  hide-time send waits too, for GameBoard's pagehide listener (registered
  after cloudSave's) to book the abandoned battle's loss, which is then sent
  by itself.
- **(d)** Gems are reconciled only from `onSettled`, after a decision — never
  beside it (`appWiring.test.js` counts the calls).
- **(e)** `cloudSave` re-reads localStorage (`persist.rehydrate`) before every
  decision, and before noting a sync in a hidden tab (`commitMeta`), so it
  decides on what the tabs last wrote. Drop the re-read and a stale tab's
  copy is the one decided on — and sent to the account as an ordinary change.

The bookkeeping lives in two places on purpose. `cloudRev`, `cloudSyncedHash`
and `cloudSyncedAt` are in the save, so whatever replaces the save (the wipe,
an adopted save) replaces them with it: a wiped save that kept the last
account's rev would look in step with that account's save, and overwrite it.
The rest are localStorage keys beside the save — `terrible-teddies-` +
`cloud-seen` (the lineage; inside the save, a tab holding an old copy would
write old lineage back, since every tab writes the whole save),
`cloud-synced:<uid>` (the last synced save, which rule 4 rolls forward; kept
out so the save does not carry a copy of itself; with it, what the account's
copy lacked), `cloud-sent:<uid>` (sends not answered yet), `backup:<uid>` (the
newest other save, in the shape of the days when there was one, with the ones
before it in its `older`) and `parked:<uid>` (kept whenever the account has not got all of that save).
`resetProgress` keeps the three in-save fields, so a reset
reaches the account as an ordinary change rather than reading as a
never-synced empty save that rule 5 would replace with the pre-reset one.

The server reads the saved copy only to bound a claim: the Pub Brawl ownership
check believes the cards a save names up to a number set by the account's age,
never as proof (see Pub Brawl), and the house fights' deck check reads the same
copy (see The server's economy); both read what `put_player_save` stored, which
is already the corrected one. Rule 5's "nothing paid for" test
(`holdsPaidItems` in `cloudSave.js`) counts what `keptThroughReset` keeps that a
player paid for: gems above `STARTING_GEMS`, Premium and Legendary packs, a
running Coin Doubler, any cosmetic, and **every boolean the reset keeps bar the
`LEDGER_FLAGS` (`firstConvenience`, a record)**, so the Shortcut flags
(`instantOpen`, `decksUnlocked`, `storageUnlocked`, `bonusDeckSlot`) and this
season's Premium Pass count unlisted. A Shortcut's gems are spent, so on a save
never synced its flag is the only sign, and a save whose only sign the test
misses reads as fresh to rule 5 and is replaced by the account's. The key
inventory in `cloudSave.test.js` sets each key `keptThroughReset` returns alone
and fails on a key it was not told about or answered differently from how it was
filed (held, or a record), so a new key is decided on, never defaulted; a paid
item that is not a boolean needs its own threshold.

App holds Daily Rewards and the first-run tutorial until the save is settled
for this sign-in (`saveReady`: the first decision has settled —
`whenFirstDecision(uid)` — or `SAVE_WAIT_MS`, 5 s, has passed with the tab in
view, counted afresh when a hidden tab returns). Before it, a new device
is playing the wiped save `bindToUser` left, and they opened on that. A
device that has never synced this account stays on BootScreen meanwhile, so
neither "Lv 1" nor Battle is offered on the wiped save.

Unit: `cloudSave.test.js`, `cloudSave.firstDecision.test.js`,
`saveMerge.test.js`, and `cloudSave.twoDevices.test.js`, which plays seeded
evenings on two devices that go offline and checks that no card, achievement or
cosmetic is lost and nothing is paid twice. Browser:
`e2e/cloud-save.spec.js`, with the save RPCs stubbed as the migration defines
them.

### Authentication Flow

`src/integrations/supabase/auth.jsx` provides `SupabaseProvider` context. The
`useSupabaseAuth` hook gives `{ session, loading }`. App.jsx gates the game
behind auth: a signed-out player sees the Auth component, or a **practice
hand** (below).

**The page, outermost first.** `ErrorBoundary > OfflineNotice` (a status line for
a device with no network, outside the door and the session), then by address:
`/terms` and `/privacy` render the lazy `LegalPage` alone (`legalKind`: plain, no
door, no session; `vercel.json` rewrites both to `index.html`); anything else is
`FrontOfHouse > DoorGate > Suspense` (fallback `BootScreen`) around the lazy
`GameShell` (`src/components/GameShell.jsx`), which is `SupabaseProvider` around
`ConsentNotice`, `BackendNotice` (online, but the backend is not answering),
`PlatformRuntime` (feature flags, web vitals once analytics are allowed, a
once-a-visit `touch_player_activity`) and a `Suspense` (fallback `BootScreen`)
holding the lazy `App`, or, at `/admin` (`isAdminPath`: the staff desk, which
reads an `admins` row and calls `admin_growth_stats`), the lazy `AdminDashboard`
in App's place. The account client, the store and the game are therefore all
behind the door, and none of them is on the landing's or the door's first paint
(see Code Splitting).

`FrontOfHouse` puts `PublicLanding`, the SFW front page, in front of the
door. The hero (wordmark, line, button, an empty table) is in the entry chunk;
the drawn fight on the table, the three steps, what is in the box and the second
way in are the lazy `landing/LandingTour.js`, which lands in room kept for it so
nothing moves, and the page is whole without it. Once that has come and the
browser is idle, or as the button is pressed or focused, the page fetches the
door's chunk (`warmTheDoor`) and nothing behind it, so the press opens the door
and not a loading screen (a tour that never came warms nothing: a browser that
remembers a failed import would have no door left to show). Its bears are drawn
(`landing/bears.jsx`), never card art, and it names three cards only, picked
because their names are clean (`CAST` in `landing/copy.js`; `landing.test.js` fails
on a fourth). Its title never
wraps, so below lg its size must not have a rem minimum (`public-meta.spec.js` holds
it at 320 and 360 with larger text). A new card, a retuned difficulty or a second
season fails `landing.test.js` until the page and index.html's `#seo-landing` are
changed together. The page stands
there for a device that has not answered it, unless the `public_landing` flag is
off (`feature_flags`, readable by clients and cached; a missing table or row
means on; it is read with a plain `fetch` of the REST endpoint and the anon key,
`featureFlagRequest` in `src/lib/featureFlags.js`, so that the landing does not
load supabase-js; plain http only from `localhost` or `127.0.0.1`, and a build
with no server address asks nobody and does not count as an outage) or the visit is a shortcut (`?action=`) or a recovery link
(`showPublicLanding`, `src/lib/publicPaths.js`). `ConsentNotice` asks the cookie
question once per device (`terrible-teddies-consent`, `src/lib/consent.js`:
anything unreadable is "not yet", never a yes) and leaves analytics off until
Allow.

**The practice hand.** A device nobody owns yet (`practiceGate` in
`src/lib/practice.js`: no `ownerUserId`) is offered a hand before it has an
account. The fight is the ordinary battle and writes the ordinary local save;
signing up adopts that save (`bindToUser` claims a save with no owner), and a
device that already belongs to an account is never offered it, since playing
would change that account's save while it was signed out. The Auth screen warms
the GameBoard chunk when idle for it. `practice.test.js` fails if the starting
coins in the copy drift from `FRESH_START`.

**The sign-in screen** (`Auth.jsx`, parts in `AuthField.jsx`). On a device that
may play the practice hand, "Play a hand first" is the one brass button and stands
above the email field, so the cookie notice never covers the only way in; on a
device that already has an account Sign In leads and the hand is offered below, in
glass. The cookie notice's own two answers are both glass. A refusal is said
beside the password field and scrolled into view, in the words of
`requestErrorText` (the account server's own refusals keep their words; a server
that fell over and a gateway's page do not), and a request with no answer gives
the form back after `AUTH_WAIT_MS` (15 s) while a late yes still signs the player
in. `e2e/practice.spec.js` holds the first and the third
at every phone size.

While `loading` is true the app renders `BootScreen`, and that gate is longer
than it looks. Every returning player's stored access token has expired — they
last an hour — so restoring a session means a network refresh, and when the
backend is unreachable supabase-js retries with a back-off before giving up.
Measured: 8 requests over ~50 s, then the login screen. It does recover on its
own if the network returns mid-retry, so waiting is right; what BootScreen adds
is that the wait stops being silent (a hint at 6 s, a Reload button at 20 s).
BootScreen also covers the wait for the account's save on a device new to the
account (see Cloud save), as one gate, so its hint and Reload count the whole
wait. `e2e/boot.spec.js` pins both the escalation and the recovery. BootScreen
is imported statically on purpose — a chunk for it would be a round-trip in
front of the screen whose job is covering a round-trip.

**A database call gives up after 15 s.** The client is made with
`fetchWithDeadline` (`src/lib/restDeadline.js`) as its `global.fetch`:
`/rest/v1/` and `/auth/v1/logout` are aborted at `REST_TIMEOUT_MS`, body
included, or sooner by the caller's own signal, and every other request (a token
refresh above all, whose retries BootScreen waits out, and the edge functions) is
passed on as it came. Nobody waits on a board or on "Signing out…" for ever, and
the caller hears an ordinary failure with status 0, which says nothing about
whether a write landed. What a player waits on longer than that is the token
refresh in front of the call, so anything with a shorter promise to keep (a pack,
the daily claim) races its own clock.

Password reset: "Forgot password?" (`ForgotPassword`, lazy from `Auth.jsx`)
asks Supabase for a link back to the page's own origin. `src/lib/authLanding.js`
reads what the page load arrived with **at module load**, before supabase-js
consumes the recovery tokens and clears them from the URL (it raises no event
at all for a refused link). A recovery landing makes `SupabaseProvider` render
the lazy `PasswordRecovery` *in place of* App, not over it, so the game never
boots underneath with Daily Rewards and the menu wanting the keyboard; the
panel survives a reload of its tab (sessionStorage, for the hour the link's
session lasts). Supabase's Site URL, redirect allow-list and SMTP must be set
for any of it to work (DEPLOYMENT.md, "Auth: Site URL, redirect URLs and
email").

**Signing out** ends this device's session only (`signOut({ scope: 'local' })`;
supabase-js ends all of the account's without it, which is what deleting the
account wants). It releases this device's push subscription first (see Push); the
provider waits at most `LOGOUT_RELEASE_MS` (4 s) for it. An error from `signOut`
is not a session: with the server out of reach supabase-js answers one and drops
the session all the same, so Settings asks `getSession` before it says "You are
still signed in" (`Settings.signout.client.test.jsx`, on the real client).

### The door: the first-launch age check

A device with no answer yet meets Bouncer Bruno before anything of the game (the
SFW landing aside, see Authentication Flow): a steel door, a slot framing his
shades, an amber neon sign and a labelled "Date of birth" group of three selects
(Day, Month, Year). It is a **courtesy gate in the fiction, not age
verification**, and no copy claims otherwise. `main.jsx` is `ErrorBoundary >
OfflineNotice > FrontOfHouse > DoorGate > GameShell > App` (the account
provider and the game sit behind the gate); the motion setting is inside App
now, and the door carries its own.

- **`src/lib/door.js`** is pure (no imports, no React, so the e2e helper can
  import its key). One localStorage record per device,
  `terrible-teddies-door = {"v":1,"state":"pass"|"declined","at":<ms>}`; anything
  it cannot read, another version, or a throwing storage means "ask", never a
  free pass. **A decline wins wherever it is found** (storage or memory), a pass
  re-reads before it writes so it cannot overwrite one, and a second tab
  showing the door turns itself away when another declines. With storage
  blocked the answer lives in memory for the page. The date of birth is chosen
  on the three selects (a day the month or year does not have, such as 31
  February, is dropped from the choice), compared and dropped: never stored,
  logged or sent (`checkDateOfBirth`: a real calendar date from 1 January 1900
  to today, compared on the player's own calendar day, so a Brisbane morning is
  not read as the day before; 18 or over is `in`, under is `under`, a birthday
  that is today is let in with no follow-up question, and anything else is
  `invalid`, which the door says in place and which never declines). The button
  stays disabled until all three are chosen.
- **`DoorGate.jsx`** (static, on the boot path) has four states: ask, opening,
  pass, declined. A pass renders its children and nothing else, and only a
  device with no answer fetches the lazy `TheDoor` chunk (BootScreen is its
  Suspense fallback). The declined screen is drawn by the gate itself
  (`DoorDeclined.jsx`: plain, `role="status"`, verbatim, nothing to press, no
  retry), so a declined device never fetches the door and a failed chunk cannot
  strand it on the crash screen. The door is deliberately not inside a
  DialogErrorBoundary: a dismissible notice would be a way in.
- **What it holds back**: nothing of the game mounts (no sign-in, no Daily
  Rewards, no tutorial), and **PostHog and Sentry start only after a pass**
  (`startPostHogAfterBoot`, `initializeSentry`): asked for in the `useState`
  initializer for a stored pass, so a first-render crash is still reported, and
  in an effect for a first-ever one (when PostHog then loads is under Code
  Splitting). `captureSentry` drops every error until `initializeSentry` has
  run, because `ErrorBoundary` sits outside the door and a device that was
  turned away would otherwise report itself. What it does *not* hold back: the
  account client and the game's code. `GameShell`, the `supabase` chunk it
  imports and `App` are fetched once the door is here, and at once for a device
  that has passed, so supabase-js restores or refreshes a stored session at
  import then, before the answer. `?action=` and a password-recovery link
  survive the door (authLanding and supabase-js read the address at module load;
  a recovery landing also writes its resume marker then, so a reload at the door
  still shows the set-password panel). The crash screen's "Clear Data" keeps
  the door record (`ErrorBoundary.handleClearData`).
- **The shell and the game are two chunks behind the gate, fetched together.**
  At the door (state `ask`, never under test) DoorGate starts fetching
  `GameShell` and `App` (`warmTheGame`) as soon as the door's own chunk has
  settled, never beside it, so both are usually parsed before the
  swing ends; a stored pass starts the same two fetches as DoorGate itself is
  evaluated (not under test either). The shell still renders `App` itself, but
  left to ask for it only then, the answer at the door waited on a second round
  trip (`e2e/door.spec.js`, "no ceremony at all", holds the hand-over to 700 ms).
  A declined device fetches none of the door, the shell and the game, and the
  public landing, which stands in front of all of this, fetches the door alone.
  DoorGate draws a door it already holds directly (`doorInHand`): `React.lazy` is
  a tick behind even then, and that tick is a loading screen.
- **SFW until let in.** DoorGate sets `html[data-content]` before its children
  render (`contentMode`): `nsfw` only for a pass, `sfw` for the landing, the
  swing, a decline, the legal pages and the staff desk. While it is `sfw`
  `TeddyCard` holds card art back (`heldBack`), and DoorGate warms the door's
  chunk only, never the art: a cropped bear portrait is still a card from the
  adult set.
- **No brass on any answer**: every button on the door is `.btn-glass`, so none
  lights the answer it wants; every control (the three selects included) is 44px
  or more, takes `ignoreKeyRepeat` and `useArmedAfterOpen` (the double-tap that
  launched the app cannot answer), and a second tap on an answer is ignored; only
  an explicit "under" verdict declines. All its copy is `DOOR_COPY` (budgets in
  `TheDoor.test.jsx`); the content line is `CONTENT_NOTICE`
  (`src/lib/contentNotice.js`), which the door, the sign-in screen and the
  tutorial all print: `contentNotice.test.js` fails if any other source file
  spells the descriptor out.
- **The bar clock**: `src/lib/barClock.js` is a pure table (`BAR_CLOCK`, six
  parts of the night keyed on `getHours()`, so DST cannot skew it) that drives
  the Battle button's subtitle (on every screen size) and `NeonSign`, a
  decorative hung sign on the menu (aria-hidden, drawn from lg up; below lg the
  Battle line is the clock). Read on mount and on `visibilitychange`, no timer;
  only the last-call sign idles with a flicker. `e2e/responsive.spec.js` loops
  over the table itself at 320px, so any line dropped into a row is measured.

### The shell: Back, focus, safe areas

Navigation is React state (App's `currentScreen` and dialog flags), not URLs,
so the whole game was one history entry and the system Back left it — from an
open dialog, from the middle of a battle. `src/lib/historyGuard.js` keeps
**one** guard history entry for every open layer: `holdBack(onBack)` registers
a layer and returns its release, and Back goes to the top one. `useDialog`
holds Back for every dialog (in the same order as its Escape stack, so the two
agree on the top), App holds it for each screen but the menu (through the
Deck Builder's, GameBoard's and Pub Brawl's `requestLeave()`, which ask before dropping
unsaved deck edits — a deck that is neither the battle deck nor a saved one —
or a live battle), and `DialogLoader` holds Back and Escape
for a dialog whose chunk is still in flight, so giving up on the spinner
closes the dialog it stands for (after 6 s it also shows a "Not now" button,
over a screen as well as a dialog; never while a payment is being checked). One entry, never one per layer: per-layer
entries broke on stacked layers (one layer's `history.back()` popstate closed
the next) and raced pushes against pending backs. Leaving the page from a
guard (the Shop's redirect to a checkout) replaces the guard through the
Navigation API, so Back from the checkout lands on the game. A dialog opened
with no user gesture (Daily Rewards by itself) may not hold Back in Chrome,
which skips such entries.

`useDialog(onClose)` is the dialog contract: focus in on open (the first
control, or the one marked `data-autofocus`, as Play Again is), Tab trapped,
Escape and Back to the top dialog only, focus restored on close, and `html[data-dialog]` set while any is open (index.css
moves toasts off the dialog's controls). `src/lib/screenFocus.js`'s
`focusWhenReady` does the same between screens: onto the new screen's `h1`
(`[data-screen-root]`), or back on the menu onto the tile it was left by
(`[data-dest]`) — only when the focus has been lost, never taken from where
the player has put it, and not while a dialog is open. The ladder
(`SocialHouse`) opens and closes only through `useSocialDialog` (`src/hooks/`):
a dare, a room link or a brawl's receipt is news for one opening, so closing it
forgets what it was opened for. A receipt goes only once the ladder has drawn it
(`noteReceiptShown`): one whose ladder failed to load, or was closed while it
was still counting, waits for the next opening. It is shown only to the account
whose brawl it was: one still unread, or not in yet, when that account signs out
is dropped. `document.title`
follows the screen (`SCREEN_TITLES` in App).

index.html opts into `viewport-fit=cover` with a black-translucent status bar,
so on an installed iPhone the clock, notch and home indicator sit over the
page. `src/lib/safeArea.js` holds the padding that clears them: **every
dialog scrim uses `SCRIM_PAD`** (the pack reveal adds `SCRIM_PAD_NARROW`
below 360px), the Collection and Deck Builder use `SCREEN_PAD`, the menu
`MENU_PAD`. They are utilities written out in full, not a rule in
`.dialog-scrim`, because a material's padding would lose to the scrim's `p-*`
utility and Tailwind only generates classes it can read whole. Sticky chrome
(the Collection's filter strip, the deck bar) keeps a keyboard-focused card
clear of itself through `src/lib/keepClear.js` — never page-level
`scroll-padding`, which also moved the page for the sticky chrome's own
controls.

A screen's top edge is `var(--top-room)`, not the inset itself: index.css sets it
to `env(safe-area-inset-top)`, and `BackendNotice`, the outage line across the top
of the page, writes its measured height there while it is up, so "← Menu" and the
menu's header start below it instead of under it. **A new control at the top of a
screen is placed from `--top-room`.** Two things are not: a dialog's scrim, which
opens over the line, and the battle board, which is played without it (as without
the cookie bar), because at 375x553 its rows are already as small as they go. The
Pub Brawl table has the room and gives it. `OfflineNotice` sits at the foot and
takes no taps. `e2e/platform.spec.js` and `pub-brawl.spec.js` hold all of it.

The manifest's shortcuts arrive as `?action=battle|shop|rewards`, and a ping's
tap as `?social=room` (App reads and strips both once signed in: `settledAddress`
in `src/lib/arrival.js` takes out every word the app has acted on and keeps the
`utm_*` campaign tags, which PostHog reads off the address when it starts, and
that can be after this). A friend's
invite arrives as `?friend=<code>`, read before any effect strips the address and
redeemed for the first account that signs in after it (`useFriendInvite`,
`src/hooks/useFriendInvite.js`; see Social identity and data export).

**A deploy under an open tab.** Chunk names are hashed and the old ones are gone
after a deploy, so a lazy import in a tab that predates it fails. `lazyRetry`
(`src/lib/lazyRetry.js`, see Code Splitting) asks whether the site answers and
asks for the file once more, and marks what still will not come `reload`: the
notice (`DialogErrorBoundary`) then offers Reload, and a reload is never taken
without a press, because a reload books a live battle's loss, drops an unsaved
deck and forfeits a Pub Brawl match, whose state lives in the page, and the notice
can stand over a payment being checked. (An earlier version reloaded by itself on
Vite's `vite:preloadError`, where that cost nothing; it also reloaded a page whose
connection had only dropped, into the browser's offline page, and was taken out
for this.) `ErrorBoundary`'s Try Again cannot recover a failed lazy import. The
document itself is never cached (`/` and `/index.html` are `no-cache` in
`vercel.json`, which `cacheHeaders.test.js` holds, and in `netlify.toml`), so a
reload after a deploy asks for the new chunk names. A header rule sees the
address, not the status, so a missing `/assets`, `/cards` or `/sounds` file would
go out with that folder's cache time, a year for a hashed name. The last rewrite in
`vercel.json` sends it to `api/missing-asset.js` instead (404, `no-store`; a file
that exists is served before any rewrite, and a function's own `Cache-Control`
wins): keep it last. The Netlify preview has no such function, so `/assets` has no
cache rule there.

**No network at all.** `public/sw.js` answers a navigation that cannot reach the
site with its own page (200, `no-store`, nothing cached), drawn at the address that
was asked for. It reloads that address, never `/`: a friend's link or a dare
opened with no signal has to survive. It does so by its button, on the `online`
event, and when the site answers the `HEAD` it sends every 5 s while in view,
because a weak signal never raises that event (`src/swOffline.test.js`, and
`house-preview.spec.js` with a real worker).

**A ping's tap.** `public/sw.js` answers `notificationclick` by posting
`{ type: 'open-url', url }` to the first open window and focusing it, and opens a
window only when none exists. The page decides (`tapOpensRoom` in
`src/lib/notificationTap.js`): this origin, `?social=room` only, never while the
screen is `battle` or a Pub Brawl is being played. **Nothing navigates or reloads a window from a worker
message**, because a reload mid-battle books a loss.
`src/swNotificationClick.test.js` runs the real `sw.js` in a vm and
`appWiring.test.js` pins App's side.

### Toasts

`src/components/ui/use-toast.js` shows **one toast at a time**
(`TOAST_LIMIT = 1`): they share one spot, and two covered what was under them
twice over. Two kinds share it:
- **Feedback** (the default: "Not enough energy!", "Deck Saved!") shows at
  once and replaces whatever is up, and is assertive to a screen reader
  (Radix `type: 'foreground'`): a rule refusing a move must be heard now.
- **Announcements** (`queue: true`: achievements, level-ups, season
  deliveries, cloud-save and late-payment notices, and a refused Binder space,
  which the store raises when the account answers short) wait their turn, stay
  up for `readingTime(title, description)` (55 ms a character plus a second,
  4–10 s), and are polite (`'background'`). One that feedback interrupts goes
  back to the front of the line and is shown again whole. **They wait out a
  fight**: while `html[data-screen="battle"]` is set nothing queued comes on, and a
  MutationObserver (`watchFights` in use-toast.js) lets the line go when the
  fight ends or is left. One that the board takes down (a fight starting under it,
  the spot cleared) goes to the **back** of the line, and one that had been up for
  2 s (`HEARD_MS`) is not said again: in front, the same one came back after every
  fight for a player quick on Play Again, and nothing behind it was ever seen.
  App empties the line when the account it was about goes (`clearAnnouncements`: a
  sign-out, or another account taking the session over). Feedback is never held. Pub Brawl does not set that
  attribute, so nothing is held there. `gameStore.js`
  imports this module, so a test that mocks `@/components/ui/use-toast` with a
  factory must create what the factory reads with `vi.hoisted`
  (`BattlePass.test.js`), or spread `importOriginal()` as
  `shortcutReceipts.test.js` does.
- `dismiss()` with no id clears the spot and holds the line for
  `CLEAR_HOLD_MS` (1.5 s). GameBoard does this at every turn boundary, as it
  asks whether to leave and at game over. It never empties the line: it once
  did, and discarded every achievement a battle earned, since they are raised
  in the same moment as the game-over clear.

Placement (index.css, in the layer): on a phone **no toast takes a tap**
(`pointer-events: none` below 640px) — the list runs over each screen's
"← Menu", and a tap there focused the toast, which pauses its timer, so the
toast stayed up and the control under it stayed dead; F8 still reaches it.
Over a dialog (`html[data-dialog]`) the toast goes to the top-left corner,
the one place every dialog keeps clear of controls; on a phone it stops
4.75rem short of the right edge to clear the 44px `DialogClose`, and from sm
it is 21.5rem wide. Its budget there is a **one-line title** and two lines of
description above the first control under a dialog's header (the tutorial's
step bar at 320 is the highest), which is why App titles a season's delivery
"Season N rewards" and why that toast opts into `toast-clamp`; a longer title
has to be measured against `e2e/meta-screens.spec.js`. Escape over a dialog
closes the dialog only and the toast plays on (`leaveEscapeToDialog` in
toaster.jsx); a toast reached with F8 takes Escape itself, and the focus goes
back where F8 took it from. Over a battle's result (`html[data-result]`) that
corner is the headline, so below 1136px the toast stands on the panel's foot,
while the result is the only dialog open: `html[data-dialog]` is the count of open
dialogs, and a replay over the result puts the toast back in the corner. On the
battle board toasts sit on the measured centre line on phones and in the log
column from md (see Battle System); on the Deck Builder
(`html[data-screen="deck"]`) they lift clear of the deck bar between sm and
lg, and further while `html[data-deck-undo]` is set, when the bar carries a line
with Undo in it.

### Monetization

**Two tills behind one switch.** Gems are sold through Stripe Checkout or
CCBill FlexForms, and the shop sells through neither until the build and the
server both say so:
- **Browser:** `VITE_PAYMENT_PROVIDER`, read by `paymentProvider()`
  (`src/lib/paymentProvider.js`): `ccbill`, `stripe`, or anything else, which
  is `'none'` and is the default. `'none'` shows "Gem shop opening soon" and
  never a button that cannot take payment. `checkoutFunctionName()` maps the
  provider to the edge function (`ccbill-checkout` or `create-checkout-session`)
  and `redirectToCheckout(bundleId, functionName)` in `src/utils/stripe.js`
  calls it with the player's JWT (`redirectToStripeCheckout` is the old name,
  kept as a wrapper). `PAYMENT_PROCESSOR_LABEL` is the one place a processor is
  named in copy, and the Privacy page takes its processor from it, so it cannot
  name one while the shop sells through the other. The closed shop's
  "tell me when it opens" record is `src/lib/tillWatch.js`: one localStorage
  key beside the save, never in it. `.env.example` records why production is
  meant to use CCBill: Stripe's rules ban this game's explicit content.
- **Server:** the secret `PAYMENT_PROVIDER`. `create-checkout-session` answers
  503 `{"error":"Gem shop opening soon"}` unless it is exactly `stripe`
  (trimmed, any case; `stripeCheckoutRefusal` in `checkoutGuards.js`), and the
  gate runs before auth and the rate limit. `stripe-webhook` is deliberately
  not gated, so a payment taken before the switch is still fulfilled or
  reversed; a test pins that. The two flags are independent: a build can show
  the till while the server refuses, and the Shop and `StarterOffer` then toast
  "Checkout Failed". Deploying this version of `create-checkout-session`
  closes the Stripe till until the secret says `stripe`, so if Stripe is
  taking payments, set the secret first.

**CCBill** (`supabase/functions/ccbill-checkout/` builds the FlexForms address
from the server's price table through `flexforms.js`, pure and tested, so the
browser never sends a price; `ccbill-webhook/index.ts` with its decisions in
`webhook.js`; the setup is `docs/payments-ccbill.md`):
- **The go-live gate** is boxed at the top of `ccbill-webhook/index.ts` and of
  the doc, and must not be argued around. The digest CCBill sends is
  `MD5(subscriptionId + "1" + salt)`: it covers the subscription id and nothing
  else, so a buyer holding one approval digest could post a sale for any account
  and any bundle. **The till** (the FlexForm promoted to live, or a web build
  with `VITE_PAYMENT_PROVIDER=ccbill`) **stays shut until** either (A) CCBill's
  own DataLink lookup confirms the billed amount (**not built**), or (B)
  `CCBILL_WEBHOOK_IPS` is set and the address header has been proved against the
  real platform end to end, over IPv4 (a forged request refused, a CCBill test
  post accepted: "Prove the address header" in the doc).
- **The salt is not the till.** Without `CCBILL_SALT` `ccbill-checkout` answers
  503 and the webhook 500, and the proof cannot run, so the salt goes on once, in
  one command with `CCBILL_WEBHOOK_IPS` and `DENO_ENV=production`, immediately
  before the proof's first post to the real function, while the form is not live
  and the build is not on `ccbill`. Where the comment at the head of `index.ts`
  still says "do not set `CCBILL_SALT`" until A or B, follow the doc: B cannot
  be met otherwise.
- `webhookConfigProblem({ salt, allowlist, env })` makes the function answer
  500 "Webhook not configured" (the problem goes to the log) without
  `CCBILL_SALT`; without `CCBILL_WEBHOOK_IPS` when `DENO_ENV` is `production`;
  and **in every environment** when a list is set and any entry is not an IPv4
  address or an IPv4 block `address/1-32` (`ipEntryValid`: no `/0`, no trailing
  slash, no IPv6, no hostname), rather than skip it. A list once set fails
  closed, and a caller whose address reads as IPv6 matches nothing (403). The
  caller's address is read from one header, named by `CCBILL_WEBHOOK_IP_HEADER`
  (default `cf-connecting-ip`), taking the right-most hop (`clientIpFromHeaders`):
  never `x-real-ip` and never the left end of `x-forwarded-for`, which the caller
  writes. Which header the host overwrites is a fact to measure, not assume.
- A sale is fulfilled on `NewSaleSuccess` after the amount and currency match
  the server's table; `Refund` (full amount only), `Chargeback` and `Void`
  reverse through `reverse_gem_purchase`. CCBill has no restore path: unlike
  Stripe, a reversal there stays until someone restores it by hand.
- `20261212110000_one_purchase_per_payment_reference.sql` makes
  `purchases.payment_intent` unique (a partial index, NULLs excluded). For
  CCBill that column holds the subscription id and `stripe_session_id` the
  transaction id, so one captured digest used to mint a credit per fresh
  transaction id; now a second row for one reference fails 23505 and the
  webhook answers 500. It does not make a forged post safe (one credit at any
  bundle the forger names is still one credit), which is what the gate is for.
  The migration refuses to apply over existing duplicates and names up to
  twenty; look first with
  `SELECT payment_intent, count(*) FROM purchases WHERE payment_intent IS NOT NULL GROUP BY 1 HAVING count(*) > 1;`
  (it must return no rows).

**Stripe** (`create-checkout-session/` and `stripe-webhook/`), off unless both
flags above say otherwise:
- `supabase/functions/create-checkout-session/` — creates the Stripe session,
  verifies the JWT, validates the origin
- `supabase/functions/create-checkout-session/checkoutGuards.js` — its
  security decisions, pure and tested: origin allowlisting (exact match only —
  `success_url` is built from it, so a prefix comparison would turn a completed
  checkout into an open redirect), own-property bundle lookup (a bare
  `TABLE[id]` returns a truthy function for `constructor`/`toString`, sails past
  the `!bundle` check and prices the session from `undefined`), the
  one-per-account refusal and the provider gate. The gem table itself
  deliberately stays in `index.ts`, because `gemBundles.test.js` regex-parses
  it from there to guard price drift across all **six** tables: the
  `GEM_BUNDLES` of `create-checkout-session`, `stripe-webhook`,
  `ccbill-checkout` and `ccbill-webhook` (all four must be identical),
  `src/components/Shop.jsx`'s tiles and offers, and
  `src/utils/purchaseAnalytics.js`'s `BUNDLE_PRICES` (the revenue event's value).
  The server tables are the only prices; `GEM_BUNDLES` includes
  `starter_bundle` (one per account, below).
- `supabase/functions/stripe-webhook/` — handles `checkout.session.completed`
  and credits gems via `fulfill_gem_purchase()`, which records the purchase
  and credits it in one transaction (a failed credit rolls the row back, so
  Stripe's retry re-runs cleanly; a second delivery of the same session
  answers `duplicate`) and, for a one-per-account bundle, takes a per-account
  advisory lock and raises `PT409` for a second one.
  It also reverses on `charge.refunded` (full refunds only) and on
  `charge.dispute.created` / `charge.dispute.updated` /
  `charge.dispute.funds_withdrawn` — but only for a dispute status that means
  the money is gone (an allowlist: `needs_response`, `under_review`, `lost`,
  `charge_refunded`). A `warning_*` status is an inquiry Stripe takes no money
  for, and `won` must never reverse: Stripe reports a dispute resolved in our
  favour as an ordinary `updated`, and the original "anything not warning_*"
  rule debited customers for winning. `updated` matters because an inquiry
  that escalates into a real chargeback is reported as an update, not a second
  `created`. `charge.dispute.closed` (won)
  and `charge.dispute.funds_reinstated` put the gems back via
  `restore_gem_purchase()`; without them a reversal is permanent, since
  fulfillment is idempotent on `stripe_session_id` and cannot re-credit.
- **A reversal and its restore are symmetric.** `reverse_gem_purchase` clamps at
  the buyer's balance (gems already spent on server-recorded Shortcuts are not
  there to take) and writes what it actually took to `purchases.gems_reversed`;
  `restore_gem_purchase` gives back exactly that
  (`20261212110100_restore_what_was_reversed.sql`; a NULL figure, a purchase
  reversed before the column existed, restores the whole bundle). The balance
  row is locked before it is read, so a Shortcut bought at the same moment
  cannot slip between the read and the debit (an overlap section of
  `scripts/check-migrations.sh` pins the locks). A dispute won for a sale whose
  account is gone (`purchases.user_id` is ON DELETE SET NULL; `delete_my_account`
  keeps the sale) skips the balance write and answers `restored`; it used to
  raise 23502, so the webhook answered 500 and Stripe retried for days (an
  in-place edit of `20261212110100`: see Deploy and drift guards).
- `supabase/functions/stripe-webhook/eventRouting.js` — the decision layer
  (which event means fulfil / reverse / restore / ignore), extracted as pure JS
  with no Deno or network imports so Vitest can reach it. `vitest.config.js`
  includes `supabase/functions/**/*.test.js` for exactly this. Four separate
  money bugs have lived in those few branches — disputes reversed
  unconditionally, no restoration at all, restoration accepting refunds, and the
  inquiry-to-chargeback escalation unhandled — and every one was a wrong answer
  to a question with no side effects, which is to say unit-testable. Add a
  branch here, add a case to `eventRouting.test.js`; there is no Deno in CI, so
  this is the only gate that covers it.
- **One Starter Gem Pack per account** (`ONE_PER_ACCOUNT_BUNDLES` in
  `checkoutGuards.js`, mirrored by `one_per_account_bundle()` in SQL;
  `checkoutGuards.test.js` fails if the two lists drift). Three layers, from
  `20261023000100_one_starter_per_account.sql`:
  1. `create-checkout-session` refuses (409 `already_purchased`) once the
     account's purchases hold one (`completed` or `disputed`). The Shop reads
     the account's rows by the same rule (`holdsBundle`) and shows the offer as
     Claimed, with no Buy button.
  2. Purchases only show a payment once it is fulfilled, so a buyer with two
     starter checkouts open could pay both. `checkout_holds` records the
     account's open starter session (service role only; no client role can
     touch it). While Stripe says it is `open`, the function hands back that
     same URL; `complete` answers 409; `expired`, or unknown to Stripe, is
     replaced. Starter sessions get `expires_at` 31 minutes out (Stripe's floor
     is 30), so an abandoned one frees up quickly. Two requests racing both
     create a session; the hold's primary key lets one record it, and the
     other expires its own (never handed out) and returns the winner's.
  3. The airtight one: `fulfill_gem_purchase` takes a per-account advisory
     lock and RAISEs `PT409` (`one_per_account_already_held`) for a second
     starter. The webhook (`stripe-webhook/duplicateRefund.js`, pure and
     tested) recognises it, refunds the whole payment through Stripe
     (idempotency key per session; `charge_already_refunded` counts as done),
     then records the row as `refunded_duplicate` (no gems). Refund first,
     record second, 500 on either failing, so Stripe's redelivery finishes the
     job. It RAISEs rather than returns so that a webhook deployed before the
     migration answers 500 and keeps the event alive, instead of acking a paid
     session with no gems and no refund. `refunded_duplicate` is neither
     reversible nor restorable, does not hold the offer, and PurchaseSuccess
     tells the buyer why they were refunded. The `charge.refunded` that the
     webhook's own refund triggers reaches `reverse_gem_purchase`, which
     reverses only a `completed` row, so it changes nothing.
     `scripts/check-migrations.sh` runs two overlapping fulfilments to pin the
     lock (without it: 600 gems).
  Apply the migration before deploying `create-checkout-session`: its hold
  lookups fail closed (503, "you haven't been charged") for the starter until
  the SQL exists. It also needs `SUPABASE_SERVICE_ROLE_KEY`, which hosted edge
  functions get by default.

**Coming back from a checkout.** `src/lib/purchaseReturn.js` reads the address
before any effect strips it: `purchaseReturn(search)` is `{ kind: 'stripe',
sessionId }` (Stripe's `success_url` names the session), `{ kind: 'paid' }`
(CCBill's Approval URL is one fixed address, so the buyer lands on a bare
`/?purchase=success` and no payment is named; `purchaseReturn.test.js` parses
the Approval and Denial addresses out of `docs/payments-ccbill.md`), or
`{ kind: 'cancelled' }`.
- A Stripe return opens `src/components/PurchaseSuccess.jsx`, which checks for
  the webhook's row, backing off while it is pending (`pendingPollDelay` in
  `src/utils/pendingPurchase.js`, on the boot path, which the screen
  re-exports: six checks 4 s apart, four 15 s apart, then every 30 s, about ten
  minutes in all) and says what is true in each phase (pending, refunded,
  refunded as a duplicate, disputed). On landing it leaves a per-tab marker
  (`pendingPurchase.js`, sessionStorage, a day's life) that
  `settlePendingPurchase()` (`src/hooks/settlePendingPurchase.js`) settles on
  each return to the tab, so a buyer who left the screen early still gets the
  gems without a reload, or hears why not. With `VITE_SUPPORT_EMAIL` set, the
  screen offers a mailto carrying the checkout reference. It holds the save's
  owner (`ownerUserId`) for the whole check and credits with
  `reconcileServerGems(balance, forUserId)`, as `settlePendingPurchase` does, so
  a sign-out and sign-in inside the read cannot credit one account's balance to
  the other (`PurchaseSuccess.test.jsx`).
- A `paid` return has nothing to look up, so it gets a **watch**:
  `createPaymentWatch` re-reads the account's gem balance on the same schedule
  until the gems turn up or the checks run out, and says so in the House voice
  (`PAYMENT_NOTICE`: "Checking your payment" once, a stalled notice at the end,
  `confirmedNotice` when the gems land; announcements, plain, naming the
  processor and promising no time). It starts only from the sign-in's
  `reconcile()` (after the cloud save has decided), polls only while the tab
  is in view and resumes on `visibilitychange`, ends silently on sign-out or
  another account, and App cleans the address for every kind of return.
  `appWiring.test.js` pins those starting points.

Gem bundles are defined server-side in the edge functions (prices cannot be
tampered client-side).

Rules on the client side of the money:
- **Gems come in through `creditGems`, always.** A reversal whose gems were
  already spent leaves the rest owed (`gemDebt`, never negative; while it is
  above 0, `gems` is 0), and every way gems arrive — a purchase or a won
  dispute through `reconcileServerGems`, challenges, Battle Pass, login
  rewards — pays the debt first. Without it a buy → spend → chargeback → won
  dispute ended with the goods and the gems both. The purchase screens say
  where gems went when some paid a debt (`serverCreditAt`, `owedLine`).
- **`reconcileServerGems(balance, forUserId)`** credits only the rise above
  `lastSyncedServerGems` (spent gems are never restored by re-reading the
  server), applies a fall as a reversal, and drops a balance read for an
  account the save no longer belongs to (sign-out and sign-in mid-request on
  a shared device). App never calls it, or `reconcilePartyDoor`, directly: the
  sign-in goes through `src/lib/applyServerBalances.js` (`fetchAndApplyServerGems`,
  `applyPartyDoor`), which re-reads the save first (see Two tabs). A balance is
  read with the save's mark taken beforehand and dropped when the mark has
  moved since, so a reply that landed after another tab's credit or a Shortcut's
  spend is read afresh rather than taken for a refund or a purchase.
- **A shortcut's receipt is a delta, never a balance.** The price leaves the
  local gems at the press and waits as a quote in `pendingGemCharges` until
  the server's answer is known, and `askToCharge` (`src/lib/gemCharge.js`)
  keeps its three answers apart: charged, refused, or nobody knows. A refusal
  drops the quote, and gives the price back when the reason is that the account
  owns the shortcut already ('owned') or, for Binder space, that the purchased
  pool could not pay it ('short'; see Store & progression); so does the receipt
  of an earlier charge that is in the gem books by now. A fall in the server's
  balance that matches quotes still
  waiting is those charges arriving, so it only moves the mark and is never
  taken twice; any other fall is a reversal. `sessionIsFor` stops a press made
  for one account from charging the next one signed in here. The Coin Doubler's
  25 gems are quoted and answered the same way (`extend_coin_doubler`, through
  `askToCharge` in `coinGrantClient.js`). `gemReceipts.test.js` pins all of it.
- **The revenue event fires once per checkout session**
  (`trackPurchaseOnce`, a localStorage mark per session id), whichever of the
  purchase screen and `settlePendingPurchase` sees it complete first.
- **Reset All Progress keeps what was paid for** (`keptThroughReset`: gems,
  gems owed, Premium and Legendary packs, a running Coin Doubler, cosmetics,
  the Shortcut flags (`instantOpen`, `decksUnlocked`, `storageUnlocked`,
  `bonusDeckSlot`, and the `firstConvenience` ledger), this season's Premium
  Pass) and the claim ledgers that would otherwise let the same tiers and
  challenges be claimed again. The Shortcut flags are kept because the
  account's own record of the purchase (`convenience_unlocks`) is untouched by
  a reset: a cleared flag sold the same thing twice, charging gems here and
  nothing there. Streak shields, rerolls and walk skips are used up, not
  kept. Settings words its confirmation from the same object
  (`src/lib/resetSummary.js`, which lists the kept Shortcuts), so the copy
  cannot promise more or less than the reset does.
- **Battle results are proved where the server dealt the fight, and braked
  where it did not.** A house, nightly or ladder fight dealt by
  `verify-house-reward` is replayed from the seed the database drew, and pays only
  what the replay says happened (see The server's economy). What a client with no
  locked deal reports still goes to `sync_battle_result`, which takes `won` from
  the browser and so is braked, not proved: five results a minute, then one
  counted result per 20 seconds and 200 per 24-hour window
  (`20261212110200_battle_result_brakes.sql`, through `consume_rate_limit`). What
  it pays is the server's own formula, since `p_coins_earned` is no longer read
  (`20261215190000_server_coin_grants.sql`), and the 20-second gap and the
  ceiling survive that rewrite only in
  `20261222130000_sync_battle_result_keeps_its_brakes.sql`, the one body that has
  both. That matters because the save economy counts the coins a result pays as
  explained: without the brakes a signed-in loop could bank 7,200 results a day,
  with them a window pays at most 200. The window opens at the first counted
  result and lasts 24 hours, so up to twice that can land across one boundary. A
  forger can still report a win nobody played, up to those brakes and the fight
  formula; the ticket is what ends that, and the legacy branch stays for as long
  as a bundle without it can be open (`TODO(house-reward)` in the SQL).

### Store & progression

- **`StoreTile`** (`src/components/StoreTile.jsx`) is the one tile: the Shop
  and the Card Packs table both sell from `SHOP_ITEMS` through it, with
  `bestValuePackId` deriving where BEST VALUE goes. `useStoreBuy` buys a
  coin-priced item at once and **confirms every gem spend** (gems are real
  money and a spend cannot be undone); the Battle Pass's Premium unlock has its
  own confirm. Three guards, all needed: `ignoreKeyRepeat` on every buy
  control (Chrome clicks a focused button on each auto-repeat of a held Enter
  — one second bought sixteen Legendary packs), a 400 ms quiet window after a
  buy or a confirm closing (a double-click is two clicks), and
  `useArmedAfterOpen`, which keeps the confirm's own buttons dead for its first
  400 ms (the second click of the double-click that opened it landed on Buy).
  `ignoreKeyRepeat` and `useArmedAfterOpen` (with `DOUBLE_PRESS_MS`) live in
  `src/lib/keyRepeat.js`; the quiet window is `useStoreBuy`'s
  `REPEAT_BUY_MS` in `src/components/StoreTile.jsx`. The confirm and its
  guards are one hook, `useGemConfirm` (same file), which `useStoreBuy` is
  built on and which every other gem spend uses too: the Shop's Shortcuts
  (`src/components/BarTab.jsx`), a paid quest reroll (`Challenges.jsx`) and
  the Back Room's skip. A new gem spend goes through it; none spends on a
  single press.
- **Shortcuts are charged on the page and settled by the account.**
  `buyConvenience` (like the Back Room's `skipCrawlTimer` and a paid quest
  reroll) takes the gems and sets the effect at once, then `sendShortcut`
  asks the server (`buy_convenience`, a nonce per purchase, prices and daily
  caps in SQL, mirrored by `src/lib/convenience.js`; `syncConvenience` goes
  through `askToCharge` in `src/lib/gemCharge.js`, which answers a receipt, a
  refusal or nothing) and `adoptConvenienceReceipt(data, quoted, owner, sku)`
  reads the answer for the account that made the charge. **The player never
  pays more than the price they confirmed**: a receipt that charged less gives
  the difference back through `creditGems` (paying anything owed first), one
  that charged more is the house's to eat, and either way the mark moves by
  what was charged, never to the balance the receipt names (`settleGemSpend`).
  A replay (a nonce the server had already seen) charged nothing this time:
  while the charge it repeats is still to reach the mark the quote waits for the
  reconcile that sees it, and once it has (a save taken from the account carries
  both) this press would be a second payment, so its price goes back.
  A refusal took nothing, so the quote comes off the pending charges: `owned`
  (the account already holds the unlock) also gives the price back
  (`returnQuote`: through `creditGems`, and only while its quote still waits, so
  that one a reconcile has already matched to a drop is not paid twice); `short`
  (the account's purchased pool could not cover it) does the same for Binder
  space alone, takes `storageUnlocked` back and announces
  `BINDER_REFUSED_NOTICE`. So does any other definite answer for Binder space
  (a limit, a session the account no longer takes, a backend without the
  function) and a call that never went out (`not-sent`), with
  `BINDER_NOT_BOUGHT_NOTICE`, which does not blame the pool: the account records
  the unlock or it does not, and a flag it never recorded is a charge for
  nothing it will honour. Any other refusal of any other shortcut leaves the
  spend standing, paid with gems the server does not hold. `refusalReason` in `gemCharge.js` tells the
  two PT403 refusals apart by their message, and a change to those messages has
  to change it and `gemCharge.test.js` together. No answer at all (the call
  went out and nothing came back) leaves the charge, and Binder space, to the
  next reconcile. Refusals need
  `20261205191100_pack_spend_races.sql`.
- **Binder space is priced from the purchased pool, not the wallet.**
  `settle_pack_open` caps the binder from the account's unlock, and
  `buy_convenience` records the unlock only when it can debit `user_gems`
  (bought gems; `lastSyncedServerGems` is the pool as the save last read it),
  so a Binder space paid with earned gems was a charge for a flag the server
  never honoured. `POOL_PRICED_SHORTCUTS` names the shortcuts like that, and
  `boughtGemsShort(state, item)` is true when the mark less this page's
  unanswered charges (`inFlightCharges`, in memory; never the persisted
  `pendingGemCharges`, which can outlive their receipts and would refuse a
  purchase the pool covers) is under the price. `buyConvenience` answers in
  this order: unknown, short, owned, pool, before any gem moves; the Shop's
  tile draws from the same answer (`BINDER_POOL_LINE`, and
  `BINDER_POOL_LINE_TILL_CLOSED` while `paymentProvider()` is `'none'`), so the
  two cannot disagree, and a press that gets through anyway is refused with
  the toast `SHORTCUT_REFUSED.pool` (`BarTab.jsx`; one title line and two of
  description is all a toast over a dialog has room for, which is why the tile
  carries the whole explanation). Deliberate for now: earned gems cannot buy
  Binder space, and letting them is a product decision that also needs a server
  change.
- **The in-flight record, and what the Back Room's skip cannot do.**
  `inFlightCharges` is module state beside the store, in no `SAVE_FIELDS`,
  `partialize` or cloud payload; a request releases its entry when it settles
  (before its answer is read), and a reset and another account's sign-in forget
  the lot (a sign-out never reaches that code, and leaves each request to settle,
  which every one does). The Coin Doubler's 25 gems are on the record while its
  `extend_coin_doubler` call is out, since they come out of the same purchased
  pool. The Back Room's skip is not covered by the pool
  rule: nothing in SQL ever sets `pack_wallet.crawl_gate_until`, so the server
  answers `no walk to skip`, a refusal that is neither `owned` nor `short` (its
  reason is the code, PT403): the quote comes off the pending charges at once
  and the local spend stands, with nothing taken on the server. Tests: `shortcutReceipts.test.js` (each way of buying
  through to the server's answer, `syncConvenience` mocked), `gemCharge.test.js`
  (the answers `askToCharge` reads, taken from the installed supabase-js rather
  than guessed), `BarTab.test.jsx` (the tile, its two plain lines, the refusals)
  and `gameStore.test.js`; a
  file that touches the record calls `get().resetProgress()` in `beforeEach`
  before putting the state back, because the record is not part of the state.
- **Quest rerolls stack.** The free swap and each paid one are kept in order
  per period (`questRerolls`: `dailySwap` plus `dailyPaid`, the same weekly;
  `src/lib/questReroll.js`) and applied in order wherever a board is shown,
  and a quest swapped out never comes back that period. Anything that reads
  a board reads `visibleChallenges(state, date)`, never the dealt one (the
  gem sources, the one-more line and the Battle Pass's XP list all did once).
- **`PACK_ODDS` / `PACK_SLOTS`** are the table the pack roll uses (`rollRarity`)
  and the only source of posted odds: `src/components/PackOdds.jsx` renders the
  disclosure from them before purchase, and `shopCopy.test.js` fails on a
  hand-written percentage in the store files or on a rendered store screen. What
  a wrapper prints about its cards is worked out from the same two (`packPrint`
  in `PackArt.jsx`).
- **A pack opens within twelve seconds, whatever the connection does.**
  `requestPackRoll` (`src/lib/packSync.js`) waits `PACK_ROLL_MS` (6 s) for
  `settle_pack_open`, asks once more with the same nonce, and then answers
  `{ unanswered: true }`, on which the store rolls the pack here. The server may
  have rolled it all the same, and what it dealt is then owned in its books and
  never new again, so the nonce is kept (`terrible-teddies-pack-rolls`, by nonce,
  with whose it is and the kind of pack, from before the first request) until a
  pack is opened with its receipt: the next pack of the kind asks for that roll.
  While a pack waits on it (`out`, 18 s) no other may ask for it, in this tab or
  another: one roll was dealt to two packs, or a second pack came up empty. A refusal
  keeps nothing. Open all stops asking after the first pack nobody answered for.
- **A repeat in a pack is a card the account holds, whoever dealt it.** The page
  asks its own collection; `settle_pack_open` asks the pack ledger, the starting
  deck (its list is held to `FRESH_START.cardIds` by `packEconomy.test.js`) and
  the account's accepted save (`20261228150000_pack_repeats_pay.sql`). The save can
  only turn a new card into that card's sell-back, once, so nothing is gained by
  forging one; the ledger takes the card either way, since Pub Brawl reads it. The
  receipt's coins are one figure, and `splitPackCoins` (`src/lib/packEconomy.js`)
  says how much was sold and how much was the sixth pack's bonus, working it out
  where the receipt has no `bonus` (an older server). The ledger outlives Reset All
  Progress and a switch to a backup save, so `applyServerPack` takes a card the page
  does not hold as new while the binder has room, and not its coins.
- **`src/lib/battlePass.js`** is the reward table and its arithmetic, a data
  module with no store import (so the store can import it): the menu badges its
  tile from it on the boot path, the store delivers from it, Card Packs and the
  board's result panel name tiers from it. `claimBattlePassTier(tier, track)`
  checks eligibility in the store, never from the caller's render, and returns
  a receipt from `grantReward` (a card already owned pays duplicate coins, and
  the toast says so). `syncSeason()` delivers every tier reached but not
  claimed before it resets the pass, stamping the new season first so a second
  call delivers nothing, and queues the delivery on `pendingSeasonDeliveries`.
- **Cosmetics are permanent**: `unlockedCosmetics` survives the season change
  and the reset; only the pass's progress, claims and Premium are per season.

- **House ranks** (`src/lib/houseRank.js`) are derived from the level and
  stored nowhere (`houseRank`, `rankUp`, `rankSpan`, `rankLevels`). The level-up
  toast (`src/lib/levelUpToast.jsx`) keeps "Level N!" as its title and adds the
  rung's line under the bonus when a level crosses one (its label is "Bonus:"
  then, measured: the 162px description column at 360 cannot hold both the
  long label and a four-digit bonus); Player Stats shows the rank and the level
  band; the menu chip reads "<rank> · N wins"; the result panel shows the
  promotion line too, because that is where most level-ups happen. From lg Player
  Stats stands the avatar on its rank's mark of a height chart
  (`stats/HeightChart.jsx`, aria-hidden). Below lg the whole of Player Stats is one
  scroller: the profile goes, and the tabs stop under Close's row, clear of where a
  toast comes in. The ten rungs run from level 1 to 14
  (about 775 wins): a level takes half as much XP again as the last, and the
  curve is mirrored in SQL, so nothing above 14 is reachable. A retune may only
  lower a rung, plaque, level reward or level achievement, never raise one
  (`levelTrack.test.js`).
- **The level track and the plaques** (`levelTrack.js`, `plaques.js`) keep the
  numbers they were first claimed under. A track row has a `level` (where it sits
  now) and a `mark` (the number the account's retention marks and old claims know
  it by); a retune moves the level and never the mark, and a claim is stored under
  both (`rowClaimed`). Plaque ids keep their old numbers too, and the SQL drops a
  plaque held below the level in its id, so the save keeps a second list,
  `nailedPlaques`, and either list counts (`nailedUp`).
- **Achievements** are paid in one place, `settleAchievements()`, from the rules
  in `src/lib/achievementProgress.js` (what is counted, how many, which group);
  the wall (`AchievementWall.jsx`) draws its progress from the same rules.
  The login rows and the Login Streak tile show the streak as it stands today
  (`liveLoginStreak`), not the number last written.
  Anything that moves a counted fact calls it. `feats` keeps the four counts the
  save lacked: hard wins, clean wins, brawls won, crawls finished. One added later
  is paid to players who had already earned it by `settlePastAchievements`, from
  the sign-in's reconcile, in one toast.
- **The Slate** (Player Stats) reads `fightLog`, the last thirty fights as rows of
  single-letter keys (`src/lib/fightLog.js`, pure, no imports; about 90 bytes a
  row). Every way a fight ends writes one row, in the store:
  `recordBattleResult` (a concede and a walk-away included), `recordLiveBrawl`
  (Pub Brawl) and `noteFight` (a ladder fight, which touches nothing else). A fact
  the board did not have is left out, never guessed; under `RATE_MIN_FIGHTS` (5)
  there is no win rate. A row's `q` is a concede or a walk-out only: a fight the
  80-turn limit gives to Chuck, and a Pub Brawl lost on the clock, are plain
  losses. `facts.difficulty` is what the fight was dealt at, not the setting now. A
  night runs to 5 am (`nightOf`), and `nightWords` says Tonight and Last night by
  the same rule, while the list's times use the calendar date. Ladder fights are on
  the Slate and have never been in the Rap Sheet's totals, so its note reads "All
  time, ladder apart" while one is listed. The server hands the field back as it was
  sent, and it is not progress (`progressOf` does not read it).
- **The Back Room** (`BackRoom.jsx`, parts in `components/backroom/`) holds the
  story, tonight's event, the bar crawl, party quests, the house tab and the
  plaques. `src/lib/backRoomClaims.js` gathers everything that can be taken into
  one list, what expires first at the top, and `takeClaim` presses the store's own
  action, which checks again and pays once. The menu's badge and its Tonight strip
  count that same list (`backRoomReady.js`). Its minute tick runs `syncPeriods`,
  so last week's crawl is not offered after the week turns, and a crawl walk
  (`crawlBoard` in `convenience.js`) only counts, and can only be skipped for
  gems, once the stop it was set at is done in the current week.
- **The story** is eight chapters. `storyCampaign.js` is the rules (gates,
  payouts, opening and closing lines) and is in the store's chunk;
  `storyScript.js` is the prose, loaded only by the room. The first three chapters
  are `marked`: their ids are the SQL allowlist of `20261107160000` and their
  gates the ones `retention_earned` checks, so neither moves without a migration,
  and `RETENTION_MARKS` takes `MARKED_CHAPTERS` only. The save alone keeps the
  other five. A ledger filtered against a table (`claimedChapters`, the plaque and
  level lists) loses entries an older bundle does not know when that bundle
  repairs the account's save. The newer device puts back what it last knew
  (`droppedByOlderCopy`, under Cloud save); add a new ledger, or a new field, there,
  or a newly added row can pay twice across a pair of devices on mixed bundles. The
  same repair by an older tab on the **same** device goes through no server, so
  chapters are kept under a second name it does not know, `shutChapters`, as plaques
  are under `nailedPlaques`. Read them with `closedChapters(state)`
  (`storyCampaign.js`), never `claimedChapters` alone.
- **The menu.** `src/lib/tonight.js` works out once, from the store and a clock,
  everything waiting for this player (`menuFacts`). The tiles badge from it
  (`tileBadges`) and the Tonight strip (`menu/Tonight.jsx`) takes its best three
  (`tonightList`), so the two cannot disagree: what midnight takes first, then
  what is owed (largest first), then what there is to do. Each fact comes from the
  helper the screen behind it uses, so neither promises what that screen refuses
  (a pack counts only while the day will still open it, and the badge promises
  tomorrow no more than a day opens; a starred tier is counted over the evergreen
  cards, in the store, the menu and the album alike). On the first night
  `FirstNight` stands in the strip's place. `useNightClock` redraws the menu at the
  player's midnight, at the hour an event starts or ends, and when the pass's
  season turns, which is midnight UTC and so the middle of the day in Brisbane; a
  test on a UTC machine cannot tell the two midnights apart. MainMenu then rolls
  the season and after it the day, in one layout effect, so stale figures are never
  painted; `rollForward` in the cloud save runs them in the same order. A claim can
  take away the button that opened its dialog: the strip and the first-night sheet
  hand the focus on (`focusWhenReady`). `MENU_GROUPS`
  (`menuLines.js`) is the tiles, their order and their headings; every group has
  to fill its own rows (two of four tiles, one of three), `menuLines.test.js`
  fails on a count that leaves a hole, and the arrow keys follow the rows as drawn
  (`menuRows` and `neighborInRows` in `menuKeys.js`). Battle is the menu's one brass
  button: a header control with something waiting wears `.trim-brass`, as a tile does.
- **The Deck Builder's tools.** `src/lib/deckTools.js` is pure: `dealDeck({ pool,
  style, keep })` deals a legal ten in one of three styles or completes `keep`,
  and the same cards always deal the same deck, so a tile in `deck/DealDialog.jsx`
  shows exactly what a press gives. `deckTools.test.js` plays the dealt decks with
  fixed seeds and fails if a style falls below the starter deck; retune
  `DECK_STYLES` only with it. Every change to the editor's deck goes through
  `changeDeck` in `DeckBuilder.jsx`, which keeps the Undo history (30 steps), and
  none of the tools sets the battle deck (Save As does, and only once the slot is
  there: `saveDeck` first). The sort is a device key, `terrible-teddies-deck-sort`,
  never in the save. Two things about the phone's deck bar: a line that comes and
  goes on it must not change the height of the page above the deck panel, or the
  cards move under the finger; and "Fill the gaps" and "Deal me a deck" turn into
  "Set as Current Deck" under the focus, so a control there takes `ignoreKeyRepeat`
  and the quiet window. Look at its rows at the Larger text size too. A card
  pressed on a full deck waits (`waiting`): the bar and the panel name it, each
  row's X takes that card out for it as one Undo step, and any other change to the
  deck lets it go. A card taken out hands the focus to the row now in its place
  (`refocusRow`). The question before leaving can set the battle deck, once there
  are ten.
- **Deck codes** (`src/lib/deckCode.js`): `TT1-` then Crockford base 32 holding
  the count, each card's ladder number (`toGhostId`, 10 bits) and a CRC-16. Codes
  are kept in chats for good, so version 1's format and a shipped card's number
  never change; a different format is a new `CODE_VERSION`.

### The server's economy: what it deals, pays and corrects

The game plays from the local store. What the account counts is decided by the
database, in three parts. None of them cuts off a client that predates it: the
functions keep their signatures, and the branches that took a client's word stay
behind `TODO(house-reward)` and `TODO(ladder-legacy)` in the SQL, to go once
cached bundles do, so a tab on an old bundle still plays, braked as before.

- **Fights are dealt, replayed and paid**
  (`20261214120000_house_reward_replay.sql`, `20261215120000_ladder_ghost_replay.sql`,
  `supabase/functions/verify-house-reward/`; `src/lib/fightLedger.js`,
  `fightBook.js`, `houseBattle.js`, `houseDeal.js`, `ladderDeal.js`). When a
  house, nightly or ladder fight starts, the board asks the function for a ticket
  (op `issue`). It checks the deck (every card on the house's own list of ten,
  `HOUSE_STARTER_IDS` in `houseDeal.js`, or named by the account's stored save;
  that list is not the account's starting collection, so with no save row yet the
  starting deck is refused as `deck`), has `issue_reward_ticket` draw the seed
  under the player's own token, deals the opponent from that seed
  (`prepareHouseDeal`; a ladder ghost comes from the match's own ten-id
  snapshot, `prepareLadderDeal`) and locks the deal on the ticket with
  `lock_reward_deal`, which only the service role can call, so the client never
  chooses its opponent. `issue_reward_ticket` hands back an open ticket of the
  same kind for 15 seconds, whatever it was locked for, so the function and the
  client both ask `isWhatWasAsked` (`houseDeal.js`) and close one that is of
  another fight (see "So does its server ticket"). At the end the client sends
  the log of moves (op `verify`, at most 400); the function replays it from the
  seed and the locked deal (`replayHouseFight`), refuses a log that is illegal or
  unfinished, and calls `apply_verified_house_reward` with what the replay found
  (won, damage, healing, a hash of the moves) and nothing from the client. The
  database pays from its own streak: a win is 25 coins plus 5 for each win in the
  streak it makes, at most 1,000, and 50 XP; a loss is 5 coins and 20 XP
  (`HOUSE_BATTLE_XP`); a win counts toward packs up to 48 a UTC day. A ticket
  pays once (a second apply of the same proof returns the stored receipt), not
  before 15 seconds after it was issued (`early`: the client keeps the result on
  the device and sends it once they are up), not for a second win inside 2
  seconds (`repeat`), and within 12 results a minute; tickets themselves are 30 in
  10 minutes. A ladder ticket pays the rating through `ladder_book_result` and leaves the till alone.
  Closed tickets are kept 30 days so that a repeat apply finds its receipt, and
  open ones with no receipt go after 2 days (`reward-ticket-prune`, 04:40 UTC,
  scheduled by the migration where `pg_cron` is installed). A walk-away (the page
  closing, or leaving by "← Menu" or Back) from a house or nightly
  fight is left as Concede leaves it: the log so far and a concede
  (`walkAwayLog`) go to the replay, which pays a loss and breaks the server's
  streak with the local one. A hand never kept is not a fight, and its ticket is
  only closed, as not won (`close_reward_ticket`). From a ladder fight with a
  locked deal it is conceded into the replay in the same way (`settleBrawl`), and
  the ladder books one loss (see The ghost ladder is settled apart from the live
  game). A concede is an ordinary defeat, replayed and paid as one. A fight the
  function does not deal (no session, offline, the function down or refusing the
  deck) is played on the board's own rules and reported with the braked
  `sync_battle_result`, which writes nothing while the account's newest ticket has
  a locked deal, so a ticket without one is opened first; a win on that ticket is
  also a pack-win. A fight the replay has paid is not reported as well.
- **Coins are the database's own** (`20261215190000_server_coin_grants.sql`;
  `src/lib/coinGrants.js`, `coinGrantClient.js`). `sync_battle_result` keeps its
  four-argument signature for cached clients and discards the fourth: a result
  pays the fight formula, doubled while a Coin Doubler span the database sold
  covers the moment (`coin_doubler_spans`) and scaled by the night
  (`coin_night_terms`) once per player per period. A fight with a locked deal
  returns before that, because the replay paid its base;
  `claim_verified_fight_bonus(ticket)` adds only the Doubler and night extra, on
  the ticket's own coins, and the client asks for it after the replay
  (`fightLedger.js`; a ladder ticket is not paid here). The daily and morning
  gifts are `claim_daily_bonus()` and `claim_morning_bonus()`, which take no
  amount: the day, the streak, the shield and the comeback come from the UTC date
  and the account's `coin_grant_state`, one grant per period in
  `timed_coin_grants` (a second call returns the stored one).
  `extend_coin_doubler(nonce)` charges 25 gems from `user_gems` and appends 24
  hours to the account's latest span, refusing (`cap`) once the spans already run
  30 days ahead; it takes no expiry. **The save pays the day it
  showed, and the server's purse only tops it up** (`askTheHouse` in
  `DailyRewards.jsx`): a claim pays the row of the save's own streak, then
  `reconcileCoinGrants(purse, owner, { already })` notes the purse and adds only
  the rise above `lastSyncedGrantCoins` that the claim has not paid. The two
  calendars differ (8pm and 8am in Brisbane are one UTC day), so an answer can
  be last night's grant again, worth nothing, or a streak started over: laid
  over the claim, as it used to be, it showed "+50" and paid 0. It waits five
  seconds for an answer and pays without one. The server may have made the grant
  all the same, so what was paid goes on the mark at once (`noteGrantUnheard`):
  a late answer has nothing to add, and the next day's purse, with both days in
  it, does not pay the first one again. `{ unanswered: true }` from
  `coinGrantClient.js` (a request lost on the way, a gateway that gave up) counts
  the same; `null`, a call that was turned away, puts nothing on the mark.
  `parseCoinGrant` turns away a receipt with a chosen amount, a missing period
  or a purse past `GRANT_PURSE_CAP`, and an explicit refusal pays nothing.
  `DAILY_TABLE`, `MORNING_COINS` and `DOUBLER_GEMS` in `coinGrants.js` mirror the SQL's numbers, and
  `coinGrantSql.test.js` fails if they drift.
- **The save is corrected on the way in**
  (`20261215200000_server_save_economy.sql`, `20261222120000_save_allowance.sql`;
  `src/lib/saveEconomy.js`). `put_player_save` first cuts the upload down to what
  the account's ledgers explain (`reconcile_uploaded_save`): `players.coins`
  (battles, verified fights, and the daily and morning grants, which a deferred
  trigger credits there), party doors, pack receipts, `user_gems.total_purchased`,
  `convenience_unlocks` and `coin_doubler_spans`, with claim dates held to the
  server's day. An account's first upload is its baseline. What no ledger knows
  (Battle Pass tiles, challenges, level and plaque rewards, achievements, card
  stars, Shortcuts and Coin Doubler windows bought with earned gems, and
  whatever a device works out by its own arithmetic) `economy_take_upload` then
  gives back, up to a daily allowance per account (`economy_allowance()`:
  100,000 coins, 1,500 gems, 25,000 XP and 25,000 season XP, 500 of each pack,
  the Premium Pass at 500 of the day's gems, a Doubler end up to 60 days ahead,
  and 20 cards, because a brawl checks a deck against the save's cards and the
  rest follow the next day). The coin, gem, XP and pack figures are set above
  every reward in the game put together. `TILL_REACH` and `PREMIUM_PASS_GEMS` in
  `saveEconomy.js` hold those, the pass's 500 and the Doubler's 60 days
  (`doublerMs`), and `saveEconomySql.test.js` fails if they differ; the 20 cards
  have no client figure, and only `scripts/check-migrations.sh` holds them,
  against a real Postgres. `economy_wallet` holds the
  accepted copy and an HMAC of it under `economy_mac_key`, and `save_tamper_log`
  records what was cut (`economy`, `timestamp`, `integrity`, `replay`,
  `allowance`); no client role can read any of the three. `get_player_save`
  answers the accepted copy, settles its gems against the purchases made since
  (`gems_settled`, by the rules `reconcileServerGems` uses) and lists the last
  writes (`writes`). What the device does with the answer is the Amounts
  paragraph under Cloud save, and a correction it accepts is announced once
  ("Till corrected"). The save the Pub Brawl functions and the house deck check
  read is this copy.

How it meets the rules around it:
- **The pool.** The server holds bought gems only (`user_gems`), and the
  allowance never writes it. What the server enforces is charged to that pool and
  refused when only earned gems stand behind the press: Binder space
  (`buy_convenience`, `short`) and the Coin Doubler (`extend_coin_doubler`,
  `gems`). The page refuses Binder space before any gem moves (`boughtGemsShort`)
  and does not refuse the Doubler: its local window opens at the press, and only
  a span the server sold doubles what the server pays.
- **The brakes.** The coins a legacy result pays are the server's own and the
  save counts them as explained, so `sync_battle_result` keeps its minute limit,
  its 20-second gap and its ceiling of 200 counted results a window
  (`20261222130000`, held by the harness section "battle results are spaced and
  capped per account"). The window is a fixed 24 hours from the first counted
  result (`consume_rate_limit`), so up to twice the ceiling can land across one
  boundary. The replay's path has its own: the floor, the repeat collapse, 12 a
  minute and 48 counted wins a day, and for a ladder win 24 a day.
- **Paid items.** What `holdsPaidItems` counts (Cloud save, rule 5) is what the
  correction has to leave alone, and does. A Shortcut the server sold
  (`convenience_unlocks`; the bonus deck slot follows a gem purchase) is set
  whatever the upload says, and a Shortcut flag the save claims is kept with no
  record behind it, because one bought with earned gems has none. A claimed
  Doubler end is kept up to 60 days ahead whether or not `coin_doubler_spans`
  holds a span (further, it is refused and logged as `allowance`): the spans
  decide what the server pays, not what the copy keeps (see the pool, above).
  Gems are `user_gems` plus what the day's allowance covers.
- **The export.** Every table above is keyed to the account, so
  `delete_my_account` removes it and `export_my_data` holds it:
  `rewards.coin_grants` and `rewards.server_economy` (`20261222130100`), with
  `save_tamper_log` named as left out (Social identity and data export).
  `scripts/check-migrations.sh` refuses a user-keyed table that is neither.

What stays open, on purpose: an account's first upload is its baseline; a forged
balance gets at most one day's allowance a day, logged as `allowance`, which is
what it costs to keep rewards no ledger can see; a client with no locked deal
reports a fight on its word, braked, and a ladder win from one is the attested
win (24 a day, the 15-second floor, 80 rating a day each way:
`report_ladder_result`); and `publish_ghost` checks a deck's shape only.

### Battle System

`src/components/GameBoard/GameBoard.jsx` handles the full battle loop:
- Phases: draw → main → end. There is no separate battle phase: as in
  Hearthstone, the player's turn is one phase in which they play cards and
  attack with ready creatures in any order. End Turn is the one turn control,
  glass while a move is left and brass once none is (`hasMoveLeft` in
  `GameBoard/turn.js`, which also owns `energyForTurn`)
- Energy has one source: `playerEnergyForTurn(turn, { modifier, rule })` in
  `turn.js` (the curve, the night's `openingBonus`, which is turn 1 only, and
  the house rule's energy, capped at 10) serves the deal, each later grant and
  the rail's maximum, visible and sr-only; the rail once read "4/3" on a turn
  that had dealt 4. Chuck's opening budget reads the same `openingBonus`
- Card abilities: taunt, piercing, shield, stealth, protect, fury, swarm,
  royal; their rules text lives in `src/lib/abilities.js`
- `battleStatsRef` accumulates damage/healing/cardsPlayed/damageTaken per game for challenge tracking
- On game end, calls `recordBattleResult(won, damageDealt, healingDone, finalHP, cardsPlayed, damageTaken, facts)`
  (`facts`, `slateRef.current.facts(won)`, is what the fight log keeps beyond the
  result, and the difficulty that was dealt), which returns `{ xpGain, coinsGain, progress }` (`progress` is `addXP`'s
  account of the level, bar and bonus coins, which the result panel draws). The
  account hears of the fight once, through `finishFight` (`src/lib/fightLedger.js`):
  a fight the server dealt goes as its moves, for the replay that pays it, and any
  other as a `syncBattleResult` report, which takes the browser's word and is
  braked, not proved (see The server's economy and Monetization)

**A game is dealt from a snapshot.** The deck and the difficulty are read from
the store once, at the deal, keyed on `gameId` (Play Again bumps it). The deal
used to depend on the store's `currentDeck`, and every rehydrate (each focus
and return to the tab) puts a freshly parsed array there: one alt-tab re-dealt
the game in progress — a new hand, Chuck's crew at full HP, the log
restarted — under the same table and turn. Nothing the store does mid-game may
reach a game in progress; `GameBoard.test.jsx` and `e2e/smoke.spec.js` pin it.

**A fight the server dealt is played by the house engine.** When a house,
nightly or ladder fight starts, the board asks `verify-house-reward`
for a ticket (`openFight`, `src/lib/fightLedger.js`; see The
server's economy). An answer with a seed and a locked deal (`player_ids`,
`opponent_ids`, difficulty, rule, nightly modifier, `engine`) is played through
`src/lib/houseBattle.js`: `createHouseFight` builds the fight from them (the
opponent's cards are the server's, shuffled by the seed), and every move, the
mulligan and a concede included, goes through `applyHouseIntent`, a pure
function of the state and the intent with no clock and no `Math.random`. The
board draws what it returns (`publishFight`), and `fight.actions` is the log
`finishFight` sends at the end. The table's rules are versioned:
`houseEngine.js` holds a table for versions 1 (`LEGACY_HOUSE_ENGINE`), 2, 3 and 4
(`HOUSE_ENGINE_VERSION`, the live one: by difficulty, the crew's make-up and stat
mods, energy, fatigue onset and the swing cap), the version is stamped on each
deal, and a ticket with no stamp or an unknown one replays on the legacy table.
They are never edited into each other, because a log only replays on the version
that produced it (`houseBattle.events.test.js` holds a golden set for each).
Version 3 steps Chuck's energy on Easy (1, 2, 2, then 3, `chuckEnergy`; the board's
own fight reads the same table), so that he stops passing with cards in his deck;
a night's crew keeps its printed stats and Easy keeps its flat 1 there. It gives a
ladder ghost a row of its own (`ladder`), starts Last Call's fatigue at turn 5
(see The Nightly's poster) and readies the player's bears once a turn, so a
Hungover one sits out as its card says. **The page and the function agree on a
version**: the request names the versions the page can play (`HOUSE_ENGINES`, as
`engines`), `sharedHouseEngine` picks the highest both know, and a page that names
none, which is every tab older than version 3, is dealt version 2. A page newer
than the function is stamped 2 by it and plays 2. `verify-house-reward/index.test.js`
runs the four combinations, and the one where an open ticket already holds a deal
this page cannot play (`reason: 'engine'`: the board deals its own). Version 4 is
the first on which bears have moves of their own (`hasMoves`, below), and Easy's
Chuck sits down with 25 health on it to pay for them. A fifth version is a new
table, never an edit of the fourth.
When the function does not answer in time, or stamps a version on which the
night plays another way than the poster just said (`nightAsPosted`), the board's
own inline rules deal the fight (see "So does its server ticket" below). The
engine plays Chuck's table by the board's own rules (a creature
opens, `openerFirst`; his plain specials are spent where they are played, by
`playPlainSpecial(...) || commitBarSpecial(...)`, and none sits among his bears as
a target with no health; the player's energy is `playerEnergyForTurn`), and
`houseBattle.test.js` holds all three. **A dealt fight is told like any other.**
`createHouseFight({ events })` and `applyHouseIntent(state, intent, events)` take
an optional array and push what happened, in order, each event with the table
after it. Recording never changes a state or its hash
(`houseBattle.events.test.js`, on every engine version), and
the replay on the server passes no list. What an event says and shows comes from
one presenter, `GameBoard/fightStory.js` (`tell`, `tellAll`, `tableFx`,
`STORY_LINES`), used by the board's own rules and by dealt fights, so a new event
is worded once; a `barService.js` line is worded to whoever plays the card, so one
shown for Chuck's side goes through `hisWords`. **One name per fight**: `foeNameOf`
is Chuck, or on the ladder the rival whose deck it is, and the rail, the plaque,
the health label, the log, the leave question and the result all take it from
there. Chuck does not speak in a ladder fight, and the lines that joke about him
have their own set for a rival (`RIVAL_LINES` and `RIVAL_EMOTES` in `houseLines.js`,
`RIVAL_TITLES` and `RIVAL_SUBLINES` in `resultLines.js`, the `ladder` lines of
`RESULT_NUDGE`: about the deck, never about the player who is not there;
`houseLines.test.js` and `oneMoreLines.test.js` fail if one names Chuck). A name can
be 24 characters, so a slot too narrow for that leaves it out. **A dealt fight keeps
a night for "Watch it back"** (`packHouseLog` / `playHouseLog` in `src/lib/replay/codec.js`):
the log stores `walk: 'house'`, `v` still `ENGINE_VERSION` (so `replay_put` can
keep it), the seed, the locked deal and `fight.actions`. Playback walks
`applyHouseIntent` and never the Pub Brawl engine: `playHouseLog` is the plain
walk (whether it plays, its hash, who won), which is all the `replay` function
asks for, and `filmHouseLog` (`src/lib/replay/houseFilm.js`, the page only) is the
same walk with one picture for each event, from the table that event carries, so
Chuck's turn is watched a card and a swing at a time. A house, practice or
nightly fight the board dealt itself keeps the tables that were shown
(`boardTape.js`, `board: 1` on the same house walk): Chuck's regulars are not
cards a player can own, so compiling those notes onto the Pub Brawl engine
kept nothing. The walk reads the stored tables and does not deal the fight
again. Its words are `tellBack` in
`fightStory.js`: both seats by name, since whoever watches may be neither.
**codec.js must not import either**, because the function bundles it.
`houseFilm.test.js` walks 300 seeded fights on both house engines and holds the
log, the hash, the winner and the last picture to the plain walk. The result slip
hands the player that log at once with the row's id once the save has answered
(`keptNight` in GameBoard, one state, so a save that answers after Play Again
cannot open the fight before it). Opened before that, the target carries the save
that is out (`saving`, the row's id or null), and the star and the share follow it
without the tape starting over. It plays even when the live `replay` function
still refuses it, until that function is redeployed with this codec.
`ENGINE_VERSION`, Pub Brawl `stateHash` / `state.log` and `houseHash` are
unchanged. `src/lib/houseSim.js`
(`node scripts/house-sim.mjs [fights] [seed0]`) plays seeded fights on the real
house engine with two scripted policies and prints win rates by difficulty and
the share of his turns Chuck passes with cards still in his deck;
`houseSim.test.js` keeps the new-player Easy win rate from falling back under
45% and those passes on Easy under a quarter.

**Chuck's dealt turn is shown, not waited for.** `fightRef.current` is the final
state the moment End Turn is pressed; the screen catches up in beats (`beatsOf`
and `BEAT` in `fightStory.js`), with input locked by `foeActing`, which also holds
the result panel back. A tap on the felt, Enter or Space, or "Hurry him up"
(`data-hurry`) shows the rest at once; the first press straight after End Turn is
ignored as its double tap. So anything that books, sends or describes a result
reads that state, never the health on screen: the leave question, the fight log,
and a page closed mid-show, where an undecided fight is conceded and one Chuck's
turn has already decided books its true result (`recordAbandonment`).
`GameBoard.dealt.test.jsx` pins it.

**The coach.** A player's first two fights (practice and nightly included, never a
ladder ghost) are coached. `coachStep(table)` in `src/lib/coach.js` is pure and
picks one line from what is on the board; `COACH_LINES` is its copy (a plain
`say`, and an `aside` in one voice). It decides through `turn.js` and
`battleUtils.js`, so it never names a move the rules refuse, and `coach.test.js`
plays whole fights on the house engine by obeying it: run it after any change to
those rules or a new kind of play. `GameBoard/Coach.jsx` draws the bar in the
board's own column above the hand and marks what the line means with
`data-coach-target` / `data-coach-about` (a control needs a `data-coach-id`).
Who gets it is `coachDue`: a device key beside the save, `terrible-teddies-coach`,
plus the save's `totalBattles` and `firstFightSeen`. Its X sends it home for good;
the tutorial's "Replay the lesson" brings it back for one fight. A line has to fit two
rows at 320px with every name that can fill it (not only the longest: it depends on
where a name breaks) and at all three of Settings' text sizes, which "has room for
every line at every size" in `practice.spec.js` measures. The line for Chuck's turn
has to be true in both kinds of fight: a dealt one has "Hurry him up" on the table.

**A battle belongs to the account it was dealt for** (`saveStillBelongsTo`,
asked before anything of it is booked or paid). When another tab signs someone
else in, the board books nothing, and its leave question says so instead of
naming the streaks in the store, which are the other account's by then; a
hidden tab re-reads the save before it asks, because its own copy can be
older. `GameBoard.twoTabs.test.jsx` pins it.

**So does its server ticket, and one ledger settles every fight.**
`src/lib/fightLedger.js` is the only code that talks to the server about a fight:
`openFight` when one begins, `finishFight` when it ends, `forgetFight` for a board
that goes without a result, `refuseDeal` for a deal this page cannot draw. The
board says what happened and never touches a ticket. The rules:
- **A finished fight is a row on the device before anything is awaited**
  (`src/lib/fightBook.js`, `terrible-teddies-fight-ledger`, twenty for each
  account, three days at most, since the server prunes the ticket by then), and
  the row goes only when the account is known to hold the fight. `owes(row)` says
  what is sent next: its log for the replay, the Doubler's and the night's share
  of a paid one, the pack-win of a fight the board dealt, or the report. The two
  keys older bundles wrote (`terrible-teddies-house-reward`,
  `terrible-teddies-pending-battle-sync`) are taken over when the book is read.
- **One call at a time**, because every ticket opened closes the one before it.
  Each call is given up after `CALL_MS` (15 s). What is owed on a ticket goes
  before the next deal is asked for; while it cannot be sent, the next house fight
  is dealt by the board, and reports wait up to an hour for it.
- **A deal is played only when it is of the fight that was asked for**
  (`isWhatWasAsked`: the deck in its order, the difficulty, the rule, the Nightly,
  the ladder's match) and its ticket has not been played on this page. Any other
  is closed and the deal asked for once more. So an e2e stub has to deal what it
  was asked for, or the board deals its own fight. A brawl's deal that got no
  answer at all is asked for once more too, since no other fight will do.
- **A replay and a report are never both sent.** A fight the replay will not pay
  (a closed ticket, a receipt of some other fight) is reported instead.
- **A report counts as delivered only when it is on the account's books**:
  `sync_battle_result` answers the same when it wrote nothing. `hasLanded` reads
  the player's row before the send and after it, and a row waiting to be sent
  again keeps the first (`before`). One fight more is this one only when the wins,
  the damage and the healing went up by its own figures; of two or more nobody can
  say, and it is taken for landed. Nothing goes out while the books cannot be read,
  and every fight the ledger itself sees counted moves the `before` of the others,
  where it was read (`beforeAt`) before that fight went out: a later reading has it
  already. A row is counted by the one tab that takes it off the list.
- **When a report goes.** Not within `REPORT_GAP_MS` (21 s) of the last, or while
  the fight on the table holds
  a locked deal, in this tab or another: the ticket a report needs would close that
  one. The book notes which account has such a table (`atATable`) until the fight
  is finished or left, an hour at most, which is how long a tab that died holds
  them up.
- What failed is sent again after a wait that doubles, up to an hour, and at once
  at the sign-in, a return to the tab, a reconnection and as the page goes
  (`useHouseRewards`). Nothing goes out under another account's session. A row
  filed by a clock that was ahead counts from now once the clock is right.

The board waits `DEAL_WAIT_MS` (8 s) for its deal, the sends ahead of it
included, and then deals its own fight. A brawl's deal is waited for up to a
minute (`BRAWL_WAIT_MS`), since it locks its match and a fight dealt here would
then not count, and a brawl the server says is over (`reason: 'match'`) is not
dealt at all: the player goes back to the ladder, which says so. One whose
locked deck this page cannot draw is conceded into the replay and ends on the
Defeat panel, which says why (`DEALING.unbuilt`) and prints no tab, and the
Slate has it as a loss. **While a deal is out the board says so and claims
nothing else** (`dealt`, `data-dealing`): the plaque reads "Shuffling the cards"
(`DEALING` in `houseLines.js`, `role="status"`), with a second line after 3 s,
and the turn slip, the deck counts, the energy, the health and Concede wait for
the fight. The rails hide theirs in place, so nothing on them moves when it
comes. A practice hand has no ledger and asks for no deal: it is a guest's, and
stays on the device.

**Summoning sickness.** A creature cannot attack on the turn it arrives. It
enters stamped `summoningSick` (shown as "Warming Up") and both per-turn flags
— `summoningSick` and `hasAttacked` — are lifted together by `readyCreatures()`
at its controller's next turn boundary; `canAttack(card)` is the single
predicate. Chuck's opening creature is stamped too, so neither side swings on
its first turn. Two traps to know about: the opponent-turn write-back must
re-ready its stale copy of the player's field or surviving creatures brick
permanently, and the opponent's field is readied *after* its attack wave, so
cards it played that turn still sit out the turn they arrived.
`describeCantAttack(card)` (`src/utils/battleUtils.js`) is the one place that
words a refusal and is null exactly when `canAttack` is true; `selectCardForAttack`,
`attackTarget` and `attackOpponentDirectly` all ask it, so a tap, the keyboard
and a stale selection get the same answer ("Let it come to you", "Still
finding the floor", "Needs a minute", "Still blushing", "Sleeping it off",
"Nothing to swing").

**Chuck's table holds only creatures and traps.** His plain specials (heal,
buff, draw, On the Tab) settle through `playPlainSpecial` in
`src/lib/barService.js`, pure and with `commitBarSpecial`'s result shape;
`executeOpponentTurn` runs `playPlainSpecial(...) || commitBarSpecial(...)`,
and a special nothing resolves is spent with a log line, so none can sit among
his creatures as a target with no health. His opener is `openerFirst(deck)`
(`GameBoard/turn.js`): the first non-special card of his deck, or an empty table
for a deck of specials. On the Tab costs him no bill, because nothing is dealt
to a side with no hand (`chuckCrew.test.js` still greps for `commitBarSpecial`).

**The board and Pub Brawl share modules, and a stored replay is the reason to
be careful.** The PvP edge functions bundle `src/lib/combat/engine.js` with what
it imports (`arrivals.js`, `barService.js`, `battleUtils.js`,
`GameBoard/turn.js`), the replay codec and the generated `combat/catalog.js`
(`pvp/decks.js` reads it; `catalog.test.js` fails once a card's combat fields
move and the file does not). Each function carries its own copy from the moment
it was deployed (see Deploy and drift guards), and walks a stored match again
against the hashes it recorded for as long as the replay is kept. A change to
what those compute for an existing input needs an `ENGINE_VERSION` decision (the
SQL `replay_put` checks the literal version too) or an option whose default
keeps the old result; an additive export (`describeCantAttack`,
`playPlainSpecial`, `openerFirst`, `playerEnergyForTurn`) is safe. A third
consumer replays the board's own fights the same way: `verify-house-reward`
bundles `houseBattle.js` with much of the same set (`arrivals.js`,
`barService.js`, `battleUtils.js`, `GameBoard/turn.js`, `opponentMind.js`) and
walks a ticket against the copy it was deployed with, so a change to what
those compute for an existing input changes what a ticket in flight replays to.
`HOUSE_ENGINE_VERSION` versions only the house table (`houseEngine.js`) and the
places `houseBattle.js` asks for the version (`playerAsFound`, `nightOn` for the
night's rule, and `hasMoves`), not the modules it shares.

**Every bear has a move of its own.** `src/data/bearMoves.js` gives each action
card, Chuck's regulars and Door-Staff Donna one named move on top of its ability:
its `name`, its rule and a `line` for the joke. The rule is data and nothing else
says what a move does: `moves.js` carries it out, `moveStats.js` answers for the
standing ones (more attack, less damage taken) and `moveWords.js` writes the
sentence a player reads, so words and rules cannot drift.
- **The kind is read off the row** (`moveKind`): a `cost` makes it activated (for
  energy, once a turn, or once a fight with `once`), an `if` or a `vs` or a trigger
  that waits for something (`arrive`, `kill`, `fall`...) makes it conditional, and one
  that is always on or comes round by itself is passive. `bearMoves.test.js` holds a
  row for every bear, no two names alike, and the length each word has room for.
- **No chance in it.** A move's target is worked out from the table
  (`weakest`, `strongest`, `best`, `worst`; the strongest is the highest number on a
  badge, a Royal friend's help included, and a bear in hiding is never picked), never
  chosen or rolled, so an intent is `{ t: 'move', i }` in a house fight and
  `{ type: 'move', instanceId }` in the pub. A bear answers each kind of moment once in
  a chain, so two of them cannot set each other off for ever; `friendOut` is once for
  each friend lost, and there are only so many of those.
  A press that would change nothing is refused and costs nothing (`doMove` answers
  null), `readyMoves` is the bears whose button is lit and `describeCantMove` is the
  one place that words a refusal. What a bear gains by coming round again stops at
  `GROWTH_MAX`.
- **A move is in play only where the fight stamped it** (`stampMove` puts `move` on
  the fight's own copy; `moveOn(card)` reads it). House fights are stamped from
  engine 4, the board's own always, a pub match when its rules say `moves: MOVE_BOOK`
  (`matchRules`, which only the server's match-making calls). Everything dealt before
  has no stamp, so an old ticket, match or replay plays and hashes as it did with
  neither version number moved (`ENGINE_VERSION` is still 1). A pub match with moves
  leaves its log out of `stateHash`, so a name or a line can be reworded without
  breaking a stored tape. Inside a fight, words and marks ask `{ playing: true }`;
  anywhere else `moveFor(card)`.
- **A shipped row is not edited in place.** A tape keeps the number of the book it
  was played from and is walked again against the rows, so a change to what a move
  does (not to its name or its line) is a new `MOVE_BOOK`, with the old rows kept, and
  a new house version. `moveBook.test.js` holds the hash of the rules.
- **Four sets of rules call the same hooks** (`onArrive`, `onDawn`, `onDusk`,
  `onSwing`, `onFace`, `doMove`): `houseBattle.js`, GameBoard's own rules (which borrow
  `moveMoment` and `playWave` from it), `combat/engine.js` and `battleSim.js`. A new
  trigger goes into all four. Chuck presses his own buttons on Normal and Hard
  (`pressMoves`) and leaves them alone on Easy.
- **On the board** a bear is picked up for its move as it is for a swing, and one
  that cannot swing but can press is still pickable. `MoveButton` then stands in the
  row of battle actions, M presses it, and the row makes room on a phone. Nothing is
  drawn over the felt but the mark in the card's corner (`MoveMark`: which kind,
  lit when it can be pressed, dimmed when it has been). `hasMoveLeft` counts a lit
  move, so End Turn stays glass. The three pieces that draw or say a move take its
  words as props, because TeddyCard is on the menu: **`TeddyCard`, `MoveMark` and
  `abilities.js` never import the book** (`coin.test.js` walks App's imports for it).
  Before a swing the prompt says what the other bear's move will do back
  (`strikePrompt`, `previewStrike`), which it can only know from both sides of the
  table: hand them `ctx` with `foe` in it.
- **In the pub** the button stands in the row under the felt, and M presses it.
  `data-lit="move"` is a bear that can only do its move and `data-lit="ready"` one that
  can swing. `PubLook` writes the move with `MoveNote`, so it does not hand it to
  `describeCard` as well.
- Browser tests: `bear-moves.spec.js` (the board, the Collection, the Deck Builder and
  How to play) and "own move" in `pub-brawl.spec.js`, by pointer and keyboard at phone
  and desktop sizes.

**The live example is Eggnog.** `resolveArrival({ keepEarnedHangover })` makes
its Nice coin hand back only the sitting its own pour added, not a hangover the
target had earned by swinging. It is off by default, and only GameBoard's two
arrival calls (the player's play and Chuck's wave, on the board's own rules: the
fight it deals itself when the server does not) pass true, because a stored
replay's hash was taken with a Nice coin that woke a bear already sitting out.
A fight the server dealt runs on `houseBattle.js`, which passes no option, as the
Pub Brawl engine and the replay that pays the fight do. So the board's own
rules and the other two differ in that one rare case,
**on purpose, until the owner decides to move the engine over**: a bump makes
every stored replay answer `incompatible`, and it takes a new migration for
`replay_put`'s literal, the option passed in `engine.js` and the "in a PvP
replay" block of `arrivals.test.js` rewritten. That file pins both modes and a
real engine-and-codec walk (state hash `ce84f265`), and `GameBoard.test.jsx`
pins the board's two sites.

**The balance sim plays by the house's rules.** `src/utils/battleSim.js` seats
`openerFirst(deck)`, settles specials with `playPlainSpecial(...) ||
commitBarSpecial(...)` and calls the same hooks for a bear's own move, both sides
playing the way Chuck does on Normal. Two things it cannot see, so never tune a
move by it alone: neither side has a hand, so a draw is worth nothing there, and
nobody picks a target for a move's sake, so "+damage to a bigger bear" looks
idle. The seeded corridors that read it (`naughtyList`, `afterHoursCards`,
`nightTwoCards`, `quickieCards` and `legacyWave` in `src/data/`: no new card far
above or below an even fight) move with any change to a card, to a move or to
`opponentAI.js`; a card that leaves its corridor is retuned, never the corridor.

**Cards on the board.** `TeddyCard variant="board"` is the table layout: the
rows are zoomed to fit the felt (0.64 on a 320px phone), so the cost (paid)
and the rarity line (the frame says it) go, the stats become 28px badges, and
Taunt is a frame treatment. Small print grows with `legibleSize(px, zoom)` to
stay at 8px or more on screen, and below a row zoom of 0.8 the card drops its
name (`nameless`). That is safe only because every card's slot says it in
words — `describeCard` (`src/lib/abilities.js`) through GameBoard's
`CardWords`, name first where the card is content rather than a control — and
the face is aria-hidden. A card whose picture is away keeps its name at any
zoom, because every such card otherwise shows the same back; that name grows
with `legibleSize` too, with no 14px cap, or a short phone drew it at 6.3px.
The mini card-back mark is 18px in the card, so that same zoom still leaves
it at 8px. `attackDelta` is what a Royal ally adds right now
(the badge shows the attack the card hits for, emerald when raised, from
`StatBadge`'s `raisedBy`), as `costDelta` is Swarm's discount on the cost
coin; `resting` dims the art only, so a resting Taunt creature's frame keeps
its strength.

**The hand** overlaps as it grows (`fitHand`, measured), each card keeping a
visible strip of at least `HAND_MIN_STRIP` and never under 44 screen pixels
through the zoom; only past that does the strip scroll. On a touch screen the
first tap raises a hand card (and opens its preview) and only a second tap on
the raised card plays it, because overlapped cards hide their cost coins; a
held finger raises too and never plays. A mouse click, Enter, Space and a
screen reader's activation (a click with no finger behind it) still play at
once. **`CardPreview`** is the enlarged card, placed on the felt clear of the
row it was opened from (`previewPlacement.js`): hover (with a grace period so
the pointer can move onto it, WCAG 1.4.13), keyboard focus, the I key (which
reaches every card, tab stop or not), a held finger on a table card, or the
raise; Escape closes it. It is aria-hidden: the card's words already say it.
Beside it stand the ability's rules, the bear's move and the joke
(`captionHeight` counts all three). The move is never dropped; on a short felt the
rules go first, and the joke stays wherever the card reads. A hand card may have
the whole table when neither half holds a readable one, and Close has room of its
own (`CLOSE_ROOM`). Closing one (`hidePreview`) leaves the hover grace timer alone: clearing it left a
hover preview stuck open when the focus moved.
After a keyboard play, attack, Cancel, End Turn, Rally or Play Again, the
focus moves to the card now in that place, the next attacker or End Turn
(`refocusRef`) — but only if it was lost.

The battle board is a fixed-height flex column (rails, table, controls,
hand). The two card rows are fitted to the felt by measurement — `fitField`
in GameBoard, a ResizeObserver that sets their CSS `zoom` from `fitRows`
(`GameBoard/fit.js`, pure) — because
viewport-height breakpoints cannot see a phone's browser toolbars or the
control row wrapping, and with them the player's row spilled onto End Turn.
`e2e/responsive.spec.js` pins this at real phone viewport sizes. Two things
keep the measurement honest: the board's height must stay definite (the felt
is measured from it), and anything that can appear mid-turn — status chips,
the targeting prompt, the controls on Chuck's turn — reserves its space, or
the table resizes under the player's finger. `fitRows` always answers for a
full table of three a side, whatever is on it: a row that grew with the count
moved every other bear when one was played, killed or aimed at. The hand steps
down by viewport
height (`.board-zoom`). With a mouse the board keeps at least 640px and
scrolls past that, so zooming the browser in does not shrink the cards;
landscape phones get a "turn your phone upright" card (`.rotate-hint`).

**Each side's rail is a hero** (`GameBoard/HeroPlate.jsx`, styled in
`battleBoard.css`): a face, a name, the health bar and, for the player, the energy
as shot glasses (`EnergyRow.jsx`). A face is a crop of a painted card, a fixed
spot of every picture, so `src/lib/heroPortrait.js` lists the paintings that have
one there (`FACE_ON`, each looked at); a new card is never picked until somebody
adds it. Chuck has his own portrait, the player's is the rarest bear of the deck
they were dealt (`captainOf`), and a ladder rival's is chosen by their name and is
never Chuck's (`rivalFace`). A straight blow at the face is aimed at the rail:
`[data-face-attack]` is laid over Chuck's plate only while it is a legal move, so
picking an attacker moves nothing on the table. Chuck's lines come out of the
rail from lg up and stand on the centre line below it. The lanes behind the rows
(`.felt-lane`, `laneBox`) are print on the cloth, and `ClothPrint.jsx` prints the
house's joke only where the cloth is bare.

**Dragging is a second way to do what a tap does** (`GameBoard/useCardDrag.js`):
a hand card pulled up onto the table is played, a ready bear pulled at a target
swings, and a release anywhere else does nothing. Both go through the same
handlers as a tap, so no rule lives in the drag. A press becomes one after
`DRAG_SLOP` px, and the click the browser may send after it is swallowed. While a
bear is picked or pulled, `AimThread.jsx` draws the stitch from it to what it is
aimed at; it and `DragGhost.jsx` are aria-hidden. Look a slot up with `slots.js`,
never a selector built from an id, and measure one with its `rectOf`: an older
WebKit answers `getBoundingClientRect` in the zoomed element's own pixels.

**Combat feedback** (floating numbers, hit shake and flash, the attacker's
lunge, the stuffing that comes out, the crumple on death, the face-hit vignette,
the turn banner) is driven
by short-lived events from `pushFx` and drawn by the cards and heroes
themselves (`FieldSlot`, `HeroPlate`; the pieces are in `GameBoard/fx.jsx`), which
read them through `FxContext`. The attacker crosses to what it hits (`useLunge`
measures the way), so what the blow draws waits for it to arrive (`landsLate`,
`.fx-late`; the health figure does not, and is right from the press): the events of one blow are pushed together, and that is told by their
ids being neighbours. A card going from the hand to the table travels there and the
row makes room (`useRowMotion.js`, Web Animations on the card inside its slot, so
a measured slot is always where it will rest).
Context rather than props on purpose: a creature that dies stays on screen for
its exit, rendered by AnimatePresence from props frozen *before* the killing
blow, and only a context still reaches it. An earlier version drew numbers at
each card's captured screen position instead; that went stale whenever a row
re-centred, and in WebKit builds whose client rects ignore CSS `zoom` it put
numbers on the wrong card. No game state waits on any effect; the battle log
stays the accessible record, every effect is aria-hidden, and all of it stops
with the Animations switch and reduced motion. The field rows'
`AnimatePresence` is keyed by `gameId`, so Play Again does not play the last
game's cards out as if they had died.

While a game is in play GameBoard sets `html[data-screen="battle"]`, which
moves toasts off the controls: onto the measured centre line on phones
(`--battle-centre-y`), and from md up into room at the top of the log column
that the log steps down to make (GameBoard measures the toast list), so a toast
covers neither the log, the controls nor the cards. Battle toasts are only for
what the board cannot show — a rule refusing a move, or a legal play that did
nothing ("Already fully stuffed"); a play, a hit, a kill or a heal is drawn on
the table and written to the log, and a toast repeating it is noise. The same
attribute turns off `overscroll-behavior`, so a pull-to-refresh cannot reload
a live battle (which books a loss), and holds the cloud save's decisions
(see Cloud save). The board's screen-reader announcer is a `role="log"` of
recent entries, not one line of text — Chuck's turn writes several entries in
a single render. The log keeps 24 (`LOG_KEPT`) and the announcer the last 16
(`LOG_SPOKEN`), enough for the longest Chuck turn hurried into one render.

**Four things share the middle of the felt**: the turn plaque, the turn banner, the
ability callout and an enlarged card that needs the room. The plaque steps aside
(`invisible`, so nothing moves) while the banner or the callout is up, or it covers
the callout's first line, and while a card is read over it (`overCentre`), or it
stands on the words; the callout prints the word on the card (`abilityLabel`), not the engine's key. The turn slip
is one line under the felt on a phone, where a long one can end in an ellipsis (the
log has it whole), and two reserved lines from md, where
`e2e/combat-feel.spec.js` fits every line it can say.

**Last call, the Tab and the words on the board.** `LAST_CALL_HP` (5, exported
from gameStore) is the one number for last call and the comeback achievement.
The first time either side is at or below it (and alive; a concede is not a last
call), once per game, GameBoard writes a log line (the accessible record), shows
a "Last call" banner (it and the turn banner take turns, 1.3 s each), has Chuck
speak a `lastCall` line (when one hit takes him from above 8 HP to last call, it
wins over his near-death line) and sets `data-last-call` on the board, which
fades `.house-lights` and `.felt-lamp` in under all content (a cold-white wash:
no text's contrast moves, no new colour signal on the board). The result
panel's rewards are printed as a bar tab (`GameBoard/BarTab.jsx`): a `<dl>` with
dotted leaders (a screen reader hears "Damage dealt, 31"), "Battle Rewards" kept as
visible text under an aria-hidden "THE TAB", Chuck's running bill read from the
store's `totalDamageDealt` (no new field), the level bar, level-up row (with the
house-rank promotion line) and Battle Pass tier line as before, and one footer;
the four stat rows go sr-only below 700px tall. The panel (`GameBoard/ResultPanel.jsx`)
opens on its headline and scrolls under a foot that stays put, where Play Again
and the way out are: nothing scrolls it as it opens, and `result-panel.spec.js`
holds the headline and both buttons on screen at every phone size.
Result copy is picked **once when the game ends** and kept in a ref
(`pickResultCopy`), never re-rolled by a render. The enlarged `CardPreview`
shows the card's flavor line through `FlavorLine` (aria-hidden like the rest of
the preview; `previewPlacement.captionHeight` counts it and degrades flavor,
then key hints, then rules, in that order). The emote buttons are named as the
pass sells them (`cosmeticLong`), not by their save keys.

Leaving a live battle — the board's own "← Menu", Concede, or the system Back
— asks first in `LeaveBattleDialog` (Keep playing is the focused default and
Escape). App's game screen renders no BackButton; GameBoard's ref exposes the
same `requestLeave()` for any other caller. A reload or close mid-battle books
the loss from GameBoard's pagehide listener.

### Challenge System

Daily/weekly challenges use real stats from the store:
- `todayWins`, `todayBattles`, `todayDamageDealt`, `todayCardsPlayed` (reset daily)
- `weekWins`, `weekCoinsEarned` (reset Mondays)
- `claimedChallenges[]` persisted to prevent double-claiming
- `syncPeriods()` stamps a never-anchored period without resetting it, and
  resets one whose stamp has moved on: an un-stamped week once left "Collect N
  New Cards" satisfied and re-claimable every rotation

### The Nightly's poster

`DailyFight.jsx` is the briefing for tonight's fight, drawn by
`components/nightly/*` from `src/lib/nightlyPoster.js` (pure, relative imports
only, because e2e loads it under node). `NIGHT_LOOKS` has one look per rule in
`MODIFIERS`: a new rule needs one, and `nightlyPoster.test.js` fails without it
and measures every ink on every surface, since axe cannot read a colour through
the sunburst. The figures (`ruleGlance`) are worked out from the tables the fight
reads and checked against a fight dealt by `createHouseFight`. **Last Call is one
line**, `LAST_CALL_TURN` in `dailyFight.js`: its name, flavour, rule, figures, share
text and fight all follow it. It is 5; at 8 the ten-card decks of Normal and Hard
had run dry first and the night changed nothing. Engines 1 and 2 were dealt it at 8,
so a deal or a replay on one of them plays and is described at 8 (`nightOn`), and a
function older than the page, which would deal version 2 under a poster that says
Five, has that one night's deal turned away (`nightAsPosted`, asked by `fightLedger.js`):
the board deals its own. Putting 8 back is safe until version 3 has dealt that night
to players; after that a change of turn is a new engine version. `comingNights`
names a crew only when it is certain, so the name is left out until the season
snapshot has loaded and on a night a season opens or shuts part way through. The
night turns over at the player's own midnight (`NightClock`, `localDateKey`): an
open poster becomes the new night's, and a press landing after midnight on the old
one turns it over instead of starting a fight. The seat is dead for
`DOUBLE_PRESS_MS` after the briefing opens, and again each time an open one turns
over: one sitting a night. Its sticky last row reaches over `SCRIM_PAD` (`FOOT`),
so a change to one changes the other; a sticky row cannot rise above its own
container, which is why the wrapper round it is `contents` below md. In e2e,
`page.clock.setFixedTime` moves `performance.now` away from the animation
timeline, so poll for a resting opacity rather than read it once.

### Pub Brawl: what the server decides

Pub Brawl is the live, rated game. The player sends intents to `pvp-queue`,
`pvp-invite`, `pvp-action` and `pvp-timeout` (shared glue:
`supabase/functions/_shared/pvp.ts`), which run the client's own engine
(`src/lib/combat/engine.js`) and store the result. This section is what they
check instead of trusting.

**Which cards a rated deck may hold** (`fieldable` in `pvp.ts`, which calls
`judgeDeck` in `_shared/pvpOwnership.js`: pure JS with explicit `.js` import
extensions so Vitest and Deno both load it; its header is the long version).
Every card must be a starter (`STARTER_IDS`, equal to `FRESH_START.cardIds`); in
the pack ledger `pack_owned`, which only `settle_pack_open` writes (the server
rolled that pack); a Battle Pass card the save claims (`PASS_CARD_IDS`, a
literal list with a parity test); or one of at most **K** more that only the
cloud save vouches for. A seasonal card must also be in season
(`open_card_pack`'s snapshot; a deck with no `BUNDLED_SEASON_IDS` card is
decided without it).

`put_player_save` takes any JSON object and, since `20261215200000`, stores a
copy cut down to what the account's ledgers and a daily allowance explain (twenty
new cards a day beyond the pack receipts: see The server's economy), but the save
still proves nothing by itself: it is believed only as far as an honest account
could have come by cards the server never saw, which means the daily login (it
draws unowned cards). K is bounded
by the account's age (`claimAllowance`, from `dailyCardCeiling`, a search over
every claiming pattern through the real `resolveLogin`, so retuning the streak
or the reward table retunes it, once the pvp functions are redeployed: they
bundle those files, see Deploy and drift guards): 1 for a new account, 3 at a
day, 6 at three, 12 at ten, 27 at thirty, counted per deck, because a false
refusal of an honest player costs more than the cheating it stops. The age is
auth's `created_at` (`auth.admin.getUserById`, so `SUPABASE_SERVICE_ROLE_KEY`),
asked only when a deck needs more than a new account's one card.

A read that fails (`pvp_save_of`, `pack_owned`, the age, or the season for a deck
that needs it) throws: the function answers 500 `{ ok: false, error: 'server' }`
with a Sentry report, never "you own nothing". A player sees one of three
`DECK_REFUSALS` ("That deck has a card you do not own.", "...a seasonal card that
is out of season.", "The house cannot confirm you own every card in that deck.
Swap some out."). Only `pvp-queue` and `pvp-invite` call `fieldable`. The pvp
RPCs are service-role only, so it is the one gate: SQL `pvp_deck_ok`,
`pvp_enqueue` and `pvp_invite_create` check shape only, and any new caller must
run `judgeDeck` first.

**Deliberate, not oversights.** Battle Pass cards are free to claim; an account
past about ten days is believed whole; a device clock moved to an unclaimed date
claims the daily again; `settle_pack_open` ledgers for any signed-in caller (30
a minute) without checking that a pack is held, so a forger can fill the ledger
within days; a pack rolled on the client when the roll was unreachable is in no
ledger. The end state is for the server to grant the daily and pass cards itself
and gate `settle_pack_open` on a held pack: **server-held pack inventory is an
open owner decision**, as is `report_ladder_result` still taking the win of a
client that carries no locked ghost deal (see the ghost ladder below;
`publish_ghost` checks a deck's shape only). The cloud save is therefore read
server-side, only to bound a claim; the header of
`20261023000000_cloud_saves_and_rank.sql` ("nothing on the server reads it to
grant") predates that and stays, being an applied migration.

**The screens** are `PubBrawl.jsx` (the controller: one request at a time, a word
after 2.5 s, given up at 10 s) and `components/pub/*` (lobby, queue, reveal,
mulligan, table, end). They draw `view.legal` and never decide a move.
`pub/pubTable.js` holds the pure helpers and `pub/pubLines.js` every line of copy,
its figures held to `src/lib/pvp/timing.js` and the `pvp_rate` windows in the SQL
by `pubLines.test.js`. PubBrawl must not import GameBoard: it is its own lazy
chunk. On opening, `pvp-queue` `status` gives back a seat this account already
has, in the queue or in a match; a finished match it names is remembered and never
shown or paid again. That look is asked again on the poll until it gets an answer
(`SEAT_ASKING`), since a match's clock runs through a bad line. An invite link
(`?pub=`) opens the pub on its table by itself,
and so does a reload in the middle of a match: `src/lib/pubSeat.js` keeps the seat
in sessionStorage, for this tab, this account and five minutes. Two players of one
name are told apart on the table (`src/lib/pvp/lines.js`). The flag, "← Menu" and Back all go through `PubForfeit`, and
leaving books what the table shows once the forfeit has been answered (an action on
a match that has already ended answers `closed` with no view); a forfeit that gets
no answer, or a page that is closed, books nothing on the device. The match lives in
this screen's state, so anything in App that would put another screen up asks
`pubRef.current.inMatch()` first (`startBrawl`, a ping's tap), and `onMatch` shuts a
ladder left open over the queue. A fight taken there gives the stool up first
(`seated()`, `standUp()`), or a rival sits down to nobody: `leave` answers ok to a
stool a rival already has, so `standUp` reads the status after it, and a join still
on its way is waited for.

A match is booked once (`recordLiveBrawl`), and only after `takeMatch`
(`pub/pubBook.js`) says it may be: the result can reach a tab nobody has touched
for a while, so that re-reads the save first, refuses a save another tab has since
signed somebody else into, and leaves a mark beside the save
(`terrible-teddies-pub-booked`, account and match) so that two tabs on one match
book it once between them. For the fight log the screen remembers two decks, the
one it queued with and the one an invite was made or taken up with, and picks by
`view.kind` (`ladder` is the queue); a match come back to after a reload is filed
without one.

A new request goes through `ask()` and `patiently()`. **A join, an accept or a
leave that got no answer, or a `server` one (`lost`: the stool is written before the
answer is put together), leaves the seat unknown** (`unsure`), so the screen keeps
asking for its status until something definite comes back, and sends a leave again;
`claimed` counts as a held stool (`seated`). A ghost fight starts only from the
queue screen, and only once the stool is confirmed given up. A live match does not
set `html[data-screen="battle"]`, so announcements are not held back during one.
`pvpPost` (`src/lib/pvp/client.js`) always answers, and never throws: no answer in
`GIVE_UP_MS` (10 s, the session's renewal included) is `unreachable` and the request
is dropped, and a body with no `ok` in it (the platform's own error page) is `auth`
or `server`. The screen's own looks tell `hear` how it went: one `unreachable`, or
two `server` answers in a row, shows the offline line, and the next good answer
takes it down.

**A stool is held by being seen.** Every `status` read refreshes `pvp_queue.seen_at`
(`20261228130000`; at most one write in 20 seconds), and `pvp_claim_pairs` drops a
stool unseen for five minutes before it pairs anybody. A hidden tab therefore asks
every 50 s (`QUEUE_HIDDEN_POLL_MS`; a browser holds a hidden tab's timers to the
minute), and `timing.test.js` keeps `STOOL_STALE_MS` equal to the SQL's five
minutes. A page that closes, or a screen taken down, in the queue sends a keepalive
leave (`leaveOnTheWayOut`), which alone closes most of it on a database without the
migration (`cors` in `pvp.ts` lets the browser remember its preflight for ten
minutes, because one that is quitting sends the leave only if it need not ask); nothing is sent about a match, which a reload comes back to, and a late
leave touches only a `waiting` stool. An explicit cancel (`giveUp`, from
"Leave the queue" or walking out of the pub) calls `pvp_give_up_stool`
(`20270101140000`): the stool is read again under its lock, a claimed pair is
released and the rival keeps their wait, and a match that opened first is
returned. Sitting down to an invite gives up both
players' stools (`20261228130100`, and the client asks for its own on a database
without it), or the friend's match would end in a stranger's.

**What the functions answer.** An invite's `preview` is `code`, `name`, `kind` and
`rules.id`, built field by field: the row also holds the host's deck. `bad` (400: the body is not a JSON object),
`slow` (429: the action budget, or the emote budget of 6 in 30 seconds through
`pvp_rate('pvp_emote')`, `20261212120300`; an emote bumps the match version under
whoever is mid-move and dropping the bump would change every stored replay hash,
so the engine is left alone and the emote is rationed), `server` (a failing
`rpc()` answers `{ ok: false, error: 'server', message: SERVER_LINE }`, with
`SERVER_LINE` from `src/lib/pvp/lines.js`; an uncaught throw is a 500
`{ ok: false, error: 'server' }` with no message), `auth` (401: `_shared/jwt.ts`
throws when neither the keys nor the auth server could be read, so an outage is
`server`; every function that calls it answers that throw itself, and `replay` asks
only for a save), and the open reasons `taken` and `busy` from `pvp_open_direct`.

What Sentry is told, and so what to search for: `pvp-rpc:<name>` is the
database's own words from a failed `rpc()` (`pvp_close_orphans` reports under it
too, except where it is simply not migrated in yet, which is not a fault),
`pvp-<function>` (`pvp-queue`, `pvp-action`, `pvp-invite`, `pvp-timeout`) is an
uncaught throw, `pvp-timeout` is also one match the sweep could not end (the
sweep goes on to the next), and `pvp-invite-fill` is a lost invite fill, the
fallback described below.

A stored move is small: `intentForStore` (`src/lib/pvp/authority.js`) builds it
field by field (`type`, `instanceId`, `attackerId`, `targetId`, `tauntId`,
`toss`) and refuses a field in a shape the engine cannot read.
`INTENT_STORE_MAX_BYTES` (2048) equals the CHECK `pvp_actions_intent_size`
(`20261212120200`, `NOT VALID`, so old rows are not scanned; the file prints the
count and `VALIDATE` steps), and `authority.test.js` fails if they drift. **A new
engine intent field must be added to `intentForStore` or it is silently
dropped.** `src/lib/pvp/decks.js`'s `KNOWN` holds a card's id and the integer it
is filed under; `decks.test.js` checks every catalogue card is served.

**No match without two seats.** `pvp_players.user_id` cascades, so deleting an
account used to leave its match `active` with one player, locking the survivor
out of the queue and every invite. `pvp_close_orphans()` (`20261212120000`)
finishes every active match with fewer than two players (the survivor wins by
forfeit; nothing is settled, so no rating moves and no slip or replay is
written) at the start of each `pvp-timeout` sweep, inside `delete_my_account`,
and once as a repair in its own migration. `delete_my_account` has one definition
(`20261212120100`; its header lists what it clears, including the player's name
on their slips, which becomes "A former regular"). Names inside a finished
match's state and log and an opponent's saved replay stay, since a replay's hash
covers the seat names.

`pvp_lock_players` (`20261212120400`) takes a per-player transaction lock, lower
id first, in `pvp_open_match` and `pvp_open_direct`, so two openings sharing a
player cannot both pass `pvp_busy`; `pvp_open_direct` also spends the invite in
that transaction (`spent: true`), and the edge function fills the invite itself
only when the marker is missing. Anyone redefining `pvp_rate`,
`delete_my_account` or `pvp_open_match` starts from `20261212120300`,
`20261212120100` and `20261212120400`; `pvp_open_direct` from `20261228130100`, and
`pvp_enqueue`, `pvp_queue_peek`, `pvp_claim_pairs` or `pvp_timeout_due` from
`20261228130000`. `pvp-timeout` and
`replay-prune` are called by a scheduler with `x-pvp-cron-secret`
(`PVP_CRON_SECRET`, `verify_jwt = false`; see Deploy and drift guards), and
`supabase/functions/_shared/pvp.test.js` is the pattern for testing the Deno glue
under Vitest (it mocks the esm.sh client, `jwt.ts` and `sentry.ts`; `jwt.test.js`
beside it and `verify-house-reward/index.test.js` are built the same way).

**An idle minute makes no request, and a minute with anyone in the queue is not
idle.** The scheduler is SQL: `private.pvp_cron_call`
(`20261214235900_pvp_timeout_cheap_cron.sql`) posts through `pg_net` with the two
Vault secrets, but a `pvp-timeout` minute in which no active match is past its
deadline and nobody is in the queue (`private.pvp_timeout_due()`) returns before
Vault and the post. The overdue test is served by the partial index
`pvp_matches_due_idx` and the waiting test by `pvp_queue_waiting_idx`, and
`scripts/check-migrations.sh` fails if either plan stops using its index; a
`claimed` row counts too (the sweep puts a claim older than twenty seconds back in
the queue), and reads the handful of rows of a table that holds only the people
searching now. The queue counts because the sweep is also the matchmaker's net
(`handleTimeout` pairs the stools): a hidden tab asks once a minute at most
(`src/lib/pvp/timing.js`), one on an older bundle never, and the first version of
the gate (overdue matches alone) left two such players waiting until a tab came
back. A `waiting` stool counts only while it has been seen in the last five minutes,
or one closed tab would post every minute for good. `pvp_timeout_due`'s newest body
is `20261228130000`'s, and the ops file carries the same one. An
orphaned match is still ended when its own deadline passes. A match that really
times out is posted on the next tick, within about a minute; `replay-prune` never
takes the early return. The first file schedules the jobs (see Deploy and drift
guards).

**The ghost ladder is settled apart from the live game.** A fight against a saved
deck (a `ladder_matches` row; its `deck` is the ten-id snapshot the challenger
fights) is a ticket of kind `ladder` (see The server's economy):
`verify-house-reward` takes the match id and the challenger's deck, deals the ghost
from the snapshot (`prepareLadderDeal`: a mirror match under the standard rule, the
ghost's cards as printed and the player's own 30 health, with Normal's energy and
mind; the board's own fight against a ghost is the same one, and a deal stamped
before house engine 3 was Normal's crew, buffs and 36 health included), and at the
end replays the fight and books the result through
`ladder_book_result`, the one place the rating, the wins and the caps move
(`apply_verified_house_reward` and `report_ladder_result` both call it). It
rate-limits against the challenger (10 in 10 minutes, `20261215130000`; from
`20261215120000` alone, every verified result raised "not signed in" inside the
apply, which the function answers as `slow`, so the client sent it again and
nothing booked), lets 24 winning results a UTC day move the books
(`ladder_players.day_attested`; more close the ticket with no change), and moves a
rating at most 80 a day each way (`ladder_grant`). `report_ladder_result` still
answers a client that sends no locked deal, as it did: the attested win, after the
same 15-second floor (`early`) and under the same caps. Where the match does have a
locked deal it answers `unverified` to a win the replay has not paid and books only
an explicit forfeit (`p_forfeit`: one loss, and the ticket is closed so a later
replay cannot add a win). GameBoard takes the replay's path when
`ladderResultPath(deal)` is `verify`: a walk-away from such a fight is conceded
into the replay (one loss), the receipt reaches the ladder from the replay's own
answer (`onVerified`) and nothing is reported again, and a locked deal the board
cannot build is conceded as a loss. The line a player leaves the rival
(`GameBoard/LeaveLine.jsx`) goes as it is picked, once the ladder has booked the
fight, because `set_match_taunt` takes one line, once, on a booked fight: it was
once read as the receipt landed, a second after the fight, and no line picked
after that ever left the page. A ticket already open when a deck is taken off the bar keeps
the deck it was dealt (the snapshot is on the match).

### Replays and sharing

**The pictures a player can send** (the ladder card, the pull, the Nightly:
`victoryCard.js`, `pullShare.js`, `nightlyShare.js` in `src/lib/social/`) are one
frame, `shareFrame.js`: felt, brass rim, the wordmark and one of the front page's
drawn bears, never card art, because a stranger sees them. A canvas asks for no
font and draws the next face along, so every draw waits for `shareInk` (Baloo 2's
two weights and the bear, 3 s at most; `paintedCard` does both), and a missing bear
is the mark from the back of a card. A press that beats the picture waits for it:
800 ms for the pull and the Nightly (`inTime`; the words go alone after that, while
the tap still opens the sheet), and as long as the drawing takes on the ladder. It
reads no classes either:
`shareFrame.test.js` holds its colours to tailwind.config.js and index.css. The
bears are JSX, so `shareBear.jsx` is a lazy chunk of its own.

A night is a stored replay; **kept** means starred or shared in any way. A
player keeps at most 50 (the 51st star or share answers `full`; a night already
kept takes no new place), and starring, sharing and stopping a share spend one
pace of 30 in 10 minutes (`slow`). Saving is paced at 60 an hour through
`replay_throttle` **before** the engine walk, so a flood costs a counter, not an
engine run (`20261212140100`). `replay_prune(p_owner)` ranks only that player's
tapes (`140200`) and `replay_summary` answers at most two names of 24 characters
whatever the log holds (`140300`). `replay_unshare` (`140400`, owner only) takes
the link off for good (sharing again mints a new code), turns the privacy back to
participants and leaves a star alone: it is the only way a shared night stops
counting. Deploy the `replay` function after all five migrations (`140000` to
`140400`); until `replay_unshare` exists the function answers `server` for the
unshare op, which the player reports as a share it could not stop.

The save path is `answerSave` in `supabase/functions/replay/guards.js`, and the
order is the point: `logProblem` (`src/lib/replay/codec.js`: at most 8192 bytes
of compact JSON, a plain object, `v` equal to `ENGINE_VERSION` else
`incompatible`, a finite seed, two decks of 1 to 40 ids, exactly two string names
of at most `REPLAY_NAME_MAX` (64) characters, plain intent rows), then the pace,
then the walk in a `try`/`catch` (`bad`, which also checks the client's own
hash), then `cleanName` on both names (cut to 24 characters, "You" and "Them"
when too little is left). A name that changed is re-walked under the clean
names, stored under the **new** hash and checked by `logProblem` again.
`compileTape` (`src/lib/replay/houseTape.js`) uses the same `cleanName`, and
`nightTitle.js` is the only place a row's names become a title. Codes: `auth`,
`bad`, `size`, `incompatible`, `deck`, `hash`, `slow`, `full`, `missing`,
`private`, `server`. `guards.test.js` pins the order.

Two failures of a save reach the error reporter (`captureEdgeError`: a Sentry
event with `function: replay-save` when `SENTRY_DSN` is set, and the log): a pace
that could not be asked (the player gets `server`; the log names the migration
that cures a missing `replay_throttle`, `THROTTLE_MISSING_LINE`) and an engine
that throws on a log that passed `logProblem` (the player gets `bad`). A failing
`replay_put` is only logged, and `replay` is not wrapped in `withSentry`.

**Who may watch.** A friends or public tape is watchable by viewers who follow
the owner (befriending writes a follow each way). A blocked pair is excluded from
the follows branch and the feed, and `follow_player` refuses a blocked pair with
the answer an unknown code gets, so a block is not announced (`20261212140000`,
which also stopped `replay_share` turning an unknown privacy into `public`). A
public share link is an address anyone may hold: a block does not touch it, and
it dies when the night is unshared. Stopping a share is not counted in analytics
(`SHARE_OUTCOMES` has no value for it). Open to a stranger holding a ghost code,
by design: the lineup, a challenge and a gang tag. `check-migrations.sh` pins the
SQL side ("a block closes the follow path", "replay limits", "replay_prune ranks
the saver's tapes", "replay_unshare").

`ReplayPlayer` is a modal dialog (`useDialog`: Escape, Back and a focus trap), and
a tape that will not load, a star that did not take and a share that failed each
say so in its own notice. A target that brings its log plays at once, and the bar
is asked only for the row under it. The star, the share and "Stop sharing" are
drawn unless `replay_open` answers `mine: false` (`20261228160000`; SQL from before
it answers no `mine`, so they stay up and a refusal, `missing`, says the night is
somebody else's). "That night is not yours to watch." is said for `private` alone.
**Both sides of the table and the controls stay on the screen on every beat**
(`e2e/replay.spec.js`, from 320x568 up): a side is one line of cards that overlap
and never wrap, drawn at the zoom `rowZoom` works out from the height the screen
has left, and the transport is sticky at the foot of the screen from 480px tall
up. A new row in the player has to come out of `FIT` there. The cards drop their
names below a zoom of 0.8, so each says itself in words beside its face
(`describeCard`), and a refused star is answered beside the button. Every
request has ten seconds, the wait for the session included (`REPLAY_TIMEOUT_MS`
in `src/lib/replay/client.js`; then `unreachable`), and an answer with no `ok` of
its own is the platform's, read as `auth` (401, 403) or `server`. The dialog's
Close is the shared `DialogClose` in a `SCRIM_PAD` scrim (App), which is what a
toast over a dialog is measured to clear. A player's own nights are listed only
once a session with a token exists (`useReplayNights`, `src/lib/replay/mine.js`:
empty until then, fetched when one appears, cleared when it goes), all that the
bar sends, with the kept ones first (`src/lib/replay/nightList.js`: that list is
the only way back to one, to unstar it or stop sharing it). Player Stats stays up
behind the player, so a star or a share the bar took is told to that list
(`src/lib/replay/marks.js`), and a brawl sat second at shows neither mark, since
they are the first seat's (`mine` on each row of `replay_mine`, from the same
migration). `listReplays` does not
send the `mine` op at all without a token, nor does a star or a share go out:
`replay_mine` is granted to authenticated only, and an anon bearer is a 401.

### Social identity and data export

- **Taking a deck off the bar.** `unpublish_ghost()` (`20261212150000`) deletes
  the caller's `ghost_decks` row, so the dare link stops answering and no new
  fight, challenge or cup draw can open against the deck (a ticket already open
  keeps the deck it was dealt and still settles; the rating stays). It also
  deletes the follows made through the dead code, except a pal's, and only when a
  deck was removed, so a retry changes nothing. The control is "Take it off the
  bar" in `SocialHouse`, a two-press button (armed for 6 s) with the double-tap
  and key-repeat guards; against an old server it says "This server cannot take
  a deck down yet. Yours is still on the bar."
- **The pages a shared link opens** (`/duel/<code>` and `/slip/<id>`:
  `api/duel.js` and `api/slip.js`, drawn by `duelPage.js` and `slipPage.js` in
  `src/lib/social/`) tell three answers apart: found; gone (no row, or half a
  code), a 404 that says there is nothing at the link; and no answer, the general
  page. The database gets 2.5 s (`PREVIEW_WAIT_MS`), because a person looks at a
  blank tab until then. `sharePages.test.js` calls both handlers; it is in `src/`
  because the host publishes every file in `api/` as a function.
- **Who sees a linked handle** (`20261212150200`). A pal sees both the Discord and
  X handle (`list_friends`, `find_players`); a stranger sees a Discord handle only
  by typing all of it into `find_players` (exact, case folded, 2 to 32
  characters, never a substring: a partial match would be an oracle for the
  masked name); the X handle is never searchable; `suggest_friends` and
  `list_friend_requests` no longer return `discord_name`. `handleVisibility` in
  `src/lib/social/friends.js` prints that rule to the player, so change the SQL
  and the line together.
- **Capability flags.** The client goes live at merge and the SQL when applied,
  so a sentence true only after a migration waits for a `feature_flags` row
  (`flagEnabled(key, false)`: absent is off) that the migration seeds in the
  transaction that changes the behaviour (`ON CONFLICT (key) DO NOTHING`, so a
  replay keeps a flag the owner turned off). The one case is `handles_for_pals`
  (`HANDLES_FLAG`): `handleVisibility` prints its three masked-handle sentences
  only while it reads on, else only "Pals can see the handle(s) you link.";
  `check-migrations.sh` pins the seed and its grants.
- **Names other players read** (`20261212150100_clean_names.sql`).
  `social_clean_name` strips control, bidirectional and invisible format
  characters and angle brackets from a linked login's display name, falling back
  to "Linked". Its character sets are written as backslash-u escapes, and
  `src/lib/social/hiddenCharacters.test.js` fails if a migration that mentions
  `social_clean_name`, or the harness, holds a raw control, format, separator,
  combining or filler character (the harness runs its Unicode cases only on a
  UTF8 database and prints a NOTICE when it skips). Names are not unique: every
  account is "Fresh Meat" before it picks one.
- **Reserved names.** `social_name_reserved` keeps the house's own names (an
  optional leading "The", letters only, look-alike digits folded) out of
  `set_player_username` ("That name is spoken for"), `upsert_player_profile`
  (`Player_<uid8>` instead) and, from `20261212170000` (it needs `150100`
  first), `create_gang` (the same refusal, SQLSTATE 22023) and `publish_ghost`
  (a reserved label becomes "Saved deck"). **Not covered:** a gang's tag (3 or 4
  letters, and every reserved word has five or more, so one of four letters or
  fewer needs the check added to `create_gang`'s tag first; only the migration's
  header holds this, no test or harness line asserts it); the name a Pub Brawl
  seat is opened under (`safeName` in `src/lib/social/ladder.js` checks
  characters and length only); and a rename made offline, which reaches Pub
  Brawl unchecked. Closing the last two means redefining `pvp_enqueue`,
  `pvp_invite_create` and `pvp_open_direct` and re-checking what a stored
  replay's hash covers (the header of `20261212170000` says why).
- **The rename has a contract.** `setPlayerUsername` (`src/utils/supabaseClient.js`)
  never throws and answers `{ ok: true, name }` or `{ ok: false, message,
  refused }`; `refused` is true only when a rule of `set_player_username` ruled
  on the name, never for a transport failure or a missing function. Player Stats
  applies the name first and puts the previous one back only on `refused` (and
  only while the store still holds the applied one); with no ruling the name
  stays on this device and the line says only that it has not reached the
  leaderboard (`NAME_NOT_SENT`). One rename is out at a time (a ref refuses a
  second start and Save is disabled meanwhile), or a second save would take the
  first's unsettled name for "the name before" and an older answer would land on
  a newer save. The pencil opens the field on the name the store holds now, not
  the one it was last closed on; `PlayerStats.test.jsx` pins both. The answer
  is a write after an await, so it re-reads the save (`rehydrateSave`, see Two
  tabs) before it asks whether the store still holds the applied name.
- **Lifting a block.** `list_blocked_players()` (`20261212180000`) is the only
  way a client lists who it can unblock (`player_blocks` has no client grant):
  the caller's own blocks with the id `unblock_player` takes, newest first, 200
  at most (older ones stay in force, unlisted). The data export also prints the
  caller's blocks, by name and date, with no ids and no cap. `unblock_player`
  lifts only the caller's own block, so a pair who blocked each other stays
  shut, and friendship and follows do not come back. The Friends panel's Blocked
  section shows only when the list loaded with someone in it (an old server
  answers `unavailable` and the panel is as it was); Block takes two presses
  (`BLOCK_ARMED_MS`); `social/client.blocked.test.js` pins the rest.
- **What a refusal says.** One reason code answers in unrelated places (`capped`
  alone is a follow limit, a full gang, the cup, two ladder windows and an
  invite's uses), so `reasonText(result, context)` in `src/lib/social/client.js`
  takes where the player asked (`SOCIAL_CONTEXT_REASONS`; figures in
  `SOCIAL_LIMITS`): a new place that can answer `capped` needs a context, and
  `refusalCopy.test.js` reads the figures, windows and reachable reasons out of
  the newest migrations. The follow line says "or more", since accepting a
  friend request follows without counting. Account actions name their own window
  through `accountActionMessage(error, fallback, action)` (`src/lib/accountData.js`;
  `'export'`, `'delete'` or `'staff'`, and `accountData.test.js` fails a call
  naming none). The shared `slow` line ("The bar needs a minute.") is still
  wrong for an hour or day window outside the invite and account paths (open).
- **What the database says of itself is not shown.** `playerFacingError`
  (`src/lib/network.js`) decides on the code: a sentence our own SQL raised (PT...,
  P0001 or 22023, starting with a capital) and an `Error` the game threw keep their
  words, a session the server no longer takes is "Your session ended. Sign in
  again.", and everything else (PGRST..., a statement timeout, a permission, a
  gateway's page) is the caller's fallback. So a RAISE meant for a player starts
  with a capital, and one meant for the client does not. A caller whose call
  changes something passes `{ writes: true }` (in `social/client.js`, every call
  not in `READS`): with no answer it hears "Check before you try again", since
  "Nothing was changed" is only true of a read.
- **Invites and dares.** `useFriendInvite` (`src/hooks/useFriendInvite.js`,
  called from App) takes the `?friend=` link. **The first account that signs in
  after it claims it, and no one after them is befriended by it**: claiming
  takes the word out of the address and writes the account beside the copy the
  tab keeps, so a second player on the same device is never made the inviter's
  pal for a link they did not open. A request that got no answer (offline, a
  server error, a pace refusal, a session that changed before it went out:
  `inviteUnanswered`) leaves it claimed and asks again for that account, at 4, 8
  and 12 s, when the connection or the tab comes back, after a reload and at the
  next sign-in; the welcome (the Room opens, "You are in") waits for a bare menu
  and then for the menu to have been bare for a beat. **A refusal the server ruled
  on** (their own link, one used up, one the bar has no record of, `capped`) is
  said once, as a queued announcement ("Invite refused" and the invite's own line
  from `SOCIAL_CONTEXT_REASONS`; `inviteNotice`, a lazy chunk, whose `notice` the
  hook gives to App's toast as its fourth argument), and spends the link; an
  answer that never came says nothing, and a retry that hears `used` after its
  own lost try landed is a welcome, not a refusal. `useFriendInvite.test.jsx`
  pins each case and `inviteNotice.test.js` pins the lines and reads App and the
  hook for the wiring. A dare to a pal is only a message (`LIVE_DARE_NOTICE`):
  nothing fulfils `friend_challenges`.
  It is the one invite: a referral code is typed by hand in the Room's Referral
  codes, and `linkWords.test.js` fails when a link the game writes carries a word
  nothing reads (`?refer=` was one).
- **One line answers every press on the ladder.** `SocialHouse` draws it
  (`role="status"`) between the tabs and the panel that scrolls, lends its
  `setNotice` to `SocialRoom` and `FriendsBar`, and clears it on a tab change: a
  notice kept inside the panel answers out of sight. Under 600px tall the dialog
  scrolls whole, so the line is sticky there and the panel's box is
  `overflow-clip`. A report, on a deck or on a pal's card, goes through
  `ReportBlock`: one reason picked, and nothing filed before Send.
- **The export** (`export_my_data`, `20261212150300`, and whole again in
  `20261222130100`, the one to start a change from) returns every user-keyed
  table's own rows: never a secret or a capability (keys, codes, payment
  references, tokens), other players by display name only, and a `left_out` note.
  The server's economy is in it under `rewards`: `coin_grants` (the streak state,
  every timed grant, and each Coin Doubler window as its two times, never the
  nonce that made it) and `server_economy` (the accepted amounts and when they
  were anchored, not the integrity mark or the offsets the clamp reads). Four
  tables are left out on purpose (`push_debounce`, `push_hourly`, `pvp_views` and
  `save_tamper_log`, the house's own record of the uploads it corrected: a log of
  what was noticed is a guide to the next attempt, while the amounts it settled
  on are in `server_economy`). `scripts/check-migrations.sh` fails when a table with a foreign
  key to `auth.users` is neither read by the export nor on that list (a second
  guard covers non-FK `user_id` tables, with `pvp_actions` and `rate_limits`
  allowed), so **anyone adding a user-keyed table extends `export_my_data` in a
  new migration or adds it to the list with a reason.** `AccountData` builds its
  download sentence from `EXPORT_PARTS`, and `AccountData.test.jsx` derives the
  sections it expects from the newest migration defining `export_my_data`.

### Push

`supabase/functions/send-push/` is called by a database webhook with the service
role key as the bearer; its decisions are `deliver.js` (pure, tested) and
`index.ts` is the glue. The bearer is compared in constant time to
`SUPABASE_SERVICE_ROLE_KEY` or `PUSH_SERVICE_ROLE_JWT`, on top of
`verify_jwt = true`, so a player's token or a forged role claim cannot send a
ping. Without `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` it
answers 503 "unconfigured"; the browser's half is `VITE_VAPID_PUBLIC_KEY`
(`docs/PUSH_SETUP.md`).
- **Where a ping may go.** Only a push service's own hosts: `fcm.googleapis.com`,
  `*.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`
  (`PUSH_ENDPOINT` in `deliver.js`, matched from the string start to the first
  slash). The same list is in SQL as `push_endpoint_allowed` (`20261212160000`),
  and `deliver.test.js` runs both against one table plus a look-alike for every
  literal dot (`check-migrations.sh` does too), so change all of them together.
  `save_push_subscription` answers `slow` (more than 10 saves an hour), `missing`
  or `unsupported` (a host off the list); a player keeps at most
  `MAX_SUBSCRIPTIONS` (5), and a sixth new endpoint clears the oldest (there is no
  "capped" any more). The migration deletes rows off the list or beyond a
  player's newest five.
- **Delivery.** `SEND_OPTIONS` is a 5 s timeout and a 1 h TTL; a 429, a 5xx or no
  status is retried after 300 ms and 900 ms; a 404 or 410 drops the subscription.
  The outbox row is marked sent only when a device took the push or none could be
  tried. If every device failed it is left unsent and the function answers 503
  `{ ok: false, reason: 'retry' }` with a `send-push: left unsent` warning in the
  logs. **Nothing replays an unsent row** (an owner decision); to replay one by
  hand POST `{"outbox_id": "<uuid>"}` with the service role key.
- **A sign-out has to release the device's subscription.** A row is keyed
  `(user_id, endpoint)` and only the signed-in player may delete it
  (`delete_push_subscription` binds `auth.uid()`), so the release must run
  while the session is still live, or a shared device keeps receiving a
  departed account's pings until that account turns them off. Settings' Sign Out
  and the provider's `logout` (`auth.jsx`) both call `releasePushForSignOut`
  (`src/lib/push/client.js`) before `signOut()`; it is bounded (3 s), never
  throws and answers `{ ok, released, timedOut? }`. Settings saves first
  (`saveNow`) and, if a session is still there after a sign-out that failed, puts
  back the pings it released (`enablePushSubscription`). A session that ends another way (a refresh
  token that stops working) releases nothing; deleting the account takes its
  rows with it. Treat a sign-out that leaves the subscription behind as a defect.
- **Signing in puts the subscription back.** The account's switch outlives a
  release, so once `my_notification_prefs` answers `enabled: true` the push
  runtime calls `rearmPushSubscription({ userId, since })` (not awaited): bounded
  (`REARM_TIMEOUT_MS`, 10 s), it never prompts or throws and does nothing
  without a granted permission, and it saves again only when the marker
  `terrible-teddies-push-registered` (localStorage beside the save, outside
  `SAVE_FIELDS`, wiped by `clearLocalAccount`) is missing, names another account
  or endpoint, or is older than `REARM_EVERY_MS` (12 h); the release and
  `disablePushSubscription` remove it first. **`since` is the release count the
  runtime read when it started** (`letGoMark()`, bumped by every release and
  every Pings-off): a re-arm counts from there, not from its own start, because
  the preferences answer that triggers it can land after the sign-out's release
  and before the runtime is stopped, and a count taken then would not know push
  had been let go of, so the departing account's subscription went back on the
  device. A session that began before the last release declines with
  `{ ok: true, rearmed: false, reason: 'let-go' }`.
- **What Settings says.** Each reason turning pings on can be refused with has
  its line (`PUSH_NOTES`, `PUSH_NOTE_FALLBACK` in `src/lib/push/copy.js`), which
  `push/client.test.js` holds to what `enablePushSubscription` and the newest
  `save_push_subscription` can answer. `unavailable` ("Pings are not open on this
  server yet.") is said only when the function is missing (404, PGRST202/205,
  42883, 42P01) or the answer is not an answer; a call that did not work (no
  network, a 5xx, a refused session) is `failed` ("The bar could not keep that
  subscription. Try again in a moment."), and `saveNotificationPrefs` sorts its
  errors the same way (its `failed` is Settings' "The bar could not save that."),
  as does `loadNotificationPrefs`, whose failure Settings says beside a Try again.
  Settings offers only the kinds something
  sends: no "Your turn" switch (nothing calls `push_your_turn`), and the Dares
  line promises a dare or an accepted friend request, not a dare picked up
  (`accept_friend_challenge` has no caller). `Settings.pings.test.jsx` fails the
  day a sender is wired, until its switch is added back. The `p_turn` argument of
  `saveNotificationPrefs` stays although no switch feeds it: PostgREST finds a
  function by the argument names it is sent and `set_notification_prefs` gives
  `p_turn` no default, so a call without it is told the function does not exist
  and no preference saves. `push/client.test.js` holds the sent keys to the
  newest definition's parameters.

### Code Splitting & Bundle Weight

Vite config uses `manualChunks` for `react` (react, react-dom and scheduler),
`sentry`, `web-vitals`, `animations` (framer-motion), `ui` (Radix), `state`
(zustand), `effects` (canvas-confetti) and `supabase` (the `@supabase` catch-all,
with the exemption below); there is no `vendor`: it never matched, and emitted
a 1-byte file. React is its own chunk because, left to chance, Rollup parked it
inside the Sentry and Framer chunks and the age-gate entry then imported those
whole libraries to call `useState`. **Howler is deliberately in no group**: its
only importer is `src/utils/sounds.js`, which only GameBoard imports, so Rollup
keeps it in the GameBoard chunk; grouped with confetti it downloaded with every
dialog that celebrates, Daily Rewards' once-a-day auto-open included. Source
maps are built hidden and moved to `sourcemaps/` beside `dist/` (gitignored,
never served; `hideSourceMaps()` in `vite.config.js`).

**The account and the game are lazy chunks, asked for side by side.**
`src/main.jsx` carries the legal pages, the landing, the door gate and
`BootScreen`, and mounts `GameShell` (`src/components/GameShell.jsx`) as
`lazyRetry(() => import('./components/GameShell'), { patient: true })`:
`SupabaseProvider` (`auth.jsx`, which brings supabase-js with it) around the
notices, `PlatformRuntime` and a `Suspense` holding
`lazyRetry(() => import('../App.jsx'), { patient: true })` (the store, the menu
and the card catalog) or, by address, `AdminDashboard`.
`App` stays a split of its own so that the shell can note a recovery link
(`auth.jsx` reads the address at module load) while the menu chunk is still on
its way. `index.html` preloads one chunk, `react`: `modulePreloadDeps` in
`vite.config.js` keeps only `react-*.js` for the document, and for a chunk's own
preload list drops the `sentry`, `web-vitals` and `webVitals` chunks (all fetched
on demand) and keeps the rest, so the shell's `supabase` chunk still starts with
the shell. A device with no answer at the door starts fetching the shell and the
game once the door's chunk is here (`DoorGate`, `warmTheGame`, state `ask`, not
under test); a stored pass starts the same two fetches as `DoorGate` is
evaluated (not under test either), so both are requested at once and
`BootScreen` covers the wait; a declined device fetches none of the door, the
shell and the game, and the public landing fetches only the door, once it is idle
(`public-meta.spec.js`), since the shell once delayed its first paint. The door asks for `App` as well as the shell
because, left to the shell, the game was a second round trip behind the answer
at the door; with both asked for from the entry, the modules the two share (the
account hook, `useSupabaseAuth.js`, among them) are a chunk of their own,
`useSupabaseAuth` (see Where it stands). The entry carries a budget:
`ENTRY_GZIP_BUDGET` in `src/lib/entryBudget.js` is 18 KiB gzipped, and
`entryBudgetPlugin` in `vite.config.js` fails `npm run build` when the entry
file as written is over it (`node scripts/check-entry-budget.mjs` reads the same
number out of a finished `dist/`). **Read a build variable by its name**
(`import.meta.env.VITE_X`), never pass `import.meta.env` whole: Vite then puts
every `VITE_` variable of the build machine in the bundle, and Vercel's include
the commit message, which is public there and once took the entry over its budget.
`envGuard.test.js` scans `src/` for it, and the CI build step builds with a
2,048-character message and fails if a file in `dist/` holds it.
`src/components/ui/coin.test.js` pins the split by
walking static imports: from `main.jsx` it must not reach App, `GameShell`, the
store, the menu, `productEvents`, `utils/supabaseClient.js` or
`integrations/supabase/auth.jsx`, nor the Sentry or PostHog SDKs, nor
`game-chrome.jsx`; from `App.jsx` it must reach the menu and the coin and still
not `game-chrome.jsx`.

Inside App the screens and dialogs are lazy too, through `lazyRetry()` (below): `GameBoard`,
`DeckBuilder`, `TeddyCollection`, `SocialHouse`, `PubBrawl`, `ReplayPlayer`,
`Wardrobe`, `BackRoom`, `DailyFight`, `PurchaseSuccess` and the dialogs `Tutorial`,
`CardPackOpening`, `PlayerStats`, `Settings`, `DailyRewards`, `Shop`,
`BattlePass`, `Leaderboard` and `Challenges`. GameBoard matters most: a static
import put it and its tail on the boot path for everyone, and dragged
`effects` into the modulepreload list. The sign-in screen warms it when the
browser is idle, because the practice hand is the way in for a new device
(`Auth.jsx`). Further lazy edges: `cloudSave` (App, with the sign-in), the
social client, presence, links and the push runtime (App, after sign-in), the
push client (its own chunk, imported by the runtime, Settings and `auth.jsx`),
`fightLedger` (App, at a sign-in with a fight still waiting in `fightBook`, which
App's own chunk reads; otherwise with GameBoard), the coin-grant client
(`coinGrantClient`: Daily Rewards, the Doubler's purchase and `fightLedger`),
`productEvents` (and `web-vitals` behind it),
`PasswordRecovery` (auth.jsx, a recovery landing only), `ForgotPassword`
(Auth.jsx), `LegalPage` (main.jsx, by address), `GameShell` (main.jsx, behind the
door) and `AdminDashboard` (`GameShell`, by address), the drawn achievement toast
(`src/lib/achievementAnnouncements.js`, with the first unlock), Daily Rewards'
card reveal (the Card Packs module, only on a day that draws cards), and
`LandingTour` (`PublicLanding`, after its first paint: a plain `import()` asked
for once more after 3 s rather than `lazyRetry`, because the page is complete
without it; its stylesheet is `landing.css?inline`, to stay out of the one
render-blocking stylesheet).

**Never a bare `React.lazy`** (`lazyRetry.test.jsx` fails on one): it keeps a
refused import for the life of the page, so a screen that one dropped request
kept shut stayed shut. `lazyRetry` (`src/lib/lazyRetry.js`) asks once more by
itself when the site answers (no step of that waits more than 5 s, since the
player is behind a spinner; the files `BootScreen` covers are `patient` and
wait for the second request as long as it takes, because that screen has its
own hint and Reload), and the boundary that catches what is left
(`DialogErrorBoundary`, or `ErrorBoundary` for the door and the game itself)
calls the error's `renew()`, so Try again and the next tap ask afresh. When
only a reload can bring the file (a deploy took it away, or a browser from
before mid-2026 remembers the failure) the error says `reload` and the notice
offers one. A reload is only ever a press, never automatic: the notice can
stand over a payment being checked. App has taken a link's words off the
address by then, so a screen opened by one puts them back first (`comeBackTo`
in App, the boundary's `onReload`). Do not add `?retry=` to an import: the
shared chunks a screen needs fail with it and are not retried, and a second
copy of App or GameShell is a second store. The build keeps one stylesheet
(`cssCodeSplit: false`), because Vite never asks twice for one that failed.

`<Medallion>` (`src/components/ui/medallion.jsx`, on App's level-up toast)
and `<BrassCoin>` (`src/components/ui/coin.jsx`, on TeddyCard's cost, and
TeddyCard is on the menu) are leaf modules on purpose. `game-chrome.jsx`
re-exports both, but **anything on the boot path imports the leaf, never
game-chrome**: one such import put the whole of game-chrome in the entry
chunk, and it is shared chrome for every lazy dialog, so it belongs behind
them.

Three more non-obvious things keep the weight off first paint. Change any of
them at your peril:

- **posthog-js is imported dynamically, after the key and consent checks**
  (`src/utils/analytics.js`). It is ~225 kB and does nothing without
  `VITE_POSTHOG_KEY`, so a static import shipped a quarter-megabyte of inert SDK
  to every visitor; and it stays unloaded until the device has allowed
  analytics (`readConsent() === 'granted'`, `src/lib/consent.js`; a refusal
  drops what is sent and what is queued). Because the import races startup,
  sends go through a bounded 50-entry buffer that flushes on load: events fired
  before it arrives are queued, not dropped. For a returning player the import
  itself waits until the page is past its boot (`startPostHogAfterBoot`: the
  `load` event, 2 s, then an idle moment, and never more than 6 s after the
  door): beside the game's own chunks it cost about half a second of a cold
  start on a throttled phone. A crash, a checkout and a purchase cut the wait
  short (`hurryPostHog`); a visit that ends before the SDK is up is not
  counted, which is the price. A queued event is not a sent one:
  `trackEvent`'s optional `onSent` runs only once the SDK has it, and anything
  that tells a player a count was made (the closed till's poll) waits for that.
  Every event passes `before_send` (`src/lib/posthogScrub.js`, loaded with the
  SDK in the lazy `posthogClient` chunk), which cuts every address and referrer
  to its origin, first path segment and `utm_*` (another site: its origin), so
  invite, dare, replay and slip codes and a confirmation link's tokens never
  leave the device. posthog-js also keeps the first address of a visit in its
  own storage and cookie; `scrubStoredAddresses` cuts those the same way each
  time the SDK starts. `/flags` is off (`advanced_disable_flags`): it sent the
  first address without passing `before_send`. Who PostHog is told the player
  is follows the account (`useAnalyticsIdentity`, decided in
  `src/lib/analyticsIdentity.js` against what the SDK already holds), never
  while auth is loading.
- **The Sentry SDK is a lazy chunk behind a gate** (`src/lib/sentry.js`; the
  SDK and its scrubber are `sentryClient.js` and `sentryScrub.js`). Nothing is
  downloaded unless this is a production build with a real `VITE_SENTRY_DSN`
  and the door has let the device in (`initializeSentry`, called from
  `DoorGate` beside PostHog's start): until then `captureSentry` drops every
  error, because the crash screen sits outside the door and a device that was
  turned away would otherwise report itself. For an admitted device an error
  report goes whatever the analytics choice, scrubbed; the visit count (the
  `BrowserSession` integration) and the 0.05 trace sample are analytics and
  follow Allow and Refuse. The five Web Vitals are a third kind: once the SDK is
  up, `initializeSentry` starts `observeWebVitals` (`src/lib/webVitals.js`) and
  `reportWebVital` (`sentryClient.js`) sends each as one `web_vital` metric whose
  only attribute is the vital's name (no address, no account; `scrubSentryMetric`
  runs over it as a span's scrub does). Like an error report it does not wait for
  the analytics choice; PostHog's own `web_vital` event does (`armWebVitals`, on
  Allow only).
- **`@supabase/storage-js` is aliased to a stub and `@supabase/realtime-js` is
  swapped for one by a plugin** (`src/stubs/`, both in `vite.config.js`).
  supabase-js imports both at module top level and constructs them eagerly, so
  ~85 kB of websocket and file-storage code shipped on first paint although
  this app's auth, `.from()` and `.rpc()` need neither. Storage is a
  `resolve.alias` to `supabase-storage.js`. Realtime is the `realtime-split`
  plugin (`enforce: 'pre'`, `realtimeSplit()`): it resolves
  `@supabase/realtime-js` to `supabase-realtime.js` for every importer except
  `src/lib/social/presence.js`, `src/lib/push/runtime.js` and
  `src/lib/pvp/client.js`, which get the real client in a lazy
  `RealtimeClient-*` chunk. **A fourth module that needs Realtime has to be
  added to that list.** The real package is built on `@supabase/phoenix`, which
  the `supabase` catch-all in `manualChunks` would also swallow: both are
  exempted there, because left in it ~26 kB (8 kB gzip) of websocket client
  shipped on every first paint behind a stub meant to keep it off.
  `src/stubs/realtimeChunks.test.js` fails if either returns to the preloaded
  chunk, and `src/stubs/supabase-stubs.test.js` reads the installed supabase-js
  and fails if an upgrade starts importing or calling something the stubs do not
  provide.

Two runtime dependencies were also removed outright, because nothing consumed
them: **react-router-dom** (no `Route`, `Link`, `useNavigate` or `useParams`
anywhere — navigation is the `currentScreen` state in `App`) and
**@tanstack/react-query** (no `useQuery` at all; the client existed only so
`auth.jsx` could `invalidateQueries('user')`, a key nothing had registered).
Don't re-add either without a consumer.

Where it stands (`npm run build` of this tree with the ten upgrades in it,
25 December 2026, Vite 7.3.8; Vite's own raw / gzip
figures). What the page itself loads: `index-*.js` 46.84 / 17.56 kB, with `react`
142.41 / 45.83 on the modulepreload list, and `index.html` 21.13 / 7.20; CSS is
194.58 / 32.98. What a returning player then fetches before the menu (the door
asks for the shell and the game together): `GameShell` 6.37 / 2.59 and `App`
171.34 / 61.34 with what it imports statically (`gameStore` 133.90 / 44.96,
`animations` 114.76 / 37.92, `ui` 29.55 / 10.04 and small shared chunks such as
`seasons`, `AuthField`, `medallion`, `NeonSign` and `paymentProvider`, each under
8 kB), and what the two share: `useSupabaseAuth` 15.33 / 6.72 and `supabase`
128.73 / 32.98.

On demand: `GameBoard` (Howler inside) 204.15 / 69.84, `TheDoor` 7.03 / 3.15
(only a device with no answer), `SocialHouse` 46.35 / 13.70, `Shop` 35.15 /
11.37, `Settings` 31.19 / 10.27, `PubBrawl` 76.03 / 25.85,
`DeckBuilder` 48.20 / 15.86, `BackRoom` 40.46 / 13.43, `LandingTour` 17.73 / 5.47
(a device on the front page) with `bears` 14.25 / 4.38 (which the pictures a player
sends ask for too), `PurchaseSuccess`
12.94 / 4.52, `cloudSave` 20.72 / 7.98, `effects` 10.67 / 4.28, the push client
5.19 / 2.20, `LegalPage` 6.01 / 2.57, `RealtimeClient` 57.29 / 16.89, `sentry`
146.69 / 50.73, `web-vitals` 8.92 / 3.36 and `posthogClient` 227.13 / 75.80 (the
last three behind their gates). The Supabase URL and key are inlined into the
entry (the feature-flag fetch) and into the chunk that holds the client, so a
figure from a build made with the checked-in `.env` and one made with other
values differ a little; compare like with like. Re-measure and read the gzip
column; a new chunk in index.html's modulepreload list (it is `react` alone), or
a lazy module's code turning up in `index-*.js`, is the thing to look for, and
the build itself fails when the entry passes its budget. Figures from before the
game was its own chunk (an entry of 298.61 kB, with the store and the menu in
it) or before the shell was split from the door (an entry of 57.65 / 20.52 kB,
with the account client in it) are not comparable.

**Dependency advisories.** As of 22 December 2026 `npm audit` reports none.
package.json's `overrides` holds one of them down: jsdom 25 asks for parse5 7,
whose denial of service on malformed text (GHSA-wp8c-jm64-5g84) is fixed only
in 8.1.1, so parse5 is pinned to 8 for it. jsdom 31 carries the fix itself but
breaks three tests; drop the override when the project moves there. Before treating a new advisory as player-facing, check
whether it reaches `dist/`: dompurify and fflate looked like they did, arriving
through posthog-js, but no emitted chunk contains either. Not reaching `dist/`
is not the same as harmless, though: Vite before 7.3.8 let anyone who could
reach the dev server run code on the machine (GHSA-p4f5-76q4-ffq7), and
`npm run dev` listens on every network interface (`host: "::"`), so run it only
on a network you trust.

Animations: the `animationsEnabled` store flag feeds `MotionConfig`'s
`reducedMotion` in `MotionPreference`, which App renders around every screen
(`src/components/MotionPreference.jsx`), so one switch governs every Framer
Motion animation in the game; the door carries its own `MotionConfig`, and
`applyBootPrefs(readBootPrefs())` in `main.jsx` puts the saved motion, text
size, colour-blind palette and table cloth on `<html>` from the persist record
before the game chunk arrives (`src/lib/bootPrefs.js` reads that record and
nothing else: importing the store there would put the card catalog back on the
age-gate path). The drifting menu teddies are deliberately CSS, not
Framer Motion — as JS-driven infinite animations they kept a phone's main
thread 57% busy on an idle menu.

### Visual Materials

Screens are built from one set of surfaces in `src/index.css` ("the bar after
hours") rather than per-screen utility stacks: `.bar-backdrop` + a `.grain`
overlay for a full screen, `.panel-glass` for tiles and panels and
`.tile-glass` for a pressable tile (the same glass, lightening on hover: its
fill is a gradient image, so a hover `background-color` would sit under it
and never show), `.dialog-scrim` / `.dialog-panel` for overlays, `.btn-brass`
for the one primary action and `.btn-glass` for the rest, `.felt-table` /
`.table-rail` / `.hud-opponent` / `.hud-player` for the board, plus
`.trim-brass`, `.foil` / `.foil-epic`, `.sheen`, `.label-caps` and
`.text-brass-gradient`. Card frames come from `RARITY_METAL`
(`src/lib/rarity.js`). Three behavioural materials: `.game-surface` (no text
selection or iOS image callout on a surface played with the fingers — the
board, the pack reveal, the menu, the card grids — except inside inputs),
`.board-zoom` and `.card-zoom` (the hand, and the Collection and Deck Builder
grids, scaled with CSS `zoom`, not `transform`, so layout scales with them;
`src/lib/cardZoom.js` mirrors `.card-zoom`'s first breakpoint so the cards ask
for sharper art exactly when they are drawn larger, and `cardZoom.test.js`
keeps the two in step). And two
one-purpose lights: `.end-turn-ready` (End Turn's breath once no move is left)
and `.deck-slot-new` (the deck slot a card just filled glows once).

The chrome every dialog repeats is shared too — use it rather than a local
copy (the first round of screen redesigns each copied it, and the copies
drifted): `FOCUS_OUTLINE` / `FOCUS_RING` (`src/lib/focus.js`; outline on
anything carrying a material, ring only on plain elements); from
`src/components/ui/game-chrome.jsx`, `<DialogClose>` (every dialog's 44px
Close; the toast-over-dialog inset in index.css is measured against it),
`<BalanceChip>`, `<WalletChips>` (a store's balances, gems owed included),
`<PackBalanceChip>` and `<SectionHeading>`; `<Medallion>` and `<BrassCoin>`
(leaf modules, see Code Splitting; Medallion is aria-hidden, so a count drawn
on it needs sr-only text); the segmented control `.seg-well` / `.seg-on` /
`.seg-off`; the pack art in `src/components/PackArt.jsx`; and TeddyCard's
`dimmed` (greys the art only, for unowned cards). Confetti goes through
`celebrate()` (`src/lib/celebrate.js`), which honours the Animations switch
and reduced motion; canvas-confetti draws from JavaScript, so neither
MotionConfig nor the CSS rules reach it, and `celebrate.test.js` fails if
anything else imports it.

Rules that are easy to break:

- **They live in `@layer components`**, so a utility can refine a material.
  Outside the layer they land after Tailwind's utilities and win — a
  `.panel-glass` border once beat `border-l-[3px]` on the toast. The flip side:
  a utility always beats a material, so don't put one on the shadcn `<Button>`,
  whose default `bg-primary` replaces it. Use a plain `<button type="button">`.
- **Pseudo-elements are claimed.** `.grain`, `.foil`, `.sheen`, `.worn`,
  `.felt-print`, `.end-turn-ready` and `.deck-slot-new` use `::after`;
  `.trim-brass`, `.neon`, `.stitched`, `.stitched-plush` and
  `[data-coach-target]` (the coach's ring, GameBoard/coach.css) use `::before`.
  GameBoard/battleBoard.css claims `::after` for `.hero-face` and
  `.hero-portrait[data-low]`, and `::before` for `.face-target` and `.felt-lane`. Two
  claimants on one element silently lose one. (`.foil-epic` only retunes
  `.foil`'s own `::after`; `.game-surface`, `.tile-glass` and the zooms use
  none.) The same list heads the materials section of index.css; keep the two
  identical.
- **After-dark materials, used only where the night peaks** (the door, the
  menu's sign, the result tab, last call, the foot of the front page; never on a
  money panel, never as a
  colour signal on the board): `.neon` (+ `data-tone`; bent-tube lettering, the
  only new `::before` claim; opacity-only power-on, one flicker for last call),
  `.steel-door` + `.peep-slot` and `.note-taped` (the door and the closed sign's
  note; no pseudo-element, their parts are child elements), and `.receipt`
  (+ `-feed`, `-stain`, `-print`: thermal paper with a mask for its torn edge, a
  plain colour so axe can read it) plus `.house-lights` and `.felt-lamp` (real
  elements under all content). Every pairing on them was measured on its real
  background and recorded in a CSS comment; texture layers may only darken,
  because axe reads `background-color`, not the texture, so `src/neon.test.js`
  recomputes the neon and steel ratios from the live tokens.
- **No `backdrop-filter`, anywhere.** What sits behind a panel or a dialog
  keeps moving (the drifting menu teddies, rare-card foil), and a blur over
  moving content is recomputed every frame. Darker fills do the separating.
- **Light effects are CSS, transform/opacity only**, and stop under
  `[data-motion="off"]`, which `MotionPreference` mirrors from the Animations
  setting onto `<html>` (MotionConfig reaches only Framer Motion), and under
  `prefers-reduced-motion` (the rules after the layer).
- **Framer Motion owns `transform`** on anything it animates (x/y/scale/rotate):
  its inline style replaces a Tailwind `translate-*`/`scale-*` class on the same
  element. Centre with a plain wrapper. And never `whileTap`: it makes the
  element focusable, which once put a dead tab stop inside every card;
  `a11y.spec.js` now fails on any tab stop that is not a real control.
- **Every control is 44px** either way, the smallest comfortable touch target
  (`e2e/targets.spec.js`).

### The voice: adult comedy, written once and kept in tables

The game is 18+ and the crude, sexual-innuendo comedy is the product: the
owner's rule is that **shipped adult content stays, and new copy goes at least
as far**. Nothing already shipped is removed, renamed or softened (a rewrite is
accepted only where it is clearly funnier and at least as naughty). The few
hard floors, which reviewers hold and nothing else: nothing sexual involving
children or child-coded characters (the game has none: the Custody-Battle Cub,
a small cub in Chuck's crew, was removed at the owner's request, and with it the
restraint it had put on Chuck's card-attached lines and his crew names, which
are as filthy as the rest again), no non-consent punchline, no slurs or
punching at protected groups, no real people, scandals or brands (a floor for
jokes: the one plain, factual link to the developer's own Patreon,
`src/lib/patreon.js`, is not a joke, and it names no price, tier or perk and
says it unlocks nothing in the game), and **plain,
accurate rules, prices, odds, confirmations, refunds, errors and the under-18
screen** (the funny lives around them, never in them). Two voices, never mixed: the House (the deadpan
bartender: menus, receipts, achievements, no exclamation marks) and Chuck
(loud, the only voice with CAPS).

All of it lives in small data tables with **budget tests that measure every
line against its slot**, so copy is changed in one place and a line that does
not fit fails loudly: `teddyTalk.js` (Chuck's pools), `resultLines.js` and
`houseLines.js` (result variants, receipt footers, banners, log variants, leave
asides), `menuLines.js` and `mgmtNotes.js` (the menu), `dailyLines.js`,
`leaderboardLines.js`, `packLines.js`, `barClock.js`, `tonight.js`,
`nightlyPoster.js`, `slateLines.js`, `storyScript.js`, `pub/pubLines.js`,
`deck/deckCopy.js`, `coach.js`'s `COACH_LINES`, `DOOR_COPY`,
`houseRank.js` (ten ranks derived from level, stored nowhere), `ACHIEVEMENTS`
(each with a `locked` caption), `challenges.js`, `season.js` (Season 3 is never
renamed; names apply from Season 4) and `cosmetics.js`'s `COSMETIC_LABELS`
(display labels only: the keys are save data). Fit tests for fixed-width slots
loop over the table itself, at 320px, in e2e. Existing claims-against-reality
guards (Tutorial, shopCopy, supportCopy, cosmetics) win over any line.
`FlavorLine.jsx` is the one style for a card's flavor line, shown in the
Collection, the pack reveal, the Deck Builder's rows and the battle preview
(`FLAVOR_MAX` is 100). **Every card's picture has a caption too**
(`src/data/pictureCaptions.js`, keyed by card id, `CAPTION_MAX` 90), drawn as a
gallery label under the card in the Collection's detail: the description is
about the bear, the caption is about the picture, and the art itself stays
clean, so the caption is what makes it dirty. `pictureCaptions.test.js` fails a
card without one, two alike, or one that repeats a description or a booth line;
a card whose art changes needs its caption looked at again. Not built, on
purpose: a Language (Uncut/Bleeped)
control, a randomised default player name (it would touch the cloud save's
fresh-save detection), and any rename of a live season.

### Card Art

Every card in `ALL_CARDS` carries three art-only fields — `fur`, `visual` and
`scene` — consumed exclusively by the generation scripts, never by the app.
`scripts/generate-card-art.mjs` builds a prompt from them and renders through a
self-hosted Fooocus/A1111 endpoint; `scripts/generate-card-art-diffusers.py` is
the no-endpoint fallback (huggingface diffusers, GPU-aware). Output is
`public/cards/<id>.webp` at 768x1024, which `TeddyCard`'s `ArtOrEmoji` slot
picks up automatically, falling back to emoji when a file is missing.
`scripts/art-monitor.mjs` serves a live progress dashboard, forced on during
any run. Full details in `public/cards/README.md`.

`src/lib/combat/catalog.js` and `src/data/cardRarity.js` are generated from
`ALL_CARDS` (`npm run cards:catalog`), because the edge functions replay fights
and cannot import the store. After any change to a card's name, stats or
ability, run it and redeploy the functions that import them: `pvp-queue`,
`pvp-invite`, `pvp-action`, `pvp-timeout`, `replay`, `verify-house-reward`.
New cards whose picture did not hold up wait in `art/held/legacy-wave.json` with
the reason; none of them is in the game.

**No figure in a picture may read as a child** (the words beside it are
adult): no party frocks, ankle socks, pinafores or hair bows, and no small
second bear held, led or cowering beside a big one. Look at every render at
card size before it ships. A picture that turns out to break this comes down
at once: add its id to `src/data/picturesOut.js` and its reason to
`art/held/pictures-out.json`, and delete its files. The card plays on with the
night-felt back in the art slot, nothing asks for the old file (browsers keep
card pictures for days, so deleting alone would not take it down), and the
caption slot says the picture is away. `cardArtAudit.test.js` holds the list,
the reasons and the files to each other.

`src/stores/cardSchema.test.js` guards the catalog: it fails CI if a card has an
ability the engine does not implement, an effect `applySpecialEffect` cannot
resolve, or a missing/duplicate `visual` or `scene`.

### Path Aliases

- `@/` → `src/` (vite.config.js, vitest.config.js and jsconfig.json)

### Supabase Edge Functions

`supabase/functions/` holds thirteen functions and `_shared/` (modules several
of them bundle: `pvp.ts`, `pvpOwnership.js`, `jwt.ts`, `sentry.ts`):
`create-checkout-session` and `stripe-webhook`, `ccbill-checkout` and
`ccbill-webhook` (see Monetization), `pvp-queue`, `pvp-action`, `pvp-invite` and
`pvp-timeout` (Pub Brawl), `replay` and `replay-prune`, `send-push`,
`verify-house-reward` (the fights the server deals, replays and pays: see The
server's economy) and `booth-remark` (the optional booth commentator: it holds
the Gemini key, filters the model's line and otherwise answers `{ line: null }`,
so the canned booth stays the log; it has not been run against the real model,
and DEPLOYMENT.md says what to settle first). `npm run deploy:supabase` deploys
them all, `booth-remark` among them, since it deploys every directory
(`supabase functions deploy <name>` deploys one); without `GEMINI_API_KEY` that
one is inert. The gateway's JWT check is
set in `supabase/config.toml`: **off** for `stripe-webhook` (Stripe signs the
body, no Supabase JWT exists), `ccbill-webhook` (a digest and an address
allowlist), and `pvp-timeout` and `replay-prune` (the scheduler's
`x-pvp-cron-secret`, `PVP_CRON_SECRET`); **on** for `send-push`, `pvp-queue`,
`pvp-action`, `pvp-invite`, `replay`, `booth-remark` and `verify-house-reward`
(which also reads the caller's subject from the token itself, `_shared/jwt.ts`,
answers 401 `auth` without one and 503 `server` for a fault nobody caught, a save it
could not read included: the board then deals its own fight). The two checkout functions have no entry and check the
player's token themselves. A function the gateway lets
through without a JWT has to authenticate its caller some other way, and a
missing secret must fail closed: the CCBill webhook answers 500 "Webhook not
configured" rather than accept.

Secrets (`supabase secrets set`; a value is never written to a file, and
`SUPABASE_*` names are the platform's, which hosted functions get by default):

| Function | It reads |
|---|---|
| `create-checkout-session` | `PAYMENT_PROVIDER` (exactly `stripe` opens it), `STRIPE_SECRET_KEY`, `ALLOWED_ORIGIN`, `DENO_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (the starter checkout's hold lives in `checkout_holds`) |
| `stripe-webhook` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (it credits gems with it) |
| `ccbill-checkout` | `CCBILL_ACCOUNT_NUMBER`, `CCBILL_SUBACCOUNT`, `CCBILL_FLEXFORM_ID`, `CCBILL_SALT`, `ALLOWED_ORIGIN`, `DENO_ENV`, plus the three `SUPABASE_*` above |
| `ccbill-webhook` | `CCBILL_SALT`, `CCBILL_WEBHOOK_IPS`, optional `CCBILL_WEBHOOK_IP_HEADER`, `DENO_ENV`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` |
| `pvp-queue`, `pvp-action`, `pvp-invite`, `pvp-timeout` | `ALLOWED_ORIGIN`, `DENO_ENV`, `PVP_CRON_SECRET` (the scheduler-called ones), optional `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`, and `PVP_TURN_MS` / `PVP_MULLIGAN_MS` (load tests only, `docs/LOADTEST.md`); the platform's `SUPABASE_JWKS` verifies session tokens (`_shared/jwt.ts`); `SUPABASE_JWT_SECRET` or `JWT_SECRET` exist on a local stack only |
| `replay` | `ALLOWED_ORIGIN`, `DENO_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, optional `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` (the save's reporter, see Replays and sharing) |
| `replay-prune` | `PVP_CRON_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` |
| `booth-remark` | `ALLOWED_ORIGIN`, `DENO_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `GEMINI_API_KEY` (optional: unset, it answers no line and the canned booth plays; never prefix it with `VITE_`) |
| `send-push` | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SERVICE_ROLE_JWT` (the legacy service-role JWT a database webhook sends, for projects whose injected key is not a JWT; `docs/PUSH_SETUP.md`), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, optional `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` |
| `verify-house-reward` | `ALLOWED_ORIGIN`, `DENO_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` (the ticket is asked for under the player's own token), `SUPABASE_SERVICE_ROLE_KEY` (it locks the deal, reads `reward_tickets`, `ladder_matches`, `player_saves` and `card_seasons`, and pays through `apply_verified_house_reward`); the platform's `SUPABASE_JWKS` verifies session tokens (`_shared/jwt.ts`); optional `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` (two reports: a replay that throws, as `verify-house-reward-replay`, where the player gets `legacy` and nothing is paid, and any other fault, as `verify-house-reward`; each is the only trace of it, and an illegal log is a refused receipt, not an error) |

`ALLOWED_ORIGIN` is the production origin for CORS and, for checkout, the
redirect: matched exactly. `DENO_ENV=production` is what stops the functions
accepting the localhost dev origins, and what makes the CCBill webhook demand
its allowlist; unset, a function behaves as if on a laptop.

### Deploy and drift guards

Three things reach players on three schedules, and a change that spans them
has to be ordered. **The web client** goes live when Vercel builds `main`
(`vercel.json`); that is automatic only if the Vercel project is connected to
the repository in its Git settings (`docs/LOCAL_CI.md`), otherwise it waits for
`npx vercel --prod`. Browsers keep an old bundle for days, and a tab open
across a deploy asks for chunks that are gone (see The shell), so an old client
meets new SQL and functions for as long as that lasts. **Secrets and
`supabase/ops/`** are applied by a person, always.

**SQL migrations and edge functions** reach the project when
`.github/workflows/deploy-supabase.yml` runs or when the owner runs
`npm run deploy:supabase`. The workflow runs on `workflow_dispatch` and on a
push to `main` that touches `supabase/migrations/**`, `supabase/functions/**`,
`supabase/config.toml`, `scripts/deploy-supabase.sh`, the workflow file or one
of **50 `src/` files**: the files the functions bundle (last row of the
table below), named one by one and never as `src/**`, so a change to a screen
deploys nothing, and neither do `supabase/bootstrap.sql` and `supabase/ops/`.
`deployScripts.test.js` walks the functions' static relative imports (tests
aside) and fails, with a paste-ready line per file, when one is missing from the
list; it cannot see a run-time file read (none exists) or an import map, so it
fails too if an import map, a Deno config file or `static_files` appears.

With Actions working, such a merge is the deploy (`migrate`, then `functions`,
which `needs: migrate`), so what must come first (the duplicate query and
`PAYMENT_PROVIDER` in the money row) is done before the merge, and Vercel builds
the web client from the same merge whether or not that run succeeds. A run
applies every pending migration and redeploys all thirteen functions whatever
changed, so it is a no-op only when the project already equals `main`: **the
first run after a stretch with no deploy ships every change `main` holds**,
`create-checkout-session` among them (its deploy closes the Stripe till until
`PAYMENT_PROVIDER=stripe`). GitHub Actions on this account may be billing-locked
(`docs/LOCAL_CI.md`): look at the repository's Actions tab before assuming a
merge reached the project; locked, a change to one of the 50 files is
deployed by hand with `npm run deploy:supabase -- --no-migrations`. `--dry-run`
posts nothing and lists the migrations the project lacks and every function (it
cannot say which differ from what is live).

`scripts/deploy-supabase.sh` (the workflow's two jobs call it too: `migrate`
with `--no-functions`, then `functions` with `--no-migrations`) applies every
file after `BASELINE` (`20261107160000`) whose name the project's migration
history does not list, in filename order, through the Management API (which
records it), and **stops at the first answer that is not a 2xx**: a request that
never connected is a failure, not a skipped file, because counting it once let
the run finish green and the functions deploy against a schema missing a file.
A file the database refuses therefore leaves every file after it unapplied and,
in the workflow, the `functions` job unstarted, while the web client is out all
the same. Then it runs `supabase functions deploy --project-ref <ref> --use-api`
for every function, with the `supabase` CLI if one is installed and `npx
supabase` (fetched from the registry) if not. Flags: `--dry-run`,
`--no-functions`, `--no-migrations`.

It needs `curl`, `jq` and `SUPABASE_ACCESS_TOKEN`, which acts on the production
database: the workflow hands it to the two steps that run the script and
nowhere else, has no workflow-level `env:`, and `deployScripts.test.js` fails if
one returns. The target is `SUPABASE_PROJECT_REF`, and an empty or unset value
(an Actions secret nobody created arrives empty) falls back to the project the
script names instead of failing, so read the `Project:` line a run prints first
(`--dry-run` prints it too) before trusting a green one. That project is also
named by `supabase/config.toml`'s `[project] id`, by the tracked `.env`'s URL
and by the fallback URL in `src/utils/supabaseClient.js` (a ref is an
identifier, not a secret; whether that project is the one serving players is
the owner's to confirm).

**Files at or before `BASELINE` are never applied by the script.** A project
built from an older `supabase/bootstrap.sql` can lack `20261107120000`,
`130000`, `140000` and `160000`, which that file once left out. On a project
lacking all four the script applies `20261110120000` and stops at
`20261110130000_pvp_matches` (`relation "public.ladder_players" does not
exist`), every file after it waits, and the web client is out regardless. Check
before relying on the script, read-only (SQL editor or `psql`):

```sql
-- past_economy: 20261110130000 is applied. The four after it are, in order,
-- what 20261107120000, 130000, 140000 and 160000 create.
select to_regclass('public.pvp_matches') is not null as past_economy,
       exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'players'
                 and column_name = 'house_title') as house_title,
       to_regclass('public.ladder_players') is not null as ladder,
       to_regclass('public.follows') is not null as follows,
       to_regclass('public.retention_marks') is not null as marks;
```

The last four true: nothing to do. Any of them false with `past_economy` false:
apply those files by hand, in filename order, then run the script. Measured on a
scratch Postgres 16 with the series as it stood at `20261212180000` (the files
from `20261214120000` on were not in that run): a database built from the older
bootstrap and taken by the script as far as `20261110120000`, then given the
four by hand and every later file, matched a straight-through migration in its
catalogue (functions with their grants, policies, indexes and constraints).

Any false with `past_economy` true: stop and compare each file's objects with
the live catalogue, because **a baseline-era file must never be run whole over
later migrations**. Measured over a fully migrated scratch database with the
series as it stood at `20261212180000` (the files from `20261214120000` on were
not in that run), `20261107140000` fails (`cannot change return type of existing
function`), while `120000`, `130000` and `160000` apply cleanly and put older
bodies of six functions back: `set_house_title`, `ladder_touch`, `publish_ghost`,
`report_ladder_result`, `social_rate_limit` and `claim_retention_mark`. They lose
the fixes of `20261205191000_atomic_rate_limits` and
`20261205210000_server_reward_proof` and, for `publish_ghost`, the reserved-label
rule of `20261212170000` (a deck can go on the bar as "Admin" again). Of the six,
`report_ladder_result` has one more definition since, `20261215120000`'s (found
by reading the files, not by a replay): `20261107130000` would put back a body
with no locked-deal branch, which books a client's attested win even where the
server locked the deal, where `20261215120000` answers `unverified`. `150000` is
no safer: it puts back older `check_rate_limit`, `delete_my_account` and
`export_my_data`. Only on a database holding nothing past the baseline (no
`public.pack_catalog`) do these files change nothing.

That list is a measurement, not a law: to redo it for a file, replay it over a
fully migrated scratch database and compare `pg_get_functiondef` of every
function it defines, and do so again when a later file redefines one of them.

**`supabase/bootstrap.sql`** is the rebuild path: the schema of an empty
project in one transaction (it lands whole or not at all), equal to the
migrations through `BASELINE` minus their one-time backfills. **Run it only
while no file after `BASELINE` has been applied.** Its guard refuses (a
`RAISE EXCEPTION`, nothing touched) a database that holds `public.pack_catalog`,
the first table `20261110120000_pack_economy` creates: replayed over later files
it would put older function bodies back, and the script, which skips a name its
history lists, would never put them right. Within the rule it is safe over an
empty project, over one this file built (every statement is idempotent) and,
measured, over one built from an older copy that lacked the four files above.

Run it in the SQL editor, or with `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f
supabase/bootstrap.sql` where the editor balks at its size (about 146 kB), as a
role that owns `public` and can create a trigger on `auth.users`. Never also
`supabase db push` the migrations at or before `BASELINE` onto a database it
built; when `BASELINE` moves, bring the file up to it and move the sentinel to a
table the new baseline's successor creates.

Two gates hold it: `src/utils/bootstrapDrift.test.js` compares the names the
file and the chain create (in the unit suite, no database), and
`scripts/check-bootstrap.sh` runs it on scratch databases beside `DATABASE_URL`
(applies twice with the second run changing nothing, equals the chain through
the baseline, the later migrations apply on top, and a database past it is
refused untouched), reading its scaffold out of `check-migrations.sh` so the two
cannot disagree about what Supabase provides. The `migrations` job runs the
script right after `check-migrations.sh`.

**A rebuild on a new project** points the script at it first
(`SUPABASE_PROJECT_REF` in the shell, and as the repository's Actions secret of
that name, or the next merge deploys to the old project) and goes: bootstrap,
`npm run deploy:supabase -- --no-functions`, the secrets above,
`npm run deploy:supabase -- --no-migrations`, then
`supabase/ops/pub_brawl_schedule.sql`.

**The Pub Brawl clock and the nightly prunes** are SQL that needs `pg_cron`,
`pg_net` and Vault, which the scratch Postgres lacks. Their functions
(`private.pvp_timeout_due`, `private.pvp_cron_call`,
`private.prune_cron_run_details`) and their schedule are in
`20261214235900_pvp_timeout_cheap_cron.sql`, which schedules the jobs itself
where `pg_cron` is installed and only prints a notice where it is not
(`pvp_timeout_due` is redefined by `20261222130200` and `20261228130000`).
**`supabase/ops/pub_brawl_schedule.sql`** is the same text for a project that
has not enabled `pg_cron` and `pg_net` (it creates both), and it is not a
migration: apply it once per project after the functions are deployed and
`20261228130000` is in (it reads `seen_at`, and without that stops having changed
nothing), if the migration said `pg_cron` was not installed, and keep its
`pvp_cron_call` in step with the migration's. Re-running either is safe (a named job is unscheduled
before it is scheduled again). Before the jobs can post, create the two Vault
secrets, the first with the same random value as the `PVP_CRON_SECRET` function
secret:
`select vault.create_secret('<random 32+ bytes>', 'tt_pvp_cron_secret');` and
`select vault.create_secret('https://<ref>.supabase.co/functions/v1', 'tt_functions_url');`.
The jobs are `pvp-timeout` every minute (turns also end lazily on the next sync
or move; the sweep catches seats where both players went quiet and pairs the
stools of a hidden tab, and a minute with no match past its deadline and no stool
seen in five minutes posts nothing), `replay-prune` daily at 03:17 UTC
and `cron-detail-prune` daily at 04:15 UTC, which deletes `cron.job_run_details`
older than 7 days. `20261215120000` schedules one more by the same rule,
`reward-ticket-prune` at 04:40 UTC (closed tickets after 30 days, open ones with
no receipt after 2). That migration schedules it only where `pg_cron` was
installed when it ran, so the ops file carries the job too, once
`private.prune_reward_tickets()` exists (a project that turns `pg_cron` on
afterwards gets it from the ops file, and a re-run replaces it). Without the jobs
nothing sweeps (a match whose seats both went quiet stays open until one of them
syncs or moves, replays are never pruned and old tickets are never removed), and
a missing secret only logs the warning `pvp cron vault secrets missing`.

`src/utils/envGuard.test.js` holds the tracked `.env` to public keys: no
credential shapes, and a variable whose name says it is a secret may have no
value even as a placeholder; its failure names the file, line and rule, never
the value. It also fails source that reads `import.meta.env` whole (see Code
Splitting). `.gitignore` also excludes `supabase/.temp/`, `supabase/.branches/`
and `*.pem`, `*.key` and `*.p12`. Keys in `.env`'s earlier history belong to an
older Supabase project this repository no longer uses (whether it still exists
is for the owner to check); rotating or deleting it is the owner's job, a key
found in history is never to be used, and none is to be written into a
document.

What players see while a change is half out is the reason for the order, so
these are the pairs that matter. A migration is applied once, by name: the
script never runs one again, and running one a second time by hand is not
harmless (the baseline files above). The 21 files of the `20261212` wave
(`100000` to `180000`), run again together in filename order over a migrated,
empty scratch Postgres 16, raised no error and changed nothing in the
catalogue, and run alone each did the same except `20261212140000`, which puts
its older `replay_share` back over the one `20261212140100` defines: a re-run is
a range in order, never that file by itself.

**Eight of the 21 have more than one revision** (`git log --follow -- <file>`):
seven were edited in place after their first commit (`110100`, `120200`,
`120400`, `150000`, `150100`, `150200`, `160000`) and `170000` was renamed (a
header comment changed, no function body), so a project that ran it under the
old name has the new one applied again, harmlessly. The script matches names, so
a project whose history lists an earlier text keeps it. Five of the seven behave
differently from the current text (`110100`, `120400`, `150000`, `150200`,
`160000`; the rows below say what a player meets); `120200` differs in comments
and `150100` in writing the same character sets as raw characters.

Read-only, to see which the project has:
`select version, name from supabase_migrations.schema_migrations where name in ('restore_what_was_reversed', 'pvp_actions_intent_cap', 'pvp_open_locks', 'unpublish_ghost', 'clean_names', 'handles_for_pals', 'push_endpoint_allowlist');`
No row: the wave goes in as it stands. A row: run that file's current text by
hand, or put the body in a new migration. By hand it replaces that file's own
objects and nothing else (measured: all eight, in filename order, over a database
built from the earlier texts left a catalogue equal to a clean build's; a re-run
over a current catalogue changes nothing). DEPLOYMENT.md (B3b) has the
transaction wrapper and the recheck.

**The series from `20261212100000` is 40 files**: the wave's 21 above, the seven
that came with the server's economy and the idle clock (`20261214120000`,
`20261214235900`, `20261215120000`, `20261215130000`, `20261215190000`,
`20261215200000`, `20261222120000`), three written when the lines were merged
(`20261222130000_sync_battle_result_keeps_its_brakes.sql`,
`20261222130100_export_server_economy.sql`,
`20261222130200_pvp_timeout_due_sees_the_queue.sql`), the first legacy
wave's three: `20261222125000_sold_shortcuts_on_read.sql`,
`20261222140000_deck_ids_to_225.sql` and
`20261222140100_legacy_wave_pack_catalog.sql`, which the script holds until the
client and functions with those cards are out (DEPLOYMENT.md, "The first legacy
wave"), and the six of 28 December, described below them. The re-run measurement
above is of the wave's 21 files; the 40 run again in order over a finished scratch
database changed nothing either. Of the first two lines only `sync_battle_result` is
defined by both lines, and `export_my_data` needed the economy's tables put in,
which is what the first two do; the third closes a gap the idle clock left in the
matchmaker's minute. The script applies every file the project's history does not list,
in filename order, in one run, so a project that already has the seven but not
the wave's lands on the right bodies only if the whole set goes in in that one
run: `20261212110200` replaces `sync_battle_result` with a body that reads the
client's coins and has no return for a locked deal, and applied over
`20261215190000`'s it undoes it until `20261222130000`, later in the same run,
puts back the one body that has both. Stopping between them, or running
`20261212110200` by hand after `20261215190000`, leaves a window in which a
verified fight is paid twice and a client's coins are read again.

**The six of 28 December** can be applied with the rest or by themselves over a
database that holds everything up to `20261222140100`, in filename order, and no
function has to be redeployed for them. Whoever redefines one of these functions
starts from the file named here:
- `20261228120000_retention_levels_follow_the_track.sql`: `retention_earned`, whose
  levels are now the ones the Back Room pays at (`retentionMarksSql.test.js`).
- `20261228121000_board_level_follows_the_curve.sql`: `apply_verified_house_reward`
  and `sync_player_level`, and two helpers that turn XP into the board's own scale.
  It is the one file of the six that moves stored rows: once, it brings down
  `players.experience` where replayed fights had pushed it above the level the
  account is on.
- `20261228130000_pvp_stool_heartbeat.sql` and
  `20261228130100_pvp_invite_gives_up_the_stool.sql`: Pub Brawl's stools.
- `20261228150000_pack_repeats_pay.sql`: `settle_pack_open`.
- `20261228160000_replay_open_says_whose.sql`: `replay_open` and `replay_mine`, each
  with one more field in its answer (the "Whose night it is" row below).

**One of the seven was edited in place.** `20261222120000_save_allowance.sql` has
three revisions (`git log --follow`; the later two add an account's first save to
`writes` and the deck slot a first purchase brings). A project whose history
already lists it keeps the text it ran; its header says it is safe to run twice,
so run the current text by hand over it, as for the wave's, after checking what
the project has (`select version, name from
supabase_migrations.schema_migrations where name = 'save_allowance';`).
DEPLOYMENT.md's section on it says to confirm that nobody has bought gems before
it is applied.

| Change | Order | If it lands the other way |
|---|---|---|
| Money: `20261212110000` to `110200`, then the changed checkout and webhook functions | SQL first, in filename order. Run the duplicate-reference query under Monetization before `110000`: the file refuses to build over duplicate payment references and names them, and a refused file stops every file after it, so the functions job never starts (the web client ships anyway). With Actions working the merge is the deploy, so that query and `PAYMENT_PROVIDER` are settled before it. `110100` was edited in place (above): from its earlier text a dispute won on a sale whose owner is gone raises 23502, the webhook answers 500 and Stripe retries it. | Functions first leaves the new protections off until the SQL lands. If Stripe is the live till, set `PAYMENT_PROVIDER=stripe` **before** `create-checkout-session` deploys, or its Stripe till answers "Gem shop opening soon" the moment it does; `stripe-webhook` is not gated. |
| Pub Brawl: `20261212120000` to `120400`, then `pvp-queue`, `pvp-action`, `pvp-invite`, `pvp-timeout` | SQL first; all four functions bundle `_shared/pvp.ts` and one version should run. `pvp-queue` and `pvp-invite` are the two that call `fieldable`. A seasonal deck needs `20261110150000_card_seasons.sql` applied, or every join with a Naughty List card answers a retryable 500. `120200` (a comment) and `120400` were edited in place (above): from the earlier `120400` the invite is spent without saying so, so every accepted invite is reported as `pvp-invite-fill` and players see nothing. | Not exercised out of order. Watch Sentry after deploy for errors starting `account age:`, `pvp_save_of:`, `pack_owned:` or `season snapshot unavailable` (retryable 500s: a read failed, nobody was refused). |
| Pub Brawl's stools: `20261228130000`, `20261228130100` | Any order with the client and the functions; no function redeploys with either (the function reads the same answers). After `20261222130200`, which filename order gives, and before `supabase/ops/pub_brawl_schedule.sql` is run again. Existing stools start with a fresh `seen_at`. | Client first: a closed page still gives its stool up by its own leave, and a friend's match asks for the stool itself; only a page that died without a word (a crash, a dead phone) keeps one, as before. SQL first: a tab still on an older bundle asks nothing while hidden, so its stool goes after five minutes and it says so when it returns. |
| Replay: `20261212140000` to `140400`, then `replay` | SQL first, all five: the function asks `replay_throttle` before every save and calls `replay_unshare` for Stop sharing. | Function first: it answers the server error (a missing or unreachable throttle is "a server error, not a free pass"), so saves and Stop sharing fail until the SQL lands. |
| Whose night it is: `20261228160000` | Any time, in either order with the client and with `replay`, which passes the answer on as it comes. | Until it is applied everybody who can watch a night is still shown the star and the share, a press that is refused says whose they are, and a brawl's second seat still sees the first seat's marks on their own list. |
| Levels the account keeps: `20261228120000`, `20261228121000` | Any time, in either order with the client, and no function redeploys: `verify-house-reward` calls the same function and gets the same answer. After `20261215120000`, which filename order gives. | Until they are applied, the Back Room pays a level reward the account then refuses to record (nobody loses coins: the save pays them, and the refusal is silent), and each replayed win still adds half a level to a player's place on the leaderboard. When `121000` lands, the levels it brings down are visible on the board. |
| Repeats in a pack: `20261228150000` | Any time, in either order with the client. After `20261215200000`, which filename order gives. | Until it is applied, a pack the server rolled answers as it did: a card of the starting deck counts as new the first time and sells back for nothing. |
| Social identity and export: `20261212150000` to `150300`, `170000` and `180000` | SQL before the client or in the same step. `170000` needs `150100` first (its bodies call `social_name_reserved`), which filename order gives; `180000` is additive. `150000`, `150100` and `150200` were edited in place (above): a project whose history lists one keeps the earlier text, which from `150000` leaves a taken-down deck's dare-code follows and from `150200` seeds no `handles_for_pals` row. | The client degrades honestly against old SQL: the masked-handle sentences wait for the `handles_for_pals` row that `150200` seeds, and an old server hides the Blocked section. The data-export sentence describes the new `export_my_data` and is not true until `150300` is applied. |
| Push: `20261212160000` and `send-push` | Either order. `160000` was edited in place (above): from its earlier text a sixth endpoint answers `capped`, and Settings shows the fallback line "The bar could not keep that subscription." | Safe both ways (the endpoint allow-list is enforced in the function and the SQL). |
| Presence policy: `20261212100000` | Apply, then verify: `select has_function_privilege('authenticated','public.social_uuid(text)','execute')` is true, the presence policies exist in `pg_policies` for schema `realtime`, and a real signed-in client joins a presence channel; the policy has only been exercised against a Realtime stub. | Not exercised. |
| Binder refusal: `20261205191100_pack_spend_races.sql` | Before relying on the refusal path in the live game. | Until applied the client keeps its earlier behaviour, which is safe. |
| House and ladder rewards: `20261214120000`, `20261215120000`, `20261215130000`, then `verify-house-reward` | SQL first, in filename order, all three: `20261215130000` repairs `ladder_book_result` for the verified path (from `20261215120000` alone every verified ladder result raised "not signed in" inside the apply, which the function answers as `slow`, so the client sent it again and nothing booked). Then the function: it calls `issue_reward_ticket`, `lock_reward_deal` and `apply_verified_house_reward`, the workflow's filter gained twelve `src/` files for it, and it needs `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` and `ALLOWED_ORIGIN` (the secrets table above). A cached client keeps working against the new SQL: the old branches of `record_pack_win`, `sync_battle_result`, `sync_player_level` and `report_ladder_result` stay (`TODO(house-reward)`, `TODO(ladder-legacy)`). | Function before the SQL, or the client before the function: the deal fails (`lock` from the function, `issue` for a ladder ticket before `20261215120000`) or never arrives, and a result the apply cannot take is answered `slow` and sent again, so the board deals the fight itself with no ticket and the server counts only the braked `sync_battle_result` report of it. No win is then counted toward packs, and a ladder fight falls back to the attested report. Nothing is paid twice, since a locked deal is never paid by both paths. |
| The bears' moves (house engine 4, `MOVE_BOOK` 1): the page, then `verify-house-reward`, `replay` and the four `pvp-*` | The page first, and no SQL. Then the six functions together, while no pub match is open. | Page first: house fights are dealt 3 and pub matches without `moves`, so nobody sees a move there until the functions follow, and only a fight the board deals itself has them. Functions first: a page that does not name version 4 is dealt 3, but a pub match has moves from then on, and an older tab in it shows its bears doing them with no button and no words. Do not put an older `verify-house-reward`, `replay` or `pvp-*` back once 4 has been dealt or a match with moves is open: none of them can walk it. |
| House engine 3: the page, and `verify-house-reward` and `replay` | Either order, and no SQL. The two functions go together, as one merge or one script run sends them. | Page first: it is dealt version 2 (Easy, the ghost and Hungover as they were), its Last Call night is dealt on the device, and the `replay` function refuses to keep a night only if it was played on 3, which it cannot have been yet. Function first: a page that names no version is dealt 2 as before. Do not put an older `verify-house-reward` back once 3 has been dealt: it reads a stamp it does not know as version 1 and would replay those tickets on the wrong table. |
| Server coin grants and the save's correction: `20261215190000`, `20261215200000`, `20261222120000` | In filename order, in the one run (above). `20261215190000` before a client that calls `claim_daily_bonus`, `claim_morning_bonus` or `extend_coin_doubler`; `20261222120000` before the gem till opens, and only after checking that nobody has bought gems (DEPLOYMENT.md, "Keep what players earn on their account"). `20261215200000` corrects every upload to the ledgers and `20261222120000` gives back what no ledger can know (a day's allowance, and the gem books and first-save marks that follow the save): from `20261215200000` alone the account's copy lacks Battle Pass tiles and challenge, level and plaque rewards, and a second device never sees them. No function redeploys with these. | SQL before the client: a tab still on an old bundle lays the corrected copy over its store and loses what the account could not explain, three seconds after earning it; the new client keeps its own amounts (`settleTill`). Client before the SQL: it degrades to what it was. A missing coin-grant function leaves the local grant (`coinGrantClient.js`), and a save the server does not correct is kept as sent. |
| Where the two lines meet: `20261222130000` and `20261222130100` (and `20261222130200`, the idle clock above) | In the same run as the files before them, last (their names sort last). No function redeploys with either. `20261222130000` is `sync_battle_result` with both lines' rules; `20261222130100` puts `coin_grant_state`, `timed_coin_grants`, `coin_doubler_spans` and `economy_wallet` in the account file and names `save_tamper_log` as left out. | Without `20261222130000`, a project that took `20261215190000` has no 20-second gap and no ceiling of 200 results a 24-hour window (`scripts/check-migrations.sh` asserts both), and where `20261212110200` runs after `20261215190000` the client's coins are read again and a verified fight is paid twice. Without `20261222130100`, the account file leaves out rows that deleting the account removes (the harness refuses exactly that). |
| The idle clock: `20261214235900`, then `20261222130200` (and `20261228130000`, the stools above) | After the functions and the two Vault secrets, any time; `20261222130200` sorts after the file it redefines, so one run gives the right body. With `pg_cron` installed the first schedules `pvp-timeout`, `replay-prune` and `cron-detail-prune` itself; otherwise apply `supabase/ops/pub_brawl_schedule.sql`, which also schedules `reward-ticket-prune` and carries `20261228130000`'s body. No function changes: the early return is SQL. | Not exercised out of order. Before the Vault secrets exist, a due match logs `pvp cron vault secrets missing` and is not posted. With `20261214235900` alone the gate skips the matchmaker's minute: two stools whose tabs are hidden stay `waiting` until a tab returns to the front and polls. |
| Anything an edge function imports from `src/`: the 50 files in the workflow's `on.push.paths` (the engine and what it imports, the card tables it deals from, the replay codec, `pvp/*.js`, `houseEvents.js`, `houseRules.js`, `social/ladder.js`, `dailyRewardTable.js`, `loginStreak.js`, `data/seasonsCatalog.js`, `data/legacyWave.js`, and for `verify-house-reward` the house engine and what it deals and replays with: `houseBattle.js`, `houseDeal.js`, `houseCards.js`, `houseEngine.js`, `ladderDeal.js`, `dailyFight.js`, `opponentAI.js`, `opponentMind.js`, `opponentRoster.js`, `cardRarity.js`, `battleCoins.js`, `teddyTalk.js`, and for `booth-remark` the booth's line filter, `booth.js`, `boothFilter.js` and `boothPrompt.js`; `grep -rn "from .*src/" supabase/functions --include=*.ts --include=*.js`, tests aside, lists the direct imports) | Each function bakes the files in at deploy. The importers are `pvp-queue`, `pvp-action`, `pvp-invite` and `pvp-timeout` (through `_shared/pvp.ts`), `replay` (through `replay/guards.js`), `verify-house-reward` (six direct imports) and `booth-remark` (through `booth-remark/boothGuard.js`); `send-push`, `replay-prune` and the checkout and webhook functions import nothing from `src/`. A merge that changes one of the 50 starts the workflow, which redeploys every function together, so that one version of the code runs; with Actions locked, do it by hand with `npm run deploy:supabase -- --no-migrations`. | From the web client going live until that run has finished (and for good if it stops, the `functions` job never starting after a migration the database refuses) the functions run the code they were deployed with: a retuned engine rule or reward table (and with it K, Pub Brawl's ownership allowance) is not in force on the server, and a replay recorded by one version and walked by the other fails the server's re-walk (`playLog` answers `hash` when the walked hash differs, `incompatible` when `v` differs). A house or ladder fight in flight meets the same split: its log is replayed by the copy of the house engine the function was deployed with, which may refuse a move the client's copy allowed (`illegal`) or end the fight another way, and the replay is what is paid. A changed result for an existing input needs an `ENGINE_VERSION` decision (Pub Brawl, replays) or a `HOUSE_ENGINE_VERSION` one (the house table; the modules it shares with the board and Pub Brawl are not versioned) or an opt-in option that defaults to the old result; an additive export is safe. |

### Environment Variables

Frontend (Vite, must be prefixed with `VITE_`; `.env.example` lists the names
and `.env` is tracked with exactly four public values, held by `envGuard`):
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`: required in practice, but
  `src/utils/supabaseClient.js` falls back to a built-in project URL and anon
  key when either is unset (with a console warning), so a build or dev server
  with neither still talks to that project. The e2e config sets a fake one so
  a spec cannot reach it.
- `VITE_POSTHOG_KEY` (optional, for analytics). Leaving it unset does not just
  disable analytics — the posthog SDK is never downloaded at all, since the
  import happens after the key check; and with it set, nothing loads until the
  cookie notice's choice is Allow.
- `VITE_PRODUCT_ANALYTICS` (optional): the allowlisted product events
  (`src/lib/productEvents.js`: the funnel, the practice hand, shares). On unless
  unset, `0`, `false` or `off`, and still needs the key and the Allow choice.
- `VITE_SENTRY_DSN` (optional): crash reporting; a production build with a
  real DSN, for an admitted device (see Code Splitting). `VITE_SENTRY_ENVIRONMENT`
  and `VITE_SENTRY_RELEASE` default from Vercel's `VERCEL_ENV` and commit
  (`vite.config.js`); a local build invents no release. Source-map upload runs
  only when `SENTRY_AUTH_TOKEN` is set at build time (never in the client
  bundle; `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_URL` have defaults there).
- `VITE_SITE_URL` (optional): the site's public address, from which the
  build's `social-meta` plugin (vite.config.js, `src/lib/siteMeta.js`) writes
  the absolute `og:url` / `og:image` / `twitter:image` tags a shared link
  needs. Unset, it falls back to Vercel's `VERCEL_PROJECT_PRODUCTION_URL`,
  and with neither to the game's public origin (`PUBLIC_SITE_ORIGIN`,
  `src/lib/publicCopy.js`), so the tags are never left out. A value that is
  set but is not an absolute http(s) URL fails the build.
- `VITE_SUPPORT_EMAIL` (optional): set, the purchase screens offer a mailto
  carrying the checkout reference; unset, they offer no address rather than
  an invented one (`src/lib/support.js`).
- `VITE_PAYMENT_PROVIDER` (optional): `ccbill` or `stripe`; anything else is
  "none" and the Gem shop says it is opening soon. Terms and Privacy name the
  processor from it. The server has its own `PAYMENT_PROVIDER` switch; the two
  are set separately (see Monetization).
- `VITE_VAPID_PUBLIC_KEY` (optional): the public half of the push key pair
  (`docs/PUSH_SETUP.md`); unset, Settings says pings are not switched on and
  never asks for permission.
- `VITE_BOOTH_HEAT` (optional): `nasty` selects the rougher booth pool.
  Unset uses naughty.
- `VITE_BOOTH_AI` (optional): `1` makes the booth ask `booth-remark` for a line
  each turn (`src/lib/boothAi.js`). Unset, the request is not in the build.

Edge-function secrets are the table above. Running a function locally needs the
same names in the local environment; the webhooks and the two scheduler-called
functions are the ones that must run with the gateway's JWT check off, which
`supabase/config.toml` already says.
