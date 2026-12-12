# CCBill gem shop

Stripe's rules ban explicit adult content, so gem purchases do not use Stripe
in production. The shop talks to one provider, chosen by `VITE_PAYMENT_PROVIDER`:

| Value | Shop |
| --- | --- |
| unset, blank, or `none` | "Gem shop opening soon". No card-payment button. |
| `ccbill` | CCBill FlexForms. This is the provider to go live with. |
| `stripe` | The existing Stripe Checkout path. It still works once the server's own switch is on (see "Stripe is shut on the server too"). Leave it off. |

Prices stay the server bundle table (USD cents) in
`supabase/functions/ccbill-checkout/index.ts`. The browser never sends a price.

> ### GO-LIVE GATE: read this before the till opens
>
> **Do not set `CCBILL_SALT`, and do not build the shop with
> `VITE_PAYMENT_PROVIDER=ccbill`, until one of these is true:**
>
> - **A.** CCBill itself confirms the billed amount for the `transactionId`
>   before a credit is made, through a DataLink transaction lookup (CCBill's
>   reporting interface, which needs its own DataLink credentials, kept as
>   secrets like the others). **This is not built.** It cannot be tested
>   without a live CCBill account, so it was left for whoever has one.
> - **B.** `CCBILL_WEBHOOK_IPS` is set (IPv4 addresses and IPv4 ranges only,
>   see the secrets table), and the request header the webhook reads the
>   caller's address from has been proved against the real platform, end to
>   end, over IPv4, by the steps in "Prove the address header" below.
>
> **Why.** The digest the webhook checks is `MD5(subscriptionId + "1" + salt)`.
> It covers the `subscriptionId` and nothing else. The user, the bundle, the
> price, the currency and the `transactionId` are read from the same unsigned
> post, and the price is compared with the post's own claim of it. CCBill's
> dynamic-pricing documentation has it return that digest to the buyer's
> browser when a sale is approved (check that against your own account's
> documentation; it cannot be checked from the repository), so anyone who
> completes one $0.99 sale holds a `subscriptionId` and digest that
> authenticate a post naming **any account** and **any bundle at its own
> price**. The same pair also signs `Refund`, `Chargeback` and `Void` posts
> for that subscription. Those take back the gems of the one purchase the
> subscription id belongs to: a reversal is looked up by subscription id and
> the user a post names is not read, so a pair can only undo the sale it was
> issued for.
>
> **What is in place, and what it does not do.**
>
> - In production (`DENO_ENV=production`) the webhook answers 500 until
>   `CCBILL_SALT` and `CCBILL_WEBHOOK_IPS` are set, before it reads the post,
>   and it reads the caller's address from one header the platform sets
>   itself, never from `x-real-ip` or the left of an `x-forwarded-for` chain,
>   which a caller can write.
> - The list understands IPv4 only. A caller whose address reads as IPv6
>   matches nothing, so if CCBill's senders reach the function over IPv6 every
>   real post is refused with 403. That locks the paying flow; it credits
>   nothing wrongly.
> - `purchases.payment_intent` is unique (migration
>   `20261212110000_one_purchase_per_payment_reference.sql`), so one captured
>   pair buys one credit, not as many as there are fresh transaction ids. That
>   one credit is still at whatever bundle the forger names: a $0.99 sale can
>   mint a `gems_mega`.
> - Only A stops a forged post at its root. B keeps forged posts away from the
>   function, and it is exactly as strong as the proof of the header: a header
>   the caller can write turns the allowlist into decoration.
>
> The till does not open until A exists or B has been proved, and A is the
> real fix.
>
> **The salt is the CCBill till's switch on the server.** With `CCBILL_SALT`
> unset, `ccbill-checkout` cannot sign a payment link (it answers 503 and
> charges nothing) and the webhook answers 500. Once it is set, with the rest
> of the secrets in section 1, any signed-in player who calls `ccbill-checkout`
> directly gets a link, whatever the web build's `VITE_PAYMENT_PROVIDER` says,
> because that variable only chooses the button. The one step that needs the
> salt before the gate is met is step 6 of
> "Prove the address header", which posts a signed test event: set the salt for
> it in the same command as the allowlist and `DENO_ENV=production`, with the
> FlexForm not yet promoted to live and the web build not yet on `ccbill`. A
> post from an address that is not listed is refused before its digest is read.

