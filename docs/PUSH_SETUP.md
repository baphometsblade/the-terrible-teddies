# Push notifications

Pings are opt-in. The game asks for permission only after a player turns
Pings on in Settings. There is no native iOS or Android app. On iPhone and
iPad, Safari delivers Web Push only to a site that has been added to the
Home Screen, and only from Safari 16.4 onward. Settings says so.

A ping needs four pieces, and nothing creates any of them for you:

| Piece | You make it with | Missing |
| --- | --- | --- |
| Tables and functions | the migrations listed under "First-time setup order" | nothing is queued; the open game asks `my_notification_prefs`, gets an error and does nothing |
| `send-push` and its secrets | `supabase secrets set`, `supabase functions deploy` | a posted row is answered 404 (no function), 401 or 503, and stays unsent |
| A Database Webhook on `public.push_outbox` | the Supabase dashboard | queued rows are never posted: they wait in `push_outbox` with `sent_at` null. No migration creates the hook; the header of the push migration mentions a `pg_net` route, but the SQL contains none |
| `VITE_VAPID_PUBLIC_KEY` on the site | the site's build environment | Settings does not offer pings at all |

## Generate a key pair

Run this on your machine. It prints a public key and a private key. Do not
commit the private key, and do not paste it into the repo.

```sh
npx web-push generate-vapid-keys
```

Tests generate a pair in memory with the same library and throw it away.

Treat the pair as permanent. A browser subscription is made against the
public key, and the push service refuses a message signed with any other
(typically with a 401 or 403). `send-push` counts that as a failed device, not
a gone one: it deletes none of those rows, and the ping stays unsent for any
player whose devices all fail (see "When a ping does not arrive"). Each
player then has to switch Pings off and on again, and the off step matters:
switching on reuses a browser subscription that already exists, and only the
off step discards it.

## Secrets

The edge function `send-push` reads four Supabase secrets that you set, and
two that the platform injects:

| Secret | What it is |
| --- | --- |
| `VAPID_PUBLIC_KEY` | the public half of the pair; the same value as `VITE_VAPID_PUBLIC_KEY` on the site |
| `VAPID_PRIVATE_KEY` | the private half |
| `VAPID_SUBJECT` | a `mailto:` address or an `https://` URL for the push service; not shown to players |
| `PUSH_SERVICE_ROLE_JWT` | the legacy `service_role` JWT, which is the bearer the webhook sends |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | injected; the function's own database client uses them |

```sh
npx supabase secrets set \
  VAPID_PUBLIC_KEY="the public key" \
  VAPID_PRIVATE_KEY="the private key" \
  VAPID_SUBJECT="mailto:you@example.com" \
  PUSH_SERVICE_ROLE_JWT="the legacy service_role JWT"
```

Add `--project-ref <project-ref>` if the CLI is not linked to the project;
the id is `[project] id` in `supabase/config.toml`.

Hosted projects that have been migrated to the new `sb_secret_` API keys
inject that new key as `SUPABASE_SERVICE_ROLE_KEY`. It is not a JWT, so it
cannot pass `verify_jwt`. `send-push` also accepts `PUSH_SERVICE_ROLE_JWT`,
which is the legacy `service_role` JWT the database webhook sends as the
bearer. Do not put that JWT in the repo.

The browser needs the public key only. Set the same public key on the
site:

```text
VITE_VAPID_PUBLIC_KEY=the public key
```

Vite reads it at build time, so the site has to be rebuilt after it is set.
Until that variable is set, Settings says pings are not switched on and
does not ask for permission.

## The function

Name: `send-push`. POST only.

`verify_jwt` is `true` (`supabase/config.toml`). The gateway rejects a
missing or bad token. The function then compares the bearer, in constant
time, to `PUSH_SERVICE_ROLE_JWT` and to `SUPABASE_SERVICE_ROLE_KEY`, and
accepts a match with either. A player's JWT, or a token whose payload merely
claims `service_role`, matches neither, so a deploy with `--no-verify-jwt`
still cannot send a ping.

