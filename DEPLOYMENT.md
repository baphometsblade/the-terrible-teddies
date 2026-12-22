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
| Edge functions | `supabase/functions/` | The same script and workflow, or `npx supabase functions deploy <name>` | Same. The Pub Brawl and replay functions bundle files from `src/` (engine, deck rules, replay codec, season catalog), so a change there is a function change. The workflow starts for thirty of those `src/` files (part A); a script run by hand always deploys all eleven. |
| Function secrets | none, never in git | Dashboard, Edge Functions, Secrets, or `npx supabase secrets set` | By hand. |
| Pub Brawl clock | `supabase/ops/pub_brawl_schedule.sql` | The SQL editor, once per project | By hand. |

Contents: [Taking the December 2026 hardening wave live](#taking-the-december-2026-hardening-wave-live),
[Security actions that are the owner's alone](#security-actions-that-are-the-owners-alone),
then the standing reference: 1. Supabase project, 2. Stripe, 3. Frontend
(Vercel), 4. Post-deploy smoke test, Security model, Platform, growth and
reliability.

---

## Taking the December 2026 hardening wave live

The wave is every change after `e3045d55`, the commit `main` was on before it.
It adds 21 migrations (`20261212100000` to `20261212180000`; eight of them have
an earlier text in git, and B3b checks that the project does not hold one of the
five where it matters), changes eight of the eleven Edge Functions, adds secrets
and variables, and ships a client written against the new database. Two facts
shape the whole runbook. The client
reaches players at the merge and the database and functions do not, and a
browser keeps the bundle it already has for days. So an old client will meet the
new server, and a new client can meet the old one. Part A says what each meeting
looks like. The rest says how to avoid the bad one.

This is written for someone with the Supabase dashboard, the Vercel dashboard,
GitHub and a terminal on this repository. It needs no code changes.

### The order

Each line names the part with the detail. Parts are lettered so they do not
collide with the numbered sections below.

1. Find out three things only you can see (part A): whether GitHub Actions runs
   for this account, whether Stripe is selling today, and whether Vercel builds
   `main` by itself.
2. Run the probes (part B). They only read. Stop if the duplicate-reference
   query returns a row, if an older migration is missing from the project, or if
   the dry-run lists files other than part C expects. B3b answers what the
   dry-run cannot: whether the project already holds an earlier text of one of
   the five files that were rewritten in place and whose earlier text does
   something different. The script applies a file only when the project's
   history does not list its name, so an earlier text stays for good unless you
   replace it by hand before step 6 (B3b says how).
3. Look at the counts the migrations will delete or rewrite (part B), decide
   they are what you expect, and look at the project's backups (part G). Those
   deletions cannot be undone.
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
6. Apply the migrations (part C). Verify them (part F, stage 1).
7. Deploy the functions (part D). Verify them (part F, stage 2).
8. Schedule the Pub Brawl clock where part D says to (its steps 3 and 4). Verify
   it (part F, stage 3).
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
one of thirty files under `src/`, and from the Actions tab's "Run workflow"
button. The thirty are the files the functions bundle when they deploy (the
match engine and the card tables it deals from, the Pub Brawl views, lines and
timing, the replay codec, the daily reward table, the login streak and the
season catalogue); the list is the workflow's `on.push.paths`, and
`src/utils/deployScripts.test.js` fails the unit run, naming the file, when a
function imports a `src/` file that list lacks. A change to the interface alone
starts nothing, and neither does anything under `supabase/ops/` or
`supabase/bootstrap.sql`. This merge changes migrations, functions, the script,
the workflow and some of those `src/` files, so it starts the workflow. The run
applies every migration the project has not recorded, in filename order (job
`migrate`), and then, only if that succeeded, redeploys all eleven functions
(job `functions`), with whatever secrets exist at that moment. If one migration
fails, the files before it stay applied, the functions job does not start, and
the project is left on the old functions over a partly migrated database (row 4
of the table below, less complete). Nothing tells you but the run, so read it.

**A redeploy is a no-op only when the project already matches `main`.** The
workflow compares nothing: the `functions` job deploys all eleven every time,
and the `migrate` job applies every file the project's history does not list. A
run started a week from now by a `src/` file is harmless only if the deployed
functions already equal `main`. If any of this wave's function changes are
still undeployed when it starts, that run deploys them unattended, with
whatever secrets exist at that moment, and the one that hurts is
`create-checkout-session`: its new version answers "Gem shop opening soon"
unless `PAYMENT_PROVIDER` is `stripe`, so a Stripe till that was selling
stops. Finish the wave by hand before the merge, or merge knowing the run will
finish it.

`docs/LOCAL_CI.md` records GitHub Actions as locked over a billing issue on this
account. A locked account starts no run, and nothing reaches Supabase until you
run the script yourself. Do not rely on that: if billing has been fixed since,
the paragraphs above are what happens at the merge. Either way, do parts B to F
before merging. With Actions working, its run on the merge then finds every
migration already recorded, skips them, and redeploys the functions you
deployed a few minutes earlier. While it stays locked, a later change to one of
the thirty `src/` files reaches the functions only when you run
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

**What a player sees in each state.** Browsers keep the bundle they have: an
open tab, an installed home-screen copy and a service worker can all hold an
old one for days. A tab that asks for a chunk the new deploy no longer has gets
the dialog's "Reload game", and the game also reloads itself, at most once a
minute, never on the battle, deck or Pub Brawl table screens (a reload there
would lose the battle or the match) and never while the browser is offline
(`src/lib/chunkRecovery.js`). Plan for both bundles being live at once.

| State, and how you get there | What a player sees | Verdict |
| --- | --- | --- |
| 1. New client, old database. You merged before part C. | Settings, "Take it off the bar": "This server cannot take a deck down yet. Yours is still on the bar." and nothing comes down (`150000`). Download my data: the sentence above the button promises the whole export, the old server returns only the profile, save, gems and payments, and the line after the download names what is missing (`150300`). Friends: a handle of 25 to 32 characters finds nobody, "Nobody by that name is in the bar." (`150200`). The line about linked handles says only "Pals can see the handle(s) you link.": the client prints its sentences about strangers and the X handle only when the database holds the `handles_for_pals` flag, which `150200` seeds, so it promises nothing the old `find_players` does not do. There is no Blocked list and no line about lifting a block: the client reads the missing `list_blocked_players` as "no list" and the panel looks as it did (`180000`). Replays: Stop sharing says "The bar could not stop that share." and the night stays shared (`140400`). Nothing crashes. | Avoid. Wrong copy is on screen for the length of the gap. Apply `140400` and `150000` to `150300` before the client or in the same step. `150200` is the one that guards privacy: until it is applied `find_players` still hands both linked handles to anyone who searches, as it did before the wave. |
| 2. Old client (cached bundle), new database and functions. The normal state for days after the client ships. | The Friends search label "A name, or a Discord handle" finds nobody for a partial handle, because a handle now matches only whole, or for a pal (`150200`); suggestion and request rows no longer carry a Discord name, which an old client copes with (no crash). A gang named after the house (The House, Support, Admin) is refused with the server's own sentence, "That name is spoken for" (`170000`). Replay saves from an old client still land, with the nickname cleaned on the server. Pub Brawl moves are unchanged: old clients send intents the new functions accept. A deck the ownership check refuses shows the server's own refusal line; a retryable server error from that check shows the generic line "The queue did not take that." Notification taps from an old service worker only focus the window. | Expected. It fades as bundles refresh. |
| 3. New functions, old database. You deployed part D before part C. | Pub Brawl: every emote answers "slow" (HTTP 429) until `120300`; an invite is filled by the function as before until `120400`; the sweep reports `orphans: 0` until `120000`. Replays: every save answers "server" and stores nothing, so the player is not offered Watch, until `140100` (the function's log then says `replay_throttle missing: apply 20261212140100 before deploying replay`); Stop sharing answers "server" until `140400`. Push: either order is safe. Stripe checkout is shut unless `PAYMENT_PROVIDER` is `stripe`. | Avoid. Part C first. |
| 4. New database, old functions. Between part C and part D, and the one you want to sit in. | No visible change. The old Pub Brawl function's second call, to the invite fill, answers "missing" and is ignored; the old function stores each move's intent, which the new size check refuses only above 2048 bytes (ordinary moves are tens of bytes). The old `replay` function never asks for the save pace, so saves work, uncapped by the function but capped by the database's own star and share limits. | Safe for as long as you like. |

Any other combination is the union of two rows. The unlisted fifth case, a new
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
should already be listed, and the 21 of part C should not be. The dry-run in
part C prints this comparison as `skip` and `would apply` lines. A name listed
here is skipped whatever its text is. So if any of the 21 is listed, someone has
applied it from another checkout or branch, and the script will not touch it
again: for the five files whose earlier text does something different, B3b says
whether the text in the project is the current one. One of the 14 matters to
the client: its refusal of Binder space bought with earned gems relies on
`20261205191100_pack_spend_races`, and without that migration the client
behaves as it did before.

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

**B3. Which of the 21 are already in.** Before part C every row should say
`f`. After part C every row should say `t`. A `t` before you start means
someone applied that file, or something with the same effect, with the script or
by hand: leave it alone, and the dry-run will still list it as `would apply` if
the project's history does not name it (part C says what applying it again
does). Each row asks for something only the file's current text makes true. Five
files (`110100`, `120400`, `150000`, `150200` and `160000`) have an earlier text
that did something different; over it a row says `f`, and a `t` means the
current text is in. B3b says what those earlier texts did, and **it is the check
to run before anything is applied**, because the script never applies a name the
project's history already lists.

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
  ('20261212180000_list_blocked_players', to_regprocedure('public.list_blocked_players()') is not null)
) as m(file, applied)
order by m.file;
```

**B3b. The files that were rewritten in place.** Eight of the 21 have more than
one revision in git. Seven were rewritten in place after they were first
committed (`20261212110100`, `120200`, `120400`, `150000`, `150100`, `150200` and
`160000`), and one was renamed (`170000`, first committed as
`20261212170000_reserved_names_everywhere`). None of the earlier texts was ever
on `main`, so a project holds one only if someone applied it from a branch or
checkout taken while the wave was being built: by the script, by a
`workflow_dispatch` run on another branch, or by hand in the SQL editor. The
script matches by name, so such a project is skipped for good and keeps the
earlier text. For five of the eight the earlier text does something different:

| File | What the earlier text did | What it would look like |
| --- | --- | --- |
| `110100` | `restore_gem_purchase` raised 23502 for a won dispute on a sale whose account had been deleted. | The Stripe webhook answers 500 for that event and Stripe retries it. |
| `120400` | `pvp_open_direct` spent the invite but did not say so in its answer. | With this wave's `pvp-invite` deployed, every accepted invite then calls the invite fill, which answers "missing", and each answer is reported as `pvp-invite-fill`. Players see nothing. |
| `150000` | `unpublish_ghost` took the deck down and left the follows made through its dare code. | Those followers cannot drop them: they sit in "Who you follow" with no code, count against the follower's 40, and keep the deck owner's friends-only and public replays reaching their feed. |
| `150200` | It did not seed the `handles_for_pals` flag. | The Friends panel keeps its short line about handles, although the server now keeps them from strangers. |
| `160000` | `save_push_subscription` refused a sixth endpoint with the reason `capped`. | Settings says "The bar could not keep that subscription." and pings stay off on that browser; the current text makes room by deleting the player's oldest row. |

The other three do the same as their current text, and need nothing. `120200`'s
earlier text differs in its header comment only. `150100`'s wrote the
characters `social_clean_name` strips as raw characters where the current text
writes `\u` escapes; measured on a scratch UTF8 database, the two answer the same
for every code point from U+0001 to U+10FFFF (the surrogates, which Postgres
cannot hold, left out), alone, between two letters, before two and after two.
`170000`'s rename changed a header comment and no function body: a project whose
history lists the old name gets the new one applied by the script, which
re-creates `create_gang` and `publish_ghost` with the same text.

Run this before part C. It reads one history table and, for each of the five,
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
     coalesce(pg_get_functiondef(to_regprocedure('public.save_push_subscription(text,text,text)')) like '%OFFSET v_cap - 1%', false))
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
| `t` | `f` | `f` | The history lists the file but the schema holds none of it, so the file never ran or was undone. The script will skip it for good. | Run the current file by hand, as below. Any other of the 21 that B1 lists and B3 reads `f` is in the same state. |

To replace an earlier text by hand: for each file whose row asks for it, in
filename order, open the current file from your checkout in the SQL editor, put
`begin;` on the line above and `commit;` on the line below, run it, and run B3b
again; `final_text_in` must now say `t`. Each of the five is written to run
again (`CREATE OR REPLACE`, `DROP FUNCTION IF EXISTS` before a `CREATE
FUNCTION`, `ADD COLUMN IF NOT EXISTS`, `INSERT ... ON CONFLICT DO NOTHING`, and
for `160000` two `DELETE`s that find nothing a second time), and no later file
in the wave defines what any of them defines, so nothing puts the earlier text
back.

Measured on a scratch database built with the earlier texts of all eight: each
of the five current files run alone this way changed only its own objects; the
five together left `social_clean_name` and a comment in `set_player_username` as
the earlier `150100` wrote them, which behave the same; and all eight in
filename order made the catalogue (functions with their grants, columns,
indexes, constraints, policies, triggers, table grants and feature flags) equal
to a clean build's, a second run changing nothing. If the project's history and
schema match none of the rows above, stop and ask an engineer. A project that
has applied none of the 21 needs nothing here.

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

**B5. What the migrations will delete or rewrite.** Four migrations change
existing rows, and none of the changes can be undone from SQL. Read the numbers
first. Each query applies the migration's own condition to the rows as they are
now, so it counts what that migration will touch; run again after part C, every
count but `rows_now` says 0. Run them one at a time.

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
result means nothing has ever been bought.

**B7. The Pub Brawl clock and the extensions it needs.**

```sql
select extname from pg_extension where extname in ('pg_cron', 'pg_net', 'supabase_vault') order by 1;
select exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'vault' and p.proname = 'create_secret') as vault_ready;
select jobname, schedule, active from cron.job order by jobname;   -- fails if pg_cron is not enabled
select name from vault.secrets where name in ('tt_pvp_cron_secret', 'tt_functions_url') order by name;
```

Two job rows (`pvp-timeout` and `replay-prune`) and both Vault names mean the
clock was scheduled before, and nothing here needs changing. Do not set
`PVP_CRON_SECRET` again if B8 lists it: a new value would not match the one in
Vault, and a mismatch makes every scheduled call answer 401. If the clock exists
and B8 does not list `PVP_CRON_SECRET`, its calls are failing now; part D says
how to put one new value in both places.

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

**Stop conditions.** B4 returns a row. B2 shows an `f` among its first four
columns and you have not yet filled the gap as B2 says (or `past_economy` is `t`
beside one). B1 shows fewer of the 14 earlier migrations than expected. B3b
shows a row that reads `t t f` or `t f f` and you have not yet run that file's
current text by hand. A count in B5 that you did not expect.

### C. The migrations

All 21 are in `supabase/migrations/`, apply in filename order, and are meant to
be applied once, together. None has a down script. The third column is the
important one: four of them delete or rewrite rows. Eight of the 21 have an
earlier text in git, and for five of them it does something different; the
"Goes with" column says which, and B3b is the check.

| File (`.sql`) | What it does | Deletes or rewrites rows at apply | Goes with |
| --- | --- | --- | --- |
| `20261212100000_presence_policy_grant` | Lets signed-in players run `social_uuid(text)`, which the friends-presence Realtime policy needs. Before it, joining presence failed with "permission denied for function social_uuid". | No. | Friends presence. Tested only against a Realtime stub; watch the Realtime logs after the first real join (part H). |
| `20261212110000_one_purchase_per_payment_reference` | A unique index on `purchases.payment_intent`: one payment reference, one purchase. | No. Refuses, naming up to 20 groups, and changes nothing if duplicates exist (B4). Holds a lock that pauses writes to `purchases` while the index builds. | Before the CCBill till opens. A captured digest is then worth one credit instead of any number; the go-live gate in `docs/payments-ccbill.md` still stands. A second row for one reference fails 23505 and the webhook answers 500. |
| `20261212110100_restore_what_was_reversed` | `purchases.gems_reversed` records what a refund or chargeback actually took, and a won dispute restores that, not the whole bundle. A won dispute on a sale whose account has been deleted (`purchases.user_id` is set to NULL then) is restored too: the sale is marked completed and no gems are credited, since there is no balance to credit. Before this text it raised 23502 and the webhook answered 500. | No. Adds a nullable column; older reversed rows restore the whole bundle as before. | Before the next refund or dispute. The webhooks need no redeploy for it. Rewritten in place: an earlier text in the project's history is skipped for good, and raises that 23502 (B3b). |
| `20261212110200_battle_result_brakes` | `sync_battle_result` counts at most one result per 20 seconds, and 200 in a 24-hour window that opens at the first counted result (up to 400 can land across one boundary); a dropped call returns silently. | No. | The client is unchanged. The result is still the client's own word (see "Product decisions"). |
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
were posted.` Expect 14 `skip` lines and 21 `would apply` lines; each of the 21
that the project's history already lists (B1, B3b) is one more `skip` and one
fewer `would apply`. Anything else is a question to answer first (B1). The real
run prints `apply <file>` per file and `Applied N migration(s).`. It stops at
the first answer that is not a 2xx, so a failure leaves the earlier files
applied and the later ones not; fix the cause and run it again, and it carries
on from the first file the project has not recorded. Each file is sent as one
query, which Postgres runs as a single transaction unless the file manages
transactions itself (none of the 21 does), so a file that fails should leave
nothing of itself behind; B3 shows which are in.

