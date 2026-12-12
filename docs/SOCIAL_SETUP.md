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
| The web client (`src/`, `api/`) | Vercel builds `main` | At the merge. An open tab keeps the bundle it loaded, so an old client meets the new database for as long as tabs stay open. |
| The SQL (`supabase/migrations/`) | The Deploy Supabase workflow (`.github/workflows/deploy-supabase.yml`), or the same script by hand | When someone runs it. |
| The edge functions (`supabase/functions/`) | The same workflow and script, after the SQL | When someone runs it. |

The workflow runs on a push to `main` that touches `supabase/migrations/**`,
`supabase/functions/**`, `supabase/config.toml`, `scripts/deploy-supabase.sh`
or the workflow file, and on a manual dispatch. Its `migrate` job runs first
and its `functions` job waits for it, so a run that happens puts the SQL in
before the functions. Its own header warns that GitHub Actions on this account
may be billing-locked and says to run the script locally when it is. A merge to
`main` is therefore also what applies this SQL when the workflow runs: read the
SQL before the merge, not after it.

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
among them. `create-checkout-session` answers 503 "Gem shop opening soon" to
every Buy unless the project secret `PAYMENT_PROVIDER` is `stripe`, so if
Stripe is selling today, set that secret before any run that deploys functions
(`docs/payments-ccbill.md`, "Stripe is shut on the server too"; the same
document covers the two CCBill functions). To put out one function alone, run
the SQL half with `--no-functions` and deploy that function by hand:
`npx supabase functions deploy replay --project-ref <project-ref>`.

The script sends each migration newer than its baseline (`20261107160000`) as
one query, in filename order, and skips a file whose name (the part after the
timestamp) the project has already recorded. The first file the project
refuses stops the run: the files before it stay applied and the ones after it
have not run. Every file in the series below can be run again, so the repair
is to fix the cause and run the script again. SQL pasted into the dashboard's
SQL editor is not recorded under the file's name, as far as this repo can
tell, so the script sends that file again on its next run. That is safe for
this series.

### The social series

Ten files make up the series: `20261212100000`, then `20261212140000` to
`20261212150300`. They are not sent on their own. The script sends every
pending migration newer than the baseline, in filename order, so a run that
reaches the series has first sent whatever else is pending before it. Among the
files dated `20261212` that is, between and after the series, `110000` to
`110200` (the unique payment reference, restoring exactly what a reversal took,
the battle result brakes), `120000` to `120400` (Pub Brawl) and `160000` (the
push allowlist). A project that has not run the script for longer has older
files pending too: `--dry-run` lists exactly what a run would send.

One of them, `20261212110000`, can refuse on live data. It builds a unique index
over `purchases.payment_intent` and stops if the table already repeats a
reference; `docs/payments-ccbill.md` section 8 has the read-only query to run
before the merge. The run stops at the first file the project refuses, and the
`functions` job needs the `migrate` job, so a refusal there leaves
`20261212140000` onwards unapplied and no function deployed, `replay` and
`send-push` included, while the new client is already live. That is the
"missing, new client live" column below, with nothing in the game to say why.
The repair is to fix the cause and run the workflow or the script again: it
carries on from the refused file.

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
| `20261212150100_clean_names` | Reserved names can be taken, and direction overrides and zero-width characters stay in a linked login's name, so one can read backwards or look blank. | No change. |
| `20261212150200_handles_for_pals` | The search box takes 32 characters but the server still stops at 24, so a longer search answers "Nobody by that name is in the bar." The old search also hands both handles of any match to anyone, and suggestions and requests carry a Discord handle. | The old box says "A name, or a Discord handle" and stops at 24 characters, and a partial handle now finds nobody. |
| `20261212150300_export_my_data_complete` | The sentence above Download my data lists every part, but the old server's file holds only the profile, save, gems and payments. After the download the page names the parts the copy does not hold. | The old sentence made no list. No change. |

