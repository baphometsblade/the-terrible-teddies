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
> - **B.** `CCBILL_WEBHOOK_IPS` is set, and the request header the webhook
>   reads the caller's address from has been proved against the real platform,
>   end to end, by the steps in "Prove the address header" below.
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
> price**. The same pair also signs `Refund`, `Chargeback` and `Void` posts,
> which take gems back from whoever the post names.
>
> **What is in place, and what it does not do.**
>
> - In production (`DENO_ENV=production`) the webhook answers 500 until
>   `CCBILL_WEBHOOK_IPS` is set, and it reads the caller's address from one
>   header the platform sets itself, never from `x-real-ip` or the left of an
>   `x-forwarded-for` chain, which a caller can write.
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

## Stripe is shut on the server too

`VITE_PAYMENT_PROVIDER` is a build-time flag in a public bundle. It chooses
the button a player sees and stops no one from calling a function with a
session token of their own. So the Stripe function, `create-checkout-session`,
keeps a switch of its own: the project secret `PAYMENT_PROVIDER`. Unless it is
`stripe` (any case, spaces ignored), that function answers `503` with
`{"error":"Gem shop opening soon"}` and creates no session. Unset, blank,
`ccbill` and a typo are all shut.

If Stripe is selling today, set `PAYMENT_PROVIDER=stripe` **before** deploying
this version of the function, or purchases stop the moment it goes out. The
Stripe webhook does not read this secret: a payment already taken, and its
refund or dispute, are settled whatever the shop is selling.

```bash
supabase secrets set --project-ref wqdrbywcktxgytkyqcco PAYMENT_PROVIDER=stripe
```

## 1. Supabase secrets

Set these on project `wqdrbywcktxgytkyqcco` (Dashboard → Edge Functions → Secrets,
or the CLI). Do not put them in the frontend or in git.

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
| `CCBILL_WEBHOOK_IPS` | **Required in production.** With `DENO_ENV=production` the webhook answers 500 (`Webhook not configured`) until it is set. Posts from any other address are rejected, and so is a post with no address at all. The value above is CCBill's published postback ranges: Ashburn `64.38.212.0/24`, Amsterdam `64.38.215.0/24`, Phoenix `64.38.240.0/24` and `64.38.241.0/24`. Never `0.0.0.0/0`, which allows everyone. Without `DENO_ENV=production` it may be left unset, and then the digest is the only check; that is for posting signed test events at a throwaway instance, not for real traffic. |
| `CCBILL_WEBHOOK_IP_HEADER` | Optional. The request header the caller's address is read from. Default `cf-connecting-ip`. It must be one the platform sets itself and overwrites on the way in, and it must be proved before use (see "Prove the address header"). It holds one address; if it holds a chain, only the right-most entry is read, because anything to its left was written by the caller. |
| `ALLOWED_ORIGIN` | The site origin allowed to call `ccbill-checkout`. |
| `DENO_ENV` | `production` turns off the localhost origins, and makes `ccbill-webhook` refuse to run without `CCBILL_WEBHOOK_IPS`. |
| `PAYMENT_PROVIDER` | Only for the Stripe function: it creates no checkout session unless this is `stripe`. See "Stripe is shut on the server too". Unrelated to the CCBill functions. |