Two traps. Never edit a migration that has been applied anywhere: the script
matches by name, so an edited file is not applied again (seven files of this
wave were rewritten in place while it was built, which is why B3b exists). And
never post a file out of order or twice by hand without checking. The 21 can be
run again together, in filename order: run that way over a scratch database that
already held them, they raised nothing and changed nothing in its catalogue. One
file alone from the middle is not always harmless: `20261212140000` run alone
puts its older `replay_share` back over the one `20261212140100` defines
(checked on a scratch database; `140000` to `140400` run in order restore it),
so repeat a range, not a single file. Each of the other twenty, run alone over a
project holding all 21, changed nothing. Older files cannot be run again at all
(B2).

**The SQL editor instead.** Open each file and paste it whole, in filename
order, with `begin;` on the line above and `commit;` below, so that it lands as
one transaction whatever the editor does (`20261212150200` drops and recreates a
function and must). This does not record the file in the project's migration
history, so a later run of the script will list it as `would apply` and post it
again. The 21 tolerate that, as a range in order (the traps above).
`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f <file>` does the
same from a terminal.

**Optional, after `20261212120200`.** The size check was added `NOT VALID`, so it
guards new rows only. When you want it to cover the old ones too:

```sql
select count(*) from public.pvp_actions where octet_length(intent::text) > 2048;  -- expect 0
alter table public.pvp_actions validate constraint pvp_actions_intent_size;
```