The `replay` function and the SQL have to arrive in that order. The function
asks `replay_throttle` (`20261212140100`) before it stores a night and calls
`replay_unshare` (`20261212140400`) to stop a share.

| State | What a player sees |
| --- | --- |
| `replay` deployed before the SQL | Every save answers `server`, because the pace it asks for does not exist yet. No night is stored, the result slip has no "Watch it back", and the game says nothing: it ignores a failed save. Stop sharing answers `server` too. This is the one direction to avoid. |
| The old `replay` function with the new SQL | Saves are not paced and a night's names are not cleaned. Stop sharing fails: the old function does not know the `unshare` operation and answers `server`. |

Everything else in the table is a nuisance that ends when the SQL lands. So
the safe order is all ten files in filename order, then the function, with the
client at any point; a run that nothing before the series refuses does exactly
that. After a partial run, the dry run lists the files still to send.

### Two files were edited after they were first committed

`20261212150000_unpublish_ghost.sql` first removed the deck and left the
follows made through its dare behind; it now removes them too (see Taking a
deck off the bar). `20261212150100_clean_names.sql` first wrote its invisible
characters as raw characters inside the pattern, and now writes them as
escapes so that no editor or copy can change the set. Neither first text was
on `main` before this merge, so only a database that ran this SQL from a
branch can hold one. The script matches by name, so such a database is
skipped. The checks below tell, and the repair is to run the current file once
by hand.

### Read-only checks

One `SELECT` over the catalog, run in the dashboard's SQL editor. It changes
nothing.

```sql
SELECT
  has_function_privilege('authenticated', to_regprocedure('public.social_uuid(text)'), 'EXECUTE') AS f100000_presence_grant,
  strpos(pg_get_functiondef(to_regprocedure('public.follow_player(text)')), 'social_blocked') > 0 AS f140000_block_closes_follow,
  to_regprocedure('public.replay_throttle(uuid,text)') IS NOT NULL AS f140100_replay_caps,
  strpos(pg_get_functiondef(to_regprocedure('public.replay_prune(uuid)')), 'WITH mine AS') > 0 AS f140200_prune_owner_scope,
  strpos(pg_get_functiondef(to_regprocedure('public.replay_summary(public.match_replays)')), 'jsonb_typeof') > 0 AS f140300_summary_names,
  to_regprocedure('public.replay_unshare(uuid)') IS NOT NULL AS f140400_replay_unshare,
  strpos(pg_get_functiondef(to_regprocedure('public.unpublish_ghost()')), 'public.follows') > 0 AS f150000_unpublish_ghost,
  public.social_clean_name('a' || chr(173) || chr(1564) || chr(6158) || chr(8203) || chr(8207) || chr(8232) || chr(8238) || chr(8288) || chr(8303) || chr(65279) || chr(65529) || chr(65531) || 'b') = 'ab' AS f150100_clean_names,
  strpos(pg_get_function_result(to_regprocedure('public.list_friend_requests()')), 'discord_name') = 0 AS f150200_handles_for_pals,
  strpos(pg_get_functiondef(to_regprocedure('public.export_my_data()')), 'left_out') > 0 AS f150300_export_complete;
```

Every column reads `t` when that file's work is in place and `f` when it is
not. An empty cell means a function the check reads is missing altogether.
`f150000_unpublish_ghost` reads `f` for the first text described above, and is
empty when the file is missing. `f150100_clean_names` tests behaviour: it hands
the cleaner a name made of the characters it has to strip, so it also reads `f`
if the characters were mangled on the way in. Either `f` is repaired the same
way, by running that file.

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

X is for a handle on the profile and for a "share invite" link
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
   already off (an earlier copy of this page said to turn it off), or you turn
   it off, check the push toast straight away: with Pings on and a game open, a
   ping from another account (a dare, or a pal coming online) raises a toast.
   If it does not, turn the setting back on.
