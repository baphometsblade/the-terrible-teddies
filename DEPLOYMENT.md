# Deployment Runbook

How Terrible Teddies gets from this repository to the live game, and what only
the owner can do. The game is three things deployed three different ways: the
web client (a static Vite SPA, built by Vercel), the backend (a Supabase
project: Postgres, Auth, Edge Functions) and a payment processor's webhook into
that backend. They do not move together, and most of this file is about the
gaps between them.

> Nothing the shop sells works until the backend **and** the webhook of the
> processor you open are deployed. The webhook is what credits gems after a
> payment. Without it, customers pay and receive nothing.

Gem purchases go through one processor at a time. Stripe's rules ban this
game's explicit content, so production is meant to sell through CCBill
(`docs/payments-ccbill.md`, which also holds the go-live gate for it). The
Stripe path is still in the code and is shut by default, on the server (the
`PAYMENT_PROVIDER` secret) and in the shop (`VITE_PAYMENT_PROVIDER`). Section 2
is the Stripe setup, for as long as Stripe is selling.

| Piece | Source | Reaches production by | Moves when |
| --- | --- | --- | --- |
| Web client | `src/`, `public/`, `api/`, `vercel.json` | A Vercel build of `main` | At the merge, if the Vercel project builds `main` by itself (`docs/LOCAL_CI.md` says it may not; then `npx vercel --prod`). Variables are read at build time. |
| Database | `supabase/migrations/` | `npm run deploy:supabase`, the Deploy Supabase workflow, or the SQL editor | Only when one of those runs. |
| Edge functions | `supabase/functions/` | The same script and workflow, or `npx supabase functions deploy <name>` | Same. The Pub Brawl, replay and reward functions bundle files from `src/` (the match engine, the house fight engine and its deal, deck rules, replay codec, season catalog), so a change there is a function change. The workflow starts for forty-six of those `src/` files (part A); a script run by hand always deploys all thirteen. |
| Function secrets | none, never in git | Dashboard, Edge Functions, Secrets, or `npx supabase secrets set` | By hand. |
| Pub Brawl clock | `supabase/migrations/20261214235900_pvp_timeout_cheap_cron.sql` and `supabase/ops/pub_brawl_schedule.sql` | The migration schedules the jobs where `pg_cron` is installed. The ops file, in the SQL editor, does it (and enables `pg_cron` and `pg_net`) where it is not | The jobs with the migration. The Vault secrets by hand either way (part D). |