The checks run in this order, so nothing touches a row while the function is
unconfigured:

| Answer | Body | Meaning |
| --- | --- | --- |
| 405 | `reason: "method"` | not a POST |
| 401 | `reason: "forbidden"` | the bearer matches neither secret |
| 503 | `reason: "unconfigured"` | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` or `VAPID_SUBJECT` is empty |
| 400 | `reason: "missing"` | the body is not JSON, or names no row |
| 200 | `ok: true, sent: 0, reason: "sent"` | the row is already marked sent; nothing was done |
| 200 | `ok: true, sent, dropped, failed, skipped` | the row is marked sent |
| 503 | `ok: false, reason: "retry"`, the counts, `statuses` | every device that could be tried failed; the row stays unsent |
| 500 | `ok: false, error: "server"` | the function could not read the player's subscriptions or mark the row; sent to Sentry when `SENTRY_DSN` is set |

Deploy:

```sh
npx supabase functions deploy send-push
```

The Deploy Supabase workflow (`.github/workflows/deploy-supabase.yml`) does
this, after the migrations, on a push to `main` that touches
`supabase/migrations`, `supabase/functions`, `supabase/config.toml`,
`scripts/deploy-supabase.sh` or the workflow file itself, and on a manual run.
`npm run deploy:supabase` does the same by hand (it needs `curl`, `jq` and
`SUPABASE_ACCESS_TOKEN`); add `-- --dry-run` first to list what it would
apply. The workflow's own header says Actions on this account may be
billing-locked, in which case the script is the way. A project built from
`supabase/bootstrap.sql` has none of the push SQL, because that file stops at
the baseline (`20261107160000`) and the push migration comes after it.

The workflow and the script deploy every function, not only `send-push`: they
run `functions deploy` with no name, so every directory under
`supabase/functions` goes out, the Stripe checkout and the CCBill functions
among them. `create-checkout-session` answers 503 to every Buy unless the
project secret `PAYMENT_PROVIDER` is `stripe`, so if Stripe is selling today,
set that secret before any run that deploys functions
(`docs/payments-ccbill.md`, "Stripe is shut on the server too"). A migration
the project refuses stops the run before any function is deployed, `send-push`
included (`docs/SOCIAL_SETUP.md`, "Applying the SQL and the functions"). To
put out `send-push` alone, apply the SQL with `--no-functions` and deploy it
with the command above.

## The Database Webhook

Create it in the Supabase dashboard: table `public.push_outbox`, event
`INSERT`, a POST to the `send-push` function, with these headers:

```text
Authorization: Bearer <the legacy service_role JWT>
Content-Type: application/json
```

The bearer is the value you stored as `PUSH_SERVICE_ROLE_JWT`. Supabase's
webhook body (`{ "type": "INSERT", "record": { ... } }`) is what the
function reads: it needs `record.id` and `record.user_id`.

Creating the hook posts nothing retroactively. Every row queued while no hook
existed waits unsent, and stays that way unless you replay it by hand.

## First-time setup order

The migrations that change push, in order: `20261110170000_push_notifications.sql`
(tables, functions, triggers), `20261205191000_atomic_rate_limits.sql` (the
current `push_enqueue`, the hourly cap and the push rate limits) and
`20261212160000_push_endpoint_allowlist.sql` (the allowlist and the cap of
five). `npm run deploy:supabase` applies every migration past the baseline in
order, these included, and with no flag then deploys every function: it does
the deploy half of step 2 before the secrets exist. `send-push` then answers
503 `unconfigured` to anything that posts to it, and nothing posts until step
3, so a player sees nothing.

| Step | Do | Until the next step, a player sees |
| --- | --- | --- |
| 1 | Apply the migrations | nothing: Pings are off for everyone, and the site does not offer them yet |
| 2 | Set the four secrets and deploy `send-push` | nothing |
| 3 | Create the Database Webhook | nothing |
| 4 | Set `VITE_VAPID_PUBLIC_KEY` and rebuild the site | Pings appear in Settings; from here a player can switch them on |

The site key goes last because it is the only step that lets a player ask for
anything. Out of order, a player can switch Pings on against a half-built
server: with the webhook missing their pings are queued and never sent, and
with the secrets missing every post is refused. Set the site key before step 1
and Settings has no Pings answer to read: it stays on its loading line.

Read-only checks against the live project, run in the SQL editor:

```sql
-- null in a column means that piece is not applied
SELECT to_regclass('public.push_outbox')                                    AS tables,
       to_regprocedure('public.push_enqueue(uuid,text,uuid,text,boolean)')  AS enqueue,
       to_regprocedure('public.push_endpoint_allowed(text)')                AS allowlist;