## Stripe is shut on the server too

`VITE_PAYMENT_PROVIDER` is a build-time flag in a public bundle. It chooses
the button a player sees and stops no one from calling a function with a
session token of their own. So the Stripe function, `create-checkout-session`,
keeps a switch of its own: the project secret `PAYMENT_PROVIDER`. Unless it is
`stripe` (any case, spaces ignored), that function answers `503` with
`{"error":"Gem shop opening soon"}` and creates no session. Unset, blank,
`ccbill` and a typo are all shut.

If Stripe is selling today, set `PAYMENT_PROVIDER=stripe` **before** deploying
this version of the function, or purchases stop the moment it goes out: every
Buy answers 503, and the Shop shows a "Checkout Failed" toast reading "Gem shop
opening soon". Nothing is charged. The Stripe webhook does not read this
secret: a payment already taken, and its refund or dispute, are settled
whatever the shop is selling. Setting it early costs nothing: a version of the
function that does not read it ignores it. If the Deploy Supabase workflow runs
on the merge (see section 2), that run replaces the function, so the secret
goes on before the merge, not after.

```bash
supabase secrets set --project-ref wqdrbywcktxgytkyqcco PAYMENT_PROVIDER=stripe
```

If Stripe is not selling, leave it unset: the function stays shut, which is
the point.

## 1. Supabase secrets

Set these on project `wqdrbywcktxgytkyqcco` (Dashboard → Edge Functions → Secrets,
or the CLI). Do not put them in the frontend or in git. Set the salt, the
allowlist and `DENO_ENV` in one command, as below, so that the function is never
salted without its allowlist. To see which secrets the project already holds
(it does not print the values): `supabase secrets list --project-ref wqdrbywcktxgytkyqcco`.

```bash
supabase secrets set --project-ref wqdrbywcktxgytkyqcco \
  CCBILL_ACCOUNT_NUMBER=900000 \
  CCBILL_SUBACCOUNT=0000 \
  CCBILL_FLEXFORM_ID=your-flexform-id \
  CCBILL_SALT='your-salt' \
  CCBILL_WEBHOOK_IPS='64.38.212.0/24,64.38.215.0/24,64.38.240.0/24,64.38.241.0/24' \
  ALLOWED_ORIGIN='https://your-production-origin' \
  DENO_ENV=production
```

| Secret | Where it comes from |
| --- | --- |
| `CCBILL_ACCOUNT_NUMBER` | CCBill admin, main account number (digits). |
| `CCBILL_SUBACCOUNT` | Subaccount the FlexForm belongs to, usually 4 digits (`0000`). |
| `CCBILL_FLEXFORM_ID` | The FlexForm id in the form URL. |
| `CCBILL_SALT` | The encryption/digest salt. Merchant Support issues it, or you choose one (up to 32 characters) and give them the same value. It signs both the payment link and the webhook. |
| `CCBILL_WEBHOOK_IPS` | **Required in production.** With `DENO_ENV=production` the webhook answers 500 (`Webhook not configured`) until it is set, and it checks before it reads the post. Posts from any other address are rejected with 403, and so is a post with no address at all. **IPv4 only:** each entry is a dotted address (`64.38.212.9`) or an IPv4 range (`64.38.212.0/24`), separated by commas or spaces. An IPv6 entry, or any entry that does not parse, matches nothing and says nothing about it, and a caller whose address reads as IPv6 is refused whatever the list holds; a list of only such entries refuses every post. The value above is the postback ranges the code carries as `CCBILL_PUBLISHED_WEBHOOK_RANGES` (`webhook.js`: Ashburn, Amsterdam and Phoenix); they cannot be checked from the repository, so confirm them against CCBill's current webhook documentation before the till opens. Never `0.0.0.0/0`, which allows everyone. Without `DENO_ENV=production` it may be left unset, and then the digest is the only check; that is for posting signed test events at a throwaway instance, not for real traffic. |
| `CCBILL_WEBHOOK_IP_HEADER` | Optional. The request header the caller's address is read from. Default `cf-connecting-ip`. It must be one the platform sets itself and overwrites on the way in, and it must be proved before use (see "Prove the address header"). It holds one address; if it holds a chain, only the right-most entry is read, because anything to its left was written by the caller. A name that is not a valid header name reads as no address at all, so a list denies every post; it does not crash the function. A rejected post logs `Webhook rejected: <reason> <address>`, and the address reads `no client address` when the header was missing, which is how a wrong header name shows up. |
| `ALLOWED_ORIGIN` | The site origin allowed to call `ccbill-checkout`. |
| `DENO_ENV` | `production` turns off the localhost origins, and makes `ccbill-webhook` refuse to run without `CCBILL_WEBHOOK_IPS`. The webhook reads it ignoring case and surrounding spaces; the checkout functions compare it exactly, so write it as `production`. |
| `PAYMENT_PROVIDER` | Only for the Stripe function: it creates no checkout session unless this is `stripe`. See "Stripe is shut on the server too". Unrelated to the CCBill functions. |

