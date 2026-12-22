# Terrible Teddies

A card battler where mischievous teddy bears fight for supremacy: against the
house AI, or against other players at Pub Brawl. Build a deck, climb the
rankings and work through a seasonal Battle Pass. It is an adult game, and the
crude comedy is the product, so a device with no answer yet meets an age check
before anything else. The check takes the player's word: it is a courtesy gate,
not age verification.

## The game

- **Battles**: turn-based card combat against a difficulty-scaled AI. Each
  turn you draw, then play cards and attack in any order until you end it.
  Cards have energy costs and abilities such as taunt, piercing, shield and
  stealth (`src/lib/abilities.js` has the full set, with each one's rules text
  and the name its card face uses), plus trap and special cards.
- **Pub Brawl**: live matches between two players with a ten-card deck, found
  by queue or by invitation. The server runs the rules and the clock; the
  browser only sends what the player wants to do. Finished nights can be kept as
  replays: starred, or shared with the other player, with the players who follow
  you, or by a public link.
- **Collection and decks**: more than a hundred cards across five rarities;
  duplicates convert to coins. A deck builder with copy limits and saved decks.
- **Progression**: XP and levels, achievements, daily login rewards, daily and
  weekly challenges, the Nightly fight, and a quarterly **Battle Pass** season
  with free and premium reward tracks.
- **Economy**: coins (earned) and gems (earned and bought). Gem purchases go
  through the hosted checkout of one payment processor at a time and are
  credited on the server by that processor's webhook. Prices and grants are
  defined on the server and cannot be changed from the browser. The shop says
  "Gem shop opening soon" until a processor is switched on. CCBill is the one
  meant for production (`docs/payments-ccbill.md`); the Stripe path is still in
  the code and is shut by default. Every pack tier posts its odds before
  purchase. A house, practice, nightly or ladder fight that the server dealt is
  paid only after the server replays it from a seed the database drew
  (`verify-house-reward`), and the coins a result pays, the daily and morning
  bonuses and the Coin Doubler are worked out by the database, which ignores any
  figure the browser sends.
- **Accounts**: progress plays from the device and is kept on the player's
  account too, so a second device picks it up; when two devices have both
  moved on, the save with more progress is kept and the other stays on the
  device as a backup Settings can switch to. The server cuts each upload down
  to what its own ledgers explain, plus a daily allowance for the rewards no
  ledger knows (Battle Pass tiers, challenges, achievements), so once an
  account has a first save, a balance typed into the browser gains at most that
  allowance a day. The first save an account uploads is its baseline and is
  kept as it is, up to a ceiling for each field, and so is a save the account
  already held when the economy migrations ran (`DEPLOYMENT.md`, B10).

## Tech stack

- **React 18 + Vite** SPA, Tailwind CSS, Framer Motion, Howler
- **A small entry, a lazy game**: `src/main.jsx` carries the public landing,
  the gate that holds the age door, and the crash screen. The door's scene, the
  legal pages, the shell (the account provider, with supabase-js, and the
  notices around the game) and the game are lazy chunks. `DoorGate` fetches the
  shell while the door is up, or at once for a device that has already passed
  it, and the shell asks for the game when it renders; the door's scene is
  fetched only by a device that is shown the door, and the legal pages only at
  `/terms` and `/privacy` (`src/components/DoorGate.jsx`,
  `src/components/GameShell.jsx`). `npm run build` fails when that entry chunk,
  gzipped, is over its budget (`src/lib/entryBudget.js`)
- **Zustand** (persisted) as the single source of truth for game state
- **Supabase**: auth (with password reset), Postgres (RLS) for cloud saves, the
  leaderboard, purchases and Pub Brawl, and Edge Functions (Deno) for Pub Brawl,
  replays, push, the payment webhooks and the reward replay that pays a house
  or ladder fight (`supabase/functions/verify-house-reward`)
- **CCBill** (production) or **Stripe Checkout** for card payments, one at a
  time
- Optional: Web Push pings (`docs/PUSH_SETUP.md`), PostHog analytics and Sentry
  error reports, each off until its key is set

## Development

Node `^20.19.0 || >=22.12.0` (`package.json` engines).

