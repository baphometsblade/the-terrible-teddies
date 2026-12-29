# Local CI and local Supabase deploy

`scripts/ci-local.sh` (`npm run ci:local`) is the **single source of truth**
for the checks in `.github/workflows/node.js.yml`. The workflow does not
reimplement those commands: every job calls the same script with `--step`
(for example `bash scripts/ci-local.sh --no-install --step lint`). A laptop
and GitHub therefore run the exact same lint, typecheck, build, unit, e2e,
e2e-prod, migrations, and lighthouse steps. The workflow runs on pull
requests to `main` and on pushes to it; its jobs are `build` (install, lint,
typecheck, build, unit), `e2e`, `e2e-prod`, `migrations` and `lighthouse`, on
Node 24.x, the major `package.json`'s engines names. A laptop runs whatever Node
it has, and the script prints which, so a pass on another major is not a pass on
that one. A new push cancels a superseded run on the same ref.

The same rule applies to Supabase deploys. `.github/workflows/deploy-supabase.yml`
calls `scripts/deploy-supabase.sh` (`npm run deploy:supabase`): job `migrate`
with `--no-functions`, then job `functions` (`needs: migrate`) with
`--no-migrations`. **It starts by itself** on every push to `main` that
touches `supabase/migrations/**`, `supabase/functions/**`,
`supabase/config.toml`, `scripts/deploy-supabase.sh`, the workflow file or one
of the forty-six `src/` files listed under its `on.push.paths`, and by hand from
the Actions tab (`workflow_dispatch`). Those forty-six are the `src/` code the
deployed functions bundle (the match engine and the card tables it deals from,
the Pub Brawl views, lines and timing, the replay codec, the daily reward table,
the login streak, the season catalogue, and what `verify-house-reward` replays a
house or ladder fight with: the house fight engine and its deal, the ladder
deal, the opponent's mind and roster, the card rarity and battle coin tables,
and the booth's line filter): a function keeps running the copy it was deployed with, so a push that changes
one of them redeploys all thirteen functions although nothing under `supabase/`
moved. The list is exact and is not `src/**`, so a change to the interface
alone starts nothing, and neither does a change under `supabase/ops/` or to
`supabase/bootstrap.sql`.
`src/utils/deployScripts.test.js` (the unit suite) fails, naming the file, when
a function imports a `src/` file the list lacks. A run waits for the one in
progress instead of cancelling it, so two production deploys cannot overlap.
The access token and the project ref are the secrets `SUPABASE_ACCESS_TOKEN`
and `SUPABASE_PROJECT_REF`, handed to the two steps that run the script and to
nothing else (a workflow-level `env:` would put them in the checkout's and the
CLI action's environment, and `src/utils/deployScripts.test.js` fails if one
returns). An empty `SUPABASE_PROJECT_REF` is not an error: the script falls
back to `PROJECT_REF` and then to its default ref, so read the `Project:` line
a run prints before trusting a green one.

**Is GitHub Actions running?** This file and `scripts/ci-local.sh` were written
while Actions on this account was locked over a billing issue, which stops every
run, the deploy workflow included. Whether it still is, only GitHub shows: open
the repository's Actions tab. A run that never starts, with a billing notice,
means locked. The two cases differ:

- **Locked.** GitHub checks are not running and are not the source of
  truth. Every pull request must pass `npm run ci:local` on a developer
  machine before it is merged, and a missing or failed Actions run is not a
  merge blocker when the local script has passed. Nothing reaches Supabase from
  a merge: the database and the functions go out by hand, with
  `npm run deploy:supabase` below. That includes a merge that changes only one
  of the forty-six `src/` files and no migration (`npm run deploy:supabase --
  --no-migrations`): the web client goes live from the same merge, so skipping
  it leaves the new rules in the browser over the old ones on the server.
- **Running.** The checks run on the pull request, and a merge that touches the
  paths above applies every migration the project has not recorded and redeploys
  all the functions by itself, with whatever secrets exist at that moment. It
  compares nothing: a run started by a `src/` file also deploys any function
  change that was still waiting, so it is a no-op only when the deployed
  functions already equal `main`. If the change needs its steps in a particular
  order, take them yourself before the merge (`DEPLOYMENT.md`, "Taking the
  December 2026 hardening wave live"); the workflow's run on the merge then
  finds every migration recorded and only redeploys the functions. Recorded
  means applied through the script or `supabase db push`: a file pasted into the
  SQL editor is recorded nowhere, and the run applies it again.

Vercel builds run on Vercel's own infrastructure, not GitHub Actions, so the
lock does not touch them. Whether Vercel builds `main` by itself depends on the
project's Git connection: look at Vercel, the project, Settings, Git, for the
`baphometsblade/the-terrible-teddies` repository. If it is not connected,
deploy the frontend with `npx vercel --prod` (or the Vercel dashboard) after a
merge. Either way the build reads its `VITE_` variables when it runs.

On Windows, run both scripts from **Git Bash** or **WSL**. They are bash
scripts and will not run under cmd.exe or PowerShell.

## `npm run ci:local`

Runs every check the GitHub workflow runs, in order, and stops on the first
failure. It prints a pass / fail / skip summary at the end.

```sh
npm run ci:local
```

Equivalent to `./scripts/ci-local.sh`. Useful flags (pass them after `--`):

| Flag | Effect |
| --- | --- |
| `--no-install` | Skip `npm ci` and use the existing `node_modules` |
| `--quick` | Install, lint, typecheck and unit tests only; build, e2e, e2e-prod, migrations and Lighthouse are listed as skipped |
| `--skip-e2e` | Skip both Playwright suites (dev-server and production preview) |
| `--lighthouse` | Include the Lighthouse job in a full run (skipped by default) |
| `--step NAME` (or `--step=NAME`) | Run a single step and exit, the same way a GitHub job does |
| `-h`, `--help` | Print the usage text |

`NAME` is one of: `install`, `lint`, `typecheck`, `build`, `unit`, `e2e`,
`e2e-prod`, `migrations`, `lighthouse`. `--step` cannot be combined with
`--quick`, and `--skip-e2e` cannot be combined with `--step e2e` or
`--step e2e-prod`. A node step run alone (`lint`, `typecheck`, `build`, `unit`,
`e2e`, `e2e-prod`, `lighthouse`) finds `node_modules` missing and runs `npm ci`
first, unless `--no-install` is given, which then fails the step instead.
`--step install` is the `npm ci` itself, and `--step migrations` never looks at
`node_modules`: it needs `psql` and a Postgres (below), not an install. The
`build`, `e2e`, `e2e-prod` and `lighthouse` jobs on GitHub install once
(`--step install`) and pass `--no-install` to the steps after it; the
`migrations` job runs its step alone, with no install.

```sh
npm run ci:local -- --quick
npm run ci:local -- --no-install --skip-e2e
npm run ci:local -- --lighthouse
npm run ci:local -- --no-install --step unit
```

The steps, in the order a full run takes them:

1. `npm ci` (unless `--no-install`)
2. `npm run lint`
3. `npm run typecheck`
4. `npm run build` (`vite build`, which also fails when the age-gate entry
   chunk is over its gzip budget: see "What the build checks" below)
5. `npm test` (Vitest unit suite)
6. `npm run test:e2e` (Playwright), after installing the Chromium browser (with
   its system libraries too, when the script runs as root, as on GitHub). One
   command, three Playwright projects: `chromium` runs every spec but
   `house-preview.spec.js` against the Vite dev server, and that spec runs
   against `dist/` served by `vite preview` (it builds first), once as the
   `desktop` project and once as `mobile`.
7. The `e2e-prod` step: build with the test `VITE_SUPABASE_URL` and
   `VITE_SUPABASE_ANON_KEY`, then `E2E_PREVIEW=1 npx playwright test smoke.spec.js`
   against `vite preview`.
8. The `migrations` step, against a throwaway PostgreSQL 16 (below)
9. Lighthouse, only if you passed `--lighthouse` or `--step lighthouse`: it
   builds with the test credentials, serves `vite preview` on port 4173 and
   runs `@lhci/cli@0.14.0` through `npx`, which downloads it, so it needs the
   network.

The script exports `CI=true`, as GitHub does: Playwright then retries a failed
test twice and refuses a leftover `test.only`, and it does not reuse a server
that is already listening. The dev-server specs use `127.0.0.1:8090`; if that
port is taken, set `E2E_PORT` to a free port instead of killing the process
that owns 8090 (the `house-preview` server sits on 8091 and is not
configurable). A full local run skips Lighthouse by default because it is slower
and needs a clean production preview. GitHub still runs that job via
`--step lighthouse`.

### What the build checks

Besides compiling, `npm run build` holds the age-gate entry to a budget. The
entry is the script `index.html` loads, and its budget is `ENTRY_GZIP_BUDGET`,
18 KiB gzipped (`src/lib/entryBudget.js`). `entryBudgetPlugin` in
`vite.config.js` measures the file once it is written and fails the build over
it, so a change that is clean for lint, typecheck and the unit suite but drags
the account client or the game back into `src/main.jsx` is stopped here, not in
a player's first paint. `node scripts/check-entry-budget.mjs` reads the same
number out of a finished `dist/`.

The `build` step also builds as Vercel does. Vercel sets
`VITE_VERCEL_GIT_COMMIT_MESSAGE`, and Vite inlines every `VITE_` variable for
code that passes `import.meta.env` around whole, so the step sets a random
2,048-character message (with placeholder Sentry and push keys where none are
set) and fails, naming the file, if anything in `dist/` holds it.

The entry stays small because the door's scene, the legal pages, `GameShell`
(the account provider and the notices around the game) and `App` are lazy
chunks. `DoorGate` starts fetching the shell while the door is up, and at once
for a device that has already passed it (never under test), and `index.html`
preloads only the `react` chunk (`modulePreloadDeps` in `vite.config.js`; the
shell's own chunk preloads supabase-js when it is fetched).
`src/components/ui/coin.test.js` (the unit step) walks the static imports from
`main.jsx` and fails if the shell, supabase-js's client, the store or `App` is
reachable.

The build of 22 December 2026 (Vite 7.3.8) measured the entry at 16.25 kB gzip
by Vite's reckoning, against a budget of 18,432 bytes, with `GameShell` at
7.75 kB and `index.html` at 6.18 kB. Read the gzip column of a fresh build
before trusting an older figure.

### Migrations

The step runs two scripts against one scratch server, in this order, and either
failing fails the step:

1. `scripts/check-migrations.sh` scaffolds the roles and tables Supabase
   provides, replays every file in `supabase/migrations/` in filename order, as
   `supabase db push` would, and asserts the grants and security properties of
   the result. A migration Postgres refuses to apply is invisible to lint, unit
   and e2e, which never execute SQL.
2. `scripts/check-bootstrap.sh` holds `supabase/bootstrap.sql`, the file an
   empty project is rebuilt from, to what it claims. It creates scratch
   databases beside the one `DATABASE_URL` names (`<database>_bs_<pid>_<name>`,
   dropped on the way out however it ends) and checks that the file applies
   twice with the second run changing nothing; that what it builds equals what
   the migrations through `BASELINE` build; that the migrations after
   `BASELINE` apply on top of it and give the same result as the full chain;
   and that run against a database already holding a later migration it
   refuses and changes nothing. It reads its scaffold out of
   `check-migrations.sh`, and `src/utils/bootstrapDrift.test.js` compares the
   two files by the names they create in the ordinary unit run.

`scripts/house-reward-smoke.sql` is not part of the step. It is a read-only
check, run by hand against a database that holds `20261214120000` or later
(grants and function bodies only, nothing written); `DEPLOYMENT.md`, part F,
stage 1, says when.

The step uses `DATABASE_URL` if it is already set. Otherwise the script starts a
throwaway `postgres:16` Docker container on a random localhost port, points
`DATABASE_URL` at it, runs both checks and removes the container. The GitHub job
provides a Postgres 16 service and sets `DATABASE_URL`. Point `DATABASE_URL`
only at a scratch server, as a superuser: the checks create roles and tables,
apply every migration and create and drop databases there, so never at the
Supabase project.

If `psql` is not installed, or `DATABASE_URL` is unset and Docker is not
available (or the daemon is not reachable), the step is **skipped with a loud
warning** and the summary says `[skip] migrations`. That is not a pass of the
migrations job; it only means the check could not run. To run it yourself:

```sh
# After starting a scratch Postgres 16, for example:
#   docker run -d --rm --name tt-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres npm run ci:local -- --step migrations
```

`psql` must be on your `PATH`. On macOS: `brew install libpq` and link it.
On Debian/Ubuntu: `sudo apt-get install postgresql-client`.

## `npm run deploy:supabase`

The local equivalent of `.github/workflows/deploy-supabase.yml`. It reads the
project's migration history from the Supabase Management API, applies the
migration files newer than `BASELINE=20261107160000` that the history does not
list, then deploys the Edge Functions. A file with a line starting `-- HOLD:` has to
wait for the site and the functions, so it is named and left alone until you
pass `--include-held`.

- Files at or before `BASELINE` are never touched: they were applied by hand
  before the workflow existed, partly through `supabase/bootstrap.sql`, which
  equals the chain through `BASELINE` apart from one-time data backfills. A
  project built from an older `bootstrap.sql` can lack four of them
  (`20261107120000`, `130000`, `140000` and `160000`), and then the script
  applies `20261110120000` and stops at `20261110130000_pvp_matches`, which
  needs them; the dry-run cannot see that. `DEPLOYMENT.md`, part B2, has the
  read-only check to run first.
- A file counts as recorded when its **name** (the part after the 14-digit
  timestamp) is in the history, not its version. A file applied some other way
  than through the Management API or `supabase db push` may have no history
  entry, and the script would then apply it again; read the dry-run against the
  project's real state before a real run.
- Each file is posted as `{query, name}` in filename order, which is version
  order. The script stops at the first answer that is not a 2xx (a request that
  never connected counts as a failure) and exits 1: the files before it stay
  applied, the functions deploy does not start, and a second run skips what is
  recorded.
- The order is the filename's and nothing else. A project that already holds
  the later-named files of a series and lacks earlier-named ones gets the
  earlier ones applied after them, and a file that redefines a function a
  recorded file also redefines puts its body on top of the recorded one for as
  long as the run takes to reach the file that supersedes it. `DEPLOYMENT.md`,
  part C, works through the case that matters in the current series:
  `sync_battle_result`, which the hardening wave and `main` each rewrote, is
  defined by four files from `20261212110200` to `20261222130000`, and the run
  has to go through to the last of them.
- The functions go out with `supabase functions deploy --project-ref <ref>
  --use-api` (`npx supabase` if the CLI is not on your `PATH`), given no names:
  it deploys all thirteen functions (each directory under `supabase/functions/`
  that holds an `index.ts`; `_shared/` is modules several of them bundle, not a
  function, although the dry-run's list names it too), with the secrets the
  project holds at that moment. There is no way to deploy one function through
  the script; deploy one by hand with `supabase functions deploy <name> --project-ref <ref>`.

Requires `curl` and `jq`. The access token is never printed: it goes to the
requests through a private header file, and Bearer strings in the API's answers
are redacted.

```sh
# Always dry-run first: it reads the history (one GET), lists the migrations
# that would be applied and the functions deploy command, and POSTs and
# deploys nothing.
export SUPABASE_ACCESS_TOKEN=...   # do not commit or paste this into chat
# Optional; defaults to wqdrbywcktxgytkyqcco (PROJECT_REF is read as a fallback)
export SUPABASE_PROJECT_REF=wqdrbywcktxgytkyqcco

npm run deploy:supabase -- --dry-run
```

The dry-run prints `Project:` and `Baseline:` first (read the project line
before anything else), then `Already recorded on the project: N migration
name(s).`, then `skip <file> (already applied)` or `would apply <file>` for each
file after the baseline, then `Dry-run: N migration(s) would be applied. None
were posted.`, the functions command and list, and ends with `Dry-run complete.
Nothing was applied or deployed.` A real run prints `apply <file>` and the API's
answer for each file, `Applied N migration(s).` and `Edge Functions deploy
finished.` It needs the access token even for a dry-run, since the history is
read through it.

Only after you have reviewed the dry-run list:

```sh
npm run deploy:supabase
npm run deploy:supabase -- --no-functions    # migrations only
npm run deploy:supabase -- --no-migrations   # functions only
```

The two flags cannot be combined. Anyone with the access token can use the
production database (and, depending on the token, the rest of the Supabase
account), so keep it as an environment variable, not a file in the repo, and
limit GitHub / team admin access accordingly.

## Merge rule

1. Run `npm run ci:local` and keep the pass summary. A `[skip] migrations` line
   is not a pass of that step.
2. If the change adds or edits a file under `supabase/migrations/` or
   `supabase/functions/`, or edits one of the forty-six `src/` files the deploy
   workflow lists under `on.push.paths` (the code the functions bundle), run
   `npm run deploy:supabase -- --dry-run` and read it (it lists migrations only,
   so a change to `src/` alone shows nothing to apply and still needs the
   functions redeployed), then take the change live in the order its notes give:
   the database before the functions that need it, and both before the client
   that needs them. Where the change has a runbook (`DEPLOYMENT.md`), follow it.
   With Actions locked that means running `npm run deploy:supabase` yourself
   (`-- --no-migrations` when no migration changed); with Actions running, the
   push to `main` does it, so do the steps you need to control first.
3. Merge the pull request. Deploy the frontend on Vercel if the Git
   integration is not connected yet.