Hosted functions already receive `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and
`SUPABASE_SERVICE_ROLE_KEY`. The checkout reads the buyer's JWT with the anon
key and records the Starter Gem Pack hold with the service role. The webhook
credits gems with the service role only, through `fulfill_gem_purchase` and
`reverse_gem_purchase`.

`CCBILL_SALT` is not a card number and not an API password. There is no CCBill
refund API on these secrets. A second Starter Gem Pack is not credited; that
webhook answers 500 and names the transaction so you can refund it in the
CCBill admin. The row is not recorded as `refunded_duplicate`, since that
would tell the buyer the money was already back. Their screen ends on "Still
waiting on CCBill" (section 4), which nothing later corrects: refunding it in
the CCBill admin and telling the buyer is up to you.

## 2. Apply the migrations, then deploy the functions

Merging to `main` reaches the live project in two different ways. Vercel builds
and serves the new web bundle on its own. The SQL and the functions reach the
project only when the Deploy Supabase workflow
(`.github/workflows/deploy-supabase.yml`) runs: its first job applies the
migration files newer than its baseline, its second (which needs the first)
deploys every function, taking each one's `verify_jwt` from
`supabase/config.toml`. That workflow may be billing-locked, so open the
Actions tab rather than assuming it ran. From a laptop with
`SUPABASE_ACCESS_TOKEN` set, `npm run deploy:supabase -- --dry-run` lists what
the same two jobs would do, and the command without `--dry-run` does it. Secrets
are set by hand and no deploy sets them, so section 1 comes first.

What each piece does when it arrives alone, and what a player sees meanwhile:

| Piece | Order | State if it arrives alone | What a player sees |
| --- | --- | --- | --- |
| `PAYMENT_PROVIDER=stripe` secret, only if Stripe is selling | Before this version of `create-checkout-session`. Harmless at any time: a version that does not read it ignores it. | Without it that function is shut. | Every Stripe Buy fails with "Gem shop opening soon". Nothing is charged. Payments already taken still settle, since the Stripe webhook does not read it. |
| Migration `20261212110000`, the unique payment reference | Run the read-only query in section 8 first; the migration refuses to apply over duplicate references and changes nothing. Safe before or after either version of the webhook: both answer a refused row with 500. | Not applied: a repeated subscription id credits again. | Nothing. |
| Migration `20261212110100`, `gems_reversed` | Safe before or after the functions: both reversal functions keep their signatures and grants. | Not applied: a won Stripe dispute restores the whole bundle even if the reversal took less. | Nothing, until a reversal. |
| `ccbill-webhook` with `CCBILL_WEBHOOK_IPS` and `DENO_ENV` | Secrets first, in one command (section 1), then the function. | `DENO_ENV=production` with no list: every post answers 500 `Webhook not configured`. A list, with a header the platform does not set: 403 on every post, and the log reads `no client address`. Neither set: the digest alone, as before this version. A refused post credits nothing; how CCBill redelivers one is its own rule and is not in this repository. | Nothing while the till is shut. With it open, a buyer who paid sees "Still waiting on CCBill" after about ten minutes, and the gems arrive at their next sign-in once a post has landed. |
| Web build with `VITE_PAYMENT_PROVIDER=ccbill` | Last: after the gate, the secrets and the functions. | Built before them, the Buy buttons show and `ccbill-checkout` cannot sign a link (503). Unset, the Shop says "Gem shop opening soon". | A "Checkout Failed" toast reading "Couldn't start checkout. You haven't been charged — please try again." Nothing is charged. |
| The return watch (section 4), part of the web bundle | Needs nothing on the server. | A browser still on an older bundle says nothing on a return from CCBill: the gems arrive the same way and are read at its next sign-in. | Nothing, or the notices of section 4. |

In the workflow the migrations run ahead of the functions, which is the order to
keep: the unique index should be in place before the stricter webhook takes its
first live post. No function needs either migration to run, and neither
migration needs a function.

To see what the live project already has, one read-only query. It returns one
row with `1` in both columns once both migrations are in:

```sql
SELECT
  (SELECT count(*) FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'purchases_payment_intent_key') AS unique_reference,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'purchases'
      AND column_name = 'gems_reversed') AS gems_reversed;
