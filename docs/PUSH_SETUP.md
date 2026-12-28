# Push notifications

Pings are opt-in. The game asks for permission only after a player turns
Pings on in Settings; signing in again on a device that already has the
permission puts its subscription back without asking (see "Signing out, and
back in"). There is no native iOS or Android app. On iPhone and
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
off step discards it. A sign-out that releases the device and a sign-in after
it do the same job without the switch: the release discards the browser's
subscription and the sign-in's re-arm makes a new one against the key the site
was built with (see "Signing out, and back in"). A browser that never signs out
and never has its switch touched keeps re-saving the old subscription.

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
npx supabase functions deploy send-push --use-api
```

The Deploy Supabase workflow (`.github/workflows/deploy-supabase.yml`) does
this, after the migrations, on a push to `main` that touches
`supabase/migrations`, `supabase/functions`, `supabase/config.toml`,
`scripts/deploy-supabase.sh`, the workflow file itself or one of the forty-six
`src/` files the functions bundle (the match engine and what it imports, the
replay codec, the reward table, what `verify-house-reward` replays a fight
with, and the booth's line filter; the workflow lists them under `on.push.paths`, and
`src/utils/deployScripts.test.js` fails, naming the file, when one the
functions import is missing from the list), and on a manual run.
`npm run deploy:supabase` does the same by hand (it needs `curl`, `jq` and
`SUPABASE_ACCESS_TOKEN`); add `-- --dry-run` first to list what it would
apply. The workflow's own header says Actions on this account may be
billing-locked, in which case the script is the way. A project built from
`supabase/bootstrap.sql` has none of the push SQL, because that file stops at
the baseline (`20261107160000`) and the push migration comes after it.

The workflow and the script deploy every function, not only `send-push`: they
run `functions deploy` with no name, so every directory under
`supabase/functions` goes out, the Stripe checkout and the CCBill functions
among them. That holds for a run that a `src/` file started as much as for one
that a function started: `send-push` imports nothing from `src/`, and is
redeployed unchanged with the rest. `create-checkout-session` answers 503 to
every Buy unless the project secret `PAYMENT_PROVIDER` is `stripe`, so if
Stripe is selling today, set that secret before any run that deploys functions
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

**The file was edited after its first commit.** Its first text refused a sixth
new endpoint with `reason: 'capped'`; the current text makes room by deleting
the player's oldest rows instead, because a refusal had no way out from the
client, which cannot list its rows. Nothing deploys a text that was not the tip
of `main` at a push, so a project holds the first text only if someone ran the
file from a branch or by hand, and the deploy script, which applies a name once
and skips it after, does not bring the edit. A sixth device on the first text is
answered `capped`, which Settings has no line for (it shows the fallback, `The
bar could not keep that subscription.`) and the switch stays off; the other five
keep ringing. One read-only check tells the two texts apart. It reads `t` for
the current text and `f` for the first, and is empty when the function is
missing:

```sql
SELECT strpos(pg_get_functiondef(to_regprocedure('public.save_push_subscription(text,text,text)')),
              'OFFSET v_cap') > 0 AS saves_displace_the_oldest;
```

On `f`, run the current file by hand in the SQL editor: it is
`CREATE OR REPLACE` and the two `DELETE`s above, which touch only rows that
fail the rules, so look at the two counts first.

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
- Signing out deletes the device's row too and leaves the switch on, so the
  device is the one thing the account then lacks; the next sign-in puts it back
  (see "Signing out, and back in").
- Anyone holding a player's session can push the player's devices out with
  new endpoints, at most ten saves an hour. Holding the session already
  allows switching the player's pings off.

## What Settings says when Pings will not switch on

Turning Pings on does two things in order, and the switch moves only when both
work: the browser's half (permission, then a subscription) and the account's
half (`save_push_subscription`, then the preferences). The first refusal ends
it, the switch stays where it was and one line appears under the switches
until the next try. The lines are `PUSH_NOTES` in `src/lib/push/copy.js`, one
for each reason a refusal can carry. `src/lib/push/client.test.js` derives the
reasons from the client and from the newest migration that defines
`save_push_subscription`, so a reason added in SQL fails that test until a line
exists for it.

| Reason | The line | Cause |
| --- | --- | --- |
| `install` | Add to Home Screen to get pings. Safari only rings an installed app. | iPhone or iPad in a Safari tab, not on the Home Screen; the same sentence also stands above the switches while that is so |
| `denied` | The browser said no. The toggle stays off. | the permission prompt was refused or dismissed, or the browser's site settings already block notifications |
| `unsupported` | This browser's push service is not one the bar can reach. The toggle stays off. | the browser has no push (the standing line below says so), or the account answered `unsupported`: a host off the list, see "Which push services are allowed" |
| `unavailable` | Pings are not open on this server yet. | the save call's function does not exist (HTTP 404, or PostgREST `PGRST202`/`PGRST205`, or Postgres `42883`/`42P01`): the push migration is not applied; or the answer was not an answer (a body of the wrong shape) |
| `failed` | The bar could not keep that subscription. Try again in a moment. | the save call did not work: no network, a server error (5xx), or a session the server refused (`42501`, 403). Nothing says the migration is missing, so the line does not say the server is not open |
| `slow` | Too many tries this hour. Try again in an hour. | the account's ten saves an hour (`push_sub`) are used up |
| `missing` | The browser gave the bar a subscription it could not use. The toggle stays off. | an endpoint that is not `https://` or is over 2000 characters, or a key outside 8 to 200 characters |
| any other | The bar could not keep that subscription. | `PUSH_NOTE_FALLBACK`: a reason this bundle has no line for (a server newer than the browser's copy of the game), or a browser that threw instead of answering |

A browser can refuse outright instead of answering: `pushManager.subscribe()`
rejects where the browser's push service is off (Brave without Google's, a
private window). Settings catches that, logs `Turning pings on failed:` to the
console and shows the fallback line, so the switch never snaps back in silence.

When the subscription was saved and the preferences were not, the line says how
the save failed. "Pings are not open on this server yet." is the `unavailable`
line again, and only for a `set_notification_prefs` that does not exist (the
same codes as the table above) or that answered something that is not an
object. "The bar could not save that." covers everything else: the function's
own refusal, `slow` (more than
30 preference saves an hour, `push_pref`) or `missing` (a quiet-hours bound
outside 0 to 23, or a time-zone offset outside 840 minutes either way), and a
call that did not work (`failed`: no network, a server error, a refused
session), since none of those proves a migration is missing. The
switch stays off and the device's row stays on the account; with the account's
switch off nothing is sent to it.

Three more lines are standing states and not refusals:

- "Pings are not switched on for this bar yet." replaces the switches when the
  build has no `VITE_VAPID_PUBLIC_KEY`.
- "Checking the bell." sits where the switches go until `my_notification_prefs`
  answers. Where that function is missing, or answers an error, it never goes
  away, which is how a database without the push migration looks.
- "This browser does not take pings." stands above the switches, which still
  draw, in a browser with no push support that is not the iPhone case.

The switch reads the account's setting, not what this browser holds. A second
browser, or one whose permission was reset after the switch went on, reads
Pings on and rings nothing, and the sign-in's re-arm below does not change
that, because it never asks for permission. The player switches Pings off and
on there: the off step releases whatever the browser holds, and the on step
asks.

## Signing out, and back in

A push subscription belongs to the browser and its row to the account:
`push_subscriptions` is keyed `(user_id, endpoint)`, and only the signed-in
owner may delete a row (`delete_push_subscription` binds `auth.uid()` and
raises `PT401` without a session). A device handed on after a sign-out would
keep ringing for the account that left, so the release has to happen while the
session is live, and the account's own switch has to survive it.

Settings' Sign Out (`handleSignOut` in `src/components/Settings.jsx`) does, in
this order:

1. Sends the cloud save, waiting at most 4 seconds (`saveNow`).
2. Releases this device's push, `releasePushForSignOut` in
   `src/lib/push/client.js`. It clears the re-arm marker and overtakes any
   re-arm still working, then unsubscribes the browser's subscription and
   deletes the account's row for that endpoint, the two in parallel and each on
   its own clock, so a push service that never answers cannot keep the row and
   a server that never answers cannot keep the subscription. It gives up after
   3 seconds and never throws.
3. Signs out of this device (`signOut({ scope: 'local' })`): the account's
   other devices keep their sessions and their pings. A release that failed or
   ran out of time never holds this up: staying signed in on a shared device is
   the worse of the two.

The account's Pings switch (`notification_prefs.enabled`) is not touched,
because it belongs to the account and not to the device. Signing in again is
what puts a subscription back.

When the server cannot be reached, supabase-js answers an error and drops the
session from the device all the same. That is a sign-out, and Settings says
nothing. Only when a session is still there after the error (`getSession`: one
that could not be read or refreshed) does it say "Couldn't sign out — check
your connection and try again. You are still signed in." and give the device
back what the release took, and that only when the release proved it:
`released` is true only when the browser's unsubscribe answered, and a 3 second
timeout still reports it if that answer had come by then. The restore is
`enablePushSubscription()` again, which does not ask, since the permission is
already granted. It is not awaited and its answer is not said; a failure is
logged as `Putting pings back failed:`. A release that timed out before the
unsubscribe answered restores nothing, so a player who stays signed in after
one may find pings off on this device until the game next starts its push
runtime (a page load, a sign-in or a token refresh), whose re-arm puts it back.

The provider's `logout` in `src/integrations/supabase/auth.jsx` releases the
same way and then signs out. It holds the chunk load and the release together
to 4 seconds (`LOGOUT_RELEASE_MS`), does not read the sign-out's error and
restores nothing. Nothing in `src/` calls it today: Settings' button has its
own sequence above. A new sign-out control has to run one or the other, because
the release must come before `signOut()`. A session that ends some other way,
such as a refresh token that expires or is revoked, never runs a release.
Deleting the account needs none: `user_id` cascades, and the page's storage,
the re-arm marker included, is cleared (`clearLocalAccount`).

What the owner sees when a release cannot complete: the player is told nothing
and the sign-out goes through. The cost lands on the account's side. The two
halves of the release are independent, so there are three ways for it to fall
short, and which one a device is in decides whether anything rings.

- The unsubscribe went through and the row delete did not (offline at that
  moment, the 3 seconds ran out, or no session was left to delete as). The row
  names a subscription the browser no longer has. A send to it gets a 404 or
  410 and `send-push` drops it (`drop_push_endpoint`, every row with that
  endpoint). Nothing rings.
- The unsubscribe did not go through and the row delete did (the case the 3
  seconds exist for: a push service that leaves the unsubscribe waiting while
  the account answers inside them). The account holds no row for the device,
  and the browser keeps a subscription that no account's row points at.
  Nothing rings. The next account to turn Pings on there, or whose sign-in re-arms it,
  is handed that same subscription and saves it as its own, so the endpoint
  has one holder.
- Neither went through (the unsubscribe failed and the row delete failed too).
  The browser still holds the subscription and the account's row still points
  at it, so the device keeps ringing the departed account's pings, until a push
  service answers 404 or 410, or the account's cap of five pushes the row out,
  or someone deletes it. If the next player to sign in there turns Pings on, or
  has them on already and the sign-in's re-arm saves it, the browser hands the
  same subscription back and the endpoint is then held by two accounts.

Only the third case can be seen as such, and only once another account has
saved the same endpoint: the first leaves a row that looks like any other until
a send to it is answered 404 or 410, and the second leaves nothing on the
account at all. A read-only query for the third, in the SQL editor:

```sql
-- an endpoint held by more than one account: a device handed on without a release
SELECT endpoint, count(DISTINCT user_id) AS accounts, min(created_at) AS first_saved
FROM public.push_subscriptions
GROUP BY endpoint
HAVING count(DISTINCT user_id) > 1;
```

Signing back in: when the game starts its push runtime for a signed-in account
(`startPushRuntime`, from an App effect keyed on the user id and the access
token, so on a sign-in, on a page load with a stored session and on each token
refresh) and `my_notification_prefs` answers `enabled: true`, it calls
`rearmPushSubscription({ userId, since })` and does not wait for it (`since` is
explained below). The release left
the account's switch on and the browser without a subscription, so without the
re-arm a player who signs out and in finds Pings on in Settings and nothing
arriving.

The re-arm, in order:

1. Never asks. It calls no `Notification.requestPermission()`, and does nothing
   unless the permission is already `granted`. It also does nothing, and says
   `ok`, with no user id, on an iPhone tab that is not on the Home Screen,
   without a key or a browser that can push, and where no service worker is
   registered (a development build, a refused registration).
2. Takes the subscription the browser holds, or subscribes against the site's
   `VITE_VAPID_PUBLIC_KEY` (silent, since the permission is given).
3. Skips the save when the marker says this account was sent this endpoint
   within the last 12 hours (`REARM_EVERY_MS`). The marker is the localStorage
   key `terrible-teddies-push-registered`, `{ uid, endpoint, at }`, written by
   turning Pings on and by a re-arm that saved, and removed whenever push is
   let go of (the sign-out release, or Pings switched off).
   Twelve hours keeps a browser far inside the ten saves an hour that
   `push_sub` allows, and heals a row the account lost to a 404 or 410. With
   storage blocked there is no marker, so every runtime start saves once.
4. Otherwise calls `save_push_subscription` and writes the marker only when it
   answered `ok`; a refusal or a failure leaves none, so the next start tries
   again.

It is bounded to 10 seconds (`REARM_TIMEOUT_MS`), never throws, and stops at
its next step if push is let go of while it works (the release, or Pings turned
off), because saving after that would undo it. The runtime does not read its
answer, so a re-arm that fails shows nothing to the player and writes nothing
to the log.

What "let go of while it works" is measured from: the client counts every
release and every Pings-off (`letGoMark()` in `src/lib/push/client.js`), and the
runtime reads that count **when it starts** and hands it to the re-arm as
`since`. A re-arm that began counting at its own start would miss the case that
matters: the preferences answer that triggers it can land after the sign-out's
release and before the runtime has been stopped, and by then nothing has been
let go of *since the re-arm began*, so the departing account's subscription went
back on the device (and a row for it on the account). With `since` that session
declines before it asks the browser anything and answers `{ ok: true, rearmed:
false, reason: 'let-go' }`, with no lookup, no save and no marker. A session
that starts after the release (the next sign-in) has the newer count and re-arms
as before.
`src/lib/push/runtime.test.js` pins that the mark is read at the start and
passed on once; `client.test.js` pins the decline.

In-between states. The release and the re-arm are client code and need no
migration, function or secret: `delete_push_subscription` and
`save_push_subscription` exist since `20261110170000`, so the client may go live
before or after any SQL or function and nothing breaks.

- Client live, push SQL absent: the release's row delete fails without
  throwing and the sign-out goes on; the re-arm never starts, because
  `my_notification_prefs` already failed. Nothing is shown.
- A browser still on an older bundle (a browser keeps one for days) neither
  releases nor re-arms. Its sign-out leaves the row and the subscription on the
  device, which is the third case above: on a shared device the departed
  account keeps ringing it until a push service answers 404 or 410 or the
  account's cap pushes the row out.
- The same browser on the new bundle later re-arms on its next start, with no
  marker, and saves the subscription it holds for whoever is signed in then.
  The departed account's row for that endpoint is not removed by this; it waits
  for the same 404, 410 or cap.

Held by `src/components/Settings.signout.test.jsx` (the order, the restore only
after a failed sign-out and only when released, the lines),
`src/integrations/supabase/auth.logout.test.jsx`, `src/lib/push/client.test.js`
(release, disable, the refusal reasons, the re-arm) and
`src/lib/push/runtime.test.js` (the re-arm is reached from the runtime, once
and not waited on).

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
| `your_turn` | `push_your_turn`, which nothing calls (see "Your turn") | none: Settings draws no Your turn switch while nothing sends the ping | |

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

The payload's `url` is `/?social=room` for friend, dare and accept pings (`/`
is what `push_your_turn` would send, and nothing sends it). `public/sw.js`
shows the notification. On a tap it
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