### D. Edge functions and the Pub Brawl clock

Eight functions changed. All eleven are redeployed by the script, and by the
workflow, which is the simplest way; the table is for staging them or for
finding what a function needs.

| Function | Changed | Gateway JWT | Needs first | Secrets it reads |
| --- | --- | --- | --- | --- |
| `pvp-queue`, `pvp-action`, `pvp-invite` | Yes: `_shared/pvp.ts`, the new `_shared/pvpOwnership.js` and shared engine, deck and view files. | On | Migrations `120000` to `120400`, `120400` as its current text (B3b). Also needed, and expected on the project already (B1): `20261110120000_pack_economy` (the `pack_owned` ledger), `20261110130000_pvp_matches` (`pvp_save_of`) and `20261110150000_card_seasons` (`open_card_pack`), which the ownership check reads. | `ALLOWED_ORIGIN` and `DENO_ENV` (browser calls); optional `PVP_TURN_MS`, `PVP_MULLIGAN_MS`, `SENTRY_DSN`. |
| `pvp-timeout` | Yes, same files. | Off. The scheduler sends `x-pvp-cron-secret`. | Same. | `PVP_CRON_SECRET`. |
| `replay` | Yes: `index.ts`, the new `guards.js`, and the shared replay codec. A save that fails because the pace cannot be asked, or because the engine throws on the log, is now logged and reported to Sentry as `replay-save` (part H). | On | `140100` and `140400`. | `ALLOWED_ORIGIN` and `DENO_ENV` (browser calls); optional `SENTRY_DSN`. |
| `send-push` | Yes: `index.ts`, `deliver.js`. | On. It also compares the bearer to the service role key itself. | `20261110170000_push_notifications`; `160000` in either order. | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SERVICE_ROLE_JWT` (`docs/PUSH_SETUP.md`). |
| `create-checkout-session` | Yes: it answers 503 `{"error":"Gem shop opening soon"}` unless `PAYMENT_PROVIDER` is `stripe`. | On | The `PAYMENT_PROVIDER` secret, first, if Stripe is selling. | Stripe keys, `ALLOWED_ORIGIN`, `DENO_ENV`. |
| `ccbill-webhook` | Yes: in production it refuses every post until `CCBILL_WEBHOOK_IPS` is set, it reads the caller's address from one named header, and it refuses every post, in any environment, while an entry of `CCBILL_WEBHOOK_IPS` is not an IPv4 address or an IPv4 block (part E). | Off | `110000`, `110100`, before the till opens. | `CCBILL_*`, `DENO_ENV`. |
| `stripe-webhook` | No. | Off | `110100` before the next refund or dispute, as its current text (B3b). | Stripe keys. |
| `ccbill-checkout`, `replay-prune` | No. | `ccbill-checkout` on, `replay-prune` off (cron secret). | `replay-prune` needs the clock below. | `CCBILL_*`; `PVP_CRON_SECRET`. |

The four `pvp-*` functions bundle the same file. Deploy them in one go, so no
match is ever served by two versions of its own rules.

```bash
# The script, which deploys all eleven with the JWT setting in supabase/config.toml:
npm run deploy:supabase -- --no-migrations