```

By hand, the functions are deployed with the CLI. `ccbill-webhook` takes
`--no-verify-jwt`, because CCBill does not send a Supabase JWT; of the two
CCBill functions, `supabase/config.toml` sets `verify_jwt = false` for it
only. `ccbill-checkout` keeps JWT verification and also checks the bearer token
itself.

```bash
supabase functions deploy ccbill-checkout --project-ref wqdrbywcktxgytkyqcco
supabase functions deploy ccbill-webhook --project-ref wqdrbywcktxgytkyqcco --no-verify-jwt
```

## 3. Webhook URL

In the CCBill admin, point Webhooks at:

```text
https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/ccbill-webhook
```

Enable these events and no others:

- `NewSaleSuccess` — credits the bundle, once, keyed on the CCBill transaction id
- `NewSaleFailure` — answered as ignored (`sale_failed`); nothing is credited
- `Refund` — takes the gems back (the purchase becomes `refunded`) when the
  refund is for the full billed price
- `Chargeback` — takes the gems back and marks the purchase `disputed`
- `Void` — takes the gems back (the purchase becomes `refunded`)

A `Refund` takes the gems only when both its amounts are present and equal:
`billedAmount` against `billedInitialPrice`. Anything else is ignored: a
smaller refund (`partial_refund`), a larger one, or one missing either figure.
`Chargeback` and `Void` are ignored only when both amounts are present and the
refunded one is smaller. A reversal whose purchase is not recorded yet is
answered with HTTP 409, so that it is delivered again after the sale, while the
event is under an hour old, and with 200 `not_found` after that. A second
delivery of the same transaction id is a no-op.

The post must include `dynamicPricingValidationDigest` or `responseDigest`:

- approval, refund, chargeback, void: MD5 of `subscriptionId` + `1` + salt
- denial (`NewSaleFailure`): MD5 of `denialId` + `0` + salt

Custom fields `userId` and `bundleId` are sent on the payment link. CCBill
echoes them as `X-userId` and `X-bundleId`. The webhook also accepts the names
without the prefix. The amount credited is the server price, and only when
`billedInitialPrice` and currency `840` (or `USD`) match that bundle.

One subscription id buys one credit. A sale post that carries a new transaction
id for a subscription id that already has a purchase is refused with HTTP 500
and credits nothing (the database's `purchases_payment_intent_key`); the same
transaction id again answers `duplicate` and credits nothing either. The
repository assumes one approval per subscription id, which is also the premise
of that index. The purchases row keeps the transaction id in
`stripe_session_id` and the subscription id in `payment_intent`, and every
reversal below is looked up by the second. Section 8 has the read-only query to
run on the live table before that migration goes on.

**What a reversal takes, and what a won dispute gives back.** A reversal
takes back at most what the account still holds: `reverse_gem_purchase` removes
the smaller of the account's server balance and the gems the purchase granted,
with the balance row locked so that a shortcut bought at the same moment cannot
slip between the read and the debit. It writes that figure to
`purchases.gems_reversed` (migration `20261212110100`). Gems already spent on
server-recorded shortcuts are not there to take, and the game turns what the
player's save cannot cover into gems owed (`gemDebt`), paid off from the next
gems that arrive. Only a `disputed` row can be restored, by
`restore_gem_purchase`, which gives back exactly `gems_reversed`, clears it and
sets the row back to `completed`; a `refunded` row is permanent. A row reversed
before the migration has no figure (`gems_reversed` is NULL) and restores as
the whole bundle, which can be more than was taken; nothing records what those
reversals took, so there is no figure to correct it with.

The CCBill webhook has no restore route: nothing it receives reaches
`restore_gem_purchase`, which only the Stripe webhook calls (on a won dispute).
A CCBill chargeback that is later decided in your favour therefore stays
`disputed` until someone restores it by hand, with the service role (the
function's guard, `is_service_role()`, accepts the service role and a database
session that carries no JWT claims):

```sql
SELECT restore_gem_purchase('<subscriptionId>');  -- 'restored', 'not_found' or 'not_reversed'
```

The player's game reads the rise at its next sign-in and pays any gems owed
from it first.

## 4. FlexForm

In the FlexForm editor:

1. Turn on dynamic pricing and clear the fixed price list, so the price on the
   link is the one that is charged.
2. Make the form single billing (non-recurring). Do not pass a recurring price.
   `initialPeriod` is `2`, CCBill's minimum, because the charge does not rebill.
3. Currency code `840` (USD). Prices below CCBill's default floor (often $2.95)
   have to be allowed on the account; the gem table includes $0.99.
4. Approval URL: `https://your-production-origin/?purchase=success`
   Denial URL: `https://your-production-origin/?purchase=cancelled`