-- Supabase implements a Database Webhook as a trigger on the table, so one
-- should be listed (this errors if the table does not exist)
SELECT tgname FROM pg_trigger
WHERE tgrelid = 'public.push_outbox'::regclass AND NOT tgisinternal;

-- queued rows that were never delivered
SELECT count(*) AS unsent, min(created_at) AS oldest
FROM public.push_outbox WHERE sent_at IS NULL;
```

`supabase functions list --project-ref <project-ref>` shows each function's
version and when it was last updated.

## The endpoint allowlist: order and in-between states

`20261212160000_push_endpoint_allowlist.sql` and the redeployed `send-push`
are independent: neither calls anything the other adds, so apply and deploy
them in either order, or together. Neither needs a new web build. The
workflow runs the migration first, then the function.

| Migration | Function | What happens |
| --- | --- | --- |
| not applied | old | `save_push_subscription` takes any `https` URL and keeps every row. The function contacts every row one after another with no timeout, and marks a row sent whatever the push services said, so a 429, a 5xx or a hang loses the ping |
| applied | old | Saving is bounded: a host off the list is answered `unsupported` and the switch stays off, and a sixth device displaces the oldest. The delete at the end of the migration trims existing rows the moment it runs. Delivery is still the old function's |
| not applied | new | Delivery is bounded: the five newest rows with an allowed host, in parallel, with a timeout. The rest are skipped silently. Saving is still the old function's: a player on an off-list push service can switch Pings on and never receive one, and a sixth device is saved beside the other five while the oldest drops out of every send |
| applied | new | As designed |

What a player notices is the same in the second and third rows, and it
happens at whichever of the two goes live first: a device whose row is
outside the newest five, or whose host is off the list, stops ringing and is
not told. In the second row the migration deletes the row; in the third the
function leaves it in the table and skips it. A device displaced by the cap
rings again when the player switches Pings off and on there, which saves it
again and displaces the then-oldest; a device on an off-list push service
cannot be saved at all once the migration is applied. A player with up to five
devices, all on the four push services below, is affected by neither.

The migration is idempotent: it is `CREATE OR REPLACE` plus two `DELETE`s, and
a second run finds nothing to delete. It deletes live rows, so look first.
Both counts are read-only, and the second ranks only the rows that survive the
first, as the migration does:

```sql
-- rows whose host is not on the list (the migration deletes these)
SELECT count(*) FROM public.push_subscriptions
WHERE NOT (endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)+push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/');