# Or one at a time. The two of these that run with JWT off take the flag as well, as belt and braces:
npx supabase functions deploy pvp-queue               --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy pvp-action              --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy pvp-invite              --project-ref wqdrbywcktxgytkyqcco --use-api
npx supabase functions deploy pvp-timeout             --project-ref wqdrbywcktxgytkyqcco --use-api --no-verify-jwt
npx supabase functions deploy replay                  --project-ref wqdrbywcktxgytkyqcco --use-api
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
only if that equals its own `PVP_CRON_SECRET` secret. A function secret cannot be
read back, so once it is set there is no way to compare it with Vault's copy: one
value is made once and written to both places. What B7 and B8 showed decides what
to do:

| B7 and B8 showed | What to do |
| --- | --- |
| Both jobs, both Vault names, and `PVP_CRON_SECRET` listed. | Nothing. Do not set `PVP_CRON_SECRET` again. Stage 3 of part F tells you whether the two still agree. |
| Both jobs and both Vault names, but no `PVP_CRON_SECRET`. | The scheduled calls are failing with 401 now. Do steps 1 to 3, with the update form of step 3. Step 4 is not needed. |
| Anything less: a job or a Vault name is missing. | Steps 1 and 2 before the functions go out (step 4 of the order), steps 3 and 4 once they are deployed. |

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
4. Run `supabase/ops/pub_brawl_schedule.sql` in the SQL editor. It enables
   `pg_cron` and `pg_net`, creates `private.pvp_cron_call(text)` (which will
   call only `pvp-timeout` and `replay-prune`) and schedules `pvp-timeout`
   every minute and `replay-prune` at 03:17 UTC. It is not a migration and it
   is safe to run again.