```sh
npm ci
npm run dev        # dev server on :8080
npm run lint       # ESLint, zero-warning policy
npm run typecheck  # strict tsc --noEmit over the few files tsconfig.json lists
npm test           # Vitest unit suite
npm run test:e2e   # Playwright end-to-end suite (hermetic: no backend needed)
npm run build      # production build to dist/, fails if the entry is over budget
npm run ci:local   # every CI check, in order (docs/LOCAL_CI.md)
npm run deploy:supabase -- --dry-run   # what a Supabase deploy would apply (needs SUPABASE_ACCESS_TOKEN)
```

The first e2e run needs the browser: `npx playwright install chromium`.

`npm run dev` listens on every network interface (`host: "::"` in
`vite.config.js`), so run it only on a network you trust. Vite before 7.3.8 let
anyone who could reach a dev server run code on the machine, and `package.json`
asks for `^7.3.8`.

A fresh clone builds as it is. The tracked `.env` holds the browser's public
keys and nothing else (`src/utils/envGuard.test.js` fails on a secret in it), so
to point the game at your own Supabase project put your values in `.env.local`,
which git ignores, and never in `.env`. `.env.example` has the main variables,
each with a comment. Part E of `DEPLOYMENT.md` says what the ones a deployment
sets do and what happens when each is missing, and it covers two optional ones
`.env.example` leaves out (`VITE_BOOTH_HEAT` and `VITE_GEMINI_API_KEY`, for the
battle log's booth lines: `docs/legacy-nsfw/README.md`). Leave
`VITE_GEMINI_API_KEY` unset: everything with a `VITE_` prefix is published in
the page's JavaScript. Server secrets (payment keys, the push private key, the
cron secret) are Supabase function secrets and never go in a file in this
repository.

`CLAUDE.md` has the architecture notes. `DEPLOYMENT.md` is the production
runbook: the Supabase schema, migrations and Edge Functions, the payment
processors, Vercel, how to take the December 2026 hardening wave live (with the
server-authoritative economy that landed on `main` beside it), and the security
actions only the owner can take. Other documents:

| File | What it is for |
| --- | --- |
| `docs/LOCAL_CI.md` | Local CI, and the local Supabase deploy script |
| `docs/payments-ccbill.md` | CCBill setup and the go-live gate for the till |
| `docs/PUSH_SETUP.md` | Web Push keys and secrets |
| `docs/SOCIAL_SETUP.md` | Linking Discord and X |
| `docs/LOADTEST.md` | The Pub Brawl load test |
| `public/cards/README.md` | Generating the card art |
| `docs/ART_DIRECTION.md`, `docs/ART_STYLE.md` | How each bear's plate is briefed, and the look of the chrome and share images |
| `docs/legacy-nsfw/README.md` | The adult prompts and lines kept from earlier repositories, and what the game uses of them |

## Error reporting

Sentry loads only in a production build whose `VITE_SENTRY_DSN` is a real DSN,
and only on a device the age door has let in (`src/lib/sentry.js`). With no DSN
the SDK is never downloaded and `Sentry.init` never runs. The crash screen stays
the on-brand "We dropped a tray." boundary and reports through the SDK without
putting it in the age-gate entry chunk.

What leaves the browser is split by the player's analytics choice. A crash
report goes whatever the choice, because it is how a crash is found, and it
carries the scrubbed error rather than the player: no session replay,
`sendDefaultPii` is off, and emails, auth tokens and Supabase keys are removed
before an event is sent. A count of visits and speed traces describe how the
game is used, so they are analytics: unless the player has allowed analytics the
SDK starts without them, and when allowed it samples one visit in twenty
(`SENTRY_TRACES_SAMPLE_RATE`). Refusing in Settings stops the traces at once.

Set these in the Vercel project (not in git):

| Variable | Where | What |
| --- | --- | --- |
| `VITE_SENTRY_DSN` | Client, build time | Turns reporting on. Unset means zero Sentry traffic. |
| `VITE_SENTRY_ENVIRONMENT` | Client, optional | Overrides `VERCEL_ENV` (`production` / `preview`). |
| `VITE_SENTRY_RELEASE` | Client, optional | Overrides `terrible-teddies@<VERCEL_GIT_COMMIT_SHA>`. |
| `SENTRY_AUTH_TOKEN` | Build only | Uploads source maps via `@sentry/vite-plugin`. Omit it and the build uploads nothing. Never prefix with `VITE_` and never commit it. |
| `SENTRY_ORG` | Build, optional | Defaults to `matrix-monster`. |
| `SENTRY_PROJECT` | Build, optional | Defaults to `terrible-teddies`. Must match the Sentry project slug. |
| `SENTRY_URL` | Build, optional | Defaults to `https://us.sentry.io`. |