-- then rows past a player's newest five (the migration deletes these too)
SELECT count(*) FROM (
  SELECT row_number() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS place
  FROM public.push_subscriptions
  WHERE endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)+push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/'
) ranked WHERE place > 5;
```

Players on an old browser bundle keep working in every row. The answers they
can get from a save are `ok: true`, or `ok: false` with a reason, and a
refusal leaves their Pings switch off.

## Which push services are allowed

`send-push` posts to the endpoint a player's browser registered, with the
game's VAPID signature on it, so only a push service may be there. The
migration's header names the four families a browser registers:

| Host | Registered by |
| --- | --- |
| `fcm.googleapis.com` | Chrome, Opera, Brave, Samsung Internet |
| `<name>.push.services.mozilla.com` | Firefox |
| `<name>.push.apple.com` | Safari, and iOS home-screen apps |
| `<name>.notify.windows.com` | Edge on Windows |

The host is matched from the start of the string up to the first slash, and
it must be followed by one. A userinfo (`fcm.googleapis.com@evil`), a port, an
IP literal, a look-alike suffix and a trusted name in the path all fail.

The list lives in two places that must agree: `push_endpoint_allowed` in SQL,
which `save_push_subscription` applies, and `PUSH_ENDPOINT` in
`supabase/functions/send-push/deliver.js`, which the function applies to rows
that did not come through the save. `deliver.test.js` runs both against one
table of endpoints and fails if they disagree.

A browser on any other push service is turned away at save. To admit one, add
its host to both lists (a new migration that replaces `push_endpoint_allowed`,
never an edit to the applied one), add an example to the test's accepted
list, and ship the two together, bearing in mind the in-between states above.

## Five devices a player

`save_push_subscription(p_endpoint, p_p256dh, p_auth)` is the only way a
client stores a device. Its answers:

| Answer | Cause |
| --- | --- |
| `ok: true` | saved, whatever else it cleared |
| `reason: "slow"` | more than ten saves an hour from this player (`push_sub`) |
| `reason: "missing"` | the endpoint is not `https://` or is over 2000 characters, or `p256dh` or `auth` is outside 8 to 200 characters |
| `reason: "unsupported"` | the host is not on the list |
| error `PT401` | no signed-in player |

A new endpoint is never refused for want of room. It deletes any rows past
the player's newest four (by `created_at`, ties by `id`) and then inserts, so
a player ends with at most five. Saving an endpoint the player already holds
refreshes its keys in place and clears nothing; its `created_at` is not
renewed, so a refreshed device keeps its place in the order. One player's
saves queue on an advisory lock, so two at once cannot both count four.

It evicts rather than refuses because a refusal had no way out. The client
cannot list its rows, `delete_push_subscription` needs the exact endpoint of
a device the player may no longer have, and `send-push` drops a dead row only
when it tries to push, which it never does while Pings are off. Five dead rows
would have shut every new device out for good.

What evicting costs:

- The device that was cleared keeps its browser subscription, and Settings
  still shows Pings on, because that switch belongs to the account and not to a
  device. Its row is gone, so it stops ringing until the player switches Pings
  off and on there, which saves it again and clears the then-oldest.
- Pings is an account switch. Switching it off on one device stops every
  device's pings, and only that device's row is deleted; the others ring again
  when the player switches it back on anywhere.
- Anyone holding a player's session can push the player's devices out with
  new endpoints, at most ten saves an hour. Holding the session already
  allows switching the player's pings off.

## How a ping is delivered

1. Something calls `push_enqueue(user, kind, actor, url, web)`. It does
   nothing, and returns false, when there is no recipient or actor, when the
   two are the same player, when either has blocked the other, when Pings or
   that kind's switch is off, when a `friends_online` ping about the same actor
   went to this player in the last four hours, or when the player's ten pings
   in the current hour are used up. The hour is a window that starts at the
   first ping and resets an hour later, and it counts toasts as well as
   pushes.
2. Otherwise it inserts `push_inbox` (the in-app toast) and, unless the player
   is in quiet hours or the caller passed `web = false`, `push_outbox` (the
   push).
3. A Database Webhook on `INSERT` of `public.push_outbox` POSTs the row to
   `send-push` (see "The Database Webhook").
4. `send-push` reads the player's 20 newest `push_subscriptions` rows, keeps
   those with an endpoint, both keys and an allowed host, and takes the first
   five. The rest are skipped and counted. It sends to the five at once, each
   with a 5 second socket timeout (idle time, not a deadline for the whole
   request) and a TTL of 3600 seconds, so a device that is offline is not
   handed the ping an hour later. web-push's own default TTL is four weeks.
   The payload is `{ title, body, url }`; the title defaults to "The bar" and
   the url to `/`.
5. Each device ends one of three ways:
   - A 404 or 410 means the browser threw the subscription away. The row is
     deleted with `drop_push_endpoint`, which deletes every row with that
     endpoint, whichever account holds it.
   - A 429, a 5xx or no answer at all (a timeout or reset) is asked again
     after 300 ms and after 900 ms, then counts as failed. A push service
     that never answers therefore costs a device about 16 seconds, three
     waits of 5 seconds plus the pauses, and the five devices wait in
     parallel.
   - Any other status counts as failed at once, with no retry.