If the two values ever differ, every scheduled call answers 401 and the clock is
silent; part H shows where that appears, and steps 1 to 3 with the update form
of step 3 put one new value in both places. If either Vault name is missing or
empty, `private.pvp_cron_call` raises the warning "pvp cron vault secrets
missing" in the database logs and sends nothing.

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
| `DENO_ENV` | `create-checkout-session`, `ccbill-checkout`, `ccbill-webhook`, `replay`, the `pvp-*` functions | `production` drops the localhost origins from browser calls and makes `ccbill-webhook` require its address allowlist. | Unset: localhost origins are accepted, and the CCBill webhook may run on its digest alone. Set `production`. |
| `ALLOWED_ORIGIN` | `create-checkout-session`, `ccbill-checkout`, `replay`, the `pvp-*` functions | The one site origin the functions answer to in a browser, compared character for character with the `Origin` the browser sends: scheme and host (and the port, if it is not the default), no path and no trailing slash. This repository's own site is `https://terribleteddies.vercel.app`; use the custom domain instead if players load the game from one. The checkout functions also build their redirect addresses from it. | Unset, or not the site's exact origin (a second domain, a trailing slash, a path): the browser blocks every call from the game to those functions as a cross-origin error, so Pub Brawl, replays and checkout stop working. |
| `CCBILL_WEBHOOK_IPS` | `ccbill-webhook` | IPv4 addresses and IPv4 blocks written `address/bits` with bits from 1 to 32, comma or whitespace separated, that may post. Every entry is checked, in every environment: one that is neither (an IPv6 address, a trailing slash, `/0`, a typo) makes the function answer 500 "Webhook not configured" to every post and log `CCBILL_WEBHOOK_IPS entry "<the entry>" is not an IPv4 address or an IPv4 block written address/1-32`, rather than being skipped, because a list that quietly does less than was written is worse than a shut door. A caller whose address is IPv6 never matches. | With `DENO_ENV=production`, unset, every post answers 500 "Webhook not configured" before the body is read. A post from another address, or with none readable, answers 403. The ranges are in `docs/payments-ccbill.md`. |
| `CCBILL_WEBHOOK_IP_HEADER` | `ccbill-webhook` | The one request header the caller's address is read from. Default `cf-connecting-ip`. When it holds a chain only the right-most entry counts; `x-real-ip` and the left of `x-forwarded-for` are never read. | A header a caller can write turns the allowlist into decoration. Prove it first: `docs/payments-ccbill.md`, "Prove the address header". |
| `CCBILL_SALT`, `CCBILL_ACCOUNT_NUMBER`, `CCBILL_SUBACCOUNT`, `CCBILL_FLEXFORM_ID` | CCBill functions | The CCBill account. `CCBILL_SALT` is the CCBill till's switch on the server: it signs the payment link and the webhook's digest. | Leave `CCBILL_SALT` out of this wave. `docs/payments-ccbill.md` sets it once, at step 7 of its own order, in the same command as `CCBILL_WEBHOOK_IPS` and `DENO_ENV=production`, because the proof of the address header needs a signed test post, and the till stays shut until the FlexForm is promoted and the web build says `ccbill`. Unset, the webhook answers 500 in any environment and `ccbill-checkout` answers 503 "You haven't been charged". If B8 already lists `CCBILL_SALT`, set `CCBILL_WEBHOOK_IPS` and `DENO_ENV=production` before the functions go out: the webhook the project runs today takes any post with a valid digest while the list is unset. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe functions | Section 2. | Stripe checkout and its webhook fail. |
| `PVP_CRON_SECRET` | `pvp-timeout`, `replay-prune` | The value the scheduler sends as `x-pvp-cron-secret`; the same value as Vault's `tt_pvp_cron_secret`. Made once, with the clock (part D). | Unset or different: every call answers 401 `{"ok":false,"error":"auth"}`. Matches still end lazily; the sweep and the nightly replay retention do not run. Do not set it again while the clock runs and B8 lists it: a new value would not match Vault's copy, and a mismatch silences the clock. Part D has the one way to change both. |
| `PVP_TURN_MS`, `PVP_MULLIGAN_MS` | the `pvp-*` functions | Optional overrides of the turn and mulligan clocks. Defaults are 90,000 and 45,000 ms (`src/lib/pvp/timing.js`). | Leave unset. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_SERVICE_ROLE_JWT` | `send-push` | Web Push signing. See `docs/PUSH_SETUP.md`. | Push is dormant. |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` | `pvp-queue`, `pvp-action`, `pvp-invite`, `pvp-timeout`, `send-push`, and `replay` for a save whose pace could not be asked or whose log made the engine throw (the other functions report nothing) | Error reports from those six. Off unless `SENTRY_DSN` is set; the environment defaults to `production`. | No reports. Part H depends on this or on the function logs. |

Hosted functions are also given `SUPABASE_URL`, `SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` by the platform. Nothing refuses to boot for a
missing secret; each function answers as the table says.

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
| | The B3 query. | 21 rows, all `t`. |
| | B3b. | `final_text_in` `t` on all five rows (and `in_history` `t` once the script has recorded them). |
| | The B5 queries again. | `follows_across_blocks` 0, `stranded_matches` 0, `off_the_list` 0, `past_the_five_newest` 0, `handles_to_clean` 0. |
| | B4. | No rows. |
| 2. After the functions | `curl -sS -X POST https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/pvp-timeout` | HTTP 401 `{"ok":false,"error":"auth"}`: the function itself, not the gateway. A 401 whose JSON has a `message` field is the gateway, which means the function was deployed with JWT on. A GET answers 405 `{"ok":false,"error":"method"}`. |
| | `curl -sS -X POST https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/ccbill-webhook` | Plain text from the function: 500 `Webhook not configured` while `CCBILL_SALT` is unset, which is the expected answer while the till is shut, and 400 or 403 once the secrets are set. Never a JSON `message` from the gateway. |
| | `curl -sS -X POST https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/stripe-webhook` | 400 `Missing Stripe-Signature header`. |
| | The same call to `create-checkout-session`, with the project's public anon key as `Authorization: Bearer <anon key>` and as `apikey`. | While Stripe is meant to be shut: 503 `{"error":"Gem shop opening soon"}`. If Stripe is selling and you set the secret: anything but that 503. |
| | Dashboard, Edge Functions. | The eight changed functions show a deploy time from today. |
| | With a signed-in player's token, POST the JSON body `null` to `replay`. | 400 `{"ok":false,"error":"bad"}`. |
| 3. After the clock | `select jobname, schedule, active from cron.job order by jobname;` | `pvp-timeout` `* * * * *` `t`, `replay-prune` `17 3 * * *` `t`. |
| | `select name from vault.secrets where name in ('tt_pvp_cron_secret','tt_functions_url') order by name;` | Both names. Never select `decrypted_secret`. |
| | A minute later, the `pvp-timeout` logs in the dashboard, or the recent answers `pg_net` keeps: `select status_code, content from net._http_response order by created desc limit 5;` | HTTP 200 and `{"ok":true,"due":N,"finished":N,"errors":0,"paired":N,"orphans":N}`. 401 every minute means the Vault value and `PVP_CRON_SECRET` differ, or the secret is unset: part D puts one new value in both. |
| 4. After the client | Vercel, Deployments: the deployment for the merge commit. | Ready, and Production. |
| | A private window on the live address. | The game loads; section 4 passes. |