After a deploy, load the site once past the age door with `?tt-sentry-test=1` to
send one deliberate test error. The Privacy page's crash-report paragraphs
appear only in a build that reports: production, with a DSN.

Source maps are `hidden` and are not served from `dist/`. The org is
`matrix-monster` on `us.sentry.io`; the project itself is created separately.
Seven Edge Functions send their own error reports when the `SENTRY_DSN` function
secret is set (`supabase/functions/_shared/sentry.ts`): `pvp-queue`,
`pvp-action`, `pvp-invite`, `pvp-timeout` and `send-push` report their
failures, `replay` reports only a save whose pace could not be asked or
whose log made the engine throw, and `verify-house-reward` reports only a replay
that throws (the player is told `legacy` and nothing is paid, so that report is
the only trace; an illegal log is a refused receipt, and its other traces are in
the database). The other six of the thirteen functions (`create-checkout-session`,
`ccbill-checkout`, `stripe-webhook`, `ccbill-webhook`, `replay-prune` and
`booth-remark`) report nothing. What each report is called, and what else to read in the function
logs and the tables, is in `DEPLOYMENT.md` (part H of the December 2026 wave).

## Testing

The CI workflow (`.github/workflows/node.js.yml`) runs these on every pull
request to `main` and every push to it. `npm run ci:local` runs the same steps
through the same script, and is what has to pass whenever GitHub Actions is not
running (`docs/LOCAL_CI.md`).

1. **Unit** (Vitest, jsdom): the economy and money paths in the game store,
   battle damage math, the Pub Brawl engine and the replay codec, the house
   fight and its deal that `verify-house-reward` replays, deck and season
   helpers, the opponent AI, the cloud save's decision rules, the payment
   functions' routing and guards, and tests that hold the copy (tutorial,
   shop, odds) and the client's reward tables to the live game tables and to
   the SQL of the economy migrations.
2. **End-to-end** (Playwright, `npm run test:e2e`): the specs in `e2e/` boot
   the real app against a stubbed backend and cover every screen and dialog,
   plus an axe-core accessibility audit, phone-width layout checks and 44px
   touch targets. `smoke.spec.js` runs a second time against the production
   build (the `e2e-prod` step). `house-preview.spec.js` is the production-bundle
   pass: `playwright.config.js` builds with `vite build` and serves `dist/` on
   `vite preview` (port 8091), once as the `desktop` project (1280x800) and once
   as the `mobile` project (390x844). It walks the age gate, a practice hand,
   the service worker's offline page and the on-screen offline status, and fails
   on a console error or a CSP violation against the policy in `vercel.json`.
   Vitest does not collect `e2e/`.
3. **Migrations**: every SQL file is applied to a real PostgreSQL 16 and the
   resulting grants and security properties are asserted
   (`scripts/check-migrations.sh`); then `supabase/bootstrap.sql` is applied to
   an empty database, twice, and held to what the migrations up to the deploy
   script's baseline build, and the later migrations are applied on top of it
   (`scripts/check-bootstrap.sh`).
4. **Lint, typecheck and build** gates alongside them (the build also fails
   when the age-gate entry chunk is over its gzip budget), and a Lighthouse run
   that the full local run leaves out unless you pass `--lighthouse`.

## Security model (money path)

Paid currency is minted only on the server, by a payment webhook, with amounts
re-derived server-side and one credit per payment. The Stripe webhook verifies
Stripe's signature. CCBill's does not reach that standard until the go-live
gate in `docs/payments-ccbill.md` is met, which is why that shop stays shut
until then. Client-callable sync RPCs clamp their inputs, leaderboard reads go
through a view that exposes only ranking columns, and a Pub Brawl match is owned
by the server: it checks every move and keeps the clock. A fight the server
dealt is paid only after `verify-house-reward` replays it, the coins and the
timed bonuses are computed in the database, and an uploaded save is corrected
to what the server's ledgers and a daily allowance explain (an account's first
save is the baseline, and is only clamped to a ceiling for each field); a client
that carries no locked deal still reports a result on its own word, braked,
until those older paths are removed. Details in `DEPLOYMENT.md`.