6. The row is marked sent (`mark_push_sent`) when at least one device took the
   push, when every device that could be tried was gone, and when there was
   nobody to push to: no rows, or only rows that are skipped. It is left
   unsent only when no device took it and at least one failed.

What raises each kind of ping:

| Kind | Raised by | Switch | To |
| --- | --- | --- | --- |
| `friends_online` | `report_presence`, when a player's status moves from offline to online, at the bar or in a match; each player's transitions are limited to 20 an hour | They walked in | each of the player's friends |
| `challenge_live`, `challenge_ghost` | the `push_friend_challenge` trigger, on a new `friend_challenges` row | Dares | the friend challenged |
| `accept_challenge` | the same trigger, when a row turns `accepted`; only `accept_friend_challenge` does that, and the game does not call it | Dares | the challenger |
| `accept_request` | `push_friend_accept`, when a friend request turns `accepted` | Dares | the one who asked |
| `your_turn` | `push_your_turn`, which nothing calls (see "Your turn") | Your turn | |

The triggers swallow every error, so a ping that cannot be queued never rolls
back the friend request or dare that caused it. A broken ping path shows up as
missing pings, not as a failed request.

A friend-online ping names the player who walked in, and fires at most once
per friend every four hours. A player who has chosen to appear offline
reports `offline` whatever screen they are on, so nobody is pinged.

## When a ping does not arrive

Start with the row. A queued push is a `push_outbox` row, and `sent_at` null
means no device took it yet:

```sql
SELECT id, user_id, kind, created_at
FROM public.push_outbox
WHERE sent_at IS NULL
ORDER BY created_at DESC
LIMIT 50;
```

A row can be unsent for three reasons, and they look different:

- It was never posted: no webhook existed, or the function answered 401 or
  503 `unconfigured`. The function's logs show the refusals.
- Every device that could be tried failed. The function answers 503
  `reason: "retry"` and writes `send-push: left unsent <id> [statuses]` to its
  logs, one status per failed device (`null` for a device that gave none). A
  429 or 5xx is the push service asking to be tried again.
- The failure was permanent: a 401 or 403 (the push service rejecting the
  VAPID key or subject; check that `VAPID_PUBLIC_KEY` equals the site's
  `VITE_VAPID_PUBLIC_KEY` and that `VAPID_SUBJECT` starts with `mailto:` or
  `https://`) or a 400 or 413. These are not retried inside the call, the row
  stays unsent, and every attempt answers 503 again. A 503 `retry` is not
  sent to Sentry: the push service said no, the function did not break.

Nothing in this repository replays an unsent row: no scheduler, no sweeper.
Whether the Supabase webhook retries a non-2xx answer is the platform's
behaviour and nothing here relies on it.

Replay one by hand with the service-role bearer, by `outbox_id`. The row must
be recent: the TTL limits how long a push service holds a message, not whether
the function sends it, so a replay of an old row rings a phone about
something that happened days ago.

```sh
curl -sS -X POST "https://<project-ref>.functions.supabase.co/send-push" \
  -H "Authorization: Bearer $PUSH_SERVICE_ROLE_JWT" \
  -H "Content-Type: application/json" \
  -d '{"outbox_id":"<id of the unsent row>"}'
```

A row that was marked sent in the meantime answers
`{"ok":true,"sent":0,"reason":"sent"}` and rings nothing. Keep the bearer out
of shell history and chat; it can act on the database.

Three consequences of how a row ends:

- One device taking the push is enough to mark the row sent. A device that
  failed while another succeeded is not tried again, because a replay would
  ring the others twice.
- Only a replay by `outbox_id` is checked against the table. A post that
  carries the row itself, which is what the webhook sends, carries the
  `sent_at` the row had when it was inserted, so it is always null, and a
  second post of the same row sends again.