### G. What can be undone

Roll the code back, not the database. Every old function and every old client
works against the new database (part A, rows 4 and 2), so the usual remedy for a
problem found after the wave is to put the previous code back, which is quick
and loses nothing.

- **Client.** In Vercel, promote the previous production deployment
  (Deployments). It becomes row 2 of part A's table for everyone.
- **Functions.** Deploy the old code from a checkout of `e3045d55`, one function
  at a time as in part D. Two of them are gates that the old code lacks: the old
  `create-checkout-session` opens Stripe on the server whatever
  `PAYMENT_PROVIDER` says, and the old `ccbill-webhook` takes posts without an
  address allowlist. Do not roll those two back unless you mean to.
  **A rollback does not stay put while GitHub Actions runs.** The Deploy Supabase
  workflow redeploys all eleven functions from `main`, unattended, on the next
  push to `main` that changes `supabase/migrations/**`, `supabase/functions/**`,
  `supabase/config.toml`, `scripts/deploy-supabase.sh`, the workflow file or any
  of the thirty `src/` files it lists (part A), and on any manual run, so it puts
  the wave's functions back, the two gates included. A change to one of those
  `src/` files is enough, with no change under `supabase/`. Until `main` and the
  project agree, either revert the wave's function changes on `main` too, or
  disable the workflow (the repository's Actions tab, Deploy Supabase, its menu,
  Disable workflow) and enable it again afterwards. The database side is not
  affected: the workflow applies only the files the project's history does not
  list, and the 21 can be run again together in order (part C).
- **Secrets.** Set or unset by hand: `npx supabase secrets unset NAME --project-ref wqdrbywcktxgytkyqcco`.
- **The clock.** `select cron.unschedule('pvp-timeout'); select cron.unschedule('replay-prune');`
  stops both jobs (pg_cron's `cron.unschedule` takes a job's name). Running
  `supabase/ops/pub_brawl_schedule.sql` again brings them back.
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
  | `sync_battle_result`, `upsert_player_profile`, `set_player_username` | `20261107000000_security_hardening` |
  | `delete_my_account`, `export_my_data` | `20261107150000_platform_growth` |
  | `follow_player` | `20261107140000_social_room` |
  | `create_gang` | `20261107140000_social_room` (the 170000 rule goes) |
  | `publish_ghost` | `20261107130000_social_ladder` (the 170000 rule goes) |
  | `pvp_rate` | `20261205191000_atomic_rate_limits` |
  | `pvp_open_match`, `pvp_open_direct` | `20261110130000_pvp_matches` |
  | `replay_allowed`, `replay_feed`, `replay_star`, `replay_prune`, `replay_summary` | `20261110160000_match_replays` (`replay_share` was also replaced by `140000`, then by `140100`) |
  | `social_clean_name`, `find_players`, `suggest_friends`, `list_friend_requests` | `20261110140000_social_links` |
  | `save_push_subscription` | `20261110170000_push_notifications` |
  | New: `pvp_close_orphans()`, `pvp_lock_players(uuid, uuid)`, `replay_throttle`, `replay_keep_full`, `replay_unshare(uuid)`, `unpublish_ghost()`, `social_name_reserved(text)`, `push_endpoint_allowed(text)`, `list_blocked_players()` | none; `drop function` them, after the functions that call them are put back (the client reads a missing `list_blocked_players` as "no list") |

  Undo `120100` before `120000`, since `delete_my_account` calls
  `pvp_close_orphans`. Undo `170000` before dropping `social_name_reserved`:
  `create_gang` and `publish_ghost` call it, and with it gone every gang
  creation and deck publish fails (checked on a scratch database). Put the old
  `pvp_rate` back (`120300`) only together with the old `pvp-action`: the new
  function spends the `pvp_emote` bucket, which the old `pvp_rate` does not
  know, and every emote then answers "slow".

**What cannot be undone.** Four migrations delete or rewrite rows. A migration
cannot give them back, and none of them is worth undoing, but you should know:

- `140000`: follows across a block are deleted. A player can follow again after
  unblocking.
- `150100`: linked display names are rewritten to their cleaned form; the
  original text is gone.
- `160000`: push subscriptions off the allowed hosts (which `send-push` never
  contacted) and past a player's five newest are deleted.
- `120000`: stranded matches are finished. They were stranded.

Before part C, look at Dashboard, Database, Backups. Whether this project keeps
backups, how many days, and whether point-in-time recovery is on depends on its
plan, which this document cannot see; check, and take a backup there if the plan
offers one. This document does not give a backup recipe in SQL on purpose: a
copy of a table made inside `public` can be reached through the API, and the push
rows carry subscription keys.

### H. What to watch afterwards

For the first week, and especially the first real Pub Brawl queue join.

- **Sentry, if `SENTRY_DSN` is set on the functions** (`pvp-queue`, `pvp-action`,
  `pvp-invite`, `pvp-timeout` and `send-push` report what they throw, `replay`
  reports only a save whose pace could not be asked or whose log made the
  engine throw, and nothing else reports; for everything else, and without a
  DSN, read the function logs in the dashboard). Events carry a `function` tag.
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
- **`send-push: left unsent <id> <statuses>`** in the `send-push` logs: every
  device that could be tried failed, the row keeps `sent_at` null and the function
  answered 503 `{"ok":false,"reason":"retry",...}`. A 401 or 403 in the statuses is
  a VAPID key or subject that the push service does not accept. Nothing replays
  unsent rows automatically (see "Product decisions"). By hand, POST
  `{"outbox_id":"<uuid>"}` to `send-push` with the service role key as the
  bearer; an already-sent row answers `{"ok":true,"sent":0,"reason":"sent"}`.