2. Apply the SQL after Realtime is enabled. `20261110140000_social_links.sql`
   adds `social_presence_select` and `social_presence_insert` on
   `realtime.messages` only when that table and `realtime.topic()` already
   exist when the file runs. It does not create or alter the table (hosted
   Supabase rejects that). If Realtime was enabled later, run the policy block
   at the bottom of that file again.
3. Each policy calls `can_see_presence(social_uuid(split_part(topic, ':', 2)))`.
   `can_see_presence` is true for the player, and for a pal who has not chosen
   to appear offline, and never across a block in either direction.
4. `20261212100000_presence_policy_grant.sql` grants `authenticated` EXECUTE on
   `social_uuid(text)`. The policy runs as the signed-in player, so without the
   grant every join is refused with "permission denied for function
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
  "Block" ends the friendship and the follows and closes the doors listed
  under Blocking. Nothing in the game undoes a block.
- Share an invite link or its QR code. Opening `/?friend=<code>` after sign-in
  makes the two players friends, once. A refused redemption shows nothing; the
  game only speaks when it worked.
- Dare a pal from the pals list: "Slide into their DMs. Well, their deck."
  deals a ghost brawl now, and "Say it to their face" records a live dare
  (see Dares).
- Follow someone by their dare code (the Room has a field and a Follow
  button). The nights they have left open to followers appear under "From the
  stools you follow", and "Drop" ends the follow.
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
  `ladder_issue(p_friend, 'challenge')`, which spends its own pace (8 tickets
  in 10 minutes). An open ticket is resumed rather than dealt again. The
  answer carries `seam: 'ladder_matches'`.
- `live` inserts a `public.friend_challenges` row (`mode = 'live'`,
  `status = 'open'`) and answers with `seam: 'friend_challenges'`. It deals no
  deck and opens no room. The pals list says so in words: "Dare sent. Live
  rooms are not open yet, so nothing starts. If their pings are on, they will
  hear about it." (`LIVE_DARE_NOTICE` in `src/lib/social/friends.js`).

A dare writes a `friend_challenges` row (a ghost dare that resumes an open
ticket writes none), and the trigger `push_friend_challenge` queues a ping to
the pal, one that opens the room, when their Pings and Dares switches are on.
A pal with no saved notification settings gets nothing: the row is written and
nobody is told. A ping that is not sent never stops the row.
`docs/PUSH_SETUP.md` has the push side.

Nothing fulfils, expires or deletes a live dare. A row is deleted only when
either account is, and the client never calls `accept_friend_challenge`. Pub
Brawl (the queue and invites, `20261110130000_pvp_matches.sql`) is on this tree
with its own entry points, and it does not read these rows. When a live room
can be opened from a dare, either fulfil the open rows or replace the live
branch of `challenge_friend`, and take `LIVE_DARE_NOTICE` out with it.

### Blocking

`block_player` is paced at 10 a day (`slow`) and answers `no` for a player
that does not exist. In one transaction it records the block, ends the
friendship, declines any request pending between the two and deletes the
follows in both directions. `unblock_player` exists but only deletes the block:
the friendship and the follows do not come back, and no screen calls it
(`unblockPlayer` in `src/lib/social/client.js` has no caller), so a player
cannot undo a block from the game.

A block works whichever of the two made it (`social_blocked` is symmetric):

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

A night is saved by the `replay` function when a battle ends, and by the
server when a Pub Brawl match ends. The function checks the log's shape and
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
sweep removes the rest. The sweep is scheduled by
`supabase/ops/pub_brawl_schedule.sql`, which is not a migration, so the deploy
script does not run it. If `pg_cron` is installed,
`SELECT jobname, schedule FROM cron.job;` shows whether it is scheduled. A save
also prunes the saver's own nights; since `20261212140200` it ranks only those,
where it used to rank everyone's.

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
pulled deck, or a link that is already dead, for up to a minute.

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
in it, and nothing on `players`, counts renames. In the game, the rename shows
at once on the player's own device and the server's answer comes after, so a
name the server refuses (reserved, or the wrong length or characters), or a
call that does not get through (signed out, offline, a server error), leaves
the player seeing the new name while everyone else sees the old one, with
"Couldn't save that name for the leaderboard — other players still see your old
one." and no reason. The server's reason goes to the browser console ("Error
setting username:") and nowhere else.

