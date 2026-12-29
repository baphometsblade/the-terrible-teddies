# Social setup: Discord and X, pals, replays, and who can see what

Players link Discord (and, optionally, X) onto the account they already use,
then sit with friends: pals, invites, dares, the ladder and replays of their
nights. The game never calls the paid X follower API. Discord server ids are
hashed on the server and are not stored.

This file has two halves. The first is the owner's setup: how the SQL and the
functions reach the database, then, in sections 1 to 5, the Discord and X
providers, the redirect list and Realtime. The second, from section 6, is what
the database enforces once the SQL is applied, written down so that a support
answer, a copy change or a new screen can be checked against the rule rather
than against memory.

Nothing here says what the live project has applied. Where a step depends on
live state, the read-only check that answers it sits beside the step.

Project ref: `wqdrbywcktxgytkyqcco` (`supabase/config.toml`).
Site: `https://terribleteddies.vercel.app` (`PUBLIC_ORIGIN` in
`src/lib/social/ladder.js`).
Supabase callback (the same URL for both providers):

```text
https://wqdrbywcktxgytkyqcco.supabase.co/auth/v1/callback
```

Until a provider is enabled, its link button stays hidden. The app reads
`GET /auth/v1/settings` and only shows a button when that provider is `true`.
Unlink stays available if the identity is already on the account.

## Applying the SQL and the functions

Three things ship by three routes, and they do not arrive together.

| Piece | Route | Reaches players |
| --- | --- | --- |
| The web client (`src/`, `api/`) | Vercel builds `main`, if the Vercel project is connected to the repository; otherwise `npx vercel --prod` (`docs/LOCAL_CI.md`) | At the merge. An open tab keeps the bundle it loaded, so an old client meets the new database for as long as tabs stay open. |
| The SQL (`supabase/migrations/`) | The Deploy Supabase workflow (`.github/workflows/deploy-supabase.yml`), or the same script by hand | When someone runs it. |
| The edge functions (`supabase/functions/`) | The same workflow and script, after the SQL | When someone runs it. |

The workflow runs on a push to `main` that touches `supabase/migrations/**`,
`supabase/functions/**`, `supabase/config.toml`, `scripts/deploy-supabase.sh`,
the workflow file or one of the forty-six `src/` files the functions bundle (the
match engine and what it imports, the replay codec, the reward table, what
`verify-house-reward` replays a fight with, and the booth's line filter; the workflow lists them under
`on.push.paths`, and `src/utils/deployScripts.test.js` fails, naming the file,
when one the functions import is missing from the list), and on a manual
dispatch. Its `migrate` job runs first and its
`functions` job waits for it, so a run that happens puts the SQL in before the
functions. Its own header warns that GitHub Actions on this account may be
billing-locked and says to run the script locally when it is; the repository's
Actions tab shows whether a merge's run happened. A merge to `main` is
therefore also what applies this SQL when the workflow runs: read the SQL before
the merge, not after it.

By hand, with a personal access token from the Supabase dashboard (the script
reads it from the environment and does not print it, and needs `curl` and `jq`
on the machine):

```sh
SUPABASE_ACCESS_TOKEN=<token> npm run deploy:supabase -- --dry-run
SUPABASE_ACCESS_TOKEN=<token> npm run deploy:supabase
```

The dry run reads the migration names the project has recorded, prints
`would apply <file>` for each file it would send and the functions it would
deploy, and writes nothing. `--no-functions` and `--no-migrations` run one
half. With no flag it applies the SQL first and deploys the functions second,
which is the order this series needs.