- **The `pvp-timeout` logs**, once a minute: HTTP 200 with `errors` 0. A 401 each
  minute is the secret mismatch, or the unset secret, described in part D.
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
- [ ] B1 to B9 run; stop conditions clear; B3b shows no row `t t f` or `t f f` (or you ran those files' current text by hand)
- [ ] Backups looked at (G)
- [ ] Secrets set (E): `PAYMENT_PROVIDER` if Stripe sells, `DENO_ENV`, `ALLOWED_ORIGIN`, and `PVP_CRON_SECRET` only if the clock does not run yet (D)
- [ ] Dry-run read (C): 14 skips, 21 to apply (one more skip and one fewer to apply for each of the 21 the history already lists)
- [ ] Migrations applied; stage 1 passes (F)
- [ ] Functions deployed; stage 2 passes
- [ ] Clock scheduled, or already running (D); stage 3 passes
- [ ] Vercel variables set; merged; stage 4 passes
- [ ] Section 4 smoke test passes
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
`main` that changes any of the paths in part A (one of the thirty `src/` files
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
a block between the two, or the ten tries a day (`src/lib/social/inviteNotice.js`).
An answer that never came (offline, a server error, the migration missing) says
nothing and keeps the code for the next start. `App.jsx` and
`src/hooks/useFriendInvite.js` document the befriending as the intended
behaviour. A redeemer can use a code once, and a
code works for 40 redemptions. The alternative is a card that names the inviter
and asks "Take it" or "Not now". That reverses documented behaviour, so it needs
your agreement. What is left open beside it is narrow: a link the server has not
ruled on (no answer, a server error, the migration missing) stays for the next
sign-in on that page load, whoever signs in, because retrying is the point; a
link the server *did* rule on is spent in the tab's storage, in the address and
in the page's memory (`src/hooks/useFriendInvite.js`), so a later sign-in on the
same page load, by the same account or another, does not redeem it again.

**Discord guild lists are the caller's word.** `remember_guilds` stores whatever
guild ids a signed-in player sends, never checking them with Discord, so
`suggest_friends` can be used to learn who is in a Discord server the caller is
not in. The fix is to fetch the list on the server with the Discord provider
token, write it with the service role, and revoke `remember_guilds` from
`authenticated`, which also lets `https://discord.com` leave the content
security policy's `connect-src`.

**Ladder results trust the challenger.** `report_ladder_result` takes the
challenger's word for who won. Part A of that finding is done:
`unpublish_ghost()` lets a player take their deck off the bar. Part B is not.
Unpublishing leaves the player on the weekly board (`ladder_players` has no
opt-out), and a ticket already open, for up to 45 minutes, still settles. The
saved greeting (the taunt a challenger hears when they sit down) is lost when a
deck is unpublished, because it lives on the deck's row. `publish_ghost` also
checks a deck's shape only (ten cards, ids 1 to 200, at most two of each), never
that the player owns them: a ladder deck can be any list of that shape. Pub
Brawl is the one place ownership is checked (below).

**Battle results are the client's word.** `sync_battle_result` is now braked
(`110200`), not attested: a script can still report up to 200 wins in each
24-hour window, and up to twice that across one window boundary. The
real fix is the one `record_pack_win` already uses since `20261205210000`: count
a win only when it redeems a reward ticket issued when the battle began, which
needs the client to carry the ticket from the start of a battle to its result.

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
  "no walk to skip" and the client's charge waits for a reconcile. Either the
  server starts the gate when a walk begins, or the skip goes.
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
- `npm run art:generate` and `art:manifest` run `vite-node`, which is not a
  dependency (no lockfile entry, nothing in `node_modules/.bin`): they fail until
  it is installed. Declaring it adds a dependency.

**Account deletion and match history.** Deleting an account clears its seats,
queue row, invites, saves, move log, push debounce rows and ladder rival
references, and renames its public slip names to "A former regular". The display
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
project's history is kept by the script by name.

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
`supabase/ops/pub_brawl_schedule.sql` (part D); then set up auth (below) and the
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

- The save is the client's own state, as trustworthy as the localStorage it
  is copied from. Nothing on the server grants gems from it; gems are minted
  only by the payment webhooks (Stripe's and CCBill's). The one place the
  server reads the save is Pub Brawl's deck check, which believes it only as
  far as the account's age allows (`supabase/functions/_shared/pvpOwnership.js`).
  The server charges the gems of a shortcut (`buy_convenience`); the other
  spends, such as the Battle Pass's Premium unlock, are recorded only in the
  save.
- The gem re-credit on a fresh browser is closed for an account once its
  save row exists. An account that has never synced (its first sign-in after
  this migration lands, on a fresh browser) still reconciles against a mark
  of 0, as before; closing that needs server-side gem spending.

To turn the feature off again, drop `get_player_save` and `put_player_save`:
clients fall back to local-only saves at their next sign-in, and the rows in
`player_saves` stay where they are.

### Keep what players earn on their account (`20261222120000_save_allowance.sql`)

**Apply this before opening the gem shop for real money.** The client may be
deployed before or after it.

`20261215200000_server_save_economy.sql` corrects every uploaded save to what
the server's own ledgers can explain. They know battles, purchases, daily
grants and pack receipts, but not Battle Pass tiles, challenges, level and
plaque rewards, achievements or card stars, so all of those are missing from
the account's copy. The client keeps them on the device that earned them; a
second device never sees them, and a lost or cleared device loses them.

This migration lets the account keep them:

- **A daily allowance per account** (`economy_allowance()`: 100,000 coins,
  1,500 gems, 25,000 XP, 500 of each pack, 20 cards) for gains the ledgers
  cannot explain, set above every reward in the game put together. An honest
  player never meets it. A typed-in balance gets at most one day's worth a
  day, where the rule before gave it nothing: that is the price of keeping
  honest rewards, and the reason nothing worth money may be granted from a
  save alone.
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

First make sure nobody has bought gems yet:

```sql
SELECT count(*) FROM public.purchases;
```

It should say 0. If it does not, look at any purchase that is no longer
`completed` before going on: gems refunded before this migration are only taken
back once the device that bought them opens the game again.

To apply it, paste the whole file into the SQL editor and run it once, or use
`npm run deploy:supabase -- --dry-run` and then the same without `--dry-run`
(it needs `SUPABASE_ACCESS_TOKEN`). `.github/workflows/deploy-supabase.yml`
does the latter on a merge to `main`, but only once GitHub Actions can run on
the account. Running the file again changes nothing.

To check it worked: earn a level-up reward on one device, wait for *Saved to
your account* in Settings, and sign in on another. The reward should be there.

### Deploy the Edge Functions

Part D of the wave runbook has the full table and commands: which of the eleven
functions needs what, and which take `--no-verify-jwt`. The standing rules:

- `supabase/config.toml` sets `verify_jwt = false` for `stripe-webhook`,
  `ccbill-webhook`, `pvp-timeout` and `replay-prune`, which authenticate by a
  signature, a digest or the cron secret rather than a Supabase JWT. Every other
  function keeps JWT verification. Where the CLI honours that file the flag is
  not needed, but passing `--no-verify-jwt` for those four does no harm.
- `npm run deploy:supabase -- --no-migrations` deploys all of them
  (`supabase functions deploy --project-ref <ref> --use-api`).
- Deploy the migrations **before** the functions. The Stripe webhook calls
  `restore_gem_purchase`, which only exists once `20260905000000` (narrowed by
  `20260912000000`) has been applied; deployed first, it fails every won-dispute
  event until the database catches up. The same rule is why part C comes before
  part D.
- Three server modules import from `src/`: `_shared/pvp.ts` (every `pvp-*`
  function), `_shared/pvpOwnership.js` (the deck-ownership check) and
  `replay/guards.js` (`replay`). A function runs the engine, deck rules, clock
  constants, replay codec, daily-reward and login-streak tables, season list and
  house events and rules that were in the tree when it was last deployed, so a
  change to any of those files reaches players only once the functions are
  redeployed. List the direct imports with
  `grep -rnE "from ['\"](\.\./)+src/" supabase/functions --include=*.ts --include=*.js | grep -v '\.test\.js'`;
  each pulls in more (the engine reaches `src/components/GameBoard/turn.js`,
  `src/utils/battleUtils.js`, `src/lib/arrivals.js`, `src/lib/fatigue.js` and
  others), and a change to any of those counts too.
- The workflow (part A) starts for exactly thirty of those `src/` files, the
  whole of what the functions bundle, and `src/utils/deployScripts.test.js`
  fails the unit run, naming the file, when a function starts importing a
  `src/` file that list lacks. While Actions runs, a merge that changes one of
  them therefore redeploys all eleven functions (after `migrate`, which has
  nothing to apply). While Actions is locked, nothing does: run
  `npm run deploy:supabase -- --no-migrations` by hand after such a merge, and
  say so in the merge note, because the web client goes live from the same
  merge and a player meets the new rules in the browser while the server still
  runs the old ones: a night saved by the new client is walked again by the
  server's old copy and refused with `hash` (or `incompatible` when the version
  differs). A change to `src/` that the functions do not import, a card's art
  or a screen, starts nothing and needs nothing.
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
| `PVP_CRON_SECRET` | a random value, made once and also stored in Vault; do not set it again while the clock runs (part D) |

`SUPABASE_SERVICE_ROLE_KEY` is used by `create-checkout-session` as well as the
webhook: it records each account's open Starter Gem Pack checkout in
`checkout_holds` (`20261023000100`), a table no client role can touch. Hosted
edge functions are given it by default.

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
   role holds any privilege on it), and "security definer view" on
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