5. Promote the form to live.

**What the buyer sees on the way back.** The two addresses are fixed, so unlike
Stripe's they name no payment, and there is no purchase screen to open: the
buyer lands on the menu. The game reads the address once, as the page loads
(`purchaseReturn`, `src/lib/purchaseReturn.js`), cuts it back to `/`, and says
what it can. `src/lib/purchaseReturn.test.js` reads the two addresses above out
of this file and checks that the game recognises them, so keep each on one line
as a full address ending `?purchase=success` or `?purchase=cancelled`. Whatever
else CCBill adds to the address, only `purchase` is read.

| Return | What the buyer sees |
| --- | --- |
| Denial (`?purchase=cancelled`) | A toast, "Checkout cancelled" over "You weren’t charged." |
| Approval (`?purchase=success`), gems already on the account | "Payment confirmed" over "N gems from your purchase are on your account." plus a line saying how many paid gems owed after a reversed payment, when some did. Said once; nothing is watched after it. |
| Approval, gems not there yet | "Checking your payment" over "The gems arrive when CCBill confirms it.", once. The account's gems are then read again up to 27 times (`pendingPollDelay`: six at 4 s, four at 15 s, seventeen at 30 s, about ten minutes). The first read that finds more gems says "Payment confirmed" and stops. If none does: "Still waiting on CCBill" over "The gems arrive on their own once it confirms." |

The notices are queued announcements, so they wait behind whatever a launch
already has to say. Things that hold, and things that do not:

- The first read waits for the account's save to settle on this device (the
  sign-in order in `src/App.jsx`), because reading the balance against the wiped
  save of a device new to the account would credit every gem the account ever
  bought. A buyer who returns signed out sees the sign-in screen, and the watch
  starts at their first sign-in on that page load. Reload before that and it is
  forgotten, as the address is already clean; the gems are still read at the
  next sign-in, without a word.
- A check does not run in a hidden tab; it runs when the tab is shown. The
  watch belongs to one account: another sign-in, or a sign-out, ends it without
  a word.
- The watch only reads. The webhook credits the gems and every sign-in reads
  them, whatever the watch said. The notices never say the payment was
  received and never promise a time.