**The functions half deploys every function**, not only the one you came for:
the script runs `functions deploy` with no name, so every directory under
`supabase/functions` goes out, the Stripe checkout and the CCBill functions
among them, and so does a run that one of those `src/` files started. `replay`
is in every such run: it bundles the replay codec and, through it, the match
engine, so the server walks a stored night with the engine of its last deploy,
not with the one in a player's open tab. `verify-house-reward` is the same for
a fight: it replays a ladder fight on the house engine it was deployed with,
and the deal names the engine version it was dealt on (How a ladder fight is
paid, below). `create-checkout-session` answers 503
"Gem shop opening soon" to every Buy unless the project secret
`PAYMENT_PROVIDER` is `stripe`, so if Stripe is selling today, set that secret
before any run that deploys functions (`docs/payments-ccbill.md`, "Stripe is
shut on the server too"; the same document covers the two CCBill functions).
To put out one function alone, run the SQL half with `--no-functions` and
deploy that function by hand:
`npx supabase functions deploy replay --project-ref <project-ref> --use-api`
(the flag the script passes to its own deploys).

The script sends each migration newer than its baseline (`20261107160000`) as
one query, in filename order, and skips a file whose name (the part after the
timestamp) the project has already recorded. The first file the project
refuses stops the run: the files before it stay applied and the ones after it
have not run. A file of the series below can be sent again (Running a file
again, below, has the traps), so the repair is to fix the cause and run the
script again. Whether the dashboard's SQL editor records pasted SQL in the
migration history is Supabase's behaviour, not this repository's, and nothing
here confirms it. `--dry-run` prints the names the script would send, and a file
pasted by hand that it lists again goes out in filename order with the rest.

### The social series

Twelve files make up the series: `20261212100000`, `20261212140000` to
`20261212150300` (nine files), `20261212170000` and `20261212180000`. They are
not sent on their own. The script sends every pending migration newer than the
baseline, in filename order, so a run that reaches the series has first sent
whatever else is pending before it. Among the files dated `20261212` that are
not in the series, a run also sends `110000` to `110200` (the unique payment
reference, restoring exactly what a reversal took, the battle result brakes),
`120000` to `120400` (Pub Brawl) and `160000` (the push allowlist). After the
series it sends the ten files from `20261214120000` to `20261222130200`, the
server-authoritative economy: house, practice and ladder fights replayed by
`verify-house-reward`, coins paid by the database, the save held to the
account's ledgers, the Pub Brawl clock's idle skip, and the export that carries
what the database now keeps; and among and after them the first legacy wave's
`20261222125000` and `20261222140000`. A project that has not run the script for longer
has older files pending too: `--dry-run` lists exactly what a run would send.

One of the files outside the series, `20261212110000`, can refuse on live data.
It builds a unique index over `purchases.payment_intent` and stops if the table
already repeats a reference; `docs/payments-ccbill.md` section 8 has the
read-only query to run before the merge. The run stops at the first file the
project refuses, and the `functions` job needs the `migrate` job, so a refusal
there leaves `20261212140000` onwards unapplied (`170000` and `180000`, and the
ten economy files, with it) and no function deployed, `replay`, `send-push`
and `verify-house-reward` included, while the new client is already live;
`20261212100000` sorts before it and has gone in. That
is the "missing, new client live" column below, with nothing in the game to say
why. The repair is to fix the cause and run the workflow or the script again: it
carries on from the refused file.

The script orders files by name, and the economy files and the files dated
`20261212` were written apart. A project that holds the economy files up to
`20261222120000` and none of the files dated `20261212` has those pending, and a
run applies them on top of the economy files it already holds: `20261212110200`
puts the older `sync_battle_result` over the one `20261215190000` wrote, until
`20261222130000` puts the current one back, and `20261212150300` writes an
export that does not carry the economy until `20261222130100` replaces it. Both
of those come last in the same run, so a run that finishes ends on the right
bodies. One that stops in between leaves the older `sync_battle_result`, which
takes the client's word for the win and for its coins, so finish it rather than
leave it half done.

The table says what a player meets if a series file is missing while the new
client is live (the usual order, because Vercel goes first) and what an old tab
does once a file is applied.

| File | Missing, new client live | Applied, old tab still open |
| --- | --- | --- |
| `20261212100000_presence_policy_grant` | Pals never show as around, whichever client: every presence join is refused and the client waits only for a confirmed one, so nothing says why. | No change. |
| `20261212140000_block_closes_follow` | A player you blocked can still follow you by typing your dare code, and your followers-only and shared nights come back into their feed. | No change. |
| `20261212140100_replay_caps` | Nothing refuses a star or a share past fifty, and nothing paces them. | The old tab flips the star whatever the server answered, so a refused star looks kept until the tab reloads, and a refused share shows nothing. Its button still reads "Friends can watch". |
| `20261212140200_replay_prune_owner_scope` | Each save ranks every player's nights before it prunes one player's, which costs more as the table grows. Nobody sees a difference. | No change. |
| `20261212140300_replay_summary_names` | A stored night whose `names` entry is not a short list can break the feed for its owner's followers. | No change. |
| `20261212140400_replay_unshare` | Stop sharing, shown on any shared night, answers "The bar could not stop that share." | The old tab has no Stop sharing. |
| `20261212150000_unpublish_ghost` | Take it off the bar answers "This server cannot take a deck down yet. Yours is still on the bar." | The old tab has no such button. |
| `20261212150100_clean_names` | A game name that passes for the house can be taken, and direction overrides and zero-width characters stay in a linked login's name, so one can read backwards or look blank. | A name the server now refuses shows only "Couldn't save that name for the leaderboard", with no reason, and the new name stays on the device. |
| `20261212150200_handles_for_pals` | The search box takes 32 characters but the server still stops at 24, so a longer search answers "Nobody by that name is in the bar." The old search also hands both handles of any match to anyone, and suggestions and requests carry a Discord handle. The line under the link buttons says only "Pals can see the handles you link.", because the `handles_for_pals` flag row, which this file seeds, is missing. | The old box says "A name, or a Discord handle" and stops at 24 characters, and a partial handle now finds nobody. |
| `20261212150300_export_my_data_complete` | The sentence above Download my data lists every part, but the old server's file holds only the profile, save, gems and payments. After the download the page names the parts the copy does not hold. | The old sentence made no list. No change. |
| `20261212170000_reserved_names_gangs_and_decks` | A gang can be called "The House" and a deck can be published under the label "Admin". Applied without `20261212150100`, which creates `social_name_reserved`, every gang creation and every deck publish fails, and the game words that as "The ladder is not open on this server yet." | No change: a refused gang name shows the server's own sentence, "That name is spoken for", as any other refused name does. |
| `20261212180000_list_blocked_players` | The pals panel never shows a Blocked section, whoever is blocked: the client reads a missing function as no list. The first press on Block does not mention lifting the block later, and the notice after a block does not point at Blocked, because there is nothing to point at. | The old tab has no Blocked section and blocks on a single press, with no way back. |

The `replay` function and the SQL have to arrive in that order. The function
asks `replay_throttle` (`20261212140100`) before it stores a night and calls
`replay_unshare` (`20261212140400`) to stop a share.

| State | What a player sees |
| --- | --- |
| `replay` deployed before the SQL | Every save answers `server`, because the pace it asks for does not exist yet. No night is stored, the result slip has no "Watch it back", and the game says nothing: it ignores a failed save. Stop sharing answers `server` too. This is the one direction to avoid. |
| The old `replay` function with the new SQL | Saves are not paced and a night's names are not cleaned. Stop sharing fails: the old function does not know the `unshare` operation and answers `server`. |

Everything else in the table is a nuisance that ends when the SQL lands, with
one dependency. `20261212170000` calls `social_name_reserved`, which
`20261212150100` creates, so applied without it every gang creation and every
deck publish fails; filename order puts them right. `20261212180000` adds one
function and changes nothing else, so it is safe at any point: a client that
calls it before it exists reads that as no list, and a client from before it
never calls it. The safe order is therefore all twelve files in filename order,
then the function, with the client at any point; a run that nothing before the
series refuses does exactly that. After a partial run, the dry run lists the
files still to send.

### Three files were edited after they were first committed

- `20261212150000_unpublish_ghost.sql` first removed the deck and left the
  follows made through its dare behind; it now deletes them too (see Taking a
  deck off the bar).
- `20261212150100_clean_names.sql` first wrote its invisible characters as raw
  characters inside the pattern; it now writes them as backslash-u escapes, so
  that no editor or copy can change the set.
- `20261212150200_handles_for_pals.sql` first carried the rule and not the
  flag; it now also seeds the `handles_for_pals` row of `feature_flags`, which
  the client reads before it prints the full sentence under the link buttons
  (see Linked handles: who can see them).

Nothing deploys a text that was not the tip of `main` at a push, so a project
holds a first text only if someone ran the file from a branch or by hand, and
the script, which applies a name once and skips it after, does not bring the
edit. `git log` on each file shows both versions. The read-only checks below
tell them apart (the columns `f150000_unpublish_ghost`, `f150100_clean_names`
and `f150200_flag_row`), and the repair is the same for all three: run the
current file once by hand. Run again over the current text each changes nothing
(Running a file again, next), and the flag row is inserted only when it is
missing, so it never turns on a flag someone switched off.

`20261212170000` was committed once under the name `reserved_names_everywhere`
and renamed `20261212170000_reserved_names_gangs_and_decks.sql`; only comments
changed, and the functions are identical. The script matches the part after the
timestamp, so a project that holds the first name sees the second as pending and
sends it again, which changes nothing.

Four more files of the wave were edited after their first commit, and none of
them is part of this series (with the three above and the rename, eight of the
twenty-one files have a second commit in `git log --follow`). `20261212110100`
is covered in `docs/payments-ccbill.md` (section 2) and `20261212160000` in
`docs/PUSH_SETUP.md` ("The file was edited after its first commit"). The other
two are Pub Brawl files that `DEPLOYMENT.md` lists with the rest of the wave:
`20261212120200` changed only its header comment, and `20261212120400` first
spent an invite in the transaction that seats the players without saying so in
its answer, where the current text adds `'spent': true`. A project holding that
first text shows the player nothing: the current `pvp-invite` function fills
the invite itself whenever the answer lacks the marker, so it fills this one a
second time, the fill answers `missing`, the function reports that to Sentry as
`pvp-invite-fill`, and the player is still given the match.

### Running a file again

A person can send a file twice: the repair for a first text above is exactly
that, and the script sends a pasted file again. Measured on a scratch
Postgres 16 that held every migration through `20261212180000`, the
twenty-one files dated `20261212` run again in filename order left the
catalogue (every function body and its grants, every policy) as it was, and
each of them run alone did the same with one exception. `20261212140000` puts
its own `replay_share(uuid, text)` back over the one `20261212140100` defines,
which is the same function without the 50-night cap, the pace and the `auth`
answer for a signed-out caller. So a file is run again together with the files
after it, in filename order, and `140000` is never run on its own; if it was,
run `140100` again.

That measurement predates the economy files, and three of the twenty-one now have
a later definition of a function they write (read from the files, not
measured). `20261212110200` writes `sync_battle_result`, which `20261214120000`,
`20261215190000` and `20261222130000` write again, `20261212150300` writes
`export_my_data`, which `20261222130100` writes again, and `20261212170000`
writes `publish_ghost`, whose highest card id `20261222140000` raises. Run alone
over the whole chain, each puts its older body back: for `110200` the one that takes the
client's word for the win and for its coins, for `150300` an export without
`rewards.coin_grants` and `rewards.server_economy`, for `170000` a deck limit
of 200 that refuses the legacy wave's cards. The rule is `140000`'s:
repeat a range to the end, in filename order, never one of these files by
itself.

Rows are outside that measurement, and the files that write any are written to
find nothing the second time: `20261212140000` says in its header that its one
DELETE (the follows that cross a block) finds nothing the second time,
`20261212150100` rewrites only the stored login names the cleaner would change,
and `20261212150200` inserts its flag row with `ON CONFLICT (key) DO NOTHING`.

### Read-only checks

One `SELECT` over the catalog, run in the dashboard's SQL editor. It changes
nothing. It has one column for each file of the series (two for `150200`), and
on a scratch database that had the 21 files dated `20261212` applied one at a
time, each column turned `t` at its own file and at no other.

```sql
SELECT
  has_function_privilege('authenticated', to_regprocedure('public.social_uuid(text)'), 'EXECUTE') AS f100000_presence_grant,
  strpos(pg_get_functiondef(to_regprocedure('public.follow_player(text)')), 'social_blocked') > 0 AS f140000_block_closes_follow,
  to_regprocedure('public.replay_throttle(uuid,text)') IS NOT NULL AS f140100_replay_caps,
  strpos(pg_get_functiondef(to_regprocedure('public.replay_prune(uuid)')), 'WITH mine AS') > 0 AS f140200_prune_owner_scope,
  strpos(pg_get_functiondef(to_regprocedure('public.replay_summary(public.match_replays)')), 'jsonb_typeof') > 0 AS f140300_summary_names,
  to_regprocedure('public.replay_unshare(uuid)') IS NOT NULL AS f140400_replay_unshare,
  strpos(pg_get_functiondef(to_regprocedure('public.unpublish_ghost()')), 'public.follows') > 0 AS f150000_unpublish_ghost,
  strpos(pg_get_functiondef(to_regprocedure('public.social_clean_name(text)')), chr(92) || 'u00AD') > 0 AS f150100_clean_names,
  strpos(pg_get_function_result(to_regprocedure('public.list_friend_requests()')), 'discord_name') = 0 AS f150200_handles_for_pals,
  (SELECT enabled FROM public.feature_flags WHERE key = 'handles_for_pals') AS f150200_flag_row,
  strpos(pg_get_functiondef(to_regprocedure('public.export_my_data()')), 'left_out') > 0 AS f150300_export_complete,
  strpos(pg_get_functiondef(to_regprocedure('public.create_gang(text,text)')), 'social_name_reserved') > 0
    AND strpos(pg_get_functiondef(to_regprocedure('public.publish_ghost(integer[],text)')), 'social_name_reserved') > 0 AS f170000_reserved_names,
  has_function_privilege('authenticated', to_regprocedure('public.list_blocked_players()'), 'EXECUTE') AS f180000_list_blocked_players;
```

Every column reads `t` when that file's work is in place and `f` when it is
not. An empty cell means a function the check reads is missing altogether (for
`f150200_flag_row`, the row), which for a column that reads a function is the
file not applied at all. The flag column reads `public.feature_flags`, which
the baseline creates; on a project without it the whole query stops with an
error that names the table.

Three columns also tell a first text from the current one (see above).
`f150000_unpublish_ghost` reads `f` on the first text of that file.
`f150100_clean_names` reads `t` only when the cleaner's pattern is spelled with
backslash-u escapes, which is the current text: it looks at the text of the
function, because a test name handed to the cleaner read `t` on an intact first
text and so could not tell the two apart. `f150200_flag_row` is empty on the
first text of its file, which never inserted the row, and reads `f` when someone
switched the flag off by hand; running the current file again does not turn it
back on. Every `f` or empty cell is repaired the same way, by running that
file, and in filename order if there are several.

The function itself has no catalog entry to read. Post it a body of `null`
with the anon key the site is built with, which changes nothing:

```sh
curl -s -i -X POST "https://<project-ref>.supabase.co/functions/v1/replay" -H "apikey: <anon key>" -H "authorization: Bearer <anon key>" -H "content-type: application/json" --data 'null'
```

The current function refuses the body before it touches the database and
answers HTTP 400 with `{"ok":false,"error":"bad"}`. The older one fails while
reading the body and answers HTTP 500 with `{"ok":false,"error":"server"}`.

## 1. Discord application

Discord is the primary link. The client asks for the scopes `identify` and
`guilds`. `identify` is the username. `guilds` is the server list, used once,
on the way back from Discord, to suggest players who linked and share a
server. The request to Discord is `GET https://discord.com/api/users/@me/guilds`.

Only the numeric server ids are sent to `remember_guilds`. It needs a linked
Discord login, keeps ids of 17 to 20 digits, at most 100, replaces the
account's earlier list each time, and is paced (`social_guilds`, see Rate
limits). It stores a digest of the server's pepper, a colon and the id, and
returns a count. `social_digest` is SHA-256 where `pgcrypto` is installed,
which the migration says is the hosted case, and MD5 where it is not. Check
with `SELECT extname FROM pg_extension WHERE extname = 'pgcrypto';`. Unlinking
Discord deletes the handle and those hashes.