---

## Security model (why it's safe to take money)

- Gems are minted **only** server-side by the payment webhooks, never by the
  client or the save. Stripe's `stripe-webhook` verifies the Stripe signature,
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
- The client-callable sync RPCs (`sync_battle_result`, `sync_player_level`)
  clamp each call (level +2, coins ≤ 1000 per battle) and are rate limited to
  5 calls a minute per action. `sync_battle_result` also counts at most one
  result per 20 seconds, and 200 in a 24-hour window that opens at the first
  counted result (`battle_result_gap` and `battle_result_day`, through
  `consume_rate_limit`, so they are not in `check_rate_limit`'s list); a call
  the brakes drop returns silently. That caps a scripted client instead of
  stopping it: it can still climb the public leaderboard, up to 200 reported
  wins in a window, because the result is still the client's own word. The
  migration's header works the numbers out. Gems are unaffected; they come only
  from the webhooks. A cheat-proof leaderboard would need each result tied to a
  ticket issued when the battle began, as `record_pack_win` already is.
- The rate limiter's `check_rate_limit` accepts only actions the system uses
  (`checkout`, `battle_result`, `level_sync`, the platform actions
  `admin_stats`, `activity_ping`, `match_log`, `data_export` and
  `data_delete`, and the pack actions `pack_open`, `convenience` and
  `pack_win`), so it cannot be used to write unlimited rows. The other
  limits write their number where they are used, through `consume_rate_limit`:
  house titles, retention marks, party doors, reward tickets, the two
  battle-result brakes, Pub Brawl's `pvp_queue`, `pvp_action`, `pvp_invite` and
  `pvp_emote` (through `pvp_rate`), and the replay buckets `replay_save` and
  `replay_keep` (through `replay_throttle`); each is one `rate_limits` row per
  account and action.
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
(`export_my_data`) returns every table that points at the account; a CI guard
fails if a new one is neither exported nor deliberately left out (the push
debounce and hourly counters, and the Pub Brawl view counters). Deletion removes
the auth user, the profile, the cloud save, and the account's Pub Brawl seats,
queue row, invites, move log and ladder rival references, and renames its public
slip names to "A former regular". Purchase rows stay, with the account taken off
them. The display name used in a match stays inside that match's stored record
and inside any replay an opponent saved.