Nothing calls it. The function that records a Pub Brawl turn, `pvp_commit`
(`20261110130000_pvp_matches.sql`), does not, and no later migration, edge
function or client code does either (the migration check script calls it, to
test the focus rule and that a player cannot). So no `your_turn` ping is ever
queued, and Settings has no Your turn switch: it drew one for a while, the
switch saved a choice that changed nothing, and it was taken out of
`NotificationBlock`. The column stays, `notification_prefs.your_turn`. Settings
reads it and sends it back unchanged as `p_turn` in every save, so a player who
had turned it off still has it off on the day a match sends one;
`set_notification_prefs` gives `p_turn` no default, which is why every save has
to carry it, and `src/lib/push/client.test.js` pins the argument list.

Wiring it is two changes that have to land together. A migration adds this line
to the security-definer function that records a turn:

```sql
PERFORM public.push_your_turn(match_id, next_user, actor_user);
```

and the Your turn row goes back into `NotificationBlock`. `Settings.pings.test.jsx`
holds each switch Settings draws to the SQL that sends it, and sees a sender
only when something runs the function that raises it. With the call in place and
no switch it fails, naming the column and saying that this kind is sent now and
its switch should be added back; with the switch and no call it fails the other
way. A browser still on an older bundle keeps drawing the switch for as long as
it keeps that bundle; what it saves is the same column, which nothing reads.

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