1. Open <https://discord.com/developers/applications> and create an application.
   A bot is not required. Do not add privileged gateway intents.
2. Open **OAuth2**. Add this redirect:

   ```text
   https://wqdrbywcktxgytkyqcco.supabase.co/auth/v1/callback
   ```

3. Copy the **Client ID** and create a **Client Secret**. Reset the secret if
   it has been pasted anywhere else; the dashboard stores it, the repo does not.
4. In the Supabase dashboard, open
   <https://supabase.com/dashboard/project/wqdrbywcktxgytkyqcco/auth/providers>
   and enable **Discord**. Paste the client id and secret. Save.
5. The scopes are requested by the app (`identify guilds`). You do not put
   them on a bot. Leave the default Discord scopes in the provider if the
   form has a scopes field, and make sure `identify` and `guilds` are allowed.
   Do not request `guilds.members.read` or any scope that lists other people's
   accounts.

## 2. X (Twitter) OAuth 2.0

X is for a handle on the profile and for the "Share the invite on X" link
(`https://x.com/intent/post`, built by `xIntentUrl` in
`src/lib/social/friends.js`). The app does not read followers.

1. Open <https://developer.x.com/> and create a project and an app with
   **User authentication settings** turned on.
2. Set the app type so users can sign in (OAuth 2.0). Set the callback URL to
   the same Supabase callback:

   ```text
   https://wqdrbywcktxgytkyqcco.supabase.co/auth/v1/callback
   ```

3. Permissions: Read. Scopes the app requests are `users.read` and `tweet.read`.
   Do not enable `follows.read`. Do not add a bearer token to this repo, and
   do not call `https://api.x.com`.
4. Copy the OAuth 2.0 **Client ID** and **Client Secret**.
5. In the same Supabase providers page, enable **X** (the dashboard still
   labels the provider Twitter). Paste the client id and secret. The provider
   id the API uses is `twitter`. Save.

## 3. Manual identity linking

Linking adds Discord or X onto an account that is already signed in. That is
manual linking, and it is off until you turn it on.

1. Open Authentication settings for the project:
   <https://supabase.com/dashboard/project/wqdrbywcktxgytkyqcco/auth/providers>
2. Enable **Manual linking** (the control sits with the provider configuration).
3. On a self-hosted GoTrue, the same switch is
   `GOTRUE_SECURITY_MANUAL_LINKING_ENABLED=true`.

If the switch is off, the link button still shows once the provider is
enabled, and the click tells the player that linking is not switched on. It
does not half-link.

A player can unlink whenever they have another way in (the email login counts).
Unlink calls `unlinkIdentity`, then `sync_links`, which deletes the derived
handle and, for Discord, the guild hashes. The last login cannot be dropped:
the game says "That login is how you get in. Add another before you drop it."

## 4. Redirect allow list

`linkIdentity` sends the player back to the site, not to the Supabase callback.
The callback above is only for Discord and X to talk to Supabase.

In Authentication → URL configuration, set:

- Site URL: `https://terribleteddies.vercel.app`
- Redirect URLs, including local and preview if you use them:

  ```text
  https://terribleteddies.vercel.app/**
  http://localhost:8080/**
  ```

Add each preview origin you actually use. A redirect that is not on the list
is refused and the link never completes.

## 5. Realtime presence

Pals see each other as around, in a fight or at the bar. A player can appear
offline. Strangers do not get the socket.

The client (`src/lib/social/presence.js`) opens one private channel per
person, `presence:<id>` (it joins with `config.private: true`), for the player
and for each pal. It is loaded after sign-in.

Three modules open a Realtime socket, and the build lets only them resolve the
real `@supabase/realtime-js`: this one, `src/lib/push/runtime.js` (the push
toasts, `docs/PUSH_SETUP.md`, "Realtime toasts") and `src/lib/pvp/client.js`
(Pub Brawl). The `realtime-split` plugin in `vite.config.js` names them; every
other importer, the entry chunk included, gets a stub whose `channel()` throws.
A fourth module that opens a channel has to be added to that list or it fails
at runtime with no build error, and nothing tests the list.

1. **Allow public access** (Realtime settings) is a project-wide dashboard
   setting, and nothing in the repo can read it. Presence does not need it
   changed: it asks for a private channel, which is what makes Realtime check
   the policies below. The other two socket users join public channels, with no
   `private`, that carry Postgres Changes: `inbox:<id>` (push toasts, on
   `push_inbox`) and `pvp-<id>` (Pub Brawl, on `pvp_views`). The repository
   cannot show whether the platform still accepts a public channel with the
   setting off, and neither failure would be loud: the push runtime's
   `subscribe()` has no status handler, so the toast would just never come, and
   Pub Brawl would fall back to its poll (every 750 ms in a match and every 3 s
   in the queue, against 5 s while the socket is up), which keeps it working and
   costs edge calls. So leave the setting as the project has it. If it is
   already off (earlier versions of this page told the owner to turn it off, so
   a project set up from one may have it off), or you turn it off, check the
   push toast straight away: with Pings on and a game open, a ping from another
   account (a dare, or a pal coming online) raises a toast. If it does not, turn
   the setting back on.
2. Apply the SQL after Realtime is enabled. `20261110140000_social_links.sql`
   adds `social_presence_select` and `social_presence_insert` on
   `realtime.messages` only when that table and `realtime.topic()` already
   exist when the file runs. It does not create or alter the table (hosted
   Supabase rejects that). If Realtime was enabled later, run the policy block
   at the bottom of that file again.
3. The select policy, `social_presence_select`, calls
   `can_see_presence(social_uuid(split_part(topic, ':', 2)))`. The insert
   policy, `social_presence_insert`, calls neither: it only lets a player track
   presence on their own `presence:<their id>` topic. `can_see_presence` is true
   for the player, and for a pal who has not chosen to appear offline, and never
   across a block in either direction.
4. `20261212100000_presence_policy_grant.sql` grants `authenticated` EXECUTE on
   `social_uuid(text)`. The select policy runs as the signed-in player, so
   without the grant every join is refused with "permission denied for function
   social_uuid". The client waits only for a confirmed join, so pals just show
   as not around and nothing says why. A database that applied the social SQL
   before this file has that symptom until it is applied.
5. `vercel.json` already allows `wss://*.supabase.co` and
   `https://discord.com` in `connect-src`. No other host is required.

## 6. What the player can do after this

- Link or unlink Discord and X from **Rankings → The ladder → The room**,
  under Pals. A line under the buttons says who can see the handle (see Linked
  handles).