### The data download

**Settings → Your data → Download my data** saves
`terrible-teddies-account.json` and shows the same text on the page.
`export_my_data()` needs a session
(`PT401`, and `anon` is denied) and is paced at 3 an hour, answering `PT429`
("slow down"); the game says "Give it a minute, then try again.", though the
window is an hour.

The sections are `account`, `email`, `exported_at`, `player`, `save`, `gems`,
`purchases`, `packs`, `rewards`, `notifications`, `social`, `ladder`, `pvp`,
`replays` and `left_out`. `social` holds `blocked`, `challenges`,
`discord_servers` (a count), `followers` (a count), `following`,
`friend_requests`, `friends`, `gangs`, `invites_made`, `invites_taken`,
`linked_logins`, `referred_by`, `referrals_made` (a count) and
`reports_filed`. Three rules decide what a row gives:

1. Never another person's identity. Pals, rivals, opponents and the people a
   request or report names appear by display name only. Rows that exist
   because of someone else (who blocked or reported the player, who follows
   them, who redeemed their invite) are left out or reduced to a count. A
   declined request the player sent is left out too, because the game never
   tells the sender.
2. Never a secret or a capability. No invite, dare, replay share or referral
   code, no reward ticket id, queue claim token or pack receipt nonce, no push
   endpoint beyond its host, no payment-processor reference or checkout link,
   no Discord server hash (the count stays) and no provider user id.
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
references, device endpoints beyond their host, move-by-move replay logs, and
the identity of anyone who blocked, reported or followed you."

Three account-keyed tables are not exported on purpose: `push_debounce`,
`push_hourly` and `pvp_views` (and the two without a foreign key, `pvp_actions`
and `rate_limits`). Two guards keep the file complete as the schema grows.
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
not hold" and names the missing parts.

### Rate limits

Windows are fixed, per player and action. A window starts at the first counted
call and a refused call does not move it, so a player who hits a limit waits
for that window to end, not for a sliding hour. Every refusal reads "The bar
needs a minute." (`slow`) whatever the window, except the data download.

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
role only) holds the two replay keys and answers false for any other.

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
| "Say it to their face" starts no fight | Expected. It records a dare (see Dares). |
| A pal says a dare never reached them | Their Pings or Dares switch is off, or they have no saved notification settings. The row is written either way. |
| Follow answers "That challenge is not on the bar." | The code is dead (mistyped, or the owner took the deck off the bar) or the two players are blocked. The answers are the same on purpose. |
| Follow answers "You two have fought enough this week." | The player already follows 40. The wording belongs to the ladder's weekly cap and this screen borrows it. |
| Opening `/?friend=<code>` does nothing | The redemption was refused (unknown or own code, a blocked pair, already used by this player, over its 40, or over the 10 a day), and the game does not say so. |
| "Take it off the bar" answers "This server cannot take a deck down yet." | `20261212150000` is not applied. |
| Stop sharing answers "The bar could not stop that share." | `20261212140400` is not applied, or the `replay` function is older than it. |
| No "Watch it back" on the result slip | The night was not stored: the `replay` function is not deployed, was deployed before the SQL, or refused the save, and the game ignores that. |
| A star or share answers "The bar will not keep any more nights for you." | The player already keeps 50 nights. Unstar a night that never had a code, or Stop sharing one that is not starred. |
| "Couldn't save that name for the leaderboard" | The server refused the name (reserved, or the wrong length or characters) or the call did not get through (signed out, offline, a server error). The game does not say which; the browser console logs "Error setting username:" with the reason. Renames are not paced, so a wait does not help. |
| Download my data says "This copy does not hold" some parts | `20261212150300` is not applied. |
| Download my data answers "Give it a minute, then try again." | Three downloads an hour. |
| A player asks to undo a block | There is no screen for it. |