Contents: [Taking the December 2026 hardening wave live](#taking-the-december-2026-hardening-wave-live),
[Security actions that are the owner's alone](#security-actions-that-are-the-owners-alone),
then the standing reference: 1. Supabase project, 2. Stripe, 3. Frontend
(Vercel), 4. Post-deploy smoke test, Security model, Platform, growth and
reliability.

---

## Taking the December 2026 hardening wave live

The wave is every change after `e3045d55`, the commit `main` was on before it,
together with what other sessions landed on `main` while it was built
(`5fe19f45` is where `main` stood when the two were merged): a
server-authoritative economy, in which the server deals, replays and pays, and a
lazy game shell. Between them they add 31 migrations from `20261212100000`: the
wave's 21 (`20261212100000` to `20261212180000`), `main`'s seven
(`20261214120000` to `20261222120000`) and three written for the merge
(`20261222130000`, `20261222130100` and `20261222130200`). Nine of the 31 have an earlier text in
git, and B3b checks that the project does not hold one of the six where it
matters. They add one Edge Function, the twelfth (`verify-house-reward`), change
eight of the other eleven, add secrets and variables, and ship a client written
against the new database. Two facts shape the whole runbook. The client reaches
players at the merge and the database and functions do not, and a tab that is
already open keeps the bundle it has for days. So an old client will meet the
new server, and a new client can meet the old one. Part A says what each meeting
looks like. The rest says how to avoid the bad one.

This is written for someone with the Supabase dashboard, the Vercel dashboard,
GitHub and a terminal on this repository. It needs no code changes.

**Some of `main`'s work may already be on the project.** Whether `main` was
deployed while the wave was built is for you to find out (part A). If GitHub
Actions ran for this account, each push to `main` that touched
`supabase/migrations/**` or `supabase/functions/**` started the Deploy Supabase
workflow, which applies every migration the project does not list and deploys
every function; so does a run of the script by hand. The project can therefore
hold `main`'s economy already (its seven migrations and `verify-house-reward`)
and none of the wave's, or hold none of the 31. The two lines of work meet in one
function, `sync_battle_result`, which both rewrote, and the project ends on the
right body only if the files it lacks are applied together, in one run. B1 and
B3 say what the project holds, and part C says what each answer means for the
order.

### The order

Each line names the part with the detail. Parts are lettered so they do not
collide with the numbered sections below.

1. Find out three things only you can see (part A): whether GitHub Actions runs
   for this account, whether Stripe is selling today, and whether Vercel builds
   `main` by itself.
2. Run the probes (part B). They only read. Stop if the duplicate-reference
   query returns a row, if an older migration is missing from the project, or if
   the dry-run lists files other than part C expects. B1 and B3 also tell you
   which of `main`'s seven economy migrations the project already holds; part C
   says what that means for the order. B3b answers what the dry-run cannot:
   whether the project already holds an earlier text of one of the six files
   that were rewritten in place and whose earlier text does something
   different. The script applies a file only when the project's history does
   not list its name, so an earlier text stays for good unless you replace it
   by hand before step 6 (B3b says how).
3. Look at the counts the migrations will delete or rewrite (part B), decide
   they are what you expect, look at the balances the economy will take as its
   baseline (B10), and look at the project's backups (part G). Those deletions
   and that baseline cannot be undone.
4. Set the secrets that must exist before the functions go out (part E):
   `PAYMENT_PROVIDER=stripe` if Stripe is selling, `DENO_ENV` and
   `ALLOWED_ORIGIN`. Add `PVP_CRON_SECRET` only if B7 showed no running clock
   (part D, steps 1 and 2); if the clock runs and B8 lists the secret, leave it
   exactly as it is: a function secret cannot be read back, so a new value
   would not match the copy in Vault, and a mismatch silences the clock. Leave
   `CCBILL_SALT` out of this step: `docs/payments-ccbill.md` sets it once, in
   one command with the address allowlist (part E, its row).
5. From a checkout of the exact commit you are about to merge, run the dry-run
   (part C) and read it.
6. Apply the migrations (part C), every file the dry-run lists in one run.
   Verify them (part F, stage 1).
7. Deploy the functions (part D), all thirteen; `verify-house-reward` and `booth-remark` are new.
   Verify them (part F, stage 2).
8. Put the Pub Brawl clock's Vault secrets in place, and its jobs too if
   `20261214235900` found no `pg_cron` to schedule them in (part D, steps 3 and
   4). Verify it (part F, stage 3).
9. Set the Vercel variables (part E), then merge, or run `npx vercel --prod`.
   Verify the client (part F, stage 4).
10. Run the smoke test (section 4), then watch (part H).

Steps 6 to 8 come before 9 on purpose: the server can run ahead of the client
without a player noticing, and the client cannot run ahead of the server (part
A, the table). The two security items in the next section should not wait for
any of this.

### A. What goes live at the merge, and what a player sees in between

Merging to `main` is one event for the client and, depending on one setting you
have to check, possibly two more for the database and the functions.

**The deploy workflow can do the database and functions for you, whether you
want it to or not.** `.github/workflows/deploy-supabase.yml` runs on a push to
`main` that changes `supabase/migrations/**`, `supabase/functions/**`,
`supabase/config.toml`, `scripts/deploy-supabase.sh`, the workflow file itself or
one of forty-six files under `src/`, and from the Actions tab's "Run workflow"
button. The forty-six are the files the functions bundle when they deploy (the
match engine and the card tables it deals from, the Pub Brawl views, lines and
timing, the replay codec, the daily reward table, the login streak and the
season catalogue, and what `verify-house-reward` replays a fight with: the house
fight engine and its deal, the ladder deal, the opponent's mind and roster, the
card rarity and battle coin tables, and the booth's line filter, which
`booth-remark` applies to what the model says); the list is the workflow's `on.push.paths`,
and `src/utils/deployScripts.test.js` fails the unit run, naming the file, when a
function imports a `src/` file that list lacks. A change to the interface alone
starts nothing, and neither does anything under `supabase/ops/` or
`supabase/bootstrap.sql`. This merge changes migrations, functions, the script,
the workflow and some of those `src/` files, so it starts the workflow. The run
applies every migration the project has not recorded, in filename order (job
`migrate`), and then, only if that succeeded, redeploys all thirteen functions
(job `functions`), with whatever secrets exist at that moment. If one migration
fails, the files before it stay applied, the functions job does not start, and
the project is left on the old functions over a partly migrated database (row 4
of the table below, less complete). Nothing tells you but the run, so read it.

**A redeploy is a no-op only when the project already matches `main`.** The
workflow compares nothing: the `functions` job deploys all thirteen every time,
and the `migrate` job applies every file the project's history does not list. A
run started a week from now by a `src/` file is harmless only if the deployed
functions already equal `main`. If any of this wave's function changes are
still undeployed when it starts, that run deploys them unattended, with
whatever secrets exist at that moment, and the one that hurts is
`create-checkout-session`: its new version answers "Gem shop opening soon"
unless `PAYMENT_PROVIDER` is `stripe`, so a Stripe till that was selling
stops. The same goes for the database: whatever of the 31 the project lacks is
applied in that one run, in filename order, which part C needs anyway.
Finish the wave by hand before the merge, or merge knowing the run will finish
it.

`docs/LOCAL_CI.md` records GitHub Actions as locked over a billing issue on this
account. A locked account starts no run, and nothing reaches Supabase until you
run the script yourself. Do not rely on that: if billing has been fixed since,
the paragraphs above are what happens at the merge. Either way, do parts B to F
before merging. With Actions working, its run on the merge then finds every
migration already recorded, skips them, and redeploys the functions you
deployed a few minutes earlier. While it stays locked, a later change to one of
the forty-six `src/` files reaches the functions only when you run
`npm run deploy:supabase -- --no-migrations` yourself (`docs/LOCAL_CI.md`, "Merge
rule").

Three things only you can see:

| Question | Where to look | Why it decides something |
| --- | --- | --- |
| Does GitHub Actions run for this account? | The repository's Actions tab on GitHub: a run that never starts, with a billing notice, means locked. | Whether the merge deploys the database and functions by itself. |
| Is Stripe selling today? | Vercel, the project's Settings, Environment Variables: the value of `VITE_PAYMENT_PROVIDER` the last production build used. Then the Stripe dashboard's recent payments, and the `purchases` probe in part B. | If it is, set the `PAYMENT_PROVIDER` secret to `stripe` before the function that reads it is deployed, or the shop stops the moment it goes out. |
| Does Vercel build `main` by itself? | The Vercel project's Settings, Git: whether this repository is connected. | Whether the merge ships the client, or `npx vercel --prod` does. |

**The path that avoids the bad state.** Apply the database and functions
yourself, from a checkout of the commit you are about to merge (the script reads
`supabase/` from your working tree), then merge. The client then reaches
players on a server that is ready for it, and the old bundles still held by
browsers keep working against it (row 4).

**What a player sees in each state.** A page that is already open keeps the
bundle it loaded: a tab, or an installed home-screen window, that was open
before the deploy can run the old one for days. A page loaded afresh gets the
new one, because the document is served `no-cache` (`vercel.json`) and the
service worker is network-first for pages and never stores the document (`public/sw.js`). Hashed `/assets/` files are kept for the next visit; a new build writes new names, so a deploy is not trapped.
A tab that asks for a chunk the new deploy no longer has gets a notice that says
the screen needs a fresh copy of the game, with Reload (`src/lib/lazyRetry.js`):
the page never reloads by itself, because a reload on the battle, deck or Pub
Brawl table screens would lose the battle or the match. Plan for both bundles
being live at once.

| State, and how you get there | What a player sees | Verdict |
| --- | --- | --- |
| 1. New client, old database. You merged before part C. | Settings, "Take it off the bar": "This server cannot take a deck down yet. Yours is still on the bar." and nothing comes down (`150000`). Download my data: the sentence above the button promises the whole export, the old server returns only the profile, save, gems and payments, and the line after the download names what is missing (`150300`). Friends: a handle of 25 to 32 characters finds nobody, "Nobody by that name is in the bar." (`150200`). The line about linked handles says only "Pals can see the handle(s) you link.": the client prints its sentences about strangers and the X handle only when the database holds the `handles_for_pals` flag, which `150200` seeds, so it promises nothing the old `find_players` does not do. There is no Blocked list and no line about lifting a block: the client reads the missing `list_blocked_players` as "no list" and the panel looks as it did (`180000`). Replays: Stop sharing says "The bar could not stop that share." and the night stays shared (`140400`). Nothing crashes. | Avoid. Wrong copy is on screen for the length of the gap. Apply `140400` and `150000` to `150300` before the client or in the same step. `150200` is the one that guards privacy: until it is applied `find_players` still hands both linked handles to anyone who searches, as it did before the wave. |
| 2. Old client (cached bundle), new database and functions. The normal state for days after the client ships. | The Friends search label "A name, or a Discord handle" finds nobody for a partial handle, because a handle now matches only whole, or for a pal (`150200`); suggestion and request rows no longer carry a Discord name, which an old client copes with (no crash). A gang named after the house (The House, Support, Admin) is refused with the server's own sentence, "That name is spoken for" (`170000`). Replay saves from an old client still land, with the nickname cleaned on the server. Pub Brawl moves are unchanged: old clients send intents the new functions accept. A deck the ownership check refuses shows the server's own refusal line; a retryable server error from that check shows the generic line "The queue did not take that." Notification taps from an old service worker only focus the window. | Expected. It fades as bundles refresh. |
| 3. New functions, old database. You deployed part D before part C. | Pub Brawl: every emote answers "slow" (HTTP 429) until `120300`; an invite is filled by the function as before until `120400`; the sweep reports `orphans: 0` until `120000`. Replays: every save answers "server" and stores nothing, so the player is not offered Watch, until `140100` (the function's log then says `replay_throttle missing: apply 20261212140100 before deploying replay`); Stop sharing answers "server" until `140400`. `verify-house-reward` refuses every deal (there is no `lock_reward_deal`) until `20261214120000`, and every ladder deal until `20261215120000`, and the client then deals the fight itself (row 5). Push: either order is safe. Stripe checkout is shut unless `PAYMENT_PROVIDER` is `stripe`. | Avoid. Part C first. |
| 4. New database, old functions. Between part C and part D, and the one you want to sit in. | No visible change for an old client. The old Pub Brawl function's second call, to the invite fill, answers "missing" and is ignored; the old function stores each move's intent, which the new size check refuses only above 2048 bytes (ordinary moves are tens of bytes). The old `replay` function never asks for the save pace, so saves work, uncapped by the function but capped by the database's own star and share limits. A new client has no `verify-house-reward` to ask: row 5. | Safe for as long as you like. |
| 5. The economy, either way round. **a.** A new client over a project that lacks `20261214120000` onward, or `verify-house-reward`. **b.** An old client (a bundle from before `main`'s economy) over the finished server. | **a.** Nothing on screen changes. No deal is ever locked, so every fight is dealt and played on the device and the server replays none. Where the migrations are missing too, the daily and morning bonuses and the Coin Doubler are granted on the device alone (the client keeps its own grant when the call is missing, `src/lib/coinGrantClient.js`), and the account stores each save as the old `put_player_save` receives it. **b.** Its fights carry no locked deal, so they take the older, attested path (the pack-win counter, the ladder's capped report). The coin figure it sends with a result is ignored. Each save it uploads after the account's first is held to the server's ledgers and the daily allowance, which an honest player does not exceed (`20261215200000`, `20261222120000`). | **a.** Avoid: the economy's point is that the server proves the fight, and until it is in place a result is the client's word. Part C and part D first. **b.** Expected, and it fades as bundles refresh. The older path stays in the SQL until a later release removes it (`TODO(house-reward)` and `TODO(ladder-legacy)` in `20261214120000` and `20261215120000`). Until `20261222120000` is in, the rewards no ledger knows (Battle Pass tiers, challenges, achievements) are missing from the account's copy and so from a second device: apply it with `20261215200000`. |

Any other combination is the union of two rows. The unlisted sixth case, a new
client with new everything, is the goal.

### B. Read-only probes of the live project

Run these in the Supabase dashboard's SQL editor (it runs as the database
owner) or with `psql`. Every query below only reads. Run one query at a time: an
editor run that holds several may show only the last result. "Relation does not
exist" from any of them means a migration from before the wave is missing on the
project: go to B2.

**B1. What the project thinks it has.**

```sql
select version, name from supabase_migrations.schema_migrations order by version;
```

The deploy script matches on `name`, never on `version`: it takes the part of a
file name after the 14-digit timestamp and looks for that exact name in this
list. Files at or before the baseline `20261107160000` are never looked at.
Compare with the files in `supabase/migrations/` after `20261107160000_retention_marks`.
The 14 files from `20261110120000_pack_economy` to `20261205210000_server_reward_proof`
should already be listed, and the 31 of part C (from `20261212100000`) should
not be, except possibly `main`'s seven: `house_reward_replay`,
`pvp_timeout_cheap_cron`, `ladder_ghost_replay`, `ladder_book_rate_limit_user`,
`server_coin_grants`, `server_save_economy` and `save_allowance`. They were on
`main` before this merge, and if GitHub Actions ran for this account its
workflow applied them. The dry-run in part C prints this comparison as `skip`
and `would apply` lines. A name listed here is skipped whatever its text is. So
if any of the 31 is listed, either `main`'s own deploy applied it or someone has
applied it from another checkout or branch, and the script will not touch it
again: for the six files whose earlier text does something different, B3b says
whether the text in the project is the current one, and part C says what it
means for the order when `main`'s seven are in and the wave's 21 are not. One of
the 14 matters to the client: its refusal of Binder space bought with earned
gems relies on `20261205191100_pack_spend_races`, and without that migration the
client behaves as it did before.

`npx supabase migration list` (after `npx supabase link --project-ref <ref>`; it
reads the project's history through the database, so it may ask for the database
password) prints the files of `supabase/migrations/` and the project's history
side by side, by version. It is a quick look at the same question and not the
answer to it. It compares versions, and this project's history is kept by name
(the script reads only the names in the history; see "Apply the schema" in
section 1), so where the project recorded a file under a version other than the
file's own timestamp the list shows it as not applied. B1 and the dry-run
compare names, which is what the script does: a file B1 lists is applied,
whatever the CLI shows.

**B2. The four older migrations the old `bootstrap.sql` lacked.** Before this
wave `supabase/bootstrap.sql` was four migrations short of the baseline, and the
deploy script never applies a file at or before the baseline. A project built
from the old bootstrap file can therefore be missing them.

```sql
select
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'players'
            and column_name = 'house_title')               as house_titles,
  to_regclass('public.ladder_players') is not null           as social_ladder,
  to_regclass('public.follows') is not null                  as social_room,
  to_regclass('public.retention_marks') is not null          as retention_marks,
  to_regclass('public.pvp_matches') is not null              as past_economy;
```

The first four must be `t`. If one is `f`, part C cannot go in as it stands. The
missing files are `20261107120000_retention_house_titles`,
`20261107130000_social_ladder`, `20261107140000_social_room` and
`20261107160000_retention_marks`, and what to do depends on the last column:

- `past_economy` is `f` (`20261110130000_pvp_matches` is not applied): run the
  missing files by hand in the SQL editor, in filename order, each with
  `begin;` above and `commit;` below, then run part C. This is where the script
  leaves such a project: it applies `20261110120000_pack_economy`, then stops at
  `20261110130000_pvp_matches` with `relation "public.ladder_players" does not
  exist`, and every file after it waits. Measured on a scratch database that
  held the baseline-era files except these four: after `pack_economy`, the four
  by hand and every later file, its functions with their grants, policies,
  indexes and constraints matched a straight-through build (one column of
  `players` sat one place further along).
- `past_economy` is `t` with any of the four `f`: stop and ask an engineer
  before running anything. An old file put back over a newer one replaces the
  newer function bodies. Measured over a fully migrated scratch database,
  `20261107140000_social_room.sql` stops with "cannot change return type of
  existing function" once a later migration has changed `gang_board()`, and the
  other three apply and put older bodies of six functions back
  (`set_house_title`, `ladder_touch`, `report_ladder_result`,
  `social_rate_limit`, `claim_retention_mark` and `publish_ghost`, which loses
  the reserved-label rule of `20261212170000`).

Running the current `supabase/bootstrap.sql` over such a project also fills the
gap, as it does over any database built from that file (measured on the same
scratch database: its functions with their grants, policies, indexes and
constraints matched a fresh bootstrap build), but only while
`public.pack_catalog` does not exist: it refuses otherwise and changes nothing
(section 1, "Apply the schema"). The four files by hand work in both states.

**B3. Which of the 31 are already in.** Before part C every row should say
`f`, except that `main`'s seven (`20261214120000` to `20261222120000`) say `t`
if `main`'s deploy reached the project. After part C every row should say `t`.
Any other `t` before you start means someone applied that file, or something
with the same effect, with the script or by hand: leave it alone, and the
dry-run will still list it as `would apply` if the project's history does not
name it (part C says what applying it again does). Each row asks for something
only the file's current text makes true. Six files (`110100`, `120400`,
`150000`, `150200`, `160000` and `20261222120000`) have an earlier text that did
something different; over it a row says `f`, and a `t` means the current text is
in. B3b says what those earlier texts did, and **it is the check to run before
anything is applied**, because the script never applies a name the project's
history already lists.

Two rows also tell you about the one function both lines of work rewrote
(`sync_battle_result`, part C). `20261212110200` reads `f` once `main`'s
`20261215190000` has replaced the function without the brakes, and
`20261222130000` reads `t` only when the function has the brakes and the
server's coins together. On a project that holds `main`'s seven and not the
wave's, both read `f`. After the whole of part C both read `t`. A `t` on
`20261212110200` with an `f` on `20261222130000` is a function that has the
brakes and not the server's coins, which is where a run that stopped between the
two leaves it (part C).

```sql
select m.file, m.applied
from (values
  ('20261212100000_presence_policy_grant',
     coalesce(has_function_privilege('authenticated', to_regprocedure('public.social_uuid(text)'), 'execute'), false)),
  ('20261212110000_one_purchase_per_payment_reference', to_regclass('public.purchases_payment_intent_key') is not null),
  ('20261212110100_restore_what_was_reversed',
     coalesce(pg_get_functiondef(to_regprocedure('public.restore_gem_purchase(text)')) like '%IF v_user_id IS NOT NULL THEN%', false)),
  ('20261212110200_battle_result_brakes',
     coalesce(pg_get_functiondef(to_regprocedure('public.sync_battle_result(boolean,integer,integer,integer)')) like '%battle_result_gap%', false)),
  ('20261212120000_pvp_orphan_matches', to_regprocedure('public.pvp_close_orphans()') is not null),
  ('20261212120100_delete_account_pvp_residue',
     coalesce(pg_get_functiondef(to_regprocedure('public.delete_my_account()')) like '%pvp_close_orphans%', false)),
  ('20261212120200_pvp_actions_intent_cap', exists (select 1 from pg_constraint where conname = 'pvp_actions_intent_size')),
  ('20261212120300_pvp_emote_budget',
     coalesce(pg_get_functiondef(to_regprocedure('public.pvp_rate(uuid,text)')) like '%pvp_emote%', false)),
  ('20261212120400_pvp_open_locks',
     coalesce(pg_get_functiondef(to_regprocedure('public.pvp_open_direct(jsonb)')) like '%''spent''%', false)),
  ('20261212140000_block_closes_follow',
     coalesce(pg_get_functiondef(to_regprocedure('public.follow_player(text)')) like '%social_blocked%', false)),
  ('20261212140100_replay_caps', to_regprocedure('public.replay_throttle(uuid,text)') is not null),
  ('20261212140200_replay_prune_owner_scope',
     coalesce(pg_get_functiondef(to_regprocedure('public.replay_prune(uuid)')) like '%WITH mine AS%', false)),
  ('20261212140300_replay_summary_names',
     coalesce(pg_get_functiondef(to_regprocedure('public.replay_summary(public.match_replays)')) like '%jsonb_typeof%', false)),
  ('20261212140400_replay_unshare', to_regprocedure('public.replay_unshare(uuid)') is not null),
  ('20261212150000_unpublish_ghost',
     coalesce(pg_get_functiondef(to_regprocedure('public.unpublish_ghost()')) like '%DELETE FROM public.follows%', false)),
  ('20261212150100_clean_names', to_regprocedure('public.social_name_reserved(text)') is not null),
  ('20261212150200_handles_for_pals',
     coalesce(pg_get_function_result(to_regprocedure('public.list_friend_requests()')) not like '%discord_name%', false)
     and exists (select 1 from public.feature_flags where key = 'handles_for_pals')),
  ('20261212150300_export_my_data_complete',
     coalesce(pg_get_functiondef(to_regprocedure('public.export_my_data()')) like '%left_out%', false)),
  ('20261212160000_push_endpoint_allowlist',
     coalesce(pg_get_functiondef(to_regprocedure('public.save_push_subscription(text,text,text)')) like '%OFFSET v_cap - 1%', false)),
  ('20261212170000_reserved_names_gangs_and_decks',
     coalesce(pg_get_functiondef(to_regprocedure('public.create_gang(text,text)')) like '%social_name_reserved%', false)
     and coalesce(pg_get_functiondef(to_regprocedure('public.publish_ghost(integer[],text)')) like '%social_name_reserved%', false)),
  ('20261212180000_list_blocked_players', to_regprocedure('public.list_blocked_players()') is not null),
  ('20261214120000_house_reward_replay',
     to_regprocedure('public.lock_reward_deal(uuid,uuid,jsonb)') is not null),
  ('20261214235900_pvp_timeout_cheap_cron', to_regprocedure('private.pvp_timeout_due()') is not null),
  ('20261215120000_ladder_ghost_replay',
     to_regprocedure('public.ladder_book_result(uuid,uuid,boolean,boolean)') is not null),
  ('20261215130000_ladder_book_rate_limit_user',
     coalesce(pg_get_functiondef(to_regprocedure('public.ladder_book_result(uuid,uuid,boolean,boolean)')) like '%consume_rate_limit(p_user, ''social_result''%', false)),
  ('20261215190000_server_coin_grants', to_regprocedure('public.claim_daily_bonus()') is not null),
  ('20261215200000_server_save_economy', to_regclass('public.economy_wallet') is not null),
  ('20261222120000_save_allowance',
     coalesce(pg_get_functiondef(to_regprocedure('public.project_uploaded_save(uuid,jsonb)')) like '%bonusDeckSlot%', false)),
  ('20261222130000_sync_battle_result_keeps_its_brakes',
     coalesce(pg_get_functiondef(to_regprocedure('public.sync_battle_result(boolean,integer,integer,integer)')) like '%battle_result_gap%', false)
     and coalesce(pg_get_functiondef(to_regprocedure('public.sync_battle_result(boolean,integer,integer,integer)')) like '%coin_night_terms%', false)),
  ('20261222130100_export_server_economy',
     coalesce(pg_get_functiondef(to_regprocedure('public.export_my_data()')) like '%coin_grants%', false)),
  ('20261222130200_pvp_timeout_due_sees_the_queue',
     coalesce(pg_get_functiondef(to_regprocedure('private.pvp_timeout_due()')) like '%pvp_queue%', false))
) as m(file, applied)
order by m.file;
```

Measured on a scratch Postgres 16 built from the migrations: all 31 rows read `t`
on the finished database and `f` on one that stops at
`20261205210000_server_reward_proof`, and on one built from `main`'s seven alone
the rows of `main`'s seven read `t` and the rest `f`.

**B3b. The files that were rewritten in place.** Nine of the 31 have more than
one revision in git. Eight are the wave's: seven were rewritten in place after
they were first committed (`20261212110100`, `120200`, `120400`, `150000`,
`150100`, `150200` and `160000`), and one was renamed (`170000`, first committed
as `20261212170000_reserved_names_everywhere`). The ninth is `main`'s
`20261222120000`, which has three revisions. None of the earlier texts was ever
the tip of `main` (`20261222120000` reached it in one merge, `5fe19f45`), so a
project holds one only if someone applied it from a branch or checkout taken
while the work was being built: by the script, by a `workflow_dispatch` run on
another branch, or by hand in the SQL editor. The script matches by name, so
such a project is skipped for good and keeps the earlier text. For six of the
nine the earlier text does something different:

| File | What the earlier text did | What it would look like |
| --- | --- | --- |
| `110100` | `restore_gem_purchase` raised 23502 for a won dispute on a sale whose account had been deleted. | The Stripe webhook answers 500 for that event and Stripe retries it. |
| `120400` | `pvp_open_direct` spent the invite but did not say so in its answer. | With this wave's `pvp-invite` deployed, every accepted invite then calls the invite fill, which answers "missing", and each answer is reported as `pvp-invite-fill`. Players see nothing. |
| `150000` | `unpublish_ghost` took the deck down and left the follows made through its dare code. | Those followers cannot drop them: they sit in "Who you follow" with no code, count against the follower's 40, and keep the deck owner's friends-only and public replays reaching their feed. |
| `150200` | It did not seed the `handles_for_pals` flag. | The Friends panel keeps its short line about handles, although the server now keeps them from strangers. |
| `160000` | `save_push_subscription` refused a sixth endpoint with the reason `capped`. | Settings says "The bar could not keep that subscription." and pings stay off on that browser; the current text makes room by deleting the player's oldest row. |
| `20261222120000` | Its first text did not name an account's first save among the writes the account lists (`economy_note_write`), and its first two did not give a second device the bonus deck slot that a first purchase brings. | A device that closed before it heard the answer to its first save, and came back after another device had played, is told "Two saves didn't match" (`src/lib/cloudSave.js`). The deck slot shows only once somebody has bought gems: the second device has the gems and not the slot until its next save. |

The other three do the same as their current text, and need nothing. `120200`'s
earlier text differs in its header comment only. `150100`'s wrote the
characters `social_clean_name` strips as raw characters where the current text
writes `\u` escapes; measured on a scratch UTF8 database, the two answer the same
for every code point from U+0001 to U+10FFFF (the surrogates, which Postgres
cannot hold, left out), alone, between two letters, before two and after two.
`170000`'s rename changed a header comment and no function body: a project whose
history lists the old name gets the new one applied by the script, which
re-creates `create_gang` and `publish_ghost` with the same text.

Run this before part C. It reads one history table and, for each of the six,
one thing every text of the file makes true (`earlier_part_in`) and one thing
only the current text makes true (`final_text_in`).

```sql
select m.file,
       exists (select 1 from supabase_migrations.schema_migrations s where s.name = m.name) as in_history,
       m.earlier_part_in,
       m.final_text_in
from (values
  ('20261212110100_restore_what_was_reversed', 'restore_what_was_reversed',
     exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'purchases' and column_name = 'gems_reversed'),
     coalesce(pg_get_functiondef(to_regprocedure('public.restore_gem_purchase(text)')) like '%IF v_user_id IS NOT NULL THEN%', false)),
  ('20261212120400_pvp_open_locks', 'pvp_open_locks',
     to_regprocedure('public.pvp_lock_players(uuid,uuid)') is not null,
     coalesce(pg_get_functiondef(to_regprocedure('public.pvp_open_direct(jsonb)')) like '%''spent''%', false)),
  ('20261212150000_unpublish_ghost', 'unpublish_ghost',
     to_regprocedure('public.unpublish_ghost()') is not null,
     coalesce(pg_get_functiondef(to_regprocedure('public.unpublish_ghost()')) like '%DELETE FROM public.follows%', false)),
  ('20261212150200_handles_for_pals', 'handles_for_pals',
     coalesce(pg_get_function_result(to_regprocedure('public.list_friend_requests()')) not like '%discord_name%', false),
     exists (select 1 from public.feature_flags where key = 'handles_for_pals')),
  ('20261212160000_push_endpoint_allowlist', 'push_endpoint_allowlist',
     to_regprocedure('public.push_endpoint_allowed(text)') is not null,
     coalesce(pg_get_functiondef(to_regprocedure('public.save_push_subscription(text,text,text)')) like '%OFFSET v_cap - 1%', false)),
  ('20261222120000_save_allowance', 'save_allowance',
     to_regprocedure('public.economy_allowance()') is not null,
     coalesce(pg_get_functiondef(to_regprocedure('public.project_uploaded_save(uuid,jsonb)')) like '%bonusDeckSlot%', false))
) as m(file, name, earlier_part_in, final_text_in)
order by m.file;
```

| `in_history` | `earlier_part_in` | `final_text_in` | What it means | What to do |
| --- | --- | --- | --- | --- |
| `f` | `f` | `f` | Not applied. | Nothing special: part C applies the current text. |
| `t` | `t` | `t` | Applied, current text. | Nothing. The dry-run prints `skip` for it. |
| `t` | `t` | `f` | An earlier text is in, and the script will skip it for good. | Replace it by hand, below, before part C. |
| `f` | `t` | `t` | The current text was run by hand and not recorded. | Nothing to fix. Part C applies it again, which changes nothing, and records it. |
| `f` | `t` | `f` | An earlier text was run by hand and not recorded. | The script will apply the current text, so part C fixes it. Check B3b again afterwards. |
| `t` | `f` | `f` | The history lists the file but the schema holds none of it, so the file never ran or was undone. The script will skip it for good. | Run the current file by hand, as below. Any other of the 31 that B1 lists and B3 reads `f` is in the same state. |

To replace an earlier text by hand: for each file whose row asks for it, in
filename order, open the current file from your checkout in the SQL editor, put
`begin;` on the line above and `commit;` on the line below, run it, and run B3b
again; `final_text_in` must now say `t`. Each of the six is written to run
again (`CREATE OR REPLACE`, `DROP FUNCTION IF EXISTS` before a `CREATE
FUNCTION`, `ADD COLUMN IF NOT EXISTS`, `INSERT ... ON CONFLICT DO NOTHING`, for
`160000` two `DELETE`s that find nothing a second time, and for
`20261222120000` an `UPDATE` that only reaches wallets no upload has been
through, which its header calls safe to run twice), and no later file of the 31
defines what any of them defines, so nothing puts the earlier text back.

Measured on a scratch database built with the earlier texts of all eight of the
wave's: each of the five current files run alone this way changed only its own
objects; the five together left `social_clean_name` and a comment in
`set_player_username` as the earlier `150100` wrote them, which behave the same;
and all eight in filename order made the catalogue (functions with their
grants, columns, indexes, constraints, policies, triggers, table grants and
feature flags) equal to a clean build's, a second run changing nothing.
`20261222120000` was measured on its own: its first and its second text were
applied from git to a scratch Postgres 16 that held `main`'s earlier six, the
current file was run over each, and the catalogue matched a clean build's. If
the project's history and schema match none of the rows above, stop and ask an
engineer. A project that has applied none of the 31 needs nothing here.

**B4. The duplicate-reference check.** `20261212110000` refuses to apply, and
changes nothing, if two `purchases` rows share a payment reference (for a Stripe
sale the payment intent, for a CCBill sale the subscription id). This must
return no rows:

```sql
select payment_intent, count(*)
from public.purchases
where payment_intent is not null
group by 1
having count(*) > 1;
```

A row here is a payment reference recorded on two purchases, each of which
credited its gems. For each pair decide which row is the real purchase (a
reference is one payment, so at most one is), give the other a NULL
`payment_intent` or remove it, and apply the migration again. That does not take
back gems already credited; how to do that is a question for an engineer, since
it changes a player's balance. `docs/payments-ccbill.md` section 8 has the same
query.

**B5. What the migrations will delete or rewrite.** Four of the wave's
migrations change existing rows, and none of the changes can be undone from SQL.
Read the numbers first. Each query applies the migration's own condition to the
rows as they are now, so it counts what that migration will touch; run again
after part C, every count but `rows_now` says 0. Run them one at a time. The
economy's two migrations that write rows write only to its own table, and B10
counts those.

```sql
-- 20261212140000 deletes these follows (both directions of every block)
select count(*) as follows_across_blocks
from public.follows f
where exists (
  select 1 from public.player_blocks b
  where (b.blocker = f.follower and b.blocked = f.followee)
     or (b.blocker = f.followee and b.blocked = f.follower));

-- 20261212160000 deletes push subscriptions off the four push services,
-- then every one past a player's five newest
with s as (
  select id, user_id, created_at,
         endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)+push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/' as on_list
  from public.push_subscriptions
), r as (
  select id, row_number() over (partition by user_id order by created_at desc, id desc) as place
  from s where on_list
)
select (select count(*) from s where not on_list) as off_the_list,
       (select count(*) from r where place > 5)    as past_the_five_newest,
       (select count(*) from s)                    as rows_now;

-- 20261212150100 rewrites every linked display name that differs from what the
-- new social_clean_name makes of it. The installed function is still the old
-- one until the migration runs, so its new body is copied here: strip the
-- characters it removes, cut to 32, trim, and answer 'Linked' when nothing
-- visible is left
select count(*) as handles_to_clean
from public.linked_identities li
cross join lateral (
  select btrim(left(regexp_replace(li.display_name,
           '[[:cntrl:]<>\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]',
           '', 'g'), 32)) as name
) c
where li.display_name is distinct from
  case when c.name = ''
         or regexp_replace(c.name,
              '[[:space:]\u00A0\u034F\u115F\u1160\u1680\u2000-\u200A\u202F\u205F\u2800\u3000\u3164\uFFA0\uFE00-\uFE0F\U000E0000-\U000E007F]',
              '', 'g') = ''
       then 'Linked' else c.name end;

-- 20261212120000 finishes these matches
select count(*) as stranded_matches
from public.pvp_matches m
where m.status = 'active'
  and (select count(*) from public.pvp_players p where p.match_id = m.id) < 2;
```

Each of the four was checked on a scratch database against what the migration
then did: the follow count matched the rows deleted, the push counts matched the
rows deleted, the handle count matched the rows updated and the stranded count
went to zero. The handle query is the exact condition, not an approximation:
names made only of characters the new function keeps inside a name (no-break
and typographic spaces, fillers, variation selectors, tag characters) are
rewritten to `Linked`, and a test for stripped characters, length and outer
spaces alone does not count them. The last query is the condition
`pvp_close_orphans` closes on: an active match with fewer than two seats.

Two of `main`'s migrations delete as they run after the apply, not at it, and
nothing here counts them. `20261215120000` schedules `reward-ticket-prune`
(04:40 UTC), which deletes closed `reward_tickets` rows older than 30 days and
open tickets with no receipt after two, and `20261214235900` schedules
`cron-detail-prune` (04:15 UTC), which deletes the scheduler's own
`cron.job_run_details` rows older than seven days. Both go in only where
`pg_cron` is installed when the file runs (B7).

**B6. Whether Stripe has ever sold, and whether CCBill has.**

```sql
select left(stripe_session_id, 3) = 'cs_' as via_stripe,
       count(*)                            as purchases,
       max(created_at)                     as latest
from public.purchases
group by 1;
```

Stripe checkout session ids begin `cs_`; for a CCBill sale `stripe_session_id`
holds CCBill's transaction id (the column keeps its Stripe-era name). An empty
result means nothing has ever been bought. `20261222120000` does not need that
answer: it folds the gems bought since each wallet's mark into that wallet's gem
books, and what it leaves alone is a refund or reversal from before it ran, so
the sales to look at before it goes in are those whose status is no longer
`completed` ("Keep what players earn on their account", section 1, has the
query).

**B7. The Pub Brawl clock and the extensions it needs.**

```sql
select extname from pg_extension where extname in ('pg_cron', 'pg_net', 'supabase_vault') order by 1;
select exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'vault' and p.proname = 'create_secret') as vault_ready;
select jobname, schedule, active from cron.job order by jobname;   -- fails if pg_cron is not enabled
select name from vault.secrets where name in ('tt_pvp_cron_secret', 'tt_functions_url') order by name;
```

Two job rows (`pvp-timeout` and `replay-prune`) and both Vault names mean the
clock was scheduled before, and the Vault half needs no change. Do not set
`PVP_CRON_SECRET` again if B8 lists it: a new value would not match the one in
Vault, and a mismatch makes every scheduled call that posts answer 401. If the
clock exists and B8 does not list `PVP_CRON_SECRET`, its calls are failing now;
part D says how to put one new value in both places.

The jobs themselves are rescheduled by `main`'s migrations. `20261214235900`
replaces `private.pvp_cron_call` with a version that returns before it reads
Vault or posts anything when no active match is past its deadline, unschedules
`pvp-timeout`, `replay-prune` and `cron-detail-prune` by name and schedules them
again; `20261215120000` schedules `reward-ticket-prune`. Both do it in a `DO`
block that prints a notice and schedules nothing when `pg_cron` is not
installed, so the first query decides whether those files schedule anything.
With no `pg_cron` row in its answer, enable `pg_cron` before part C, or run
`supabase/ops/pub_brawl_schedule.sql` after the functions (part D, step 4). That
file schedules `reward-ticket-prune` too, once `private.prune_reward_tickets()`
exists (it prints a notice and skips it before `20261215120000` is applied), so a
project that enabled `pg_cron` after that migration ran gets the job from it.
Running the ops file is safe to repeat: it replaces a job of the same name rather
than stacking one.

**B8. The secrets that exist.** Names only; the values are never shown:

```bash
npx supabase secrets list --project-ref wqdrbywcktxgytkyqcco
```

Compare with part E. Then, in Vercel, the variables listed in part E.

**B9. Players who bought Binder space with earned gems before the fix** (see
"Product decisions" below). The cloud save carries the flag, the server's unlock
row carries the truth:

```sql
select count(*) as binder_flag_without_unlock
from public.player_saves s
left join public.convenience_unlocks u on u.user_id = s.user_id
where s.save ->> 'storageUnlocked' = 'true'
  and coalesce(u.storage, false) = false;
```

**B10. The balances the economy will keep.** `20261215200000` copies the amounts
of every cloud save into `economy_wallet` once, as the account's baseline: its
header says "coins the account had already uploaded are kept", and from then on
only a spend lowers them and only a gain the server's ledgers or the daily
allowance explain raises them. It does not ask whether a balance was earned, so
a balance typed into a save before the server checked uploads is kept with the
rest. So is the balance in the first save an account uploads after the file has
run: `put_player_save` takes that upload as the account's baseline too (the
file's header: the first upload of an account that has never had a server save
"is the baseline, including its coin balance"). It is clamped only to a ceiling
for each field (2,000,000,000 coins or gems, 100,000,000 XP, 100,000 of a pack
tier), and the daily allowance does not cut it. No probe can count those ahead
of time. The first query counts the saves there are now and shows the largest
balances; the second names the five largest, so you can look at those accounts
before the file runs. Both only read, and both tolerate a save whose balance is
not a number.

```sql
select count(*) as saves,
       max(case when save ->> 'coins' ~ '^[0-9]{1,12}$' then (save ->> 'coins')::bigint end) as most_coins,
       max(case when save ->> 'gems'  ~ '^[0-9]{1,12}$' then (save ->> 'gems')::bigint  end) as most_gems
from public.player_saves;

select user_id, save ->> 'coins' as coins, save ->> 'gems' as gems, rev, updated_at
from public.player_saves
order by case when save ->> 'coins' ~ '^[0-9]{1,12}$' then (save ->> 'coins')::bigint end desc nulls last
limit 5;
```

What counts as a believable balance is for you to judge, from what the game
pays and from B6; this document sets no threshold. Measured on a scratch
Postgres 16 with three saves, one of them holding 99,999,999 coins and one a
coin balance that was not a number: the file made three `economy_wallet` rows,
kept the large balance as it stood, read the junk one as 0, and left the three
`player_saves` rows as they were. `20261222120000` then rewrote the gem books of
the wallets whose account has a `user_gems` row, and no others. After both,
`select count(*) from public.economy_wallet;` is the count above, plus any
account that has saved since.

**Stop conditions.** B4 returns a row. B2 shows an `f` among its first four
columns and you have not yet filled the gap as B2 says (or `past_economy` is `t`
beside one). B1 shows fewer of the 14 earlier migrations than expected. B3b
shows a row that reads `t t f` or `t f f` and you have not yet run that file's
current text by hand. A count in B5 that you did not expect. A balance in B10
that you cannot account for, which the economy would keep, and have not decided
what to do about.

### C. The migrations

All 31 are in `supabase/migrations/`, apply in filename order, and are meant to
be applied once, together: the wave's 21 first, `main`'s seven after them, and
the three written for the merge last. None has a down script. The third column is
the important one: four of the wave's delete or rewrite rows, and two of
`main`'s write rows of the economy's own table. Nine of the 31 have an earlier
text in git, and for six of them it does something different; the "Goes with"
column says which, and B3b is the check.

| File (`.sql`) | What it does | Deletes or rewrites rows at apply | Goes with |
| --- | --- | --- | --- |
| `20261212100000_presence_policy_grant` | Lets signed-in players run `social_uuid(text)`, which the friends-presence Realtime policy needs. Before it, joining presence failed with "permission denied for function social_uuid". | No. | Friends presence. Tested only against a Realtime stub; watch the Realtime logs after the first real join (part H). |
| `20261212110000_one_purchase_per_payment_reference` | A unique index on `purchases.payment_intent`: one payment reference, one purchase. | No. Refuses, naming up to 20 groups, and changes nothing if duplicates exist (B4). Holds a lock that pauses writes to `purchases` while the index builds. | Before the CCBill till opens. A captured digest is then worth one credit instead of any number; the go-live gate in `docs/payments-ccbill.md` still stands. A second row for one reference fails 23505 and the webhook answers 500. |
| `20261212110100_restore_what_was_reversed` | `purchases.gems_reversed` records what a refund or chargeback actually took, and a won dispute restores that, not the whole bundle. A won dispute on a sale whose account has been deleted (`purchases.user_id` is set to NULL then) is restored too: the sale is marked completed and no gems are credited, since there is no balance to credit. Before this text it raised 23502 and the webhook answered 500. | No. Adds a nullable column; older reversed rows restore the whole bundle as before. | Before the next refund or dispute. The webhooks need no redeploy for it. Rewritten in place: an earlier text in the project's history is skipped for good, and raises that 23502 (B3b). |
| `20261212110200_battle_result_brakes` | `sync_battle_result` counts at most one result per 20 seconds, and 200 in a 24-hour window that opens at the first counted result (up to 400 can land across one boundary); a dropped call returns silently. | No. | The client is unchanged. The result is still the client's own word where the server did not deal the fight (see "Product decisions"). `main`'s `20261214120000` and `20261215190000` rewrite this function whole and put the brakes away; `20261222130000` is the body that keeps them (below the table). |
| `20261212120000_pvp_orphan_matches` | `pvp_close_orphans()`, service role only: finishes active Pub Brawl matches left with fewer than two players. The survivor wins by forfeit, or the match is marked abandoned; no rating, slip or replay. | Yes. The file ends by running it once, which finishes every match counted by the last query of B5. | Before the four `pvp-*` functions, whose clock calls it. |
| `20261212120100_delete_account_pvp_residue` | Account deletion also clears Pub Brawl leftovers (rate-limit rows, the move log, push debounce rows, ladder rival references), renames slip names to "A former regular", scrubs the id from match results, then closes orphans. | No. It changes what later deletions do. | After `120000`. Anyone redefining `pvp_rate`, `delete_my_account`, `pvp_open_match` or `pvp_open_direct` must start from the bodies in these files. |
| `20261212120200_pvp_actions_intent_cap` | A check that a stored move's intent is at most 2048 bytes, added `NOT VALID`. | No. New rows are checked, existing rows are not scanned. | Optional follow-up below this table. Rewritten in place, in its header comment only. |
| `20261212120300_pvp_emote_budget` | The `pvp_emote` bucket in `pvp_rate`: 6 emotes per 30 seconds. | No. | Before `pvp-action`. Until it is applied every emote answers "slow". |
| `20261212120400_pvp_open_locks` | Both players are locked, lower id first, when a match opens, and an invite is spent in the same transaction as the seats (`pvp_open_match`, `pvp_open_direct`). | No. | Before `pvp-queue` and `pvp-invite`. Until then the function fills the invite as before and reports a lost fill as `pvp-invite-fill`. Rewritten in place: an earlier text in the history answers without `spent`, and with the new function every accepted invite is then reported as `pvp-invite-fill` (B3b). |
| `20261212140000_block_closes_follow` | A block now stays shut: `follow_player` refuses a blocked pair, friends-only replays stop reaching one (a public share link is unchanged), and `replay_share` refuses a privacy value it does not know (it used to read one as public and mint a link). | Yes. Deletes every follow across a block, both directions (B5). | Nothing. |
| `20261212140100_replay_caps` | Replay limits: saves 60 an hour (`replay_throttle`); star, share and unshare share one pace of 30 per 10 minutes; at most 50 kept nights (starred or shared) per player, the 51st refused with "full". | No. Nights already over 50 are not touched. | Before the `replay` function: without `replay_throttle` every save answers "server". |
| `20261212140200_replay_prune_owner_scope` | `replay_prune(p_owner)` ranks only that player's nights, so a save no longer scans every player's. The nightly sweep and what it deletes are unchanged. | No. Deletes nothing at apply. | Nothing. |
| `20261212140300_replay_summary_names` | `replay_summary` returns at most two names of at most 24 characters. | No. | Nothing. |
| `20261212140400_replay_unshare` | `replay_unshare(uuid)`: owner only, privacy back to participants, share code cleared, the old link dead for good; it spends the keep pace. | No. | Before the `replay` function's unshare operation and the client's Stop sharing. |
| `20261212150000_unpublish_ghost` | `unpublish_ghost()`: takes the caller's deck off the bar, and ends follows onto them from everyone who is not a pal. | No. Deletes nothing at apply. | Before or with the client ("Take it off the bar"). Rewritten in place: an earlier text in the history leaves those follows standing (B3b). |
| `20261212150100_clean_names` | `social_clean_name` strips control, bidirectional and zero-width characters and angle brackets and cuts to 32. A new username that passes for the house is refused (House, Chuck, Management, Support, Admin, Administrator, Staff, Moderator, Bouncer, Bouncer Bruno, with or without a leading "the", folded for case, spacing, punctuation and look-alike digits); stored names are never evicted. A name with nothing visible left becomes "Linked". | Yes. Rewrites `linked_identities.display_name` where cleaning changes it (B5). | Before or with the client. Before `170000`, which calls the `social_name_reserved` function this file creates. Rewritten in place with no change of behaviour (B3b). |
| `20261212150200_handles_for_pals` | A linked Discord handle is found only by a pal or by typing all of it, and the X handle only by a pal; suggestions and requests stop returning handles; the search takes 32 characters instead of 24. Drops and recreates `list_friend_requests`. Seeds the `handles_for_pals` flag row (`feature_flags`, on; `ON CONFLICT DO NOTHING`, so running the file again never switches back on a flag you turned off). | No. | Before or with the client. The client prints its sentences about who can find a handle only while that flag row reads on, so a new client over an old database promises nothing the old search does not do; switching the row off hides the sentences and does not undo the rule. Apply it in one transaction (the script sends it as one query; see below for the SQL editor). Rewritten in place: an earlier text in the history lacks the flag row (B3b). |
| `20261212150300_export_my_data_complete` | `export_my_data` returns every table linked to the account. `scripts/check-migrations.sh` fails if a table that points at `auth.users` is neither exported nor deliberately left out. | No. | Before or with the client ("Download my data"). |
| `20261212160000_push_endpoint_allowlist` | `save_push_subscription` accepts only the four push services' hosts and keeps a player's five newest subscriptions: a sixth new one pushes out the oldest, and answers ok. | Yes. Deletes subscriptions off the allowed hosts, then every one past a player's five newest (B5). `send-push` would not have contacted the first kind, and the five it keeps are the ones it would have used. | Nothing: `send-push` re-checks hosts itself, so migration and function go in either order. Rewritten in place: an earlier text in the history refuses a sixth endpoint with `capped`, which Settings words as "The bar could not keep that subscription." (B3b). |
| `20261212170000_reserved_names_gangs_and_decks` | `create_gang` refuses a gang name that passes for the house with "That name is spoken for" (the sentence and the SQLSTATE 22023 the username rule uses), and `publish_ghost` repairs a reserved deck label to "Saved deck" instead of refusing. It is the same ten names and folding as `150100`. It does not cover the name a Pub Brawl seat is opened under (see "Reserved names" under "Product decisions"). | No. A gang or deck that already carries a reserved name keeps it. | After `150100`, which creates `social_name_reserved`: applied first, this file goes in without complaint (a function body is not checked against what exists) and then every `create_gang` and every `publish_ghost` call fails with `function public.social_name_reserved(text) does not exist` until `150100` is in (checked on a scratch database). The script's filename order rules that out; by hand, keep the order. No client or function change: the shipped client always sends the label "Saved deck", and an old client shows the server's own sentence for a refused gang name. Renamed from `20261212170000_reserved_names_everywhere` with no change to a function body (B3b). |
| `20261212180000_list_blocked_players` | `list_blocked_players()`: the caller's own blocks, newest first, at most 200, with the name each player plays under; signed-in players only (anon is revoked). A player who has been blocked reads an empty list, as one who blocked nobody does. Blocks beyond the newest 200 stay in force and are not listed (a block is paced at ten a day, so that takes twenty days). | No. One new function and its grants. | Before or with the client. Until it is applied the client reads the missing function as "no list": no Blocked section and no line about lifting a block, and the panel looks as it did. Unblocking lifts only the player's own block, not the friendship and follows that blocking ended, and a pair who blocked each other stays shut until both lift. No edge function reads it. |
| `20261214120000_house_reward_replay` | A house, practice or nightly win is paid only after `verify-house-reward` replays the fight from the seed this database drew. `issue_reward_ticket(kind, deal)` replaces the one-argument form and draws the seed; `lock_reward_deal` (service role) stores the dealt cards; `apply_verified_house_reward` (service role) is the only writer of the win, the pack-wallet count, the leaderboard coins and the battle XP, and works the coins and XP out itself. `record_pack_win` stops counting a ticket with a locked deal (it answers `unverified` until the replay has paid), `sync_battle_result` returns before writing for such a fight, and `sync_player_level` holds the experience under the replay's `battle_xp`. A ticket with no locked deal still takes the old attested path (`TODO(house-reward)` in the file). It redefines `sync_battle_result`: see below this table. | No. New columns on `reward_tickets` (`seed`, `deal`, `proof_hash`, `coins`, `xp`) and on `players` (`battle_xp`); the one-argument `issue_reward_ticket(text)` is dropped. | Before `verify-house-reward` and the client that calls it (part A, row 5). Needs `reward_tickets` from `20261205210000`, which B1 expects. |
| `20261214235900_pvp_timeout_cheap_cron` | `private.pvp_cron_call('pvp-timeout')` returns before Vault and the network when no active match is past its deadline (`private.pvp_timeout_due()`; `20261222130200` adds "and nobody is in the queue", below); `replay-prune` is unchanged. Schedules `pvp-timeout` (every minute), `replay-prune` (03:17 UTC) and a new `cron-detail-prune` (04:15 UTC, which deletes `cron.job_run_details` rows older than seven days), unscheduling any job of those three names first. Where `pg_cron` is not installed it prints a notice and schedules nothing. | Not at apply. `cron-detail-prune` deletes the scheduler's own run records, nightly. | No function. The Vault secrets and `PVP_CRON_SECRET` are by hand (part D); with no `pg_cron`, the ops file does the scheduling (B7). Safe to run again alone. |
| `20261215120000_ladder_ghost_replay` | Kind `ladder` rides the same ticket, lock and apply functions: a ladder fight against a saved deck is paid after `verify-house-reward` replays it from the seed and the ghost deck the database locked, and `ladder_book_result` books the rating. A client that sends no locked deal still reports on its word (`report_ladder_result`, with the same floor, 24-win cap and daily rating cap; `TODO(ladder-legacy)` in the file). Schedules `reward-ticket-prune` (04:40 UTC). | Not at apply. The nightly prune deletes closed tickets older than 30 days and open tickets with no receipt after two. Replaces the `reward_tickets_kind` check so that it allows `ladder`. | After `20261214120000`, and with `20261215130000`, without which every verified ladder result fails. Run alone over a finished project it puts an older `ladder_book_result` back (below). |
| `20261215130000_ladder_book_rate_limit_user` | Hotfix: `ladder_book_result` limits against the player it is booking and not `auth.uid()`, which is empty when the replay books it as the service role. Before it, every verified ladder result raised "not signed in" inside the apply, and the function answered `slow` (the client keeps the result and sends it again until it books). | No. | Straight after `20261215120000`. |
| `20261215190000_server_coin_grants` | The database works out the coins. `sync_battle_result` still takes the client's coin argument so a cached client matches, and ignores it: the coins are the fight formula, doubled only inside a Coin Doubler span the database sold, and scaled by a night once per player per period. New `claim_daily_bonus`, `claim_morning_bonus` and `claim_verified_fight_bonus` (none takes an amount) and `extend_coin_doubler` (25 gems for 24 hours, from bought gems only: earned gems that exist only in a save cannot open a span). Three tables for them (`coin_grant_state`, `timed_coin_grants`, `coin_doubler_spans`), none readable by a client role. It redefines `sync_battle_result`: see below this table. | No. | Before the client that calls the new functions (the file says so). A cached client keeps working: it is never given these coins, and its battle sync no longer adds the amount it asked for. |
| `20261215200000_server_save_economy` | The cloud save stops trusting the browser's amounts. `put_player_save` cuts every upload after an account's first (that one is its baseline, B10) down to what the server's ledgers explain (battles, verified fights, purchases, daily grants, pack receipts), logs what it cut in `save_tamper_log`, and keeps an HMAC of the accepted amounts in `economy_wallet`, with a key in `economy_mac_key` that no client role can read and no function returns. At most 30 saves a minute (`PT429`), 64 KiB each. A client that sends no mark, as the old ones do, is not treated as tampering. The daily and morning grants now credit `players.coins` through a trigger on `timed_coin_grants`. | Adds rows: one `economy_wallet` baseline for every existing cloud save, taking its amounts as they are now (B10). Changes no existing row. | After `20261215190000`. Apply `20261222120000` with it: the client this merge ships is written against both. The key is made once, inside the database (the file creates `pgcrypto` if it is missing), so it is a row that a dump or a restore of the database carries. |
| `20261222120000_save_allowance` | A daily allowance per account (`economy_allowance()`: 100,000 coins, 1,500 gems, 25,000 XP, 500 of each pack tier and 20 cards, among others) for the gains no ledger explains (Battle Pass tiers, challenges, level and plaque rewards, achievements, card stars), set above every reward in the game added together, so those rewards stay on the account and reach a second device. The gem books follow the save, and reading a save settles its gems and answers `gems_settled`. `writes` names each device's last upload, which is how a page that closed mid-send learns that it landed. What an upload loses over the allowance is logged as `allowance`. | Rewrites the gem books (`accepted`, the purchase mark and the gem bank) of the `economy_wallet` rows whose account has a `user_gems` row, once. No other table. | After `20261215200000`, which it alters. Before the gem shop opens for real money, and after the `purchases` check in section 1. Rewritten in place twice: an earlier text in the history is skipped for good (B3b). |
| `20261222130000_sync_battle_result_keeps_its_brakes` | The one body of `sync_battle_result` that has everything: `20261215190000`'s locked-deal hold and server-computed coins and `20261212110200`'s two brakes (one counted result per 20 seconds, 200 in a 24-hour window), in the same places. Written for this merge: `main` never held it. | No. | Last of the four files that define `sync_battle_result`; the function is right only once it is in (below). Safe to run again alone. |
| `20261222130100_export_server_economy` | `export_my_data` gains `rewards.coin_grants` (the coin grants, the streak and the Coin Doubler windows, without the nonce that made them) and `rewards.server_economy` (the accepted amounts and when they were anchored). `save_tamper_log`, the integrity mark and the clamp offsets stay out on purpose, and `left_out` says so; `scripts/check-migrations.sh` fails when a table keyed to an account is neither exported nor named as left out. | No. | After `20261212150300`, whose body it extends: run alone, `150300` puts the older export back (below). Safe to run again alone. |
| `20261222130200_pvp_timeout_due_sees_the_queue` | `private.pvp_timeout_due()` is true for a minute with anyone in the queue (a stool `waiting`, or a `claimed` one the sweep puts back after twenty seconds) as well as for an overdue match, so the matchmaker's minute is not skipped: with the first version of the gate (`20261214235900`) two players whose tabs were both hidden stayed `waiting` until one came back and polled. `supabase/ops/pub_brawl_schedule.sql` carries the same body, and `scripts/check-migrations.sh` holds the answers (empty queue: idle; waiting or claimed: due; left or matched: idle) and the plan's use of `pvp_queue_waiting_idx`. | No. | After `20261214235900`, whose body it replaces: run alone, `20261214235900` puts the first version back (below). Safe to run again alone. |

**`sync_battle_result` is defined by four files, and the order matters.** The
wave's `20261212110200` added two brakes to it. `main`'s `20261214120000` made it
return before writing for a fight the server dealt, and `20261215190000` made
the database compute the coins and ignore the client's figure. Each line of work
rewrote it whole from the body that stood before the other's, so whichever is
applied later puts the earlier one's work away, and only the last in filename
order, `20261222130000`, has all of it. No other function is rewritten by both
lines of work. Measured on a scratch Postgres 16, the series built in filename
order (before `20261222130200` existed, which defines nothing the others do), `main`'s seven first with the wave's 21 and the merge's two after them,
and the wave's 21 first with `main`'s seven and the merge's two after them end
in the same catalogue (functions with their grants, columns, constraints,
indexes, policies, triggers, table grants and feature flags). They differ in
what the function is while the run is in the middle:

| The project holds when you start | The dry-run lists | While the run is in the middle | When it has finished |
| --- | --- | --- | --- |
| None of the 31 (what you have if nothing of `main`'s was ever deployed). | All 31. | Four bodies in turn, within the run: the brakes alone after `110200`, the locked-deal hold alone after `20261214120000`, the hold and the server's coins without the brakes after `20261215190000`, and everything after `20261222130000`. | Right. |
| `main`'s seven, and none of the wave's (for example because Actions ran for `main`'s pushes). | The wave's 21 and the merge's three; `main`'s seven are `skip`. | From `110200` until `20261222130000` the function is the wave's body over `main`'s tables: it reads the client's coin figure again (up to 1,000 a result) and has no hold for a locked deal, so a fight the server replayed is paid twice, once by the replay and once from the client's own figure. | Right, if the run goes through to `20261222130000`. |
| The wave's 21, and none of `main`'s. | `main`'s seven and the merge's three. | After `20261214120000` there are no brakes; after `20261215190000` there are the server's coins and no brakes, until `20261222130000`. | Right, if the run goes through to `20261222130000`. |
| Both, and not the merge's three. | The merge's three. | Nothing is in the middle: the function is whichever of the four was applied last, and B3's row for `20261222130000` says whether that is the right one. | Right once `20261222130000` is in. |

So apply the whole set in one run (`npm run deploy:supabase -- --no-functions`,
or the workflow's `migrate` job), never file by file, and read the run to its
last line. The script stops at the first answer that is not a 2xx, so a file the
database refuses after `110200` leaves the project in the second row's state.
Do not leave it there. Fix the cause and run the script again, which carries on
from the first file the project does not list, or post `20261222130000` by hand
at once (it is a `CREATE OR REPLACE`, and safe to run again). Either way, finish
with B3: its row for `20261222130000` must read `t`.

**How to apply.** The script reads the files from your checkout and talks to the
Supabase Management API. It needs `curl` and `jq`, and an access token from the
dashboard (Account, Access Tokens). The token is never printed or written
anywhere but a temporary file only you can read.

```bash
read -rs SUPABASE_ACCESS_TOKEN && export SUPABASE_ACCESS_TOKEN   # paste, press Enter; nothing is shown
export SUPABASE_PROJECT_REF=wqdrbywcktxgytkyqcco                 # the default, shown for clarity

npm run deploy:supabase -- --dry-run        # read-only; lists what would be applied
npm run deploy:supabase -- --no-functions   # applies the migrations; stops at the first failure
```

The dry-run prints `Project:`, `Baseline:`, `Already recorded on the project: N
migration name(s).`, one `skip <file> (already applied)` or `would apply <file>`
per file after the baseline, and `Dry-run: N migration(s) would be applied. None
were posted.` Expect 14 `skip` lines, 39 `would apply` lines and one `hold`
line: this series' 31, the legacy wave's two that go in the same run and the
one that waits ("The first legacy wave", below), and the six of 28 December
("The six of 28 December", below). A project that has taken everything up to
`20261222140100` shows those six and nothing else. Each of them
that the project's history already lists (B1, B3b) is one more `skip` and one
fewer `would apply`. Anything else is a question to answer first (B1): on a
project that holds `main`'s seven it is 21 `skip` and 32 `would apply`, and the
table under "`sync_battle_result` is defined by four files" says what to do. The
real run prints `apply <file>` per file and `Applied N migration(s).`. It stops
at the first answer that is not a 2xx, so a failure leaves the earlier files
applied and the later ones not; fix the cause and run it again, and it carries
on from the first file the project has not recorded. Each file is sent as one
query, which Postgres runs as a single transaction unless the file manages
transactions itself (none of the 31 does), so a file that fails should leave
nothing of itself behind; B3 shows which are in.

Two traps. Never edit a migration that has been applied anywhere: the script
matches by name, so an edited file is not applied again (eight files of this
series were rewritten in place while it was built, which is why B3b exists). And
never post a file out of order or twice by hand without checking. The 31 can be
run again together, in filename order: run that way over a scratch database that
already held them, they raised nothing and changed nothing in its catalogue.
One file alone from the middle is not always harmless. Each of the 40 files from
`20261212100000` to `20261228160000` was run alone over a copy of a scratch
database that held all of them (Postgres 17, 29 December 2026). Twelve put an
older body of a function back, and the other 28 changed nothing:

| Run alone | Puts an older body back over |
| --- | --- |
| `20261212110200` and `20261215190000` | `sync_battle_result` (the other two files that define it are `20261214120000` and `20261222130000`) |
| `20261212120400` | `pvp_open_direct`, over `20261228130100`'s: both players' stools stay in the queue when a friend's invite is taken up |
| `20261212140000` | `replay_share`, over `20261212140100`'s (`140000` to `140400` run in order restore it) |
| `20261212150300` | `export_my_data`, over `20261222130100`'s |
| `20261212170000` | `publish_ghost`, over `20261222140000`'s: the deck limit is back at 200 |
| `20261214120000` | `issue_reward_ticket`, `lock_reward_deal` and `sync_battle_result`, and `apply_verified_house_reward` and `sync_player_level` over `20261228121000`'s |
| `20261214235900` | `private.pvp_timeout_due`, over `20261228130000`'s: the gate skips the matchmaker's minute again |
| `20261215120000` | `ladder_book_result`, over the one `20261215130000` fixes (until then, every verified ladder result fails), and `apply_verified_house_reward`, over `20261228121000`'s |
| `20261215200000` | `get_player_save`, `put_player_save` and `project_uploaded_save`, over the ones `20261222120000` and `20261222125000` define |
| `20261222120000` | `project_uploaded_save`, over `20261222125000`'s: without the shortcuts the server has sold |
| `20261222130200` | `private.pvp_timeout_due`, over `20261228130000`'s: it counts stools nobody has sat on for hours |

So repeat a range in order that runs through the file that supersedes each of
these (the whole series, to `20261228160000`, always does), and never one of
these files by itself. Older files cannot be run again at all (B2).

**The SQL editor instead.** Open each file and paste it whole, in filename
order, with `begin;` on the line above and `commit;` below, so that it lands as
one transaction whatever the editor does (`20261212150200` drops and recreates a
function and must). This does not record the file in the project's migration
history, so a later run of the script will list it as `would apply` and post it
again. The 31 tolerate that, as a range in order (the traps above). Paste in
filename order, so that `20261222130000` comes after the three other files that
define `sync_battle_result`. `psql "$DATABASE_URL" -v ON_ERROR_STOP=1
--single-transaction -f <file>` does the same from a terminal.

**Optional, after `20261212120200`.** The size check was added `NOT VALID`, so it
guards new rows only. When you want it to cover the old ones too:

```sql
select count(*) from public.pvp_actions where octet_length(intent::text) > 2048;  -- expect 0
alter table public.pvp_actions validate constraint pvp_actions_intent_size;
```

### D. Edge functions and the Pub Brawl clock

Two functions are new (`verify-house-reward`, and the optional `booth-remark`) and eight changed. All thirteen are redeployed by the script,
and by the workflow, which is the simplest way; the table is for staging them or
for finding what a function needs.

| Function | Changed | Gateway JWT | Needs first | Secrets it reads |
| --- | --- | --- | --- | --- |
| `pvp-queue`, `pvp-action`, `pvp-invite` | Yes: `_shared/pvp.ts`, the new `_shared/pvpOwnership.js` and shared engine, deck and view files. | On | Migrations `120000` to `120400`, `120400` as its current text (B3b). Also needed, and expected on the project already (B1): `20261110120000_pack_economy` (the `pack_owned` ledger), `20261110130000_pvp_matches` (`pvp_save_of`) and `20261110150000_card_seasons` (`open_card_pack`), which the ownership check reads. | `ALLOWED_ORIGIN` and `DENO_ENV` (browser calls); optional `PVP_TURN_MS`, `PVP_MULLIGAN_MS`, `SENTRY_DSN`. |
| `pvp-timeout` | Yes, same files. | Off. The scheduler sends `x-pvp-cron-secret`. | Same. | `PVP_CRON_SECRET`. |
| `replay` | Yes: `index.ts`, the new `guards.js`, and the shared replay codec. A save that fails because the pace cannot be asked, or because the engine throws on the log, is now logged and reported to Sentry as `replay-save` (part H). | On | `140100` and `140400`. | `ALLOWED_ORIGIN` and `DENO_ENV` (browser calls); optional `SENTRY_DSN`. |
| `verify-house-reward` | New. Replays a house, practice, nightly or ladder fight from the seed and the deal the database locked, and pays the receipt through `apply_verified_house_reward`. It bundles `src/lib/houseDeal.js`, `houseCards.js`, `houseBattle.js`, `houseEngine.js`, `ladderDeal.js` and `dailyFight.js` and, through them, the opponent's mind, roster and AI, the card rarity and battle coin tables and Chuck's lines: the twelve `src/` files it added to the workflow's list (part A). | On at the gateway (`supabase/config.toml`), and the function checks the caller's token again: anything without a signed-in subject, the anon key included, answers 401 `{"ok":false,"reason":"auth"}`. | `20261214120000`, and for ladder fights `20261215120000` and `20261215130000`. Also read, and expected on the project already: `reward_tickets` (`20261205210000`), `card_seasons` (`20261110150000`), `ladder_matches` (`20261107130000`, one of the four B2 checks) and `player_saves`. | `ALLOWED_ORIGIN` and `DENO_ENV` (browser calls), and the platform's `SUPABASE_URL`, `SUPABASE_ANON_KEY` (to ask for a ticket as the player) and `SUPABASE_SERVICE_ROLE_KEY` (to lock the deal and pay). It has no secret of its own, and it reports nothing to Sentry. |
| `booth-remark` | New, optional. The booth commentator: it holds the Gemini key, filters the model's line and otherwise answers `{ line: null }`, so the canned booth stays the log. The game asks it only when built with `VITE_BOOTH_AI=1`. Never run against the real model (the standing rules in this part say what to settle first). | On at the gateway (`supabase/config.toml`), and the function checks the caller's token again. | Nothing. | `GEMINI_API_KEY` (optional: unset, it answers no line), `ALLOWED_ORIGIN`, `DENO_ENV`, and the platform's `SUPABASE_URL` and `SUPABASE_ANON_KEY`. |
| `send-push` | Yes: `index.ts`, `deliver.js`. | On. It also compares the bearer to the service role key itself. | `20261110170000_push_notifications`; `160000` in either order. | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SERVICE_ROLE_JWT` (`docs/PUSH_SETUP.md`). |
| `create-checkout-session` | Yes: it answers 503 `{"error":"Gem shop opening soon"}` unless `PAYMENT_PROVIDER` is `stripe`. | On | The `PAYMENT_PROVIDER` secret, first, if Stripe is selling. | Stripe keys, `ALLOWED_ORIGIN`, `DENO_ENV`. |
| `ccbill-webhook` | Yes: in production it refuses every post until `CCBILL_WEBHOOK_IPS` is set, it reads the caller's address from one named header, and it refuses every post, in any environment, while an entry of `CCBILL_WEBHOOK_IPS` is not an IPv4 address or an IPv4 block (part E). | Off | `110000`, `110100`, before the till opens. | `CCBILL_*`, `DENO_ENV`. |
| `stripe-webhook` | No. | Off | `110100` before the next refund or dispute, as its current text (B3b). | Stripe keys. |
| `ccbill-checkout`, `replay-prune` | No. | `ccbill-checkout` on, `replay-prune` off (cron secret). | `replay-prune` needs the clock below. | `CCBILL_*`; `PVP_CRON_SECRET`. |

The four `pvp-*` functions bundle the same file. Deploy them in one go, so no
match is ever served by two versions of its own rules. `verify-house-reward`
bundles the house fight engine too: deploy it with the rest and with the client,
so that the function that replays a fight and the client that played it start
from the same files (a deal carries the engine version it was dealt on,
`engineFromDeal`, so a ticket dealt before a redeploy still replays on the rules
it was dealt under). The page names the versions it can play and the function deals
the highest both know, so neither has to go first. Do not go back to an older
`verify-house-reward` after house engine 4 has dealt a fight: it does not know
that stamp and would replay the ticket on the version 1 rules. The same goes for
the four `pvp-*` functions and `replay` once a match has been played with the bears'
own moves (`rules.moves`), which an older copy leaves out of the walk.

```bash
# The script, which deploys all thirteen with the JWT setting in supabase/config.toml:
npm run deploy:supabase -- --no-migrations

# Or one at a time. The two of these that run with JWT off take the flag as well, as belt and braces:
npx supabase functions deploy pvp-queue               --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy pvp-action              --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy pvp-invite              --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy pvp-timeout             --project-ref wqdrbywcktxgytkyqcco --use-api --no-verify-jwt
npx supabase functions deploy replay                  --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy verify-house-reward     --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy send-push               --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy create-checkout-session --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy ccbill-webhook          --project-ref wqdrbywcktxgytkyqcco --use-api --no-verify-jwt
```

A function deployed with JWT verification on, when it should be off, rejects
every webhook and every scheduler call at the gateway before its own code runs.
Part F stage 2 shows how to tell.

**The Pub Brawl clock.** Without it, matches still end lazily on the next move
or sync, but a seat where both players have gone quiet is only caught by the
sweep, the matchmaker's safety net does not run, and the nightly replay
retention does not run. The database calls `pvp-timeout` every minute, and
`replay-prune` at 03:17 UTC, with the value of its Vault secret
`tt_pvp_cron_secret` as the header `x-pvp-cron-secret`; the function answers
only if that equals its own `PVP_CRON_SECRET` secret. Since `20261214235900` the
minute call is cheap: when no active match is past its deadline and nobody seen in
the last five minutes is in the queue (`private.pvp_timeout_due()` is false),
`private.pvp_cron_call` returns
before it reads Vault or posts anything, so an idle project makes no request, and
a match that is due is posted on the next tick. The queue is part of the test
since `20261222130200`: the sweep is also what pairs two stools whose tabs are
both hidden (a hidden tab asks once a minute at most), and with the first version
of the gate they stayed `waiting` until a tab came back. The five minutes came
with `20261228130000`: a stool left by a closed tab used to keep every minute
posting for good. `replay-prune` always takes the Vault
path. That migration also schedules the jobs, and adds a nightly
`cron-detail-prune` (04:15 UTC) that deletes `cron.job_run_details` rows older
than seven days, but only where `pg_cron` is installed when it runs (B7);
`20261215120000` schedules `reward-ticket-prune` (04:40 UTC) under the same
condition. The Vault secrets are by hand either way. A function secret cannot be
read back, so once it is set there is no way to compare it with Vault's copy: one
value is made once and written to both places. What B7 and B8 showed decides what
to do:

| B7 and B8 showed | What to do |
| --- | --- |
| Both jobs, both Vault names, and `PVP_CRON_SECRET` listed. | Nothing. Do not set `PVP_CRON_SECRET` again; the migration puts the jobs back under the same names. Stage 3 of part F tells you whether the two still agree. |
| Both jobs and both Vault names, but no `PVP_CRON_SECRET`. | The scheduled calls are failing with 401 now. Do steps 1 to 3, with the update form of step 3. Step 4 is not needed. |
| Anything less: a job or a Vault name is missing. | Steps 1 and 2 before the functions go out (step 4 of the order), step 3 once they are deployed, and step 4 only if `pg_cron` was not installed when `20261214235900` ran (where it was, the migration scheduled the jobs). |

1. Make a random value of at least 32 bytes, for example `openssl rand -base64 36`.
   Do not paste it into chat, a document or a commit. Keep it in a password
   manager until step 3 is done: a function secret cannot be shown again.
2. Set it as the `PVP_CRON_SECRET` function secret (Dashboard, Edge Functions,
   Secrets; typing it there keeps it out of shell history).
3. Store the same value in Vault, in the SQL editor. Create the names B7 did not
   list:

   ```sql
   select vault.create_secret('<the same value>', 'tt_pvp_cron_secret');
   select vault.create_secret('https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1', 'tt_functions_url');
   ```

   A secret that already exists under a name cannot be created again. To give an
   existing `tt_pvp_cron_secret` the new value, look up its id (never select
   `decrypted_secret`) and update it in place. `vault.update_secret` is Supabase
   Vault's own function; if the project's Vault refuses this form, Supabase's
   Vault documentation has the current one.

   ```sql
   select id, name from vault.secrets where name = 'tt_pvp_cron_secret';
   select vault.update_secret('<that id>', '<the same value>');
   ```
4. Run `supabase/ops/pub_brawl_schedule.sql` in the SQL editor, if
   `20261214235900` found no `pg_cron` to schedule in (B7), or the jobs are
   missing for another reason. It does what that migration does (with the
   `private.pvp_timeout_due()` of `20261228130000`, which has to be applied first or
   this file stops having changed nothing, and the nightly
   `reward-ticket-prune` that `20261215120000` schedules only where `pg_cron`
   already existed) and also enables
   `pg_cron` and `pg_net`: it creates `private.pvp_timeout_due()`,
   `private.pvp_cron_call(text)` (which will call only `pvp-timeout` and
   `replay-prune`) and `private.prune_cron_run_details()`, and schedules
   `pvp-timeout` every minute, `replay-prune` at 03:17 UTC and
   `cron-detail-prune` at 04:15 UTC. It is not a migration and it is safe to run
   again.

If the two values ever differ, every call the clock posts answers 401 and the
clock is silent; part H shows where that appears, and steps 1 to 3 with the update form
of step 3 put one new value in both places. If either Vault name is missing or
empty, `private.pvp_cron_call` raises the warning "pvp cron vault secrets
missing" in the database logs and sends nothing; it does that only for a call
that would have posted, which is `replay-prune` every night and `pvp-timeout`
when a match is due.

### E. Secrets and variables

Set everything in this part before the functions in part D (`PVP_CRON_SECRET`
only where part D says so), and the Vercel variables before the build that ships
the client. A Supabase secret change takes effect on a function's next start; a
Vercel variable only on the next build.

**Supabase secrets** (Dashboard, Edge Functions, Secrets, or
`npx supabase secrets set NAME=value --project-ref wqdrbywcktxgytkyqcco`).

| Name | Read by | What it does | If missing or wrong |
| --- | --- | --- | --- |
| `PAYMENT_PROVIDER` | `create-checkout-session` | `stripe` (any case, spaces ignored) opens the Stripe checkout; anything else shuts it. | Unset, blank, `ccbill` and a typo all shut it: 503 `{"error":"Gem shop opening soon"}`, no session. If Stripe is selling, set `stripe` before deploying the function. `stripe-webhook` does not read it, so a payment already taken, and its refund or dispute, still settle. |
| `DENO_ENV` | `create-checkout-session`, `ccbill-checkout`, `ccbill-webhook`, `replay`, `verify-house-reward`, the `pvp-*` functions | `production` drops the localhost origins from browser calls and makes `ccbill-webhook` require its address allowlist. | Unset: localhost origins are accepted, and the CCBill webhook may run on its digest alone. Set `production`. |
| `ALLOWED_ORIGIN` | `create-checkout-session`, `ccbill-checkout`, `replay`, `verify-house-reward`, the `pvp-*` functions | The one site origin the functions answer to in a browser, compared character for character with the `Origin` the browser sends: scheme and host (and the port, if it is not the default), no path and no trailing slash. This repository's own site is `https://terribleteddies.vercel.app`; use the custom domain instead if players load the game from one. The checkout functions also build their redirect addresses from it. | Unset, or not the site's exact origin (a second domain, a trailing slash, a path): the browser blocks every call from the game to those functions as a cross-origin error, so Pub Brawl, replays and checkout stop working. |
| `CCBILL_WEBHOOK_IPS` | `ccbill-webhook` | IPv4 addresses and IPv4 blocks written `address/bits` with bits from 1 to 32, comma or whitespace separated, that may post. Every entry is checked, in every environment: one that is neither (an IPv6 address, a trailing slash, `/0`, a typo) makes the function answer 500 "Webhook not configured" to every post and log `CCBILL_WEBHOOK_IPS entry "<the entry>" is not an IPv4 address or an IPv4 block written address/1-32`, rather than being skipped, because a list that quietly does less than was written is worse than a shut door. A caller whose address is IPv6 never matches. | With `DENO_ENV=production`, unset, every post answers 500 "Webhook not configured" before the body is read. A post from another address, or with none readable, answers 403. The ranges are in `docs/payments-ccbill.md`. |
| `CCBILL_WEBHOOK_IP_HEADER` | `ccbill-webhook` | The one request header the caller's address is read from. Default `cf-connecting-ip`. When it holds a chain only the right-most entry counts; `x-real-ip` and the left of `x-forwarded-for` are never read. | A header a caller can write turns the allowlist into decoration. Prove it first: `docs/payments-ccbill.md`, "Prove the address header". |
| `CCBILL_SALT`, `CCBILL_ACCOUNT_NUMBER`, `CCBILL_SUBACCOUNT`, `CCBILL_FLEXFORM_ID` | CCBill functions | The CCBill account. `CCBILL_SALT` is the CCBill till's switch on the server: it signs the payment link and the webhook's digest. | Leave `CCBILL_SALT` out of this wave. `docs/payments-ccbill.md` sets it once, at step 7 of its own order, in the same command as `CCBILL_WEBHOOK_IPS` and `DENO_ENV=production`, because the proof of the address header needs a signed test post, and the till stays shut until the FlexForm is promoted and the web build says `ccbill`. Unset, the webhook answers 500 in any environment and `ccbill-checkout` answers 503 "You haven't been charged". If B8 already lists `CCBILL_SALT`, set `CCBILL_WEBHOOK_IPS` and `DENO_ENV=production` before the functions go out: the webhook the project runs today takes any post with a valid digest while the list is unset. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe functions | Section 2. | Stripe checkout and its webhook fail. |
| `PVP_CRON_SECRET` | `pvp-timeout`, `replay-prune` | The value the scheduler sends as `x-pvp-cron-secret`; the same value as Vault's `tt_pvp_cron_secret`. Made once, with the clock (part D). | Unset or different: every call answers 401 `{"ok":false,"error":"auth"}`. Matches still end lazily; the sweep and the nightly replay retention do not run. Do not set it again while the clock runs and B8 lists it: a new value would not match Vault's copy, and a mismatch silences the clock. Part D has the one way to change both. |
| `PVP_TURN_MS`, `PVP_MULLIGAN_MS` | the `pvp-*` functions | Optional overrides of the turn and mulligan clocks. Defaults are 90,000 and 45,000 ms (`src/lib/pvp/timing.js`). | Leave unset. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SERVICE_ROLE_JWT` | `send-push` | Web Push signing. See `docs/PUSH_SETUP.md`. | Push is dormant. |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` | `pvp-queue`, `pvp-action`, `pvp-invite`, `pvp-timeout`, `send-push`, `replay` for a save whose pace could not be asked or whose log made the engine throw, and `verify-house-reward` for one thing only, a replay that throws (the other six report nothing: the two checkout functions, the two webhooks, `replay-prune` and `booth-remark`) | Error reports from those seven. Off unless `SENTRY_DSN` is set; the environment defaults to `production`. | No reports. Part H depends on this, on the function logs, or, for `verify-house-reward`, on the tables (and on its one report, where the DSN is set). |

Hosted functions are also given `SUPABASE_URL`, `SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` by the platform. Nothing refuses to boot for a
missing secret; each function answers as the table says. `verify-house-reward`
needs no secret of its own: besides those three it reads `ALLOWED_ORIGIN` and
`DENO_ENV`, and the platform's `SUPABASE_JWKS` to check the token
(`supabase/functions/_shared/jwt.ts`).

**Vercel variables** (Project, Settings, Environment Variables, then redeploy).
`.env.example` documents each except the last two rows. Never prefix a secret
with `VITE_`: everything with that prefix is in the public bundle.

| Name | What it does | If missing or wrong |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | The project the client talks to. | The client falls back to this repository's project (section 1). |
| `VITE_PAYMENT_PROVIDER` | `ccbill`, `stripe`, or unset. Chooses the shop's till, and the processor the Terms and Privacy pages name. | Unset or anything else: the shop says "Gem shop opening soon" and the legal pages say card payments are not open yet. `stripe` also needs the `PAYMENT_PROVIDER` secret. `ccbill` only after the go-live gate. |
| `VITE_VAPID_PUBLIC_KEY` | The public half of the push key pair (`npx web-push generate-vapid-keys`; the private half is `VAPID_PRIVATE_KEY`). | Settings says "Pings are not switched on for this bar yet." |
| `VITE_SITE_URL` | The site's public address for link previews. | Falls back to `VERCEL_PROJECT_PRODUCTION_URL`, then to `https://terribleteddies.vercel.app` (`src/lib/siteMeta.js`). A value that is not an absolute `http(s)` URL fails the build. |
| `VITE_SUPPORT_EMAIL` | An address the purchase screens offer, with the checkout reference. | They offer none rather than an invented one. |
| `VITE_SENTRY_DSN` and friends | Crash reports from the client, in production builds only. | No SDK is downloaded and nothing is sent. Details in "Platform, growth and reliability". |
| `VITE_POSTHOG_KEY`, `VITE_PRODUCT_ANALYTICS` | Optional analytics, after the cookie notice. | Nothing is sent. |
| `VITE_BOOTH_HEAT` | Optional. `nasty` picks the rougher pool of the booth's lines in the battle log (`src/lib/boothAi.js`, `docs/legacy-nsfw/README.md`). | Unset, or any other value, is the default pool. |
| `VITE_GEMINI_API_KEY` | Leave unset. The optional booth commentator reads it (`src/lib/boothAi.js`), but the shipped game sends no request with it (`noteBooth` gives `boothRemark` no `fetch`, and the page's `connect-src` would block one), and a `VITE_` value is written into the public JavaScript, so a real key set here is published to every visitor. | Unset is the intended state: the booth uses its own lines. |

### F. Verification after each stage

Check each stage before starting the next. Nothing here changes data.

| Stage | Check | Expect |
| --- | --- | --- |
| 1. After the migrations | `npm run deploy:supabase -- --dry-run` | `Dry-run: 0 migration(s) would be applied. None were posted.` |
| | The B3 query. | 31 rows, all `t`. The row for `20261222130000` is the check that `sync_battle_result` is the body that has the brakes and the server's coins together (part C). |
| | B3b. | `final_text_in` `t` on all six rows (and `in_history` `t` once the script has recorded them). |
| | The B5 queries again. | `follows_across_blocks` 0, `stranded_matches` 0, `off_the_list` 0, `past_the_five_newest` 0, `handles_to_clean` 0. |
| | B4. | No rows. |
| | `scripts/house-reward-smoke.sql`, pasted into the SQL editor or run with `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/house-reward-smoke.sql`. | No error. It reads grants and function bodies and writes nothing: neither `anon` nor a signed-in player can lock a deal or pay a reward, a player can ask for a ticket, and a locked deal is not also counted by the old functions. It fails on a `sync_battle_result` that has no locked-deal check at all (it used to pass one, because `position()` answers 0 for a text that is not there), but it looks for neither the brakes nor the server's coins, so it does not replace the B3 row above. |
| 2. After the functions | `curl -sS -X POST https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/pvp-timeout` | HTTP 401 `{"ok":false,"error":"auth"}`: the function itself, not the gateway. A 401 whose JSON has a `message` field is the gateway, which means the function was deployed with JWT on. A GET answers 405 `{"ok":false,"error":"method"}`. |
| | `curl -sS -X POST https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/ccbill-webhook` | Plain text from the function: 500 `Webhook not configured` while `CCBILL_SALT` is unset, which is the expected answer while the till is shut, and 400 or 403 once the secrets are set. Never a JSON `message` from the gateway. |
| | `curl -sS -X POST https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/stripe-webhook` | 400 `Missing Stripe-Signature header`. |
| | The same call to `create-checkout-session`, with the project's public anon key as `Authorization: Bearer <anon key>` and as `apikey`. | While Stripe is meant to be shut: 503 `{"error":"Gem shop opening soon"}`. If Stripe is selling and you set the secret: anything but that 503. |
| | The same call to `verify-house-reward`, with the anon key as `Authorization: Bearer <anon key>` and as `apikey`. | HTTP 401 `{"ok":false,"reason":"auth"}`: the function itself (it answers `reason`, where the Pub Brawl functions answer `error`), because the anon key has no signed-in subject. A GET with the same headers answers 405 `{"ok":false,"reason":"method"}`. With no `Authorization` header at all the gateway answers instead, 401 with a JSON `message`, which is its JWT check being on as `supabase/config.toml` says; if the function answers `{"ok":false,"reason":"auth"}` there, it was deployed with `--no-verify-jwt`: its own check still refuses, but redeploy it without the flag. |
| | With a signed-in player's token, POST `{"op":"verify","ticket_id":"00000000-0000-4000-8000-000000000000","actions":[]}` to `verify-house-reward`. | HTTP 200 `{"ok":false,"reason":"missing"}`: the function ran, accepted the token and found no such ticket. It writes nothing. |
| | Dashboard, Edge Functions. | The ten changed or new functions show a deploy time from today (the script and the workflow deploy all thirteen, so the other three do too). |
| | With a signed-in player's token, POST the JSON body `null` to `replay`. | 400 `{"ok":false,"error":"bad"}`. |
| 3. After the clock | `select jobname, schedule, active from cron.job order by jobname;` | Where `pg_cron` was installed when the migrations ran: `cron-detail-prune` `15 4 * * *` `t`, `pvp-timeout` `* * * * *` `t`, `replay-prune` `17 3 * * *` `t` and `reward-ticket-prune` `40 4 * * *` `t`. |
| | `select name from vault.secrets where name in ('tt_pvp_cron_secret','tt_functions_url') order by name;` | Both names. Never select `decrypted_secret`. |
| | `select private.pvp_timeout_due();`, then the recent answers `pg_net` keeps: `select status_code, content from net._http_response order by created desc limit 5;` | `pvp_timeout_due()` is false whenever no active match is past its deadline and nobody is waiting in the queue (a stool unseen for five minutes does not count), and then the minute job posts nothing, so an empty answer table is the normal state of an idle project, not a fault; with a stool waiting it is true every minute (the matchmaker's net), and the answer carries `"paired":N`. A match that is due is posted on the next tick: HTTP 200 and `{"ok":true,"due":N,"finished":N,"errors":0,"paired":N,"orphans":N}`. To see one without waiting for a real match, leave a test match idle past its turn deadline (90 seconds by default) and look a minute later. `replay-prune` posts at 03:17 UTC and answers `{"ok":true,"pruned":N}`. 401 on either means the Vault value and `PVP_CRON_SECRET` differ, or the secret is unset: part D puts one new value in both. |
| 4. After the client | Vercel, Deployments: the deployment for the merge commit. | Ready, and Production. |
| | A private window on the live address. | The game loads; section 4 passes. |

### G. What can be undone

Roll the code back, not the database. Every old function and every old client
works against the new database (part A, rows 4, 2 and 5b), so the usual remedy
for a problem found after the wave is to put the previous code back, which is
quick and loses nothing.

- **Client.** In Vercel, promote the previous production deployment
  (Deployments). It becomes row 2 of part A's table for everyone, and row 5b if
  that deployment predates `main`'s economy.
- **Functions.** Deploy the old code one function at a time as in part D, from a
  checkout of the commit the project's functions were deployed from before this
  release: `e3045d55`, or `5fe19f45` (where `main` stood before the merge) if
  `main`'s own deploys had reached the project. Two of them are gates that the
  old code lacks: the old `create-checkout-session` opens Stripe on the server
  whatever `PAYMENT_PROVIDER` says, and the old `ccbill-webhook` takes posts
  without an address allowlist. Do not roll those two back unless you mean to.
  `verify-house-reward` has no earlier version in `e3045d55`; to take it off,
  `npx supabase functions delete verify-house-reward --project-ref wqdrbywcktxgytkyqcco`,
  after which clients deal their fights on the device (part A, row 5a).
  **A rollback does not stay put while GitHub Actions runs.** The Deploy Supabase
  workflow redeploys all thirteen functions from `main`, unattended, on the next
  push to `main` that changes `supabase/migrations/**`, `supabase/functions/**`,
  `supabase/config.toml`, `scripts/deploy-supabase.sh`, the workflow file or any
  of the forty-six `src/` files it lists (part A), and on any manual run, so it
  puts the wave's functions back, the two gates included. A change to one of
  those `src/` files is enough, with no change under `supabase/`. Until `main`
  and the project agree, either revert the wave's function changes on `main` too,
  or disable the workflow (the repository's Actions tab, Deploy Supabase, its
  menu, Disable workflow) and enable it again afterwards. The database side is
  not affected: the workflow applies only the files the project's history does
  not list, and the 31 can be run again together in order (part C).
- **Secrets.** Set or unset by hand: `npx supabase secrets unset NAME --project-ref wqdrbywcktxgytkyqcco`.
- **The clock.** `select cron.unschedule('pvp-timeout'); select cron.unschedule('replay-prune');`
  stops the two Pub Brawl jobs (pg_cron's `cron.unschedule` takes a job's name),
  and the same call with `cron-detail-prune` and `reward-ticket-prune` stops the
  two housekeeping jobs that `main`'s migrations schedule. Running
  `supabase/ops/pub_brawl_schedule.sql` again brings back the first three;
  `reward-ticket-prune` comes back only from the `DO $schedule$` block at the end
  of `20261215120000`.
- **Migrations.** There are no down scripts. Three additions can be removed with
  one line each:

  ```sql
  drop index public.purchases_payment_intent_key;                                      -- 110000: a second row for one reference is accepted again
  alter table public.pvp_actions drop constraint pvp_actions_intent_size;              -- 120200: no size cap on a stored move
  revoke execute on function public.social_uuid(text) from authenticated;              -- 100000: friends presence fails again
  ```

  A migration that replaced a function is undone by putting the earlier
  definition back: copy that one `CREATE OR REPLACE FUNCTION` statement and its
  `REVOKE` and `GRANT` lines out of the earlier file, never the whole file (an old file
  replayed over a newer database fails or puts older bodies back; see B2). New
  objects are removed with `drop function`.

  | Function | Earlier definition |
  | --- | --- |
  | `reverse_gem_purchase`, `restore_gem_purchase` | `20260806000000_close_anon_rpc_hole`, `20260912000000_restore_only_disputes` (the `gems_reversed` column can stay) |
  | `upsert_player_profile`, `set_player_username` | `20261107000000_security_hardening` |
  | `sync_battle_result` | `20261215190000_server_coin_grants` for the brakes alone (it has no brakes). `20261107000000_security_hardening` goes back before `main`'s economy as well, and reopens what that closed: the client's coin figure is added to `players.coins` again, and the save economy counts those coins as explained (the header of `20261222130000` works the numbers out). |
  | `get_player_save`, `put_player_save` | `20261215200000_server_save_economy` for the allowance alone (`project_uploaded_save` goes with it). `20261107000000_security_hardening` stores each save as sent again; `economy_wallet`, `economy_mac_key` and `save_tamper_log` stay, unread. |
  | `delete_my_account` | `20261107150000_platform_growth` |
  | `export_my_data` | `20261212150300_export_my_data_complete` without the economy's two sections, or `20261107150000_platform_growth` before the wave |
  | `follow_player` | `20261107140000_social_room` |
  | `create_gang` | `20261107140000_social_room` (the 170000 rule goes) |
  | `publish_ghost` | `20261107130000_social_ladder` (the 170000 rule goes; then run `20261222140000` again, or its deck limit goes back to 200 too) |
  | `pvp_rate` | `20261205191000_atomic_rate_limits` |
  | `pvp_open_match`, `pvp_open_direct` | `20261110130000_pvp_matches` |
  | `replay_allowed`, `replay_feed`, `replay_star`, `replay_prune`, `replay_summary` | `20261110160000_match_replays` (`replay_share` was also replaced by `140000`, then by `140100`) |
  | `social_clean_name`, `find_players`, `suggest_friends`, `list_friend_requests` | `20261110140000_social_links` |
  | `save_push_subscription` | `20261110170000_push_notifications` |
  | New: `pvp_close_orphans()`, `pvp_lock_players(uuid, uuid)`, `replay_throttle`, `replay_keep_full`, `replay_unshare(uuid)`, `unpublish_ghost()`, `social_name_reserved(text)`, `push_endpoint_allowed(text)`, `list_blocked_players()` | none; `drop function` them, after the functions that call them are put back (the client reads a missing `list_blocked_players` as "no list") |
  | The reward replay: `issue_reward_ticket`, `lock_reward_deal`, `apply_verified_house_reward`, `ladder_book_result`, `record_pack_win`, `report_ladder_result`, `sync_player_level` | No row, on purpose. The way back is to delete or redeploy `verify-house-reward`, not to put older SQL back: the older bodies pay a win on the client's word, and the newer ones already do that for a client that carries no locked deal. |
  | The economy's own functions and tables (`coin_grant_state`, `timed_coin_grants`, `coin_doubler_spans`, `economy_wallet`, `economy_mac_key`, `save_tamper_log`, the `claim_*` and `economy_*` functions) | none; leave them. `sync_battle_result` and `put_player_save` call them, so drop them only after those two are put back. |

  Undo `120100` before `120000`, since `delete_my_account` calls
  `pvp_close_orphans`. Undo `170000` before dropping `social_name_reserved`:
  `create_gang` and `publish_ghost` call it, and with it gone every gang
  creation and deck publish fails (checked on a scratch database). Put the old
  `pvp_rate` back (`120300`) only together with the old `pvp-action`: the new
  function spends the `pvp_emote` bucket, which the old `pvp_rate` does not
  know, and every emote then answers "slow".

**What cannot be undone.** Four of the wave's migrations delete or rewrite
rows, and `main`'s write the economy's books and schedule two nightly prunes. A
migration cannot give the rows back, and none of them is worth undoing, but you
should know:

- `140000`: follows across a block are deleted. A player can follow again after
  unblocking.
- `150100`: linked display names are rewritten to their cleaned form; the
  original text is gone.
- `160000`: push subscriptions off the allowed hosts (which `send-push` never
  contacted) and past a player's five newest are deleted.
- `120000`: stranded matches are finished. They were stranded.
- `20261215200000` and `20261222120000`: each cloud save's amounts became the
  account's baseline when the first ran, with the ledger cursors set to the
  ledgers as they stood, and the second rewrote the gem books once. Neither is
  worked out again from the saves later (B10).
- `20261214235900` and `20261215120000`: for as long as their jobs are
  scheduled, the scheduler's run records older than seven days and the reward
  tickets past their windows are deleted every night.

Before part C, look at Dashboard, Database, Backups. Whether this project keeps
backups, how many days, and whether point-in-time recovery is on depends on its
plan, which this document cannot see; check, and take a backup there if the plan
offers one. This document does not give a backup recipe in SQL on purpose: a
copy of a table made inside `public` can be reached through the API, and the push
rows carry subscription keys.

### H. What to watch afterwards

For the first week, and especially the first real Pub Brawl queue join and the
first fights paid by `verify-house-reward`.

- **Sentry, if `SENTRY_DSN` is set on the functions** (`pvp-queue`, `pvp-action`,
  `pvp-invite`, `pvp-timeout` and `send-push` report what they throw, `replay`
  reports only a save whose pace could not be asked or whose log made the
  engine throw, `verify-house-reward` reports only a replay that throws, and
  none of the other six does: both checkout functions, both webhooks,
  `replay-prune` and `booth-remark`; for everything else, and without a DSN, read the function
  logs in the dashboard). Events carry a `function` tag.
  - `verify-house-reward-replay`: the replay of a fight threw, which an illegal
    log never does (that is a refused receipt, `illegal`, with nothing in the
    reporter). The player is told `legacy` and nothing is paid, so this event is
    the only trace. The first suspect is a client and a function on different
    versions of `houseBattle.js`, or a card the engine cannot play.
  - `pvp-rpc:<name>`: a database call from a Pub Brawl function failed, with the
    database's own words as the message. The first suspect is a migration of
    part C that is not on the project. `pvp-rpc:pvp_close_orphans` should not
    appear: before `120000` the sweep treats the missing function as nothing to
    close, quietly.
  - `pvp-timeout`: a match the clock could not end. The sweep carries on with the
    rest.
  - `pvp-invite-fill`, message "pvp invite fill answered ...": the database's
    `pvp_open_direct` did not say it had spent the invite, so the function filled
    it itself, and the fill answered `missing`. Before `120400` is applied that
    is a lost race for the invite, two players taking it at once. Once `120400`
    is applied it should not appear: if it appears for every accepted invite, the
    project holds the earlier text of `120400` (B3b). The caller is still shown
    the match.
  - `replay-save`: a save the player was answered "server" or "bad" for, and the
    cause is on the function's side. Either the pace could not be asked
    (`replay_throttle` failed: when the function is missing from the database
    the log also says `replay_throttle missing: apply 20261212140100 before
    deploying replay`, which means part C is not on the project) or the engine
    threw while walking a log of the right shape and the wrong game. A burst of
    the first kind right after a deploy is the order of parts C and D. The rest
    of `replay` reports nothing: a failed store logs `replay put` and answers
    "server"; star, share, stop sharing, my nights, the feed, a match's own
    night (`for-match`) and open answer `{"ok":false,"error":"server"}` with HTTP
    200 and no log at all, so a player's report of one of those leaves no trace
    in the function's logs (look in the database's); an uncaught throw logs
    `replay` and answers 500.
  - `pvp-queue` and `pvp-invite` events whose message begins `account age:`,
    `pvp_save_of:`, `pack_owned:` or `season snapshot unavailable`. These come
    from the ownership check on a join. The join fails with a retryable HTTP 500
    and never with a refusal, so an honest player is not told they own nothing
    (an old client shows "The queue did not take that."). `season snapshot
    unavailable` means a deck with a seasonal card met an unreadable
    `open_card_pack`: usually `20261110150000_card_seasons` is missing, and a
    transient failed read clears on a retry. The others name the read that
    failed: the save, the pack ledger, or the account's age from auth.
  - The three refusals a player can see are "That deck has a card you do not
    own.", "That deck has a seasonal card that is out of season." and "The house
    cannot confirm you own every card in that deck. Swap some out." The last one
    is the ownership check working: a new account's save is believed only as far
    as its age allows, and a deck of ten cards is believed in full after about
    ten days (`supabase/functions/_shared/pvpOwnership.js` explains the rule).
    It can also reach a young account that opened packs while the server's roll
    was unreachable: those cards are in the save and in no ledger. A flood of it
    on accounts past ten days is not expected.
- **`verify-house-reward`** reports nothing and logs nothing of its own. A
  refusal is an HTTP 200 with `{"ok":false,"reason":"..."}`; only a bad method
  (405), no signed-in caller (401) and an unreadable body (400) are errors, so
  the dashboard's invocation log shows status codes and an uncaught throw, never
  why a fight was refused. Its trace is the ticket table, which needs
  `20261214120000`. This counts the last day's tickets by kind: `dealt` is the
  tickets whose deal was locked, `replayed` those the function accepted and paid,
  `dealt_not_replayed` those dealt and never paid (a fight still in play, or a
  proof that never came or was refused), and `attested` the wins the older path
  took on the client's word: a ticket with no locked deal that closed as a win.
  Closing alone would not say so, because a ticket with no deal also closes
  without a win, when a client closes it (`close_reward_ticket`) and when the
  next fight's ticket supersedes it (`issue_reward_ticket`):

  ```sql
  select kind,
         count(*)                                                         as tickets,
         count(*) filter (where deal is not null)                         as dealt,
         count(*) filter (where proof_hash is not null)                   as replayed,
         count(*) filter (where proof_hash is not null and won)           as replayed_wins,
         count(*) filter (where deal is not null and proof_hash is null)  as dealt_not_replayed,
         count(*) filter (where deal is null and won)                     as attested
  from public.reward_tickets
  where created_at > now() - interval '1 day'
  group by kind
  order by kind;
  ```

  `dealt` at 0 while players are fighting means no deal is being locked: the
  function or `20261214120000` is missing (part A, row 5a). `replayed` far below
  `dealt` means proofs are being refused; read `dealt_not_replayed` against
  `dealt`, since an open fight is in it too. `attested` counts the wins sent
  through `record_pack_win`, so it is the traffic of cached clients (part A, row
  5b): the current client never calls it, and reports a fight with a locked deal
  through `verify-house-reward`. It is the number to watch before the older house
  path is removed (`TODO(house-reward)` in `20261214120000`), but it sees nothing
  else of that path: a loss, a current client's fight whose deal never locked and
  a ladder result with no locked deal (`TODO(ladder-legacy)` in
  `20261215120000`, booked by `report_ladder_result`) leave no won ticket to
  count. `reward-ticket-prune` deletes tickets past their windows every night, a
  closed one 30 days after it closed and an open one with no receipt after two
  days, so the table is about a month's record and not a ledger.
- **The save economy's log.** `put_player_save` writes what it cut from an upload
  to `save_tamper_log`, with the reason `economy`, `timestamp`, `integrity` or
  `replay`, and since `20261222120000` `allowance`:

  ```sql
  select reason, count(*) as rows_today, count(distinct user_id) as accounts
  from public.save_tamper_log
  where created_at > now() - interval '1 day'
  group by reason
  order by reason;
  ```

  Read `allowance` first. An honest player does not reach it (it is set above
  every reward in the game added together), so rows from many accounts are not
  expected. A row is one upload that asked for more than the day's cap of at
  least one thing, and its `detail` lists what was held back under `refused`:
  `coins`, `xp`, `seasonXP`, `cardPacks`, `premiumPacks`, `legendaryPacks` or
  `gems` past their figures in `economy_allowance()`, `ownedCards` past 20 new
  cards, `hasBattlePassPremium` when the day's gems had no room for the pass, or
  `coinDoublerExpiresAt` more than 60 days out. `economy` rows were written for
  ordinary rewards too before that migration, so they say less. The table is the
  house's own record and stays out of the data export on purpose.
- **The nightly jobs.** After the first night, pg_cron's own record says whether
  the three that prune ran:

  ```sql
  select j.jobname, d.status, d.start_time, d.return_message
  from cron.job_run_details d
  join cron.job j on j.jobid = d.jobid
  where j.jobname in ('reward-ticket-prune', 'cron-detail-prune', 'replay-prune')
  order by d.start_time desc
  limit 10;
  ```

  Expect `succeeded` for each. `cron-detail-prune` keeps this record to seven
  days. An empty answer on a project without `pg_cron` is the same fact as B7's.
- **`send-push: left unsent <id> <statuses>`** in the `send-push` logs: every
  device that could be tried failed, the row keeps `sent_at` null and the function
  answered 503 `{"ok":false,"reason":"retry",...}`. A 401 or 403 in the statuses is
  a VAPID key or subject that the push service does not accept. Nothing replays
  unsent rows automatically (see "Product decisions"). By hand, POST
  `{"outbox_id":"<uuid>"}` to `send-push` with the service role key as the
  bearer; an already-sent row answers `{"ok":true,"sent":0,"reason":"sent"}`.
- **The `pvp-timeout` logs**, on the minutes a match is due: HTTP 200 with
  `errors` 0. Since `20261214235900` an idle minute posts nothing, so an empty log
  is normal and a log once a minute is not expected. A 401 on a due minute is the
  secret mismatch, or the unset secret, described in part D; `replay-prune`'s
  nightly call at 03:17 UTC shows the same mismatch even when no match is due.
- **Realtime logs** after the first real friends-presence join: no
  "permission denied for function social_uuid" and no policy errors. The policy
  behind `100000` was exercised only against a stub.
- **The webhooks' deliveries**, in the Stripe dashboard for Stripe, and CCBill's
  own admin once the till opens: nothing failing. A second Starter Gem Pack sold
  through CCBill is not credited and is not refunded for you: `ccbill-webhook`
  answers 500 "Duplicate one-per-account sale was not credited; refund it in
  CCBill" and logs `Fulfillment failed: one_per_account_refund_required` with the
  transaction id, so the buyer's money has to be returned in CCBill's admin.
- **The `ccbill-webhook` logs**, whenever `CCBILL_WEBHOOK_IPS` or `CCBILL_SALT`
  is set or changed: `Webhook not configured: <reason>` names what shut it
  (`CCBILL_SALT is not set`, `CCBILL_WEBHOOK_IPS is not set` in production, or
  `CCBILL_WEBHOOK_IPS entry "<entry>" is not an IPv4 address or an IPv4 block
  written address/1-32`). Each of the three answers every post with 500 until it
  is fixed (part E).
- **Support mail** about names: `150100` rewrote some linked names and refuses a
  few reserved ones for new usernames, and `170000` refuses the same names for
  new gangs, so the first "That name is spoken for" from a gang's founder is that
  rule working. A gang already called after the house keeps its name, and so does
  a Pub Brawl seat's name (a product decision below). Mail from a player who
  cannot find a way to unblock someone means the server has not had `180000`.
  Mail about a balance is the economy at work: the server cuts an upload to what
  its ledgers and the daily allowance explain, so a player who says coins, gems
  or cards dropped after a save reached the account has a row in
  `save_tamper_log` (above), whose `detail` says what was cut and why. A player
  who says Battle Pass tiers, challenges or achievements are missing on a second
  device means `20261222120000` is not on the project.
- **1 January 2027, 00:00 UTC**: Battle Pass Season 3 ends and Season 4 starts
  (`src/utils/season.js`; its boundaries are UTC, whatever a player's clock
  says). A pass is settled on the player's own device the next time the menu
  opens after that, and any tier reached but not claimed is delivered then
  (`syncSeason` in `src/stores/gameStore.js`). If the wave is live before then,
  it is the first season change the new client meets, so read the first week's
  support mail about passes with it in mind. The limited card seasons are a
  separate system: the database's clock decides whether one is in packs
  (`open_card_pack`).

### The same wave, as a checklist

- [ ] Actions, Stripe and the Vercel Git integration looked up (A)
- [ ] B1 to B10 run; stop conditions clear; B3b shows no row `t t f` or `t f f` (or you ran those files' current text by hand); you know which of `main`'s seven the project holds
- [ ] Backups looked at (G)
- [ ] Secrets set (E): `PAYMENT_PROVIDER` if Stripe sells, `DENO_ENV`, `ALLOWED_ORIGIN`, and `PVP_CRON_SECRET` only if the clock does not run yet (D)
- [ ] Dry-run read (C): 14 skips, 39 to apply and one hold (one more skip and one fewer to apply for each file the history already lists); everything it lists applied in one run
- [ ] Migrations applied; stage 1 passes (F), B3's row for `20261222130000` included
- [ ] Functions deployed, all thirteen; stage 2 passes, `verify-house-reward` included
- [ ] Clock scheduled, or already running (D); stage 3 passes
- [ ] Vercel variables set; merged; stage 4 passes
- [ ] Section 4 smoke test passes, step 13 (a fight paid end to end) included
- [ ] The two items in "Security actions" started

---

## Security actions that are the owner's alone

Nothing here can be done by merging code. The first two should not wait for the
deployment.

### 1. The retired project's keys are in the public history of `.env`

`.env` is tracked in git although `.gitignore` lists it, and earlier commits of
it hold credentials for a Supabase project this repository no longer uses and
for other services. Removing the file from the current tree does not remove it
from history. This document names commits and kinds of key only; it does not
and must not carry a value, a prefix or a fingerprint of any of them.

| What | Where in history |
| --- | --- |
| A Supabase `service_role` key (a JWT with full database access, held in the variable `VITE_SUPABASE_API_KEY`) for the retired project | Exactly two commits, both 2024-08-30: `392fa467` ("Update API settings and keys") and `45037851` ("Add email and Midjourney ID"). The file kept that value until the next commit that touched it, `c521f055` (2024-09-18), changed it, so every commit in between holds it in its tree too. |
| OpenAI secret keys (`OPENAI_API_KEY`, `VITE_OPENAI_API_KEY`) | The names are in 23 commits from 2024-08-10 (`da43bf88`) to 2024-09-27 (`fa05afa0`). A value shaped like an OpenAI secret key is in 18 of them, from `c2b706c7` (2024-08-14) to `f148c226` (2024-09-26). |
| Keys for PicoApps (`PICOAPPS_API_KEY`, `VITE_PICO_API_KEY`), Midjourney (`MIDJOURNEY_API_KEY`, `MIDJOURNEY_ID`), Perplexity (`PERPLEXITYAI_API_KEY`, `VITE_PERPLEXITYAI_API_KEY`), Unsplash (`UNSPLASH_ACCESS_KEY`) and an AI image service (`VITE_AI_IMAGE_API_KEY`) | 21 commits, each holding a value, from 2024-08-10 (`79dbfe36`) to 2024-10-15 (`f07712c0`). |
| A personal email address (`USER_EMAIL`) | `45037851`, the only version of `.env` that holds an email-shaped string. |
| The retired project's anon keys (public by design) | 51 of the 58 versions of `.env`, under three variable names (`VITE_SUPABASE_API_KEY`, `VITE_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`). Not a secret. |

The current `.env` holds only public keys. Scanning all 58 versions of `.env`
for this document, by shape and by variable name, found no Stripe secret or
webhook signing secret, private-key block, Sentry token, Supabase access token,
GitHub token or AWS key, and no variable named for Stripe, CCBill, VAPID,
Sentry, an access token, a salt, a private key or the service role. A `VITE_`
name is compiled into the page when code reads it, so a build made from that
file may have published those keys as well; revoke them either way. List every
commit that touched the file (58 at the time of writing) without printing its
contents:

```bash
git log --format='%h %ad %s' --date=short -- .env
```

To see which project the old keys belong to without printing a key, print only
the address line of one commit and compare it with `wqdrbywcktxgytkyqcco`, the
project in `supabase/config.toml`:

```bash
git show 392fa467:.env | grep '^VITE_SUPABASE_URL'
```

What to do, and who can:

1. **The retired Supabase project.** Check the Supabase dashboard's project
   list for it. If it exists and nothing uses it, delete it. If it must stay,
   rotate its JWT secret (Settings, API): that invalidates its anon and
   `service_role` keys at once.
2. **Every other provider key in those commits.** Revoke it at the provider and
   read the provider's usage log for the period from the first commit to now.
   Do not test whether a key still works; revoke it.
3. **How exposed it was.** Check whether the repository is public (GitHub,
   Settings, General: the visibility). If it is public, treat every key in the
   history as taken. If it is private, treat them as seen by everyone who has
   ever had read access, and by every fork, clone and cache.
4. **Rewriting history** (`git filter-repo`) is optional and is not a substitute
   for the steps above. Clones and forks keep their copies, and a rewrite breaks
   every existing clone. It matters only if the repository is public and you want
   the committed email address out of it.

Going forward: the tracked `.env` may hold exactly `VITE_SUPABASE_URL`,
`VITE_SUPABASE_ANON_KEY` (a JWT whose role is `anon`), `VITE_POSTHOG_KEY`
(PostHog's public project key) and `VITE_PRODUCT_ANALYTICS`. Everything else goes in
`.env.local`, which git ignores (`*.local`), or in Vercel and Supabase.
`src/utils/envGuard.test.js` enforces this in CI, scanning every tracked `.env*`
file for the shape of a credential, and prints only `file:line:rule`, never the
value. `.gitignore` also ignores `supabase/.temp/`, `supabase/.branches/`,
`*.pem`, `*.key` and `*.p12`.

### 2. GitHub Actions: unpinned actions, and who can deploy to production

`.github/workflows/deploy-supabase.yml` holds `SUPABASE_ACCESS_TOKEN`, which
acts on the production database. The token now reaches only the two steps that
run `scripts/deploy-supabase.sh`; before this wave it sat in the environment of
every step, including the checkout and the third-party action that installs the
CLI. That leaves three things only you can do:

1. **Pin the actions.** `actions/checkout@v4` and `supabase/setup-cli@v1` are
   tags, which their owners can move, and the CLI is installed as `latest`. Pin
   both to full commit SHAs and give `setup-cli` an explicit CLI version. The
   engineers did not do this: finding a SHA needs the network.
2. **Gate production.** The workflow runs on every push to `main` that changes
   one of the paths in part A, and on `workflow_dispatch`, which anyone with write
   access can start. Create a protected `production` environment in the
   repository settings with required reviewers, move the two secrets into it and
   name it in both jobs, so that a push to `main` cannot reach production
   without a person approving it.
3. **Rotate the token** (Dashboard, Account, Access Tokens) if you cannot vouch
   for the integrity of the two actions on any run before the token was
   narrowed.

### 3. GitHub Actions billing

`docs/LOCAL_CI.md` records the account as locked over a billing issue. While it
is, a red or missing check on GitHub is not a code failure and not a reason to
hold a merge: `npm run ci:local` is the gate. Fixing billing turns every
workflow back on, including the one that deploys to Supabase on a push to
`main` that changes any of the paths in part A (one of the forty-six `src/` files
is enough). Decide your answer to the item above first, and read part A before
the first merge after the lock lifts.

### 4. Product decisions waiting for the owner

None of these blocks the wave. Each is a decision about what the game should do,
with what is true today.

**The gem till.** Nothing in this repository shows the CCBill till open; B6
tells you whether anything has ever been bought, and the CCBill and Stripe
dashboards say through which processor. The digest the webhook checks covers the
subscription id and nothing else, so until CCBill itself confirms the billed
amount (option A in `docs/payments-ccbill.md`, a DataLink lookup, which is not
built and needs a CCBill account to test), or the address allowlist and its
header are proved on the real platform (option B), do not promote the CCBill
FlexForm to live and do not build with `VITE_PAYMENT_PROVIDER=ccbill`. The salt
goes on before that gate, not after it, because proving B takes a signed test
post (part E, its row; the order is in the guide). Decide who builds A, or
accept B once proved.

**Login by link (PKCE).** The client uses supabase-js's implicit flow, so a link
that carries `#access_token=...&refresh_token=...` in its fragment signs the
browser in as whoever the link names, replacing the player's own session
(login CSRF). The player's own save is not lost (it is on their account, or
parked on the device), but everything they do afterwards lands on the other
account; it becomes money-relevant the day the till opens. `flowType: 'pkce'`
closes it. The cost: an emailed link (password reset, sign-up confirmation) must
be opened in the same browser that asked for it, `e2e/password-reset.spec.js`
and `src/lib/passwordRecovery.test.js` change, and the "Email template" step of
section 1 changes.
If you decline, record it as an accepted risk and, before the till opens, make
the purchase confirmation name the signed-in account.

**`?friend=` invite links befriend without asking.** A signed-in player who opens
a `?friend=<code>` link is made the inviter's friend at once, without being
asked (`redeem_friend_invite`; a friendship writes a follow each way). The
screen says "You are in" and "Their deck is one tap away." when it worked. When
the server refuses, the toast says "Invite refused" with the reason: their own
invite, one already taken, a code the bar has no record of, one used 40 times,
or a block between the two (`src/lib/social/inviteNotice.js`), and only to the
account the link was asked for. An answer that never came (offline, a server
error, a pace refusal of ten tries a day) says nothing and keeps the link for
that account, which asks again at 4, 8 and 12 seconds, when the connection or
the tab comes back, and at its next sign-in; a server with no such function
spends the link without a word. `App.jsx` and
`src/hooks/useFriendInvite.js` document the befriending as the intended
behaviour. A redeemer can use a code once, and a
code works for 40 redemptions. The alternative is a card that names the inviter
and asks "Take it" or "Not now". That reverses documented behaviour, so it needs
your agreement. What is left open beside it is narrow: a link the server has not
ruled on (no answer, a server error, a pace refusal) stays claimed by the first
account that signed in after the link, and is asked for again for that account
only, because retrying is the point: no one who signs in after them is
befriended by it. A link the server *did* rule on is spent in the tab's storage,
in the address and in the page's memory (`src/hooks/useFriendInvite.js`), so a
later sign-in on the same page load, by the same account or another, does not
redeem it again.

**Discord guild lists are the caller's word.** `remember_guilds` stores whatever
guild ids a signed-in player sends, never checking them with Discord, so
`suggest_friends` can be used to learn who is in a Discord server the caller is
not in. The fix is to fetch the list on the server with the Discord provider
token, write it with the service role, and revoke `remember_guilds` from
`authenticated`, which also lets `https://discord.com` leave the content
security policy's `connect-src`.

**Ladder results trust the challenger, unless the server dealt the fight.**
`report_ladder_result` takes the challenger's word for who won. Since
`20261215120000` a ladder fight whose deal `verify-house-reward` locked is paid
only after the function replays it, and the report answers `unverified` for that
match unless the player walks away (a forfeit books one loss). A client that
carries no locked deal still takes the attested path, with the same floor, the
24-win cap and the daily rating cap, until the `TODO(ladder-legacy)` branch is
removed. The finding that raised this had two parts. Part A is done:
`unpublish_ghost()` lets a player take their deck off the bar. Part B is not.
Unpublishing leaves the player on the weekly board (`ladder_players` has no
opt-out), and a ticket already open, for up to 45 minutes, still settles. The
saved greeting (the taunt a challenger hears when they sit down) is lost when a
deck is unpublished, because it lives on the deck's row. `publish_ghost` also
checks a deck's shape only (ten cards, ids 1 to 225, or 1 to 200 before
`20261222140000`, at most two of each), never
that the player owns them: a ladder deck can be any list of that shape. Pub
Brawl is the one place ownership is checked against a ledger the server keeps
(below); `verify-house-reward` checks the player's side of a fight against the
cards the account's save names, and nothing about the ghost's.

**Battle results are the client's word, except where the server dealt the
fight.** A house, practice or nightly fight, and a ladder fight against a saved
deck, is dealt by `verify-house-reward` from a seed the database drew, and paid
only after the function replays the action log the client sends
(`apply_verified_house_reward`, `20261214120000` and `20261215120000`);
`sync_battle_result` returns before it writes a result for such a fight. For
every other result the coins are the database's (`20261215190000`: the fight
formula, the Coin Doubler inside a span the database sold, the night's extra
once a period; the client's figure is never read), and the win is still the
client's word, braked by `110200` as `20261222130000` keeps it: one counted
result per 20 seconds and 200 in a 24-hour window, up to twice that across one
boundary, and 48 counted pack wins a day. Those coins count as explained by the
save economy's ledgers, which is why the brakes matter more than they did (the
header of `20261222130000` works the numbers out). What is left is the path with
no locked deal, which a cached client takes. Decide when it goes: its branches
carry `TODO(house-reward)` and `TODO(ladder-legacy)` and wait for "every shipped
client locks a deal and cached copies of the old bundle are gone", and part H
counts the wins a cached client still sends through `record_pack_win`
(`attested`), which is the part of that path a ticket shows.

**The save's daily allowance.** `20261222120000` lets an upload gain, beyond
what the ledgers explain, up to a day's worth of every reward in the game
(`economy_allowance()`: 100,000 coins, 1,500 gems, 25,000 XP, 500 of each pack
tier and 20 cards, among others). That keeps honest rewards on the account and
brings them to a second device. Its price, as section 1 puts it, is that once an
account has a first save, a balance typed into the browser gains at most a day's
allowance a day, where the rule before gave it nothing, and that nothing worth
money may be granted from a save alone. The first save is outside it: an
account's first upload is its baseline and is kept as it is, up to a ceiling for
each field, and so is the save an account already held when `20261215200000`
ran (B10). Earned gems cannot open a Coin Doubler span or buy Binder space
(both draw on bought gems), but they buy what the server does not see (the
Battle Pass's Premium unlock is recorded only in the save). Decide whether that
size and that day are the right trade; the way to shrink it is to give a reward
source a ledger of its own, as `20261215190000` did for the daily and morning
grants.

**Server-held pack inventory.** `settle_pack_open` rolls a pack and writes the
ledger for any signed-in caller, with a rate limit of 30 a minute and a storage
cap, and checks no pack is held: the pack inventory is the client's. The Pub
Brawl ownership check treats the ledger as strong evidence and the save as weak.
Battle Pass cards are free to claim and count as owned for a rated deck, since no
server fact says who bought the pass; the header of
`supabase/functions/_shared/pvpOwnership.js` says several of them are among the
strongest cards in the game. The long-term fix is for the server to grant the
daily-login and Battle Pass cards itself and write them to `pack_owned`, after
which `PASS_CARD_IDS`, the age allowance and `src/lib/dailyRewardTable.js` can be
deleted.

**Players who bought Binder space with earned gems before the fix.** The
purchase now refuses unless bought gems cover the price, and refunds the gems
and clears the flag if the server says no. A player who paid with earned gems
before that holds a flag on their device that the server never recorded, and the
client cannot heal it. B9 counts them. Either insert their `convenience_unlocks`
row with `storage` true, or refund the gems.

**Pub Brawl energy (ENGINE-3).** Pub Brawl passes a count of both players' turns
(`state.turnNumber`, which `beginTurn` in `src/lib/combat/engine.js` advances at
every turn start for either seat) to `energyForTurn`, so each seat gains one
energy per turn of its own, twice the rate the Tutorial teaches ("Your first turn
gets 3, and it climbs by one every other turn, up to 10"), and the second seat
starts one ahead. Client and server run the same engine file, so nothing
desyncs, and no test pins the curve. Decide it. To match the Tutorial, change the
engine call to `energyForTurn(Math.ceil(state.turnNumber / 2))`, bump
`ENGINE_VERSION` (it marks stored replays whose ruleset would no longer
reconstruct), and deploy the `pvp-*` functions, `replay` and the client together.
To keep the faster ramp, change the Tutorial's sentence and add an engine test
for both seats.

**The balance simulator (ENGINE-6).** `src/utils/battleSim.js` `takeTurn` applies
a trap's damage to the attacker and then the face hit as well, where the board
and Pub Brawl let the trap consume the swing. Nothing a player sees reads it;
the harm is that simulated win rates undervalue traps. Fixing it moves the
rates, and `src/data/quickieCards.test.js` then fails ("Quickie Quinn is outside
45–56%."), so it is a balance decision: accept the new rates and re-seed the
corridors in `quickieCards.test.js`, `naughtyList.test.js` and
`afterHoursCards.test.js`, or leave the simulator as it is.

**Eggnog in Pub Brawl (ENGINE-4-PVP).** On the single-player board an Eggnog Nice
coin hands back only the sitting its own pour added, never a hangover the bear
had earned by swinging (`keepEarnedHangover` in `src/lib/arrivals.js`). Pub
Brawl's engine, the functions that walk a stored log again and the headless
simulator run without that rule, because a stored replay's hash was taken with a
Nice coin waking a bear that was already sitting out. Moving them over changes
whether a stored log still walks, so it is an `ENGINE_VERSION` decision.

**Unsent pushes.** Nothing replays a `push_outbox` row that no device took.
Decide whether to add a scheduler that does (part H shows the by-hand replay).

**Crash reports and Refuse.** Sentry loads only after the age door, and a
device that refused analytics, or has not chosen, sends errors only: no
performance traces and no count of visits. Whether Refuse should stop crash
reports too is a policy decision. The Privacy page says what is sent, including
that Sentry sees the visitor's IP address and browser type; you may also review
the Sentry project's own IP-storage setting. The page invents no company name
or contact; add yours.

**Reserved names.** `150100` reserves ten names (listed in part C) for game
names, and `170000` applies the same list to new gang names (refused with "That
name is spoken for") and to deck labels (repaired to "Saved deck", since
`publish_ghost` never refused a label); stored names are never evicted. **Pub
Brawl seat names are not covered.** `pvp-queue` and `pvp-invite` take a seat's
name from the request and pass it through `safeName` (characters and length
only) into `pvp_enqueue`, `pvp_invite_create` and `pvp_open_direct`, which store
it as the seat's display name and in the match state, so a reserved name can
reach a seat through a hand-made request, or through the shipped client when it
sends a game name that never went through `set_player_username` (a rename made
offline stays on the device). Closing it means redefining those three functions
from the bodies `20261212120400` left and re-checking what a stored replay's
hash covers (the names are in it), so it is a change of its own. Review the
list and decide.

**Small gaps, each with a choice in it.** Checked against the code on this tree:

- `push_outbox`, `push_inbox` and `friend_challenges` have no retention job: no
  migration or ops file deletes from them, so they only grow.
- `push_your_turn` has no caller (the Pub Brawl functions never send a turn
  ping), which is why Settings offers no "Your turn" switch. Wiring it in is a
  product call, and the day a sender is wired the switch has to come back.
- The Back Room's paid skip can never succeed on the server:
  `buy_convenience('crawl_skip')` needs `pack_wallet.crawl_gate_until` to be set,
  nothing in SQL ever sets it (only clears it), so the server answers PT403
  "no walk to skip", a refusal the client takes at once: it drops the quote and
  keeps the local spend. Either the server starts the gate when a walk begins,
  or the skip goes.
- A CCBill refund, chargeback or void whose first currency field is not USD
  (`webhook.js` reads the billed currency, then the accounting one) is
  acknowledged and reverses nothing: it answers 200 `{"received":true,"ignored":"currency_mismatch"}`.
  A sale is only ever fulfilled in USD, so a reversal that names a different
  accounting currency leaves the gems with the buyer until someone reverses by
  hand.
- `send-push` skips a row already sent only when it reads the row afresh, which
  happens for a replay by `outbox_id`. A database webhook's own post carries the
  row as inserted, so a webhook retry after a lost answer can ping a second
  time.
- The push runtime's `channel.subscribe()` has no status callback, so a failed
  Realtime subscription for the in-app toast is silent.

**Account deletion and match history.** Deleting an account clears its seats,
queue row, invites, saves, move log, push debounce rows and ladder rival
references, and renames its public slip names to "A former regular". The
economy's own books (reward tickets, coin grants, the wallet and the tamper log)
cascade from `auth.users` and go with the account. The display
name used in a match stays inside that match's stored setup, state and log, and
inside any replay an opponent saved, and an opponent's own view of a finished
match still shows it. Decide whether the Privacy page should say so.

---

## 1. Supabase project

The repo's `supabase/config.toml` is wired to project ref `wqdrbywcktxgytkyqcco`.
The client falls back to that project's URL and anon key when
`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are unset. A host that still
has a retired project in its dashboard env will keep using it until those two
variables are updated and the site is rebuilt.

The Supabase CLI is a developer tool, not a project dependency — install it
globally (`npm i -g supabase`) or invoke it with `npx supabase` (used below).

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
```

### Apply the schema

The schema is the migrations in `supabase/migrations/`, applied in filename
order. There are two ways to get there, and they do not mix.

**A project that already exists** (this one) gets what is new with
`npm run deploy:supabase` (see `docs/LOCAL_CI.md` and the wave runbook above).
The script never applies a file at or before its baseline `BASELINE=20261107160000`,
and matches every later file by name against the project's migration history.
Do not use `npx supabase db push` for this: it decides by version, and this
project's history is kept by the script by name. `npx supabase migration list`
compares by version in the same way, so read it as B1 says.

**A new, empty project** is built from `supabase/bootstrap.sql`, run once in the
SQL editor (or `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/bootstrap.sql`
if the editor balks at its size) as a role that owns the `public` schema and can
create a trigger on `auth.users`. Its contract:

- It equals the migrations up to and including the baseline `20261107160000`,
  minus one-time data backfills. It is not on the deploy path, and the
  migrations after the baseline are not in it: apply those afterwards with the
  script.
- It is one transaction, so it lands whole or not at all, and every statement in
  it is idempotent, so running it again on a database built from it is safe.
- **When it may be run over a project that holds anything: only while
  `public.pack_catalog` does not exist.** The file enforces that itself: the
  first statement after its `BEGIN` raises an exception naming the table, and
  being one transaction it then changes nothing; `scripts/check-bootstrap.sh`
  checks that every definition is left as it was. `pack_catalog` is created by the first
  migration after the baseline (`20261110120000_pack_economy`) and never by this
  file, so finding it means later migrations are on the database, and replaying
  the file there would put older function bodies and policies back over newer
  ones, which the deploy script (it skips every name the history lists) would
  never put right. Do not run it on production. The older four baseline files
  are a different rule with a different sentinel (`public.pvp_matches`, B2).
- Do not also `supabase db push` the migrations at or before the baseline onto a
  database it has built: the two describe the same objects, and an empty history
  table would make the CLI replay everything.
- The old file was four migrations short of the baseline. A project built from
  that older file may lack them: see B2 above.
- When the baseline moves, the file and its sentinel table must move with it.
  `scripts/check-bootstrap.sh` (in `npm run ci:local`, step `migrations`) and
  `src/utils/bootstrapDrift.test.js` fail until they do: the first applies the
  file twice to an empty database and checks the second run changes nothing,
  compares the result with the migrations through the baseline, checks that the
  later migrations on top of it reach the same catalog as the whole chain, and
  checks that it refuses a migrated database.

To rebuild a project from nothing, in this order: run `bootstrap.sql`; apply the
rest with `npm run deploy:supabase -- --no-functions`; set the secrets (part E);
deploy the functions (`npm run deploy:supabase -- --no-migrations`); run
`supabase/ops/pub_brawl_schedule.sql` (part D; a new project may have `pg_cron`
switched off, and `20261214235900` and `20261215120000` schedule their jobs only
where it is on, so enable it before the migrations if you want them to); then
set up auth (below) and the
payment webhook, and point the client at the new project (`VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` in Vercel, then a build).

Aim every one of those steps at the new project before the first. The script
targets `SUPABASE_PROJECT_REF`, then `PROJECT_REF`, then
`wqdrbywcktxgytkyqcco`, and an empty variable counts as unset, so a blank value
quietly targets this project, not the new one; it never reads `supabase link` or
the `[project] id` in `supabase/config.toml`. So export `SUPABASE_ACCESS_TOKEN`
and `SUPABASE_PROJECT_REF=<the new project's ref>`, begin with
`npm run deploy:supabase -- --dry-run` and check that its `Project:` line names
the new project (a project built from `bootstrap.sql` has recorded no
migrations, so every file after the baseline should show as `would apply`), and
put the new ref in place of `wqdrbywcktxgytkyqcco` in every command you copy from
this file: part D's per-function deploys, `secrets set`, the curl probes and the
`tt_functions_url` in Vault. The Deploy Supabase workflow reads the repository
secret `SUPABASE_PROJECT_REF`; change it too, or its next run (a push that
changes one of the paths in part A, or a manual one) deploys to the old project.

### The first legacy wave (thirteen `lg-` cards)

Three files, written after the December wave and named after it. In this order:

1. `20261222125000_sold_shortcuts_on_read.sql` and
   `20261222140000_deck_ids_to_225.sql`. Neither touches a stored row. The
   first needs `20261222120000_save_allowance.sql` in before it (it redefines a
   function from that file and calls others). The second needs nothing: it runs
   over the `publish_ghost` from before the December wave or the one from it.
2. The client (a merge).
3. A redeploy of `pvp-queue`, `pvp-invite`, `pvp-action`, `pvp-timeout`,
   `replay` and `verify-house-reward`, which bundle the card tables.
4. `20261222140100_legacy_wave_pack_catalog.sql`, last. It puts the cards in
   packs, and a page still running the older build drops a card it does not
   know while the server counts it as owned. It is marked `-- HOLD:`, so
   `scripts/deploy-supabase.sh` and the workflow name it (`hold <file>`) and
   leave it alone; `--include-held` applies it.

The December wave's dry-run (part C) counts these three: two `would apply` lines
for step 1 and one `hold` line for step 4.

A tab opened before step 2 has none of these cards, and could not build a fight
that dealt it one. So a page says in its deal request which card waves it has
(`waves`, `LEGACY_WAVE` in `src/data/legacyWave.js`), and `verify-house-reward`
leaves the wave out of the crew it deals to a page that does not.

`20261222140000` raises the highest card id a deck may hold, 200 to 225, inside
whatever body of `publish_ghost` and `pvp_deck_ok` the project has. If
`20261212170000_reserved_names_gangs_and_decks.sql` is applied after it, that
file puts 200 back and a deck holding one of these cards can no longer be put on
the bar: run `20261222140000` once more (it changes nothing where 225 is already
in). `20261222125000` stands the same way to `20261222120000_save_allowance.sql`,
which defines `project_uploaded_save` before it. That one needs care on a project
where `20261222120000` was run by hand and is missing from the history (B1): the
script applies it again, so run `20261222125000` once more after that. A run of
the script over a project that lacks all four is in the right order. The check:

```sql
select position('> 225' in pg_get_functiondef('public.publish_ghost(integer[], text)'::regprocedure)) > 0 as ghost,
       position('> 225' in pg_get_functiondef('public.pvp_deck_ok(integer[])'::regprocedure)) > 0 as brawl,
       position('convenience_unlocks' in pg_get_functiondef('public.project_uploaded_save(uuid, jsonb)'::regprocedure)) > 0 as shortcuts;
```

### The six of 28 December

Six files, `20261228120000` to `20261228160000`, go over a database that holds
everything up to `20261222140100`, in filename order. No function has to be
redeployed for them and the client may go out before or after. Each has its own
section here with its check: the two about levels, Pub Brawl's stools, whose night
it is, and repeats in a pack. The whole set in one look (every column `t`):

```sql
select position('v_wallet_wins' in pg_get_functiondef('public.retention_earned(uuid, text)'::regprocedure)) > 0 as levels,
       to_regprocedure('public.board_experience(bigint)') is not null as board,
       exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'pvp_queue' and column_name = 'seen_at') as stools,
       position('pvp_queue' in pg_get_functiondef('public.pvp_open_direct(jsonb)'::regprocedure)) > 0 as invites,
       exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'pack_receipts' and column_name = 'bonus') as repeats,
       position('''mine''' in pg_get_functiondef('public.replay_open(uuid, text)'::regprocedure)) > 0 as nights;
```

### The levels the account keeps (`20261228120000`, `20261228121000`)

`20261228120000_retention_levels_follow_the_track.sql` makes the account's own
record of level rewards and plaques ask for the levels the Back Room pays at. It
also counts wins from the pack wallet, since closed tickets are pruned after 30
days, and the eleven starting cards toward "Take fifteen home". It pays nothing and
changes no stored row.

`20261228121000_board_level_follows_the_curve.sql` does change stored rows, once.
The leaderboard counts a hundred to a level, and every replayed fight added its raw
50 or 20 XP to that, so two wins were a level on the board whatever the player's
level was. From this file a replayed fight moves the board by what it moves the
player, and rows a replayed fight has touched are brought down to the level the
accepted save shows or the account's wins and losses add up to, whichever is more.
Nothing is raised, and coins, wins, streaks and packs are not touched. Players see
it: a level on the board can drop, and trophies with it. Look first at how many rows
it could reach, and keep a copy of what they say:

```sql
select user_id, level, experience, xp, battle_xp, total_wins, total_losses
from public.players
where battle_xp is not null        -- set only by a replayed fight
order by experience desc;
```

### Pub Brawl's stools (`20261228130000`, `20261228130100`)

`20261228130000_pvp_stool_heartbeat.sql` gives every stool in the queue a time it
was last seen, and stands up one unseen for five minutes before anybody is paired
with it. `20261228130100_pvp_invite_gives_up_the_stool.sql` takes both players off
the queue when a friend's invite is taken up. Both go in with the rest, in filename
order.

They need no order with the client or the functions, and no function is redeployed
for them. The client that ships with them already gives its stool up as the page
closes, so before they are applied only a page that died without a word leaves one
behind. After them, a tab still on an older bundle asks nothing while it is hidden:
its stool goes after five minutes and it says so when the player comes back.

No stored match, rating or replay is touched. Existing rows get the time of the
migration, so a stool left behind long ago goes five minutes after it. The check:

```sql
select exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'pvp_queue' and column_name = 'seen_at') as heartbeat,
       position('seen_at' in pg_get_functiondef('private.pvp_timeout_due()'::regprocedure)) > 0 as clock,
       position('pvp_queue' in pg_get_functiondef('public.pvp_open_direct(jsonb)'::regprocedure)) > 0 as invite;
```

### Whose night it is (`20261228160000_replay_open_says_whose.sql`)

`replay_open` gains one field, `mine`: whether the night is the caller's own. The
page then stops offering the star and the share to a player who can only watch.
`replay_mine` gains the same field on each row, so a brawl's second seat no longer
sees the first seat's star and share as their own. It touches no stored row, the
grants are as they were, and the client may go out before or after it: without the
field the controls and the marks stay up for everybody and a refused press says
whose they are. It needs no function deploy of its own, since `replay` passes the
answers on. It is safe to run again. The check (both true):

```sql
select position('''mine''' in pg_get_functiondef('public.replay_open(uuid, text)'::regprocedure)) > 0 as says_whose,
       position('''mine''' in pg_get_functiondef('public.replay_mine()'::regprocedure)) > 0 as list_says_whose;
```

The same change does want `replay` redeployed: its copy of
`src/lib/replay/codec.js` decides which nights are kept, and one deployed before
that file learned house nights refuses every fight the server dealt (it plays
back from the result and is then gone).

### Repeats in a pack pay (`20261228150000_pack_repeats_pay.sql`)

Redefines `settle_pack_open` and adds a nullable column, `pack_receipts.bonus`.
A card the account already holds by its starting deck or its accepted save now
sells back the first time a pack deals it, as the page shows it; before, the
server called it new and paid nothing. It touches no stored row, no function
redeploys with it, and the client may go out before or after it: against the
older function a pack answers as it does today. It needs
`20261215200000_server_save_economy.sql` in before it, which filename order gives,
The check:

```sql
select position('ownedCards' in pg_get_functiondef('public.settle_pack_open(text, text)'::regprocedure)) > 0 as repeats_pay,
       has_function_privilege('anon', 'public.settle_pack_open(text, text)', 'execute') as anon_can_open;
```

`t` and `f`.

### Cloud saves and the server-side rank (`20261023000000_cloud_saves_and_rank.sql`)

This migration moves each player's progress onto their account and ranks the
leaderboard on the server. It is at or before the deploy script's baseline, so
the script never applies it: a project built from `bootstrap.sql` has it, and an
older one had it applied by hand with the others. **The client may be deployed
before or after it**: the app checks for the new functions at sign-in and, while
they are missing, behaves exactly as before —
progress stays on the device, Settings → Account says *Saved on this device
only*, and the leaderboard uses the old view.

What it creates:

| Object | What it is for |
| --- | --- |
| `player_saves` | One save per account (`save jsonb`, `rev`, `updated_at`). RLS on with no policies, and no privilege of any kind for `anon` or `authenticated`: clients reach it only through the two functions below. Rows go with the account (`ON DELETE CASCADE`). |
| `get_player_save()` | The caller's save as `{rev, save, updated_at}` (`rev` 0 and `save` null when there is none). `SECURITY DEFINER`, acts on `auth.uid()`, takes no user id. |
| `put_player_save(p_save, p_base_rev)` | Writes the caller's save only if the stored `rev` still equals `p_base_rev` (0 for a first save), returning the new rev; otherwise writes nothing and returns `ok: false` with the current rev. Saves over 64 KiB are refused (HTTP 413). |
| `player_trophies(wins, experience, best_win_streak)` | The trophy formula, the same one `calculateTrophies` uses in `src/components/Leaderboard.jsx`. |
| `leaderboard_trophies` (view) | The board in trophy order, each row's rank among all players, and `is_me` for the caller's own row. `SELECT` for `authenticated` only. |
| `get_my_rank()` | The caller's rank among every player (1 + the number with strictly more trophies), with the stats it was counted from. |

The two save functions have been redefined twice since (`20261215200000` and
`20261222120000`): the table says what they did when they were made, and part
C's table, the limits below and the next section say what they do now.

The old `leaderboard` view is left as it was, because the client already
released decides its "50+" from that view's wins ordering. Once no deployed
client reads it, it can be dropped.

`20261024000000_board_trophies_index.sql` follows it: `players.board_trophies`
is the same formula as a stored generated column with an index, and the view
and `get_my_rank()` read that instead of computing every player's trophies on
every call (at 200,000 players the board went from about 470 ms to about
1 ms, and the rank from about 480 ms to about 11 ms, with the same answers).
Adding the column rewrites `players` once under an exclusive lock, so on a
large table apply it outside busy hours. The client needs no change.

Supabase's security advisor will list two of these, both deliberate:
`player_saves` as "RLS enabled, no policy" (there is meant to be no direct
access at all), and `leaderboard_trophies` as a security-definer view, as it
already lists `leaderboard` — definer rights are what let it rank across
every player while exposing only the ranking columns. Leave both as they are:
no client role holds any privilege on `player_saves`, so the missing policy is
the design, not a gap, and as a `security_invoker` view the board would shrink
to the caller's own row (`players` lets each player read only their own). The
full list of deliberate findings is in step 7 of section 4.

Before applying anything, replay the whole chain against a scratch PostgreSQL 16 — the
CI `migrations` job does the same, and it asserts the grants and the
behaviour (own row only, compare-and-swap, the size cap, ties sharing a rank):

```bash
DATABASE_URL=postgres://user:pass@localhost:5432/scratch scripts/check-migrations.sh
```

`scripts/check-bootstrap.sh` runs the same way against the same server and
checks `bootstrap.sql` (see "Apply the schema").

Once it is applied, sign in and open Settings: *Saved to your account · <time>*
means the device has sent its save. On a second browser or device, the same
account should load that progress (with a "Save loaded from your account"
notice) and keep its gem balance rather than re-crediting past purchases.

How the client uses it (`src/lib/cloudSave.js`): at sign-in it reads the
account's save before the gem reconcile, then either sends this device's save,
takes the account's, or — when both have moved on — keeps the one with more
progress and keeps the other on the device, where Settings offers to switch to
it. A device that has only fallen behind takes the account's save: the
calendar's own changes (a new day's challenge counters, a new season's pass)
do not count as moving on. Changes are sent a few seconds after the last one,
and at once when the tab is hidden or the page is closed (a battle abandoned
by closing it included). Every write is a compare-and-swap, so a device that
is behind is refused, reads the account's save again and decides again,
rather than overwriting another device's progress.

Two limits worth knowing:

- The save is the client's own state, but the server no longer stores it as
  sent. Since `20261215200000` `put_player_save` cuts every upload after an
  account's first (which is the baseline, B10) down to what the server's own
  ledgers explain (battles, verified fights, purchases, daily grants, pack
  receipts), and `20261222120000` adds a daily allowance for the gains no ledger
  knows (the next two sections); what it cuts is logged in `save_tamper_log`.
  Paid gems are still minted only by the payment webhooks
  (Stripe's and CCBill's), in `user_gems`; the earned gems in a save are held to
  the ledgers and the allowance, not proved. Besides that correction the server
  reads the save for two deck checks, both believing it only so far: Pub Brawl's,
  as far as the account's age allows (`supabase/functions/_shared/pvpOwnership.js`),
  and `verify-house-reward`'s, which lets a player's side of a house or ladder
  fight hold the starter cards and the cards the save names. The server charges
  the gems of a shortcut (`buy_convenience`) and of a Coin Doubler day
  (`extend_coin_doubler`, 25 gems from bought gems); the other spends, such as
  the Battle Pass's Premium unlock, are recorded only in the save.
- The gem re-credit on a fresh browser is closed for an account once its
  save row exists. An account that has never synced (its first sign-in after
  this migration lands, on a fresh browser) still reconciles against a mark
  of 0, as before. `20261222120000` settles the gem books on the account for
  the saves that reach it, which is what stops a second device crediting old
  purchases again, and a server without it hands back a stale mark that the
  client corrects (`CLAUDE.md`, Cloud save).

To turn the feature off again, drop `get_player_save` and `put_player_save`:
clients fall back to local-only saves at their next sign-in, and the rows in
`player_saves` stay where they are.

### Keep what players earn on their account (`20261222120000_save_allowance.sql`)

**Apply this before opening the gem shop for real money.** The client may be
deployed before or after it.

`20261215200000_server_save_economy.sql` corrects every uploaded save after an
account's first to what the server's own ledgers can explain. They know
battles, purchases, daily grants and pack receipts, but not Battle Pass tiles,
challenges, level and plaque rewards, achievements or card stars, so all of
those are missing from the account's copy. The client keeps them on the device
that earned them; a second device never sees them, and a lost or cleared device
loses them.

This migration lets the account keep them:

- **A daily allowance per account** (`economy_allowance()`: 100,000 coins,
  1,500 gems, 25,000 XP, 500 of each pack, 20 cards) for gains the ledgers
  cannot explain, set above every reward in the game put together. An honest
  player never meets it. After an account's first save, a typed-in balance gets
  at most one day's worth a day, where the rule before gave it nothing: that is
  the price of keeping honest rewards, and the reason nothing worth money may be
  granted from a save alone. The first save is not held to it: it is the
  baseline the allowance is measured from, and the file's header says "a new
  account's first save is taken as it is", up to a ceiling for each field (B10).
- **Gem books that follow the save.** Purchases, shortcut charges, refunds and
  disputes are settled once, on the account, and `get_player_save()` /
  `put_player_save()` answer `gems_settled: true`. Before it, a chargeback's
  debt was forgotten as soon as a second device played, and a refunded buyer
  could keep the gems.
- **`writes`**: the last upload from each sign-in, which is how a device knows
  that a save it sent as the page closed did arrive.

What it does not do: rewards the account already lost since 20261215200000 are
not in the database, so it cannot bring them back. A device that still holds
them sends them up at its next save.

Refusals over the allowance are logged in `save_tamper_log` with the reason
`allowance`. Read those rather than the older `economy` rows, which that
migration also wrote for ordinary rewards.

`scripts/check-migrations.sh` replays it on a scratch PostgreSQL 16 and asserts
the behaviour above, forged balances included.

First look at how the sales stand:

```sql
SELECT status, count(*) FROM public.purchases GROUP BY 1;
```

Nothing has to be 0. The file's one-time update folds the gems bought since each
wallet's mark into the gem books of the accounts that have a `user_gems` row, so
a `completed` sale is counted. What it leaves alone is a refund or reversal from
before it ran (`refunded` or `disputed`): nothing says whether the save had
counted it, and counting it twice would be worse. Gems refunded before this
migration are therefore only taken back once the device that bought them opens
the game again, and a count of those above 0 is what to weigh before going on.

To apply it, paste the whole file into the SQL editor and run it once, or use
`npm run deploy:supabase -- --dry-run` and then the same without `--dry-run`
(it needs `SUPABASE_ACCESS_TOKEN`); the script applies it with the rest of the
30, after `20261215200000`, which it alters (part C). `.github/workflows/deploy-supabase.yml`
does the latter on a merge to `main`, but only once GitHub Actions can run on
the account. Running the file again changes nothing in the catalogue. It has
three revisions in git, and a project that already holds an earlier text keeps
it: B3b checks.

To check it worked: earn a level-up reward on one device, wait for *Saved to
your account* in Settings, and sign in on another. The reward should be there.

### Deploy the Edge Functions

Part D of the wave runbook has the full table and commands: which of the thirteen
functions needs what, and which take `--no-verify-jwt`. The standing rules:

- `supabase/config.toml` sets `verify_jwt = false` for `stripe-webhook`,
  `ccbill-webhook`, `pvp-timeout` and `replay-prune`, which authenticate by a
  signature, a digest or the cron secret rather than a Supabase JWT. Every other
  function keeps JWT verification. Where the CLI honours that file the flag is
  not needed, but passing `--no-verify-jwt` for those four does no harm.
- `npm run deploy:supabase -- --no-migrations` deploys all of them
  (`supabase functions deploy --project-ref <ref> --use-api`).
- `booth-remark` is the optional booth commentator: JWT stays on, and without
  `GEMINI_API_KEY` it answers `{ line: null }`, so the battle log stays on its
  canned lines. The game asks it only when built with `VITE_BOOTH_AI=1`, and
  `npm run deploy:supabase` deploys it with the rest (it deploys every
  directory), which changes nothing until both are set. It has never been run
  against the real model. Before switching it on: check that `BOOTH_MODEL`
  (`boothGuard.js`) is a model a new Google project may call and that 50 output
  tokens leave room for a line after any thinking it does; put a daily cap on
  calls per account and in all (the function only spaces them 1.5 s apart, per
  server instance) and a hard budget on the Google project; and read Google's
  use policy on sexual content, which is what the brief asks for.
- Deploy the migrations **before** the functions. The Stripe webhook calls
  `restore_gem_purchase`, which only exists once `20260905000000` (narrowed by
  `20260912000000`) has been applied; deployed first, it fails every won-dispute
  event until the database catches up. The same rule is why part C comes before
  part D.
- Five server modules import from `src/`: `_shared/pvp.ts` (every `pvp-*`
  function), `_shared/pvpOwnership.js` (the deck-ownership check),
  `replay/guards.js` (`replay`), `verify-house-reward/index.ts` and
  `booth-remark/boothGuard.js` (the booth's prompt and line filter). A function
  runs the engine, deck rules, clock constants, replay codec, daily-reward and
  login-streak tables, season list, house events and rules, and house fight
  engine and deals that were in the tree when it was last deployed, so a change
  to any of those files reaches players only once the functions are
  redeployed. List the direct imports with
  `grep -rnE "from ['\"](\.\./)+src/" supabase/functions --include=*.ts --include=*.js | grep -v '\.test\.js'`;
  each pulls in more (the engine reaches `src/components/GameBoard/turn.js`,
  `src/utils/battleUtils.js`, `src/lib/arrivals.js`, `src/lib/fatigue.js` and
  others), and a change to any of those counts too.
- The workflow (part A) starts for exactly forty-six of those `src/` files, the
  whole of what the functions bundle, and `src/utils/deployScripts.test.js`
  fails the unit run, naming the file, when a function starts importing a
  `src/` file that list lacks. While Actions runs, a merge that changes one of
  them therefore redeploys all thirteen functions (after `migrate`, which has
  nothing to apply). While Actions is locked, nothing does: run
  `npm run deploy:supabase -- --no-migrations` by hand after such a merge, and
  say so in the merge note, because the web client goes live from the same
  merge and a player meets the new rules in the browser while the server still
  runs the old ones: a night saved by the new client is walked again by the
  server's old copy and refused with `hash` (or `incompatible` when the version
  differs), and a fight the new client dealt and played is replayed on
  `verify-house-reward`'s old copy of the house engine, which can refuse it. A
  change to `src/` that the functions do not import, a card's art or a screen,
  starts nothing and needs nothing.
- Deploy the functions with the client, and bump `ENGINE_VERSION`
  (`src/lib/combat/engine.js`) if the rules of play changed for an input that
  an existing replay holds; an additive export needs no bump, and the SQL
  `replay_put` checks the same literal version, so a bump takes a migration.

The Stripe webhook needs seven Stripe events, not three — the full list, and why
each one matters, is in step 3 of section 2.

### Set Edge Function secrets

Part E of the wave runbook has the full table, including what happens when each
is missing. The standing set:

Dashboard → Edge Functions → Secrets (or `npx supabase secrets set KEY=value`):

| Secret | Where it comes from |
| --- | --- |
| `STRIPE_SECRET_KEY` | Stripe → Developers → API keys (the live secret key) |
| `STRIPE_WEBHOOK_SECRET` | created in step 3 of section 2 (the endpoint's signing secret) |
| `PAYMENT_PROVIDER` | `stripe` only while Stripe is selling; see part E |
| `SUPABASE_URL` | Settings → API (hosted functions get it by default) |
| `SUPABASE_ANON_KEY` | Settings → API (hosted functions get it by default) |
| `SUPABASE_SERVICE_ROLE_KEY` | Settings → API — **never** expose client-side |
| `ALLOWED_ORIGIN` | the exact origin players load the game from, with no path and no trailing slash, e.g. `https://terribleteddies.vercel.app`; part E says how it is compared |
| `DENO_ENV` | `production` |
| `GEMINI_API_KEY` | optional. Google AI Studio key for `booth-remark` only. Never prefix with `VITE_`, never put it in the client bundle, never pass it in a query string. Unset, the booth stays canned. |
| `PVP_CRON_SECRET` | a random value, made once and also stored in Vault; do not set it again while the clock runs (part D) |

`SUPABASE_SERVICE_ROLE_KEY` is used by `create-checkout-session` as well as the
webhook: it records each account's open Starter Gem Pack checkout in
`checkout_holds` (`20261023000100`), a table no client role can touch.
`verify-house-reward` uses it too, to lock a deal and to pay a replayed fight
through two functions no player can call (`lock_reward_deal` and
`apply_verified_house_reward`). Hosted edge functions are given it by default.

### Auth: Site URL, redirect URLs and email (password reset)

"Forgot password?" on the sign-in screen asks Supabase to email a reset link
that comes back to the site the player asked from (`redirectTo` is the page's
own origin). Supabase only sends a player back to an address on its
allow-list; a link for any other address lands on the Site URL instead, and a
site that is on neither never sees the link work. Dashboard → Authentication →
URL Configuration:

1. **Site URL**: the production origin, e.g. `https://terribleteddies.vercel.app`
   (no path), the same origin as `ALLOWED_ORIGIN`. Sign-up confirmation links
   use it too.
2. **Redirect URLs**: add every origin the game is served from, each with
   `/**` so the exact page does not matter: the production origin
   (`https://terribleteddies.vercel.app/**`), any preview or staging domain (Vercel
   previews: `https://*-<your-team>.vercel.app/**`), and
   `http://localhost:8080/**` for `npm run dev`.
3. **Email template** (Authentication's email templates, "Reset Password"):
   keep the default `{{ .ConfirmationURL }}` link. It returns with the session in the
   URL's fragment, which is what the app reads (supabase-js's default,
   implicit flow); a template built on `{{ .TokenHash }}` needs code this app
   does not have. Moving to the PKCE flow is an open decision, with a cost for
   exactly this step: see "Product decisions".
4. **SMTP** (Authentication's SMTP settings): set up your own sender
   before launch. Supabase's built-in one is for trying things out and sends
   only a few emails an hour for the whole project, so most players' reset
   (and sign-up) emails would never go out.

The game's side of it: the reset form tells the player the same thing whether
or not the address has an account, and waits a minute before it offers to
send again (Supabase's default per-address interval). The link opens a "Set a
New Password" screen; an expired or already-used link says so and offers a new
one. To smoke-test: ask for a reset on the live site, open the email's link,
set a new password, sign out, and sign in with it.

---

## 2. Stripe

Stripe's rules ban this game's explicit content (`docs/payments-ccbill.md`), so
this section matters only for as long as Stripe is selling. The checkout function
is shut unless the `PAYMENT_PROVIDER` secret is `stripe`, and the shop shows
Stripe only while `VITE_PAYMENT_PROVIDER` is `stripe`. The webhook below is
deliberately not gated: a payment already taken, and its refund or dispute, are
settled whatever the shop is selling.

1. Use **live** keys for real revenue (test keys for staging).
2. The gem bundles and their prices are defined **server-side** in
   `supabase/functions/create-checkout-session/index.ts` and re-validated in
   `stripe-webhook/index.ts`. Prices cannot be tampered from the client. Four
   tables must agree: `GEM_BUNDLES` in both edge functions, `GEM_BUNDLES` in
   `src/components/Shop.jsx` (what the tiles show) and `BUNDLE_PRICES` in
   `src/utils/purchaseAnalytics.js` (the revenue event's value);
   `src/utils/gemBundles.test.js` fails CI if they drift.
3. Create the webhook endpoint: Stripe → Developers → Webhooks → Add endpoint
   - URL: `https://<project-ref>.supabase.co/functions/v1/stripe-webhook`
   - Events:
     - `checkout.session.completed` — credits gems (fulfillment)
     - `charge.refunded` — claws gems back on a full refund
     - `charge.dispute.created` — claws gems back on a chargeback that actually
       withdrew the funds. A `warning_*` status is an inquiry or retrieval
       request, where Stripe takes nothing, and is deliberately ignored.
     - `charge.dispute.updated` — the escalation path. An inquiry that becomes a
       real chargeback is reported as an UPDATE to the existing dispute, not as
       a second `created`, so without this the gems are never clawed back.
       Only statuses that mean the money is gone (`needs_response`,
       `under_review`, `lost`, `charge_refunded`) reverse; an update to `won`
       does nothing here.
     - `charge.dispute.funds_withdrawn` — the event that says outright that
       Stripe took the money. Reverses on the event type alone, so a dispute
       whose status updates were missed is still clawed back.
     - `charge.dispute.closed` — restores the gems when the dispute is **won**
     - `charge.dispute.funds_reinstated` — restores the gems when Stripe
       returns the money

   The last two are not optional. Without them a reversal is permanent: a
   customer whose dispute we win, or whose bank only ever raised an inquiry,
   keeps paying and loses the gems, and no replay can repair it — fulfillment
   is idempotent on `stripe_session_id` and returns `duplicate` before it
   reaches the credit.
   - Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET`.

   Without the refund/dispute events the fulfillment still works, but a
   refunded or charged-back customer keeps their gems.

---

## 3. Frontend (Vercel)

Set environment variables (Project → Settings → Environment Variables). Part E
of the wave runbook lists the ones a deployment sets, with what happens when
each is missing (the Sentry build settings are under "Platform, growth and
reliability"); the core set:

| Variable | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | Settings → API anon key |
| `VITE_PAYMENT_PROVIDER` | `ccbill`, `stripe`, or unset (the shop says "Gem shop opening soon") |
| `VITE_VAPID_PUBLIC_KEY` | optional: the public half of the push key pair (`docs/PUSH_SETUP.md`); unset, Settings says "Pings are not switched on for this bar yet." |
| `VITE_POSTHOG_KEY` | optional analytics |
| `VITE_SITE_URL` | optional: the site's public address (`https://your-domain.com`), for the link-preview tags |
| `VITE_SUPPORT_EMAIL` | optional: a support address the purchase screens offer, with the checkout reference |
| `VITE_BOOTH_HEAT` | optional: `nasty` selects the rougher booth pool. Unset uses naughty. |
| `VITE_BOOTH_AI` | optional: `1` makes the booth ask `booth-remark` for a line each turn. Leave it unset unless that function is deployed with `GEMINI_API_KEY`. Unset, nothing is sent and the booth stays canned. |

`VITE_SITE_URL` is what makes a shared link show its picture: Open Graph and X
need absolute URLs, so the build writes `og:url`, `og:image` (with its size
and alt text) and `twitter:image` from it (`vite.config.js`, `src/lib/siteMeta.js`).
The address comes from `VITE_SITE_URL` if it is set, else from the project's
production domain on Vercel (`VERCEL_PROJECT_PRODUCTION_URL`), else it is
`https://terribleteddies.vercel.app`; the tags are never left out. A value that
is set but is not an absolute `http(s)` URL fails the build. The image itself is
`public/og-image.jpg`, drawn from the game's own stylesheet and card art by
`npm run art:og`; the app icons come from `npm run art:icons`.

`VITE_SUPPORT_EMAIL` is optional too: set, the purchase screens offer a
`mailto:` carrying the checkout reference (the Stripe session or the CCBill
transaction); unset, they offer none.

`vercel.json` serves `/assets/` for a year as immutable (the file names carry a
hash) and serves the page itself (`/` and `/index.html`) and the service worker
(`/sw.js`) `no-cache`, so a returning visitor's next page load fetches the new
bundle and only a tab that was already open keeps the old one (part A). A name
under `/assets/`, `/cards/` or `/sounds/` that the deploy does not hold is answered
by `api/missing-asset.js` (404, never stored). The build
fails when the age-gate entry chunk is over its gzip budget (`docs/LOCAL_CI.md`,
"What the build checks"), so a deploy cannot ship a heavier first paint than the
budget allows.

Then deploy (`vercel.json` already configures the SPA build/rewrites):

```bash
vercel --prod
```

Point `ALLOWED_ORIGIN` (Supabase secret) at the deployed domain.

---

## 4. Post-deploy smoke test

1. Sign up / log in (Supabase Auth).
2. Play a battle to completion — coins/XP update and persist on refresh.
3. Buy the smallest gem bundle with a **real card** (or a test card on test
   keys), through whichever processor is open (`docs/payments-ccbill.md`
   section 6 for CCBill). Confirm: redirect to the processor → return to the app
   → gems credited within ~a minute (the webhook fired). The return screen says
   "Checking your payment", then "Payment confirmed" with the gem count, or
   "Still waiting on" the processor after about ten minutes of checking. Check
   `purchases` and `user_gems` rows in the DB.
4. Spend gems (Battle Pass premium), refresh — gems are **not** restored
   (the high-water-mark reconciliation holds).
   Then sign in to the same account in a private window: the progress loads
   from the account, and the gem count matches the first window's rather than
   adding the purchase again (needs `20261023000000`; see section 1).
5. Buy the **Starter Gem Pack** once on an account (a test card on test
   keys), then open the Shop again: the offer shows *Claimed* ("One per
   account, and you've had yours.") with no Buy button. A Shop that was
   already open meets `409 already_purchased` from `create-checkout-session`
   instead, shown as "Already claimed". A second payment that got through
   anyway is refunded in full in Stripe and recorded in `purchases` as
   `refunded_duplicate`, with no gems (needs `20261023000100`; see the
   security model below).
6. Reset a password end to end, as in section 1: ask for a reset on the live
   site, open the email's link, set a new password, sign out, and sign in
   with it.
7. Run `get_advisors` (security) on the project — expect no RLS gaps on
   `players` / `user_gems` / `purchases` and no `function_search_path_mutable`
   warnings (every `SECURITY DEFINER` function now pins its search_path).
   Expect these findings, all deliberate: "RLS enabled, no policy" on
   `rate_limits`, `player_saves` and `checkout_holds` (each is reached only
   through `SECURITY DEFINER` functions or the service role, and no client
   role holds any privilege on it) and on the other tables built that way: the
   Pub Brawl, replay and pack tables, and the economy's own (`reward_tickets`,
   `coin_grant_state`, `timed_coin_grants`, `coin_doubler_spans`,
   `economy_wallet`, `economy_mac_key` and `save_tamper_log`, from which every
   client role is revoked); and "security definer view" on
   `leaderboard` and `leaderboard_trophies` (definer rights let them rank
   every player while exposing only the ranking columns). Leave them as they
   are: those tables are meant to be out of every client's reach
   (`checkout_holds` holds each buyer's live Stripe checkout URL), and as
   `security_invoker` views the boards would show each player only their own
   row.
8. If a previous deploy ever shipped the (now-removed) `battle-action` function,
   undeploy it: `npx supabase functions delete battle-action`.
9. Pub Brawl, with two accounts: both join the queue, a match starts, a move and
   an emote go through, and one player leaves; the match ends by forfeit and
   neither account is stuck in the queue. Watch for the Sentry events in part H
   while you do it.
10. Replays, on an account that has just finished a Pub Brawl night: the night is
    saved and offered to Watch; star it, share it, press Stop sharing, and open
    the old link in a private window: it opens as missing. A 51st kept night on
    an account that already holds 50 is refused with "The bar will not keep any
    more nights for you." Do the save
    once from a tab that was open before the deploy, on an account whose nickname
    carries an accent (for example José): the night is saved, not refused, and
    the name on its shelf row has lost the accent (Jose), because the server cuts
    seat names down to what the bar prints and walks the night again under them
    (`supabase/functions/replay/guards.js`).
11. Friends, handles and names, with two accounts that have linked Discord: a
    stranger finds the other by typing the whole handle, and not by a part of
    it; a pal sees both handles. "Take it off the bar" takes a deck down and the
    Download sentence matches what the file holds. Block a pal and the player is
    listed under Blocked, further down; Unblock says the stool (the friendship)
    and the follows do not come back (needs `20261212180000`; against a server
    without it there is no Blocked section). Open an invite link a second time on the account
    that already took it: the toast reads "Invite refused" and "You already
    took that invite." Ask for a gang called House: the notice reads "That name
    is spoken for" (needs `20261212170000`; a test account that is let in has
    met a server without it, and leaves the gang again).
12. Push, if `VITE_VAPID_PUBLIC_KEY` and the `VAPID_*` secrets are set: switch
    pings on in Settings on a real device, trigger a ping, and see it arrive
    (`docs/PUSH_SETUP.md`).
13. A fight paid end to end (needs the economy migrations and
    `verify-house-reward`). Play a house fight to its end on the test account,
    then read its newest tickets (its id is `select id from auth.users where
    email = '<its email>'`):

    ```sql
    select kind, won, counted, coins, xp, proof_hash is not null as replayed, created_at
    from public.reward_tickets
    where user_id = '<that id>'
    order by created_at desc
    limit 3;
    ```

    The newest row says `replayed` true, with the base the database worked out in
    `coins` and `xp` (for a win 25 coins plus 5 for each win in the streak and 50
    XP, for a loss 5 coins and 20 XP), and the account's `players.coins` has
    risen by that many, plus any Coin Doubler or night extra, which
    `claim_verified_fight_bonus` pays after. If `replayed` is false, or there is
    no row, open the browser's network panel and read the answer to the call to
    `verify-house-reward`: `{"ok":false,"reason":...}` with `issue` or `lock`
    usually means a migration of part C is missing. So does a `slow` that never
    clears: it is what the function answers when the apply itself raised, and
    every verified ladder result did until `20261215130000` (the function does
    not log it, and the client keeps the result and sends it again, so it books
    once the migration lands, while its ticket still stands). `deck` is the
    function refusing the cards, and it has more than one cause: a card that
    neither the starter set nor the account's cloud save names (an account with
    no cloud save yet can field starter cards only); a deck of fewer than 5 or
    more than 30 cards, or a card the function's catalogue does not know (or,
    in a house, practice or nightly deal, one it keeps for the house); a ladder
    fight whose saved deck does not resolve to ten known cards; and, when it
    replays a fight, a locked deal naming a card that its own catalogue lacks.

---

## Security model (why it's safe to take money)

- Paid gems are minted **only** server-side by the payment webhooks, never by
  the client or the save (the earned gems in a save are held to the server's
  ledgers and a daily allowance, not proved: see the cloud save bullet below).
  Stripe's `stripe-webhook` verifies the Stripe signature,
  the paid status, the paying user, and re-derives the amount/currency from the
  server bundle table. `ccbill-webhook` verifies CCBill's digest and, in
  production, the sender's address, and its digest is weaker, which is why the
  till stays shut until the go-live gate in `docs/payments-ccbill.md` is met.
  The fulfillment RPC (`fulfill_gem_purchase`) records the purchase and credits
  gems in one transaction, and rejects any authenticated (non-service-role)
  caller.
- Each `checkout.session` credits at most once (UNIQUE `stripe_session_id`),
  atomically — a failed credit rolls the purchase row back, so a Stripe retry
  re-runs cleanly instead of leaving a paid-but-uncredited order. Each payment
  reference credits at most once as well (`purchases_payment_intent_key`,
  `20261212110000`), so one captured CCBill digest buys one credit, not as many
  as there are fresh transaction ids.
- Refunds and chargebacks take back the gems the payment bought
  (`reverse_gem_purchase`); any already spent are recorded on the save as
  owed (`gemDebt`) and taken from the next gems the account receives, bought
  or earned, so a buy → spend → chargeback cannot keep the goods. What the
  reversal actually took is recorded (`purchases.gems_reversed`), and a won
  dispute restores that amount, not the whole bundle; a purchase reversed
  before that column existed restores its whole bundle, as it always did.
- A won dispute puts the gems back (`restore_gem_purchase`), but only for a
  purchase reversed by a dispute — never one we refunded, which would let the
  customer keep both the money and the goods.
- The Starter Gem Pack is one per account, even for a buyer with two
  checkouts open: the checkout function hands back the account's open starter
  session instead of creating a second (`checkout_holds`), and a second paid
  one is never credited — `fulfill_gem_purchase` refuses it and the Stripe
  webhook refunds it in full through Stripe (`refunded_duplicate`). Apply
  `20261023000100_one_starter_per_account.sql` before deploying
  `create-checkout-session`; until then the starter's checkout answers 503
  (nothing is charged) while every other bundle sells as before.
- A house, practice, nightly or ladder fight is dealt by `verify-house-reward`.
  `issue_reward_ticket` draws a seed in the database, `lock_reward_deal`
  (service role only) stores the dealt cards on the ticket, and
  `apply_verified_house_reward` (service role only) pays only after the function
  has replayed the client's action log from that seed to a finished fight, and
  works the coins and XP out from the server's streak, never from the caller's
  numbers. A ticket is paid once (a second proof returns the stored receipt), no
  sooner than 15 seconds after it was dealt, and at most 48 counted wins a UTC
  day. A client that carries no locked deal still takes the older attested path.
- The client-callable sync RPCs (`sync_battle_result`, `sync_player_level`)
  clamp each call (level +2) and are rate limited to 5 calls a minute per
  action. `sync_battle_result` does not read the coin figure it is sent: the
  database works the coins out (the fight formula, at most 1,000 a result,
  doubled only inside a Coin Doubler span the database sold and scaled by a
  night once a period), and it returns before writing for a fight the server
  dealt, which `apply_verified_house_reward` pays alone. It also counts at most
  one result per 20 seconds, and 200 in a 24-hour window that opens at the first
  counted result (`battle_result_gap` and `battle_result_day`, through
  `consume_rate_limit`, so they are not in `check_rate_limit`'s list); a call
  the brakes drop returns silently. For a result with no locked deal that caps a
  scripted client instead of stopping it: it can still climb the public
  leaderboard and bank the formula's coins, up to 200 reported results in a
  window, because the win is still the client's own word. The headers of
  `20261212110200` and `20261222130000` work the numbers out. Paid gems are
  unaffected; they come only from the webhooks. A fight the server dealt is the
  case that cannot be scripted this way, since it is paid only after the replay.
- The cloud save is corrected on the server. `put_player_save` cuts each upload
  after an account's first down to what the account's ledgers explain, plus a
  daily allowance (`economy_allowance()`), keeps the accepted amounts with an
  HMAC under a key in `economy_mac_key` that no client role can read, and logs
  what it cut in `save_tamper_log`. An account's first upload is its baseline,
  clamped only to a ceiling for each field, so what a save held before then,
  typed in or earned, is kept (B10). After it, editing a save raises coins, gems,
  cards, XP and packs by at most a day's allowance a day, and bought gems live
  in `user_gems`, which no save write touches. The daily, morning and night
  coin grants and the Coin Doubler are database rows (`timed_coin_grants`,
  `coin_doubler_spans`), claimed with no amount in the call
  (`claim_daily_bonus`, `claim_morning_bonus`, `claim_verified_fight_bonus`,
  `extend_coin_doubler`).
- The rate limiter's `check_rate_limit` accepts only actions the system uses
  (`checkout`, `battle_result`, `level_sync`, the platform actions
  `admin_stats`, `activity_ping`, `match_log`, `data_export` and
  `data_delete`, and the pack actions `pack_open`, `convenience` and
  `pack_win`), so it cannot be used to write unlimited rows. The other
  limits write their number where they are used, through `consume_rate_limit`:
  house titles, retention marks, party doors, reward tickets, the two
  battle-result brakes, the cloud save's `player_save` (30 a minute), Pub
  Brawl's `pvp_queue`, `pvp_action`, `pvp_invite` and `pvp_emote` (through
  `pvp_rate`), and the replay buckets `replay_save` and `replay_keep` (through
  `replay_throttle`); each is one `rate_limits` row per account and action.
- Pub Brawl decides who may field a card from the pack ledger (`pack_owned`,
  which no client role can write) and only half believes the save, as far as
  the account's age allows (`pvpOwnership.js`); a failed read is a retryable
  server error, never a refusal.
- Spending gems can't be undone by re-reading the server balance:
  `reconcileServerGems` credits only purchases above a high-water mark. A
  server total that moves *down* is a refund or chargeback reversal: it is
  taken from the spendable balance (floored at 0) and what the balance cannot
  cover is owed (`gemDebt`), so the clawback lands. The one fall it does not
  treat so is one that matches Shortcut charges the page has already taken and
  not yet had a receipt for. A balance read for another account than the save's
  owner is dropped, so a shared device cannot carry one player's purchases into
  the next player's save.
- The leaderboard reads a view exposing only ranking columns; direct `players`
  reads are restricted to the owner's own row.

## Platform, growth and reliability

`supabase/migrations/20261107150000_platform_growth.sql` is at or before the
deploy script's baseline, so the script never applies it. A project built from
`bootstrap.sql` has it; an older project had it applied by hand (check:
`select to_regclass('public.admins')` is not null).
Then, in the SQL editor, as the database owner, add yourself to the staff desk.
Nothing in the client can do this:

```sql
insert into public.admins (user_id)
select id from auth.users where email = 'you@example.com';
```

Open `https://terribleteddies.vercel.app/admin` after signing in. The page
shows four counts: accounts, players seen in the last day, matches today, and
matches all time. It does not list people.

Optional environment variables, set in the Vercel project and rebuilt:

| Variable | What it does |
| --- | --- |
| `VITE_SENTRY_DSN` | Loads Sentry in a production build, and only after the age door has let the device in; a device that was turned away, or has not answered, never reports, and the legal pages never report. Unset, the SDK is never downloaded and nothing is sent. A device that refused analytics, or has not chosen, sends crash reports only: no performance traces (a 5% sample of loads for a device that allowed analytics) and no count of visits. The Privacy page's crash-report paragraphs appear only in a production build with this set, and say Sentry also sees the visitor's IP address and browser type. After a deploy, load the site once past the door with `?tt-sentry-test=1` to send one deliberate test error. |
| `VITE_SENTRY_ENVIRONMENT` | Optional. Overrides `VERCEL_ENV` on events (`production` or `preview`). |
| `VITE_SENTRY_RELEASE` | Optional. Overrides `terrible-teddies@<VERCEL_GIT_COMMIT_SHA>` (empty off Vercel). |
| `SENTRY_AUTH_TOKEN` | Build only. When set, `@sentry/vite-plugin` uploads source maps. Never prefix with `VITE_` and never commit it. Unset, the build makes no Sentry request. |
| `SENTRY_ORG` | Build, optional. Defaults to `matrix-monster` (the org on `us.sentry.io`). |
| `SENTRY_PROJECT` | Build, optional. Defaults to `terrible-teddies`. Set this to the project slug once the project exists. |
| `SENTRY_URL` | Build, optional. Defaults to `https://us.sentry.io`. |
| `VITE_PRODUCT_ANALYTICS` | `1` records match, pack, shop and funnel events. Needs `VITE_POSTHOG_KEY` and the cookie notice. Unset or `off` records nothing. |
| `VITE_PAYMENT_PROVIDER`, `VITE_VAPID_PUBLIC_KEY`, `VITE_SITE_URL`, `VITE_SUPPORT_EMAIL` | See section 3 and part E. |

Source maps are built with `sourcemap: 'hidden'`. The browser is not told
where they are, and they are not left in `dist/` (moved to `sourcemaps/`,
which is gitignored, or dropped by the uploader). A build with
`SENTRY_AUTH_TOKEN` set uploads them to the `matrix-monster` org and then
removes them from the output. The app runs without that token; stacks stay
minified until the project exists and the token is set in Vercel.

Players download their account or delete it from Settings. The download
(`export_my_data`) returns every table that points at the account, the
economy's coin grants and accepted amounts included (`rewards.coin_grants` and
`rewards.server_economy`); a CI guard fails if a new one is neither exported nor
deliberately left out (the push debounce and hourly counters, the Pub Brawl view
counters and `save_tamper_log`, the house's own record of what it corrected).
Deletion removes
the auth user, the profile, the cloud save, and the account's Pub Brawl seats,
queue row, invites, move log and ladder rival references, and renames its public
slip names to "A former regular". Purchase rows stay, with the account taken off
them. The display name used in a match stays inside that match's stored record
and inside any replay an opponent saved.