- The watch reads the account's balance, not the payment. Gems that arrive from
  another route in the same ten minutes can be announced as this payment, and a
  reconcile that credits the purchase first (a Shop shortcut's receipt does)
  leaves the watch nothing to find, so it can end on "Still waiting" with the
  gems already on the account.
- A stale visit to a bare `/?purchase=success` (a bookmark, a pasted link, the
  browser history) starts a watch for a payment that never happened: "Checking
  your payment", then "Still waiting on CCBill" about ten minutes later. The
  first load cleans the address, so a reload does not repeat it.
- A buyer whose second Starter Gem Pack was paid and not credited (see section
  1) also ends on "Still waiting on CCBill", and nothing more will come until
  you refund it in the CCBill admin.

The payment link is:

```text
https://api.ccbill.com/wap-frontflex/flexforms/<CCBILL_FLEXFORM_ID>
  ?clientAccnum=<CCBILL_ACCOUNT_NUMBER>
  &clientSubacc=<CCBILL_SUBACCOUNT>
  &initialPrice=<dollars with two decimals>
  &initialPeriod=2
  &currencyCode=840
  &formDigest=<md5>
  &userId=<supabase user uuid>
  &bundleId=<bundle id>
```

`formDigest` is the hex MD5 of `initialPrice + initialPeriod + currencyCode + salt`
with nothing between the fields. CCBill's published example:

```text
initialPrice   10.00
initialPeriod  30
currencyCode   840
salt           qwertyasdfgzxcvbnhyujm
string         10.0030840qwertyasdfgzxcvbnhyujm
formDigest     931d2fa3cf0ed016780712901308bfad
```

This shop uses `initialPeriod` `2`, not `30`. The example is only the hash
recipe. The salt is never put on the link.

## 5. Open the shop

Only once the go-live gate at the top is met: A built, or B proved. This is the
last step, not the fifth: do it after the checks in sections 6 and 7 have passed,
whatever order the numbers suggest. Set the frontend variable and rebuild. It is
public; it only chooses the till.

```bash
VITE_PAYMENT_PROVIDER=ccbill
```

Unset, the shop stays on "Gem shop opening soon".

## 6. Test mode

In the CCBill admin, create a test-transaction user and run a payment with the
test card numbers published in CCBill's Test Transaction Guide. Confirm the
FlexForm shows the bundle price, not a price baked into the form.

CCBill's test posts are not a reason to turn the digest check off. A post
without a matching digest is rejected. To exercise crediting before a live
card, send a signed `NewSaleSuccess` yourself (replace the salt, user id, and
transaction id):

```bash
SUB=0913022401000012345
SALT='your-salt'
DIGEST=$(printf '%s' "${SUB}1${SALT}" | md5sum | awk '{print $1}')
USER=<supabase-user-uuid>

curl -4 -sS -X POST \
  'https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/ccbill-webhook' \
  -H 'Content-Type: application/json' \
  -d "{\"eventType\":\"NewSaleSuccess\",\"subscriptionId\":\"${SUB}\",\"transactionId\":\"txn-test-1\",\"billedInitialPrice\":\"0.99\",\"billedCurrencyCode\":\"840\",\"X-userId\":\"${USER}\",\"X-bundleId\":\"gems_small\",\"dynamicPricingValidationDigest\":\"${DIGEST}\",\"timestamp\":\"2026-11-07 12:00:00\"}"
```

Expect `{"received":true,"outcome":"credited"}`. Send the same body again and
expect `"outcome":"duplicate"` and no second credit. Then void or refund that
transaction in the CCBill admin (or POST a `Refund` with `billedInitialPrice`
and `billedAmount` both `0.99`, the same subscription id, and the same
approval digest) and confirm the gems are taken back.

With the allowlist set, as it must be in production, that curl is refused with
403 from your own machine. That refusal is the check working. To see a credit
land, either post at a throwaway instance with `DENO_ENV` unset, or add your own
public IPv4 address to `CCBILL_WEBHOOK_IPS` as a `/32`, post, and take it out
again. The allowlist must be back to CCBill's ranges before real traffic. The
`-4` is not decoration: the list reads IPv4 only, and without it `curl` may
connect over IPv6, which the function reads as an address no entry can match,
whatever your `/32` says. Section 7's echo function prints the address the
platform sees for you.

A live check, once the form is promoted: buy the smallest bundle with a real
card and confirm all of these.

- The return lands on the menu with no reload and says "Checking your payment",
  then "Payment confirmed"; or only "Payment confirmed" when the webhook was
  quicker than the page. After about ten minutes without the webhook,
  "Still waiting on CCBill" is the sign that no post has landed.
- The gems are on the account.
- A `purchases` row exists whose `stripe_session_id` is the CCBill transaction
  id and whose `payment_intent` is the subscription id.
- Refund it from the CCBill admin and confirm the gems come off, including as a
  debt if they were already spent, and that the row reads `refunded` with
  `gems_reversed` set to what was taken.

## 7. Prove the address header

The allowlist is only as good as the header the webhook reads the caller's
address from. If a caller can write that header, anyone can post as an address
on the list. The default is `cf-connecting-ip`, which Cloudflare sets and
overwrites on the way in; whether the edge in front of your project does the
same for functions is the one thing to prove before relying on it. Nothing here
can be checked from the repository.

1. Write a throwaway function that answers with the request headers, and
   deploy it without JWT verification so `curl` can reach it. Do not commit it.

   ```ts
   Deno.serve((req) =>
     new Response(JSON.stringify(Object.fromEntries(req.headers), null, 2), {
       headers: { "Content-Type": "application/json" },
     }));
   ```

   ```bash
   supabase functions deploy echo-address --project-ref wqdrbywcktxgytkyqcco --no-verify-jwt
   ```

2. From a machine whose public IPv4 address you know, call it with forged
   headers under every name an allowlist could be fooled by. Use `-4`: the
   allowlist reads IPv4 only, so the proof has to run over IPv4, and `curl`
   may otherwise connect over IPv6 and show you an address the list can never
   match.

   ```bash
   curl -4 -sS https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/echo-address \
     -H 'x-real-ip: 203.0.113.9' \
     -H 'x-forwarded-for: 203.0.113.9' \
     -H 'cf-connecting-ip: 203.0.113.9'
   ```

3. Read the answer. The header named in `CCBILL_WEBHOOK_IP_HEADER` (default
   `cf-connecting-ip`) must hold **your real IPv4 address**, not `203.0.113.9`,
   even though you sent one under that name. If it holds the forged value, or is
   missing, do not use it. Look for another header the platform sets itself,
   repeat, and set `CCBILL_WEBHOOK_IP_HEADER` to its name. If you find none, the
   allowlist cannot be trusted on this platform, and A in the go-live gate is the
   only way to open the till.
4. Repeat from a second network (a phone's hotspot will do), again with `-4`,
   and see the value follow the caller.
5. Delete the throwaway function:

   ```bash
   supabase functions delete echo-address --project-ref wqdrbywcktxgytkyqcco
   ```

6. Prove it on the real function, with the signed `NewSaleSuccess` from the test
   mode section (`curl -4`). From your own machine, with your address not on the
   list, it must be refused with 403 whatever headers you add. Then add your
   IPv4 address to `CCBILL_WEBHOOK_IPS` as a `/32` and the same post must credit;
   take the `/32` out again. This step is the one that needs `CCBILL_SALT` on the
   function before the gate is met: see the end of the box at the top for how to
   set it, and do not promote the FlexForm or build the shop on `ccbill` until
   this has passed.
7. A post from CCBill itself has to be accepted too, and whether its senders
   reach the function over IPv4 is not something this repository can show. Run
   one CCBill test transaction (section 6) with the form not yet live, and read
   the function's log in the Supabase dashboard. `Webhook rejected: Forbidden
   <address>` with an IPv6 address in it means the list is shutting out the very
   caller it exists for; `no client address` means the header is not the one the
   platform sets.

## 8. Before applying the unique-reference migration

`20261212110000_one_purchase_per_payment_reference.sql` builds a unique index
over `purchases.payment_intent`. If the table already holds two rows for one
reference, the migration stops, names up to twenty of them and changes nothing.
Check first with a read-only query; it should return no rows:

```sql
SELECT payment_intent, count(*)
FROM purchases
WHERE payment_intent IS NOT NULL
GROUP BY 1
HAVING count(*) > 1;
```

A Stripe payment intent belongs to one session and a CCBill subscription id to
one sale, so honest data has no repeats. Whether the live table is honest is
something only the live table can say, which is why the query is here. Any row
it does return is a reference that was used more than once, possibly a payment
credited more than once: decide which purchase stands, give each other row a
NULL `payment_intent` or remove it, correct what was credited by hand, then
apply the migration. A row with a NULL `payment_intent` can no longer be found
by a refund or a chargeback, so do this only to the rows that should not stand.

Building the index holds a SHARE lock on `purchases` while it runs, so writes to
that table, a webhook credit among them, wait for that moment.