- A push service that took the message but answered too late is asked again
  after 300 ms, so a device can show the same notification twice. The service
  worker (`public/sw.js`) sets no `tag`, so nothing folds the two together.

Decisions left to the owner:

- Whether to build a sweeper for unsent rows. If so, bound it by age (replay
  only recent rows), and by attempts: the table has no attempts column, and a
  row failing for a permanent reason would otherwise be retried for ever.
- Retention. No job prunes `push_outbox` or `push_inbox`; sent rows stay.

Not confirmed: that Supabase's Deno runtime acts on the 5 second `timeout`
through its `node:https` layer. `deliver.test.js` pins that web-push builds the
request with that `timeout` and `TTL`, under Node; nobody has checked, here,
that the platform enforces it. If sends ever hang, that is the first suspect.

## What a tap does

The payload's `url` is `/?social=room` for friend, dare and accept pings, and
`/` for `your_turn`. `public/sw.js` shows the notification. On a tap it
brings an open game window forward and posts it `{ type: "open-url", url }`,
or opens the url in a new window when none is open; it never navigates an
open window, because that reloads the page and a reload in the middle of a
battle books a loss. The page opens the Social room only for an address on its
own origin whose `social` parameter is `room` (`src/lib/notificationTap.js`),
and does nothing while a battle is in play. A cold launch with
`?social=room` opens the room once the player is signed in. A browser still on
an older worker, or an older page, only brings the window forward, as before.

## Your turn

`push_your_turn(match, recipient, actor)` exists. It is not granted to `anon`
or `authenticated`. If `player_focus` says the recipient's tab was visible in
the last two minutes it queues the in-app toast only; otherwise it queues the
push as well.

Nothing calls it. `20261110130000_pvp_matches.sql` is on this tree, but its
turn function, `pvp_commit`, does not call `push_your_turn`, and no other
migration, function or client code does either (only the migration check
script does, to test the focus rule and that a player cannot call it). So no
`your_turn` ping is ever queued. Settings still shows a Your turn switch and saves it
(`notification_prefs.your_turn`), and it changes nothing. Wiring it is a
migration that adds this line to the security-definer function that records
a turn:

```sql
PERFORM public.push_your_turn(match_id, next_user, actor_user);
```

The open game reports focus with `set_tab_focused` (on every visibility change
and once a minute while it is open) and its status with `report_presence`
(when it changes). `set_tab_focused` answers `slow` past 120 calls an hour and
the client ignores the answer. `report_presence` still records the status past
20 transitions an hour; what stops is the ping to friends.

## Quiet hours

Quiet hours default to 02:00–08:00 in the offset the browser saved
(`tz_offset_minutes`, minutes east of UTC). During quiet hours the open
game still toasts; the phone does not buzz.

The offset is whatever the browser reported the last time Settings saved the
Pings preferences, and nothing sends it again by itself: after a clock change
or a trip the window sits off by the difference until the player next touches
a Pings switch. Settings has no control for the window, so it stays at the
defaults unless a `notification_prefs` row is edited. A start equal to the end
means no quiet hours.

## Realtime toasts

`push_inbox` is in the `supabase_realtime` publication when that
publication already exists. The signed-in player can `SELECT` their own
rows. The game subscribes and raises a toast. Strangers cannot read the
table.

The subscription starts after sign-in, in the lazily loaded
`src/lib/push/runtime.js`, and only once `my_notification_prefs` answers
`ok: true`, so a database without the push migration shows no toast and no
error. The toast needs Pings switched on, since `push_enqueue` writes the row
only for a player who has them on.

The channel is `inbox:<user id>`, a public one (the runtime does not ask for
`private`) that carries Postgres Changes on `push_inbox`. Its `subscribe()`
takes no status callback, so a join the server refuses raises no error and no
toast. The project's Realtime setting **Allow public access** is a dashboard
switch that nothing in this repository can read, and the repository cannot
show whether a public channel still joins with it off. Leave it as the project
has it; `docs/SOCIAL_SETUP.md`, section 5, says how to check the toast.