Hosted functions already receive `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and
`SUPABASE_SERVICE_ROLE_KEY`. The checkout reads the buyer's JWT with the anon
key and records the Starter Gem Pack hold with the service role. The webhook
credits gems with the service role only, through `fulfill_gem_purchase` and
`reverse_gem_purchase`.

`CCBILL_SALT` is not a card number and not an API password. There is no CCBill
refund API on these secrets. A second Starter Gem Pack is not credited; that
webhook answers 500 and names the transaction so you can refund it in the
CCBill admin.

## 2. Deploy the functions

`supabase/config.toml` sets `verify_jwt = false` for `ccbill-webhook` only.
CCBill does not send a Supabase JWT. `ccbill-checkout` keeps JWT verification:
the function also checks the bearer token itself.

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
- `NewSaleFailure` — recorded as ignored; nothing is credited
- `Refund` — claws the gems back when the refund is for the full billed price
- `Chargeback` — claws the gems back
- `Void` — claws the gems back

A partial refund (a smaller amount than the price billed) does not take the
gems. A refund that arrives before the sale is acknowledged with HTTP 409 so
CCBill retries it. A second delivery of the same transaction id is a no-op.

One subscription id buys one credit. A sale post that carries a new transaction
id for a subscription id that already has a purchase is refused with HTTP 500
and credits nothing (the database's `purchases_payment_intent_key`). CCBill
sends one approval per subscription id, so a real sale never meets this.

The post must include `dynamicPricingValidationDigest` or `responseDigest`:

- approval, refund, chargeback, void: MD5 of `subscriptionId` + `1` + salt
- denial (`NewSaleFailure`): MD5 of `denialId` + `0` + salt

Custom fields `userId` and `bundleId` are sent on the payment link. CCBill
echoes them as `X-userId` and `X-bundleId`. The webhook also accepts the names
without the prefix. The amount credited is the server price, and only when
`billedInitialPrice` and currency `840` (or `USD`) match that bundle.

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

Only once the go-live gate at the top is met: A built, or B proved. Set the
frontend variable and rebuild. It is public; it only chooses the till.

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

curl -sS -X POST \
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
public address to `CCBILL_WEBHOOK_IPS` as a `/32`, post, and take it out again.
The allowlist must be back to CCBill's ranges before real traffic.

A live check, once the form is promoted: buy the smallest bundle with a real
card, confirm the return to `/?purchase=success`, the gems on the account, and
a `purchases` row whose `stripe_session_id` is the CCBill transaction id.
Refund it from the CCBill admin and confirm the gems come off, including as a
debt if they were already spent.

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

2. From a machine whose public address you know, call it with forged headers
   under every name an allowlist could be fooled by:

   ```bash
   curl -sS https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/echo-address \
     -H 'x-real-ip: 203.0.113.9' \
     -H 'x-forwarded-for: 203.0.113.9' \
     -H 'cf-connecting-ip: 203.0.113.9'
   ```

3. Read the answer. The header named in `CCBILL_WEBHOOK_IP_HEADER` (default
   `cf-connecting-ip`) must hold **your real address**, not `203.0.113.9`, even
   though you sent one under that name. If it holds the forged value, or is
   missing, do not use it. Look for another header the platform sets itself,
   repeat, and set `CCBILL_WEBHOOK_IP_HEADER` to its name. If you find none, the
   allowlist cannot be trusted on this platform, and A in the go-live gate is the
   only way to open the till.
4. Repeat from a second network (a phone's hotspot will do) and see the value
   follow the caller.
5. Delete the throwaway function:

   ```bash
   supabase functions delete echo-address --project-ref wqdrbywcktxgytkyqcco
   ```

6. Prove it on the real function, with the signed `NewSaleSuccess` from the test
   mode section. From your own machine, with your address not on the list, it
   must be refused with 403 whatever headers you add. Then add your address to
   `CCBILL_WEBHOOK_IPS` as a `/32` and the same post must credit; take the `/32`
   out again.

## 8. Before applying the unique-reference migration

`20261212110000_one_purchase_per_payment_reference.sql` builds a unique index
over `purchases.payment_intent`. If the table already holds two rows for one
reference, the migration stops, names them and changes nothing. Check first with
a read-only query; it should return no rows:

```sql
SELECT payment_intent, count(*)
FROM purchases
WHERE payment_intent IS NOT NULL
GROUP BY 1
HAVING count(*) > 1;
```

A Stripe payment intent belongs to one session, and the CCBill till has never
been open, so there should be none. Any row it does return is a payment that
was credited more than once: decide which purchase stands and correct the others
by hand, then apply the migration.