- Search by game name, or by a whole Discord handle ("A name, or a whole
  Discord handle", 2 to 32 characters, the button "Find them"). See
  suggestions for people who share a hashed Discord server; a suggestion
  carries a game name only.
- Send, accept and decline friend requests. Accepting makes both players
  follow each other. "Stand up" ends the friendship and leaves the follows.
  "Block" asks twice (the first press arms it for six seconds), then ends the
  friendship and the follows and closes the doors listed under Blocking. The
  **Blocked** list under the pals gives each blocked player an "Unblock"
  button, which ends the block and nothing else.
- Bring someone: "Write an invite" makes a link and its QR code, which the
  player can copy ("Copy the invite") or post to X ("Share the invite on X").
  Opening `/?friend=<code>` after sign-in makes the two players friends, once,
  and says "You are in". A refused link says "Invite refused" and the reason;
  a link the server did not answer says nothing and is tried again at the next
  start of the game in that tab (see Rate limits for the lines).
- Dare a pal from the pals list: "Slide into their DMs. Well, their deck."
  deals a ghost brawl now, and "Say it to their face" records a live dare
  (see Dares).
- Fight a ghost on **Brawls**: "A stranger" draws a saved deck, "Take this
  code" takes a dare link's, and the pals who left a deck out are listed above
  them. Pub Brawl offers the same draw ("Nobody human. Fight a ghost.") once its
  queue has waited 20 seconds with nobody to match, and starts the fight with
  the deck's cards in hand, as the ladder does. How the result reaches the
  rating is in How a ladder fight is paid.
- Arrive at the ladder by a link: a dare link (`/?duel=<code>`) opens
  **Brawls** on that challenger, and a room link (`/?social=room`, which is also
  what a ping's tap opens) or a taken invite opens **The room**. The end of a
  brawl brings its receipt back to **Your card**, shown once. Each is news for
  one opening (`useSocialDialog`): closing the ladder forgets it, so the next
  opening, however it is made, lands on the player's own card.
- Follow someone by their dare code (the Room has a field and a Follow
  button). "Who you follow" lists them, each with a "Drop" button that ends the
  follow, and the nights they have left open to followers appear under "From
  the stools you follow".
- Star, share and stop sharing a night, and take the deck off the bar (see
  Replays and Taking a deck off the bar).
- Appear offline.
- Download what the account holds from **Settings → Your data** (see The data
  download).
- Open **This week → Friends** to rank against friends only.

## 7. The rules the database enforces

### Dares

`challenge_friend(p_friend, p_mode)` is the one server entry for a dare, and
`challengeFriend(friendId, mode)` in `src/lib/social/client.js` is the one
client entry. Do not add a second. It answers, in this order: signed out
(`PT401`), `self`, `missing` (a mode that is neither `ghost` nor `live`),
`slow` (12 an hour), `no` (not pals, or blocked either way).

- `ghost` deals the pal's published deck as a ghost brawl now, through
  `ladder_issue(p_friend, 'challenge')`. An open ticket is resumed rather than
  dealt again. Otherwise `ladder_issue` answers `missing` when the pal has no
  deck on the bar, `capped` when the two of you have had 8 dares in a rolling
  day (the game says "You two have had 8 dares in a day, which is all the bar
  allows. Try again later."), and then `slow` from its own pace, 8 tickets in 10
  minutes. The cap is asked before the pace on purpose, so a pair that has dared
  enough is not told to wait. The answer carries `seam: 'ladder_matches'`.
- `live` inserts a `public.friend_challenges` row (`mode = 'live'`,
  `status = 'open'`) and answers with `seam: 'friend_challenges'`. It deals no
  deck and opens no room. The pals list says so in words: "Dare sent. A dare is
  only a message, so nothing starts by itself. Pub Brawl is where a live one
  happens. If their pings are on, they will hear about it."
  (`LIVE_DARE_NOTICE` in `src/lib/social/friends.js`).

A dare that is dealt or recorded writes a `friend_challenges` row (a ghost dare
that is refused, or that resumes an open ticket, writes none), and the trigger
`push_friend_challenge` queues a ping to the pal, one that opens the room, when
their Pings and Dares switches are on. A pal with no saved notification
settings gets nothing: the row is written and nobody is told. A ping that is
not sent never stops the row. `docs/PUSH_SETUP.md` has the push side.

Nothing fulfils, expires or deletes a live dare. A row is deleted only when
either account is. `accept_friend_challenge`
(`20261110170000_push_notifications.sql`) is the only thing that turns a row
`accepted`, and no client code calls it; `Settings.pings.test.jsx` fails the day
something does, so that the Dares line in Settings is reworded. Pub Brawl (the
queue and invites, `20261110130000_pvp_matches.sql`) has its own entry points
and does not read these rows, so a live dare starts nothing in it. The notice
says exactly that, and it must not say live play is closed, because Pub Brawl is
on the menu. When a live room can be opened from a dare, either fulfil the open
rows or replace the live branch of `challenge_friend`, and change the notice
with it.

### How a ladder fight is paid

A ladder fight is a `ladder_matches` row (kind `queue`, `challenge` or `cup`)
opened against a copy of the ghost's deck. A player has one open at a time, and
one nobody finished in 45 minutes expires. A match is paid once, by one of two
paths, and which one is settled when the fight starts, by whether the server
locked a deal for it.

**Replayed** (`20261215120000_ladder_ghost_replay.sql` and the
`verify-house-reward` function). The board asks the function for a ticket,
naming the match and the deck the player sat down with. The function reads the
match under the caller's id (it has to be theirs, open, and carry its deck
copy, else `match`), refuses a deck that the starters and the account's cloud
save do not between them hold (`deck`), has `issue_reward_ticket('ladder')` draw
a seed as the player, and has `lock_reward_deal` (service role only) store the
deal: both decks as catalogue ids, the match id, the ghost's deck copy,
difficulty `normal`, the standard rule and the engine version the fight is dealt
on. `prepareLadderDeal` (`src/lib/ladderDeal.js`) builds that deal, and the
function builds it again from the stored copy before it replays, so the
opposing cards are the copy on the match and never a list the client names; the
board reads the same file to tell which path a fight is on (`ladderResultPath`).
The board plays the fight from the seed. When it ends the board posts its
action log (400 moves at most; walking away is a concede in it) and the
function plays it again from the locked seed. A log that is not legal or
does not finish pays nothing. One that does is booked by
`apply_verified_house_reward`, which for a ladder ticket calls
`ladder_book_result` (the rating, the win or the loss, the match closed as
`reported`) and touches no coin. The ticket keeps a hash of the log and not the
log, so a second post finds the receipt and pays nothing. A result the server
cannot take yet (`early`, `slow`, or no answer) waits on the device under the
account that fought it (`terrible-teddies-fight-ledger`, twenty fights at most
for each account, three days at most) and is sent again after 16 seconds, then
after a wait that doubles, up to an hour, until the server answers, and at once
at each sign-in, before the next deal, when the connection or the tab comes back
and as the page goes. The database hands back a ladder ticket it opened in the
last 15 seconds, so the function and the board both check that a deal is of the
match and the deck it was asked for, and close it and ask once more when it is
not.

**Attested.** A client with no locked deal (a bundle from before this path, a
function that is not deployed or will not lock, a deck the account's save does
not hold) plays the ghost cards it was given and ends with
`report_ladder_result(match, won)`, and the server takes its word, within the
limits below. This is the old report, kept for clients that still send it; the
SQL marks the branch `TODO(ladder-legacy)` for removal once cached bundles are
gone. A match whose deal is locked is not paid this way: `report_ladder_result`
answers `unverified` to any result but a walk-away, books a walk-away
(`forfeit_open_match`) as one loss and closes the ticket so that the replay
cannot add a win to it, and answers the receipt of a match already booked.

Both paths book through `ladder_book_result` (service role only), which holds
the limits. A result counts only once the fight is 15 seconds old, the floor
(`early` before that, and the client sends again after 16). A forfeit is the
exception: `report_ladder_result` with its forfeit flag, which is what "Call it a
loss" sends (`forfeit_open_match`), is booked as a loss at once, with a locked
deal or without one, because the flag only ever makes a result a loss and so
cannot skip the floor on a win. A concede inside a replayed log is not a forfeit
in that sense: the replay books it as an ordinary result, and it waits for the
floor. A player's 25th won result of a UTC day closes the match `capped` with no
rating moved. A fight moves a rating by at most 32, a day gains at most 80 and
loses at most 80, and a rating stays between 100 and 2400. The pace is 10
results in 10 minutes (`social_result`), asked of `consume_rate_limit` for the
player being booked (`20261215130000`): the replayed path reaches the function
as the service role, where `auth.uid()` is null, and `20261215120000` as it
stands asks `social_rate_limit`, which reads it, so a project that holds that
file and not the hotfix refuses every replayed result (the function answers `slow`, and the client
sends the result again until the hotfix lands).

`verify-house-reward` has `verify_jwt = true` and no secret of its own: it reads
`ALLOWED_ORIGIN` and `DENO_ENV`, the two the Pub Brawl functions read, and what
the platform injects. With `ALLOWED_ORIGIN` not naming the site, the browser's
call is refused by CORS and every ladder fight takes the attested path. Closed
tickets are kept 30 days, so that a repeat finds its receipt, and open ones
nobody redeemed go after 2: the nightly `reward-ticket-prune` job (04:40 UTC)
does it, and the migration schedules it when `pg_cron` is installed and says in
a NOTICE that it did not when it is not.

| File or function | Missing, new client live | Applied, old tab still open |
| --- | --- | --- |
| `verify-house-reward`, or `20261214120000` and `20261215120000` | No ticket can be issued, so the board plays the ghost cards it was given and reports its own result: the attested path, with its limits. Nothing in the game says so. | The old tab never asks the function. It reports its own result, which pays as the attested path for a match with no locked deal. |
| `20261215130000`, with `20261215120000` applied | A locked deal is replayed and then refused (the function answers `slow` for any error of the apply, and the client sends the result again), so the fight books nothing and the ladder shows no receipt until the hotfix is applied; the next send then books it, while its ticket stands (open tickets with no receipt go after 2 days). The match stays open until it expires or the player walks away from it. | No change. |

Which of the two files the project holds, read-only. The first column reads `t`
once `20261215120000` is in. The second reads `t` once `20261215130000` is too,
`f` while only the first file is, and is empty when the function does not exist:

```sql
SELECT
  to_regprocedure('public.ladder_book_result(uuid,uuid,boolean,boolean)') IS NOT NULL AS f1215120000_ladder_replay,
  strpos(pg_get_functiondef(to_regprocedure('public.ladder_book_result(uuid,uuid,boolean,boolean)')), 'consume_rate_limit') > 0 AS f1215130000_book_rate_limit_user;
```

### Blocking

"Block" on a pal's profile asks twice. The first press arms the button for six
seconds: it reads "Press again to block", and a screen reader hears "Press again
to block <name>. The stool and the follows go with it." (when the server can list
blocks it adds "Lifting the block later does not bring them back."). A blur,
Escape or any other move disarms it, and a second press within 400 ms of the
first, the tail of a double-tap, is ignored. The second press calls
`block_player`, which is paced at 10 a day (`slow`; Block asks with no context,
so the game words it "The bar needs a minute.") and answers `no` for a player
that does not exist. In one transaction it records the block, ends the
friendship, declines any request pending between the two and deletes the
follows in both directions. The game then says "Blocked. They will not see you
at the bar." and, when the block is on the list below, adds "You can undo that
from Blocked, further down. The stool and the follows do not come back."

**Blocked** is the section of the pals panel that undoes one. It shows only when
the player has blocked someone, and each row is the blocked player's game name
(never a linked handle) with an "Unblock" button, under the line "Unblocking
ends the block and nothing else. The stool and the follows do not come back."
`list_blocked_players()` (`20261212180000`) feeds it: the caller's own blocks,
newest first, at most 200 (older ones stay in force and come into the list as
newer ones are lifted), for a signed-in player only (`PT401` otherwise). It
never returns the rows where the caller is the one blocked, so a player who was
blocked reads an empty list exactly as one who blocked nobody does, and a block
is not announced. `unblock_player` deletes the block row and nothing else
(`self` for the caller's own id, no pace), and the game says "Unblocked <name>.
The stool and the follows do not come back." When the server cannot answer the
list (the function is missing, or the call fails) the client shows no section
and no complaint, and the first-press line and the notice after a block leave
out the sentences that point at it.

A block works whichever of the two made it: `social_blocked` is true while a row
exists in either direction. If both players blocked each other, one lifting
theirs leaves the pair closed until the other lifts theirs too, and the one who
lifted is not told that the other's stands. The doors below stay shut to the pair
for as long as either block does:

| Door | What a blocked pair gets |
| --- | --- |
| Friend request | `no`. |
| Invite link | `no`. |
| Search and suggestions | The other player is left out. |
| Follow by dare code | `missing`, the answer for a dead code, so a block is not announced. It is checked before the 40-follow cap and the pace (`social_follow`, 20 an hour), so a refused follow spends neither. |
| Dare | `no`. |
| Pings | Not queued. |
| Presence | Never visible, in either direction. |
| Watching nights | The feed leaves the owner out, and the followers' rule below requires no block. |

`20261212140000_block_closes_follow.sql` closed the follow door, which was the
gap: a dare code is not secret, `weekly_board` prints the code of each of the
top fifty, so a player who had just been blocked could type it and follow
again. The same file deletes, once, the follows that already cross a block
(a second run finds none).

What a block does not close, on purpose. The two players who sat at a night
can still open it. A public share link is a capability that anyone holding it
can use, so a blocked player who has the link can still watch; Stop sharing
kills it. The ghost-code pages (the lineup, the dare link, a gang's tag) stay
open to anyone with a code.

### Replays

A night is saved by the `replay` function when a battle the board dealt itself
ends, and by the server when a Pub Brawl match ends. A fight the server dealt
(`verify-house-reward`) keeps no night yet. The function checks the log's shape and
size, asks for the player's pace, walks the log through the game engine and
refuses one that does not play. It answers `auth` (401: no signed-in player),
`bad`, `size` (over 8192 bytes), `incompatible` (another engine version),
`slow`, `server` or an error the engine names, and the game ignores a refused
save, so there is no "Watch it back" on the result slip. It also cleans the
two seat names in the log: accents fold to their letters, anything that is not
an ASCII letter, digit, space, underscore, full stop, question mark, hyphen or
exclamation mark is dropped, the name is cut to 24 characters, and fewer than
two left becomes "You" or "Them". The log is walked again under the cleaned
names and stored with the new hash.

Who can open a night (`replay_allowed`):

| The night's setting | Who can open it |
| --- | --- |
| Ordinary (the default, `participants`) | The two players who sat at the table. |
| "Followers can watch" (`friends`) | The two players, and anyone who follows the owner and is not blocked either way. Pals follow each other when they accept, so they are in unless one dropped the follow. |
| "Share the night" (`public`) | The same as Followers can watch, plus anyone holding the link `/?replay=<code>`. |

Unfriending leaves the follows, so a former pal who still follows can still
watch; a block deletes them. `replay_open` answers `missing` for an id or code
that does not exist and `private` for one the viewer may not open, and it
returns the share code only to the owner. The database answers a signed-out
caller who holds a code, but the game opens `/?replay=<code>` only after the
age door and sign-in. The feed, "From the stools you follow", is the 30
newest nights of people you follow whose setting is Followers can watch or
Share the night.

Either share button gives the night a code, and a night with a code counts as
kept. The link `/?replay=<code>` opens for strangers only while the night is
public, so a Followers can watch night has a code that opens nothing for them.
Stop sharing (shown only while the night has a code) calls `replay_unshare`:
the setting goes back to ordinary, the code is erased, a star is left alone,
and sharing again mints a new code, so the old link answers `missing`. It ends
follower viewing as well. A setting the share call does not know is refused
with `bad`; before `20261212140000` it was read as public and given a link.

Followers can watch tells the player "Anyone who follows you can watch this
from their feed. Your friends follow you, unless they have dropped you."

A failure the bar has no line for (a server error, no network) says what failed
and no more: "Could not share this night right now." for Followers can watch,
"Could not create a share link right now." for Share the night, and "Could not
update star right now." for the star, which changes only when the bar's answer
is not a refusal. A night that does not open says "That night is not yours to
watch." for any answer without a log except `incompatible`, which says "This
night was dealt by an older engine. It will not play back."; "Could not reach
the bar for that tape. Try again in a moment." is for a call that is rejected
outright. The player is a modal dialog (`useDialog`): Escape and the system
Back close it, Tab stays inside it, and focus goes back to where it was.

The shelf and the paces:

| Action | Rule, and what the game says |
| --- | --- |
| Star it, or either share button | A player keeps at most 50 nights, starred or with a code. A night already kept takes no new place, and a player already past 50 keeps what they have and cannot add. The count is taken under a per-player lock, so two requests cannot both read 49. A refusal is `full`: "The bar will not keep any more nights for you. A night stops counting once it is neither starred nor shared." |
| Unstar | Frees a place only for a night that never had a code. |
| Stop sharing | Frees the place unless the night is also starred. Says "Not shared any more. The old link is dead." and, for a night that is not starred, adds "The bar will let the night go once newer ones push it out. Star it to keep it." On failure: "The bar could not stop that share." |
| Star, unstar, share and Stop sharing | One pace between them, 30 in 10 minutes, then `slow`: "The bar needs a minute." |
| Saving a night | 60 an hour, asked of `replay_throttle` before the log is walked, so a flood costs a counter and not an engine run. `slow` from the function. |

A night with no star and no code is ordinary. It stays while it is inside the
last 50 ordinary nights of either player in it, and the nightly `replay-prune`
sweep removes the rest. The sweep is scheduled in two places.
`20261214235900_pvp_timeout_cheap_cron.sql` schedules it (with `pvp-timeout` and
the nightly `cron-detail-prune`) when `pg_cron` is installed. When it is not, the
migration schedules none of the three and says so in one NOTICE, "pg_cron is not
installed; pvp-timeout and cron-detail-prune were not scheduled", which does not
name `replay-prune`: the same early return skips it too.
`supabase/ops/pub_brawl_schedule.sql`, which is not a migration and which the
deploy script does not run, installs `pg_cron` and `pg_net` and schedules the
same jobs. Either way the call reads two Vault secrets and posts to the function
with the cron secret (the ops file's header names them), and without them it
only logs `pvp cron vault secrets missing`.
`SELECT jobname, schedule FROM cron.job;` shows whether the jobs are scheduled.
A save also prunes the saver's own nights; since `20261212140200` it ranks only
those, where it used to rank everyone's.

### Taking a deck off the bar

A deck is on the bar from "Leave it on the bar" until the player takes it off.
"Take it off the bar" (on **The ladder → Brawls**, shown only while a deck is
on the bar) asks twice. The first press arms the button for six seconds,
reads "Press again to pull it" and says "Press again to pull the deck. The dare
link goes with it. A fight already started still finishes." The second press
calls `unpublish_ghost()`. It needs a session (`PT401` otherwise), has no pace,
and answers `{ok: true, removed: true}`, or `removed: false` when nothing was
on the bar, so a retry is safe.

In one transaction it:

- deletes the player's `ghost_decks` row. The dare code dies and the greeting
  goes with it; publishing again mints a new code;
- when a deck was removed, deletes the follows onto the player from everyone
  who is not a pal. Pals keep theirs; a former pal with a leftover follow
  loses it;
- leaves alone the player's own follows, tickets already dealt (a fight
  started finishes on the deck it was dealt) and the ladder row, rating and
  weekly entry.

The follows go because a follower's only handle on a follow is the owner's code:
"Who you follow" lists from the deck and Drop works by code. Without the
delete, a follow of a dead code could never be dropped, would count against
the follower's 40 and would keep the owner's followers-only and shared nights
in the follower's feed. A follow of a dead code answers `missing`.

The game says "Off the bar. That dare is dead and nobody can pick the deck.
Your rating stays on the board." or, when nothing was there, "Nothing of yours
was on the bar." On a server without the function it says "This server cannot
take a deck down yet. Yours is still on the bar."

The pages that print a dare link or a watch link, `/duel/<code>`
(`api/duel.js`) and `/slip/<id>` (`api/slip.js`), answer with
`Cache-Control: public, max-age=60`. A cache that honours it can keep showing a
pulled deck, or a link that is already dead, for up to a minute. After that a
code with no deck, an id with no slip (and no shared night) and a link that was
cut short are a 404 page that says there is nothing at the link and leads to the
front door. The database gets 2.5 seconds: past that, or when it refuses, the
page goes out in its general form ("Someone left a deck on the bar.") and is kept
for ten seconds only.

### Linked handles: who can see them

Game names are public: the leaderboard and every search show them. A linked
handle is what ties that pseudonym to a person elsewhere, so
`20261212150200_handles_for_pals.sql` makes one rule hold everywhere a row
carries a handle:

- A pal sees both handles, Discord and X, in the pals list.
- Anyone else finds a Discord handle only by typing the whole of it into the
  search. The match is exact and case-folded, never a part of a handle: with a
  partial match the order of the answers would spell the handle out letter by
  letter. The row that comes back carries the handle they typed.
- An X handle is never searchable and is shown to pals only.
- Suggestions and friend requests no longer carry a Discord handle at all.

`find_players` trims the text and takes 2 to 32 characters (`missing`
otherwise), is paced at 30 searches in 10 minutes (`slow`), leaves out
yourself and blocked pairs, and returns at most 12 rows ordered by exact game
name, game name starting with the text, whole Discord handle, then game names
containing it. What remains: someone who already knows a whole handle can
learn the game name behind it, and a short handle can be guessed by trying
within the pace. The pals screen says it in words: "Pals can see the handles
you link. Anyone else finds your Discord handle only by typing all of it into
the search. Your X handle is for pals only." (`handleVisibility`).

That sentence is chosen by the client, from the link buttons shown (a provider
that is enabled or already linked) and from the `handles_for_pals` row of
`feature_flags`, which `20261212150200` seeds on. With the row on, the line for
Discord alone is "Pals can see the handle you link. Anyone else finds it only by
typing all of it into the search." and for X alone "Pals can see the handle you
link. Nobody else can." With the row missing or off the line is only "Pals can
see the handles you link." (or "...the handle you link."), because a server
without the SQL still gives both handles of any match to anyone, and the screen
must not promise otherwise. The flag is read through `flagEnabled` and cached on
the device (`terrible-teddies-flags`), refreshed once for each page load, so a
row seeded after a player's page loaded shows from their next load.
`find_players` does not read the flag; the rule is in the function. The first
text of `20261212150200` has the rule and no row, so a project holding it keeps
the short line until the current file is run once by hand.

### Names

`20261212150100_clean_names.sql` has two halves.

A linked login's display name is cleaned by `social_clean_name` when
`sync_links` stores it, and the file rewrites the names already stored, once.
It strips control characters, angle brackets, the soft hyphen, the Arabic
letter mark, the Mongolian vowel separator, the zero-width characters and
direction marks, the line and paragraph separators and the embedding and
override controls, the word joiner, the invisible operators and the isolates,
the interlinear marks and the byte order mark. It cuts to 32 characters, trims,
and falls back to "Linked" when nothing visible is left. It keeps characters
that are invisible alone but belong inside real names (the no-break and
typographic spaces, variation selectors, emoji tag characters, Hangul and
Braille fillers) and only counts them as empty when nothing else remains. The
zero-width joiner is stripped, so a joined emoji falls apart into its parts: a
cosmetic cost for a name that is only shown, never compared.

A game name is 2 to 20 characters: ASCII letters and digits, the space,
underscore, full stop, question mark, hyphen and exclamation mark.
`set_player_username` refuses anything else with "Username must be 2 to 20
characters" or "Username contains disallowed characters". It also refuses a
name that passes itself off as the house. `social_name_reserved` lower-cases
the name and reads it two ways: with everything that is not a letter dropped,
and with the digits 0, 1, 3, 4, 5 and 7 first read as o, i, e, a, s and t. If
either reading, with or without a leading "the", is one of house, chuck,
management, support, admin, administrator, staff, moderator, bouncer or
bouncerbruno, the answer is "That name is spoken for". So "Supp0rt",
"Support5", "Adm1n", "Sta ff" and "The  House" are refused, and "Chucky" and
"Housekeeper" are not. `upsert_player_profile` repairs a name rather than
refusing one, so there a reserved name falls back to a generated one
(`Player_` and the first 8 characters of the id).

This is not a uniqueness rule: every new account is "Fresh Meat" until it
picks a name, so uniqueness would refuse the first sign-in. Names already
stored are not touched. Look-alike letters from other alphabets are refused by
the game-name character set anyway. `set_player_username` has no pace: nothing
in it, and nothing on `players`, counts renames.

Two more places where a player types a name that others read take the same
rule, from `20261212170000_reserved_names_gangs_and_decks.sql`. `create_gang`
refuses a reserved gang name with "That name is spoken for" (SQLSTATE `22023`,
after its own check of the characters and length; the tag, three or four
letters, is not tested, since nothing on the list is that short), and the game
shows the server's sentence. `publish_ghost` repairs a reserved deck label to
"Saved deck", as it already repaired a label it could not print, so a publish a
player could make yesterday is still a publish. The shipped client always
publishes under "Saved deck" (`SocialHouse.jsx`), so only a hand-made request
can carry a reserved label. A gang or a label already stored keeps its name.
The file calls `social_name_reserved`, so `20261212150100` has to be there first
(see The social series).

The rule does not reach the name a Pub Brawl seat is opened under, on purpose
and for now. `pvp-queue` and `pvp-invite` take that name from the request and
pass it through `safeName` (`src/lib/social/ladder.js`: 2 to 24 characters from
the game-name character set, nothing more) into `pvp_enqueue`,
`pvp_invite_create` and `pvp_open_direct`, which store it as the seat's display
name and in the match state. A reserved name can still get there from a
hand-made request, or from the shipped client when it sends a game name that
never reached the server (a rename made offline stays on the device). Closing it
means redefining those three functions from the bodies `20261212120400` left
(the locks, the spent invite) and checking what a stored replay's hash covers,
because the hash covers the seat names; it is a change of its own.

In the game (Player Stats), `setPlayerUsername` in
`src/utils/supabaseClient.js` never throws and answers one of three things:
`{ ok: true, name }`, with the name as the server stored it;
`{ ok: false, message, refused: true }`, when a rule judged the name and said no
(a raised rule or a constraint); and `{ ok: false, message, refused: false }`,
when nothing judged it (signed out, offline, a missing function, a rejected
token, a server error or a failed transport). The rename shows at once on the
player's own device, one save at a time. On success the screen adopts the
server's form of the name. On a refusal it puts the previous name back, in the
field too, and shows the server's own line in an amber alert, for instance "That
name is spoken for" or "Username must be 2 to 20 characters". When nothing
judged the name it stays on the device and the screen says "Name saved on this
device. It has not reached the leaderboard yet. Save it again in a moment to try
once more." Saving again is the retry. When the server answers or the call
throws, the browser console logs "Error setting username:" with the cause.

### The data download

**Settings → Your data → Download my data** saves
`terrible-teddies-account.json` and shows the same text on the page.
`export_my_data()` needs a session (`PT401`, and `anon` is denied; the game says
"Sign in, then try again.") and is paced at 3 an hour, answering `PT429` ("slow
down"). The game says "Downloads are limited to 3 an hour. Wait up to an hour,
then try again." The figures are `ACCOUNT_LIMITS` in `src/lib/accountData.js`,
and `src/lib/accountData.test.js` reads them out of the newest migration that
defines `check_rate_limit`, so a retuned limit fails the build until the line is
retuned. Deleting the account has its own line ("Deleting is limited to 2 tries
a day. Wait up to a day, then try again.") and so do the staff counts ("Give it a
minute, then try again."); any other action gets "Too many tries. Wait a while,
then try again."

The sections are `account`, `email`, `exported_at`, `player`, `save`, `gems`,
`purchases`, `packs`, `rewards`, `notifications`, `social`, `ladder`, `pvp`,
`replays` and `left_out`. `social` holds `blocked`, `challenges`,
`discord_servers` (a count), `followers` (a count), `following`,
`friend_requests`, `friends`, `gangs`, `invites_made`, `invites_taken`,
`linked_logins`, `referred_by`, `referrals_made` (a count) and
`reports_filed`. `rewards` holds the reward `tickets` (kind, when issued and
redeemed, won, counted), the `retention_marks` and `party_doors` the account has
claimed, `coin_grants` (what the database has paid: `state`, the daily streak
and its shield with the last daily and battle dates; `grants`, each daily,
morning, night or fight grant with its period and coins; `doubler`, the two
times of each Coin Doubler window) and `server_economy` (`accepted` and
`anchored_at`: the amounts the account's own books accept, which is the copy of
the save's amounts the server corrects every upload against).

Three rules decide what a row gives:

1. Never another person's identity. Pals, rivals, opponents and the people a
   request or report names appear by display name only. Rows that exist
   because of someone else (who blocked or reported the player, who follows
   them, who redeemed their invite) are left out or reduced to a count. A
   declined request the player sent is left out too, because the game never
   tells the sender.
2. Never a secret or a capability. No invite, dare, replay share or referral
   code, no reward ticket id, queue claim token, pack receipt nonce or Coin
   Doubler nonce, no push endpoint beyond its host, no payment-processor
   reference or checkout link, no Discord server hash (the count stays), no
   provider user id and no integrity mark or ledger mark of the server's copy
   of the save's amounts.
3. The player's own record in full. A table with only the player's own columns
   goes out as the row less its owner column, so a column added later is
   exported without anyone remembering it. A table that points at other
   players or carries a secret is spelled out column by column, so a new column
   stays out until someone decides. Replays go out as a record (match, kind,
   setting, starred, shared yes or no, opponent name, time) without the move
   log or the code.

The file says what it leaves out: "Other players appear by display name only.
Left out on purpose: keys, codes and links that open something (invites,
dares, replay shares, referral and reward tickets), payment-processor
references, device endpoints beyond their host, move-by-move replay logs, the
identity of anyone who blocked, reported or followed you, and the house's own
bookkeeping about the amounts it corrected (integrity marks and its correction
log)."

Four account-keyed tables are not exported on purpose: `push_debounce`,
`push_hourly`, `pvp_views` and `save_tamper_log` (and the two without a foreign
key, `pvp_actions` and `rate_limits`). `save_tamper_log` is the house's own
record of the uploads it corrected and why, which would only show a forger where
the line is; the amounts it corrected to are exported under
`rewards.server_economy`. Two guards keep the file complete as the schema
grows.
`scripts/check-migrations.sh`, in the CI job `migrations`, fails when a table
with a foreign key to `auth.users` is neither read by `export_my_data` nor
named in its `v_skipped` list, when a skipped table is read after all, when a
listed table has lost its key, and when a public table with a plain `user_id`
and no key is not in `v_unkeyed`; its content checks fail if a secret marker
appears or a person who blocked, reported or followed the player is named.
The remedy it prints is to add the caller's own rows (other players by name,
no secrets) or to name the table in the list with the reason. And
`src/components/AccountData.test.jsx` reads the newest migration that defines
`export_my_data` and fails unless every section is named in the sentence above
the button (profile, save, gems and payments, pals, ladder and brawl history,
packs, rewards and notification settings), so the promise cannot outgrow the
file. A download from a server that lacks `20261212150300` says "Your copy is
ready. A file download has started, and the same text is below. This copy does
not hold <the missing parts>, which the server cannot hand over yet.", naming
the parts of the sentence above the button that the file lacks (`shortOf` in
`AccountData.jsx`). It looks only for the sections, so a server that has
`20261212150300` and not `20261222130100` hands over `rewards` without
`coin_grants` and `server_economy`, and the page says nothing about it.

Deleting the account (`delete_my_account`, as `20261212120100` defines it) is
more than removing the sign-in row, because several places hold the player with
no foreign key behind them. Before the row goes, the function deletes the
account's `rate_limits` and `pvp_actions` rows and the `push_debounce` rows that
name it as the actor, clears its id from the `ladder_players` rows that name it
as a rival and from the stored result of its Pub Brawl matches, and puts "A
former regular" in its place on the `pvp_slips` of those matches. After the row
goes, `pvp_close_orphans()` finishes the matches that were left with one seat.
The foreign keys carry the rest. That includes the reward tickets and, since the
economy files, the database's own books of the account's economy:
`coin_grant_state`, `timed_coin_grants`, `coin_doubler_spans`, `economy_wallet`
and `save_tamper_log` are each keyed to `auth.users` with `ON DELETE CASCADE`.
`economy_mac_key`, the one row holding the key the server signs its copy with,
is not an account's, and no client role can read it. A sale stays, with the
account taken off it (`purchases.user_id` is `ON DELETE SET NULL`).

### Rate limits

Windows are fixed, per player and action. A window starts at the first counted
call and a refused call does not move it, so a player who hits a limit waits
for that window to end, not for a sliding hour. A pace refusal is `slow`, and
the game words it "The bar needs a minute." whatever the window, with one
exception that names its own figure: the data download ("Downloads are limited
to 3 an hour. Wait up to an hour, then try again."). Redeeming an invite has a
line of its own in the table too ("Only 10 tries a day. Open the link again
later."), but the game never says it: an invite refused for pace is asked for
again and nothing is shown. A refused Block or search is worded with no
context, so it gets the plain line.

A cap (`capped`) is another refusal, and one code is answered in several
places, so the game words it by where the player asked
(`SOCIAL_CONTEXT_REASONS` in `src/lib/social/client.js`; `reasonText(result,
context)` picks the line, and a message the server sent wins over all of
them):

| Where the player asked | The cap | What the game says |
| --- | --- | --- |
| Follow by code (`follow_player`) | 40 follows. Pals count, and a pal's follow is made without looking at the cap, so a player can hold more than 40 and still be refused at it. | "You follow 40 players or more, the most the bar allows. Drop some first." |
| Join a gang (`join_gang`) | 12 members | "That gang is full. It holds 12." |
| Draw in the cup (`draw_cup`) | 3 finished cup fights in the ISO week | "That is all 3 dances for this week." |
| Draw a stranger's deck (`draw_ghost`) | 3 finished fights in the ISO week against the same player | "You two have fought 3 times this week. That is as many as the bar allows." |
| Dare a pal or open a dare link (`challenge_friend`, `open_challenge`) | 8 dares in a rolling day between the same two players | "You two have had 8 dares in a day, which is all the bar allows. Try again later." |
| Redeem an invite (`redeem_friend_invite`) | 40 uses of the code | "Used 40 times. Ask them for a new one." |
| Anywhere else | | "That is as many as the bar allows." |

`src/lib/social/refusalCopy.test.js` reads the newest definition of each of
those functions and fails when a migration moves a figure, or when the server
learns to refuse somewhere nobody has worded, so these lines are retuned with
the cap. The other refusals of an invite redemption, shown under the title
"Invite refused", are "The bar has no invite by that code.", "That is your own
invite.", "That invite is not open to you." (a blocked pair) and "You already took
that invite."; a server newer than the client
that answers a reason it has no line for gets "The bar would not take that
invite."

| Action | Limit | Function | Key |
| --- | --- | --- | --- |
| Search (`find_players`) | 30 in 10 minutes | `social_rate_limit` | `social_search` |
| Friend requests | 20 an hour | `social_rate_limit` | `social_friend` |
| Create an invite | 8 a day | `social_rate_limit` | `social_invite_make` |
| Redeem an invite | 10 a day. Each code serves at most 40 players, each once. | `social_rate_limit` | `social_invite_take` |
| Follow by code | 20 an hour, and at most 40 follows (`capped`) | `social_rate_limit` | `social_follow` |
| Block | 10 a day | `social_rate_limit` | `social_block` |
| Report | 5 a day | `social_rate_limit` | `social_report` |
| Dare (`challenge_friend`) | 12 an hour | `social_rate_limit` | `social_challenge` |
| Ladder tickets (`ladder_issue`, `draw_ghost`, `open_challenge`) | 8 in 10 minutes | `social_rate_limit` | `social_ticket` |
| Ladder result (`report_ladder_result`, and the booking of a replayed one) | 10 in 10 minutes | `social_rate_limit` for a match that is not the caller's; `consume_rate_limit`, with the figures written in `ladder_book_result`, for the booking | `social_result` |
| Reward ticket for a ladder fight (`issue_reward_ticket`) | 30 in 10 minutes, `PT429`. The same count serves house and practice fights. | `consume_rate_limit`, with the figures written in the function | `reward_ticket` |
| Appear offline | 20 an hour | `social_rate_limit` | `social_presence` |
| Remember Discord servers | 6 an hour | `social_rate_limit` | `social_guilds` |
| Publish a deck | 6 an hour | `social_rate_limit` | `social_publish` |
| Star, share, Stop sharing | 30 in 10 minutes | `replay_throttle` | `replay_keep` |
| Save a night | 60 an hour, asked by the function | `replay_throttle` | `replay_save` |
| Data download | 3 an hour, `PT429` | `check_rate_limit` | `data_export` |

Three functions hold these, each with a key table of its own, and a key means
something only to the function that lists it. `social_rate_limit` and
`check_rate_limit` are both in `20261205191000_atomic_rate_limits.sql` and both
raise on a key they do not know. `social_rate_limit` also holds the gang, cup,
taunt, referral, rival, lineup and result limits, and the push ones
(`docs/PUSH_SETUP.md`); `check_rate_limit` holds the checkout, battle result,
pack, shortcut and account-data limits, the data download among them.
`replay_throttle` (`20261212140100_replay_caps.sql`, callable by the service
role only) holds the two replay keys and answers false for any other. All three
count through `consume_rate_limit`, which no client role can call. A function
that carries its own figures calls it directly, as `ladder_book_result` and
`issue_reward_ticket` do, so these key tables do not grow.

## 8. If a button is missing or a message looks wrong

| What you see | What is wrong |
| --- | --- |
| No Link Discord or Link X | The provider is off, or `/auth/v1/settings` did not answer. Enable it in the dashboard (sections 1 and 2). The rest of Pals still works. |
| "Linking is not switched on for this bar yet." | Manual linking is off (section 3). |
| "Pals are not open on this server yet." | `list_friends` is missing: `20261110140000_social_links.sql` is not applied. |
| Suggestions stay empty | Discord is linked but the return trip had no provider token, or the two players share no server. Link again from the game so the server list can be hashed. |
| Pals never show as around | The presence grant is missing (`20261212100000`) or Realtime is not set up (section 5). A pal who chose Appear offline also shows as out. |
| A search for a Discord handle finds nobody | A non-pal is found by the whole handle only, typed in full (case does not matter). A part of a handle never finds anyone, and an X handle is never searchable. A pal is found by game name. |
| A search of 25 to 32 characters answers "Nobody by that name is in the bar." | The server is older than `20261212150200`. |
| The line under the link buttons says only "Pals can see the handles you link." | The `handles_for_pals` flag row is missing or off, or the flag could not be read and the device holds no cached answer. `20261212150200` seeds it (its first text did not); see Linked handles. |
| "Say it to their face" starts no fight | Expected. It records a dare and shows "Dare sent. A dare is only a message, so nothing starts by itself. Pub Brawl is where a live one happens. If their pings are on, they will hear about it." (see Dares). |
| A pal says a dare never reached them | Their Pings or Dares switch is off, or they have no saved notification settings. The row is written either way. |
| Follow answers "That challenge is not on the bar." | The code is dead (mistyped, or the owner took the deck off the bar) or the two players are blocked. The answers are the same on purpose. |
| Follow answers "You follow 40 players or more, the most the bar allows. Drop some first." | The player holds 40 follows or more (pals count). Drop some from "Who you follow" in the Room. |
| Opening `/?friend=<code>` says "Invite refused" and a reason | The server ruled on the link: "The bar has no invite by that code." (an unknown code), "That is your own invite.", "That invite is not open to you." (a blocked pair), "You already took that invite.", "Used 40 times. Ask them for a new one." A pace refusal ("Only 10 tries a day") is not among these: it says nothing and the link is asked for again. A link the server ruled on is spent: the code is cleared from the tab's storage, from the address and from the page's memory, so signing in again on the same page load, as the same account or another, does not take it again. |
| Opening `/?friend=<code>` shows nothing | It worked (the toast "You are in" is brief and the Room opens), or the server gave no answer (a server error, a pace refusal, no network): then nothing is said and the link stays claimed by the account that opened it, which asks again after 4, 8 and 12 seconds, when the connection or the tab comes back, and at its next sign-in. A server with no such function (`unavailable`) spends the link without a word. An open tab that predates the notice says nothing for a refusal either. |
| "Take it off the bar" answers "This server cannot take a deck down yet." | `20261212150000` is not applied. |
| A gang called "The House", or a deck labelled "Admin", is accepted | `20261212170000` is not applied. |
| Creating a gang or leaving a deck on the bar answers "The ladder is not open on this server yet." | `20261212170000` was applied without `20261212150100`: it calls `social_name_reserved`, which does not exist, and the client reads the missing function as an unready server. Apply `20261212150100` (a run of the script sends it first; a project that ran `170000` by hand ahead of it needs the earlier file by hand too). |
| Creating a gang answers "That name is spoken for" | The name passes for the house (see Names). Expected. |
| A ladder fight ends and the rating did not move | Look at the match in `ladder_matches` (`status`, `won`, `delta`) and its ticket in `reward_tickets` (kind `ladder`, the match id inside `deal`; a `proof_hash` means the replay paid it). The usual causes: the fight was under 15 seconds old (the client sends again after 16); the player's day already held 24 won results (`capped`: the match closes and no rating moves); the replay was refused, either a log that does not play, or an apply that raised and was answered `slow`, which never clears (`20261215130000` is not applied); or a win was reported by hand for a match whose deal is locked (`unverified`). See How a ladder fight is paid. |
| Every ladder fight is paid the attested way | No ticket in `reward_tickets` carries a `deal` for the matches: `verify-house-reward` is not deployed, or `20261214120000` and `20261215120000` are not applied, so no ladder ticket can be issued, or the browser's call is refused by CORS because `ALLOWED_ORIGIN` does not name the site, or the player's deck holds a card the account's saved copy does not list (`deck`). The board then plays the ghost cards it was given and reports its own result, within the attested limits, and nothing in the game says so. |
| A ghost fight ends before it starts, on the Defeat panel, with "The deck would not lock. The fight is a loss. Reload before the next one." | The server locked a deal, and the board could not find every card of it in its own catalogue (a browser still on a bundle older than the server's card tables would do it). The board concedes the fight, and the replay books it as a loss. A reload brings the new bundle. |
| Stop sharing answers "The bar could not stop that share." | `20261212140400` is not applied, or the `replay` function is older than it. |
| A share or a star answers "Could not share this night right now.", "Could not create a share link right now." or "Could not update star right now." | The bar had no line for what went wrong: the network failed, or the `replay` function answered an error the game does not word (`server`, `auth`, `bad`, `missing`). The two refusals it does word say so (`full` and `slow`, above). |
| No "Watch it back" on the result slip | After a fight the board dealt itself, the night was not stored: the `replay` function is not deployed, was deployed before the SQL, or refused the save, and the game ignores that. A fight the server dealt still offers Watch it back from the packed house log on the result slip, even when that save is refused; the night is listed under Player Stats only once the `replay` function walks `walk: 'house'` logs. |
| A star or share answers "The bar will not keep any more nights for you." | The player already keeps 50 nights. Unstar a night that never had a code, or Stop sharing one that is not starred. |
| The name field snaps back to the old name and an amber line gives a reason, for instance "That name is spoken for" or "Username must be 2 to 20 characters" | The server judged the name and refused it (reserved, or the wrong length or characters). The old name is back on the device too. Pick another. |
| "Name saved on this device. It has not reached the leaderboard yet. Save it again in a moment to try once more." | Nothing judged the name: the player was signed out or offline, or the server answered with something that is not a rule (a missing function, a rejected token, a failure). The name stays on the device and the leaderboard keeps the old one. Saving again is the retry, and renames are not paced. The console logs "Error setting username:" with the cause. |
| Download my data says "This copy does not hold" some parts | `20261212150300` is not applied. |
| The downloaded file has no `coin_grants` or `server_economy` under `rewards`, and the page says nothing | `20261222130100` is not applied (the page checks the sections, not what is inside them). |
| Download my data answers "Downloads are limited to 3 an hour. Wait up to an hour, then try again." | Three downloads an hour (`data_export`), counted from the first of them. |
| A player asks to undo a block | **Blocked**, further down the pals panel: "Unblock" beside the name. It lifts the block and nothing else, and the stool and the follows do not come back. No Blocked section means the player has blocked nobody, or `20261212180000` is not applied, or the list could not be read. If both players blocked each other, the pair stays closed until the other lifts theirs too. |
