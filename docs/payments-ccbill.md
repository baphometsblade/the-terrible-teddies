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
> **Do not open the till until one of these is true.** The till is open once
> the FlexForm is promoted to live and the shop is built with
> `VITE_PAYMENT_PROVIDER=ccbill`: do not do either before A or B. The salt has
> its own rule, in the two paragraphs that close this box, because B cannot be
> proved without it.
>
> - **A.** CCBill itself confirms the billed amount for the `transactionId`
>   before a credit is made, through a DataLink transaction lookup (CCBill's
>   reporting interface, which needs its own DataLink credentials, kept as
>   secrets like the others). **This is not built.** It cannot be tested
>   without a live CCBill account, so it was left for whoever has one.
> - **B.** `CCBILL_WEBHOOK_IPS` is set (IPv4 addresses and IPv4 ranges only,
>   see the secrets table), and the request header the webhook reads the
>   caller's address from has been proved against the real platform, end to
>   end, over IPv4, by all seven steps in "Prove the address header" below.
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
>   nothing wrongly. An entry the list cannot read (an IPv6 address, a host
>   name, a block whose length is not 1 to 32, a trailing slash) is not
>   skipped: the function answers 500 to every post, in every environment,
>   until the value is corrected. The secrets table has the log line.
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
> **The salt is the CCBill till's switch on the server, and the proof needs
> it.** With `CCBILL_SALT` unset, `ccbill-checkout` cannot sign a payment link
> (it answers 503 and charges nothing) and the webhook answers 500. B cannot be
> proved with the switch off: step 6 of "Prove the address header" posts a
> signed test event, step 7 runs a CCBill test sale (the webhook has to accept
> CCBill's own post, and the link has to be signed by `ccbill-checkout`), and
> the test posts of section 6 need the salt as well. So the salt goes on
> before the gate is met, once, immediately before step 6, in the same command
> as `CCBILL_WEBHOOK_IPS` and `DENO_ENV=production` (the second command of
> section 1), while the FlexForm is not yet promoted to live and the web build
> is not yet on `ccbill`, and it then stays set. A post from an address that is
> not listed is refused before its digest is read.
>
> Once the salt is set, `ccbill-checkout` still answers "Gem shop opening soon"
> unless the project secret `PAYMENT_PROVIDER` is exactly `ccbill`. The web
> build's `VITE_PAYMENT_PROVIDER` only chooses the button. Until the form is
> promoted, a signed link would lead to a form that is not live. The comment
> at the head of `ccbill-webhook/index.ts` words the rule as "do not set
> `CCBILL_SALT`" until A or B; read it as this box does, since B cannot be
> met otherwise.

## The order to do it in

The sections below are numbered by topic, not by time. Followed from the top,
they would set the salt and promote the form before the proof. This is the
order; each row names where the detail is.

Every command in this guide acts on project `wqdrbywcktxgytkyqcco`, by name or,
for `npm run deploy:supabase`, by default; a query pasted into the SQL editor
acts on whichever project the dashboard has open. That ref is the one in
`supabase/config.toml`, the default of `scripts/deploy-supabase.sh` and the
fallback built into `src/utils/supabaseClient.js`. Nothing in this repository
says that it is the project that serves players, and these commands set
payment secrets on it, so confirm that before step 1. The live site's own
requests go to `<ref>.supabase.co` (the browser's network panel shows the
host), and the Vercel project may build the site with a `VITE_SUPABASE_URL` of
its own. If the project is another one, change the ref in every command below
and set `SUPABASE_PROJECT_REF` for the deploy script and, as the Actions secret
of that name, for the workflow: an unset or empty value falls back to the ref
above. The script prints a `Project:` line naming its target before it sends
anything.

| Step | Do | Where | A player sees, until the next step |
| --- | --- | --- | --- |
| 1 | If Stripe is selling today, set the secret `PAYMENT_PROVIDER=stripe`. | "Stripe is shut on the server too" | Nothing. It has to be on before the Stripe checkout function is deployed, which any Deploy Supabase run does. |
| 2 | Run the read-only duplicate-reference query on the live `purchases` table and clear any row it returns. | Section 8 | Nothing. A repeated reference makes migration `20261212110000` refuse, and a refusal stops the Deploy Supabase run at that file. |
| 3 | Merge to `main`. | Section 2 | The web bundle is live at once. The SQL and the functions follow when the workflow or `npm run deploy:supabase` runs, and the table in section 2 gives each state in between. The shop is whatever the build's `VITE_PAYMENT_PROVIDER` chooses, as before; nothing here changes it until step 9. |
| 4 | Read which secrets the project holds (`supabase secrets list`, which does not show their values) and set the ones that are not the salt. | Section 1, first command | Nothing. |
| 5 | In the CCBill admin: the webhook URL and the five events, then the FlexForm, steps 1 to 4, leaving the form unpromoted. | Sections 3 and 4 | Nothing. |
| 6 | Prove the address header with the throwaway function: steps 1 to 5. | Section 7 | Nothing. |
| 7 | Set the salt, the allowlist and `DENO_ENV=production` in one command. | Section 1, second command | Nothing: the form is not live and the web build is not on `ccbill`. |
| 8 | Prove it on the real function and with a CCBill test sale: steps 6 and 7, and the signed test posts of section 6. | Sections 7 and 6 | Nothing. |
| 9 | The gate is met (A, or all of B), and every migration is in, `20261222120000_save_allowance.sql` among them. Promote the FlexForm to live, then build the shop with `VITE_PAYMENT_PROVIDER=ccbill`. | Section 2 (the table and the query after it), section 4 step 5, then section 5 | The Buy buttons appear: the till is open. |
| 10 | The live check: the smallest bundle, a real card. | End of section 6 | |

Steps 4 and 5 do not depend on the merge. If step 4 lists `CCBILL_SALT`
already, the till's switch is on, and until the functions are deployed the
project may still run an older `ccbill-webhook`: the first one took any post
with a valid digest when `CCBILL_WEBHOOK_IPS` was unset, and the next, which
made the list mandatory in production, read an entry such as `64.38.212.0/` as
the whole internet (the paragraphs after the table in section 2 have the
details). Set `CCBILL_WEBHOOK_IPS`, written as the secrets table says, and
`DENO_ENV=production` now rather than at step 7.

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

Set these on project `wqdrbywcktxgytkyqcco`, after confirming it is the project
that serves players ("The order to do it in" says how), in Dashboard → Edge
Functions → Secrets or with the CLI. Do not put them in the frontend or in git.
To see which secrets the project already holds, without their values:
`supabase secrets list --project-ref wqdrbywcktxgytkyqcco`.

They go on in two commands, because the salt is the till's switch and waits
for the proof (the box at the top, and "The order to do it in"). The first has
no salt and can be run at any time:

```bash
supabase secrets set --project-ref wqdrbywcktxgytkyqcco \
  CCBILL_ACCOUNT_NUMBER=900000 \
  CCBILL_SUBACCOUNT=0000 \
  CCBILL_FLEXFORM_ID=your-flexform-id \
  ALLOWED_ORIGIN='https://your-production-origin'
```

The second is run once, immediately before step 6 of "Prove the address
header", and not earlier. It sets the salt, the allowlist and `DENO_ENV`
together, so that the function is never salted without its allowlist. Run
again with the same values it changes nothing:

```bash
supabase secrets set --project-ref wqdrbywcktxgytkyqcco \
  CCBILL_SALT='your-salt' \
  CCBILL_WEBHOOK_IPS='64.38.212.0/24,64.38.215.0/24,64.38.240.0/24,64.38.241.0/24' \
  DENO_ENV=production
```

| Secret | Where it comes from |
| --- | --- |
| `CCBILL_ACCOUNT_NUMBER` | CCBill admin, main account number (digits). |
| `CCBILL_SUBACCOUNT` | Subaccount the FlexForm belongs to, usually 4 digits (`0000`). |
| `CCBILL_FLEXFORM_ID` | The FlexForm id in the form URL. |
| `CCBILL_SALT` | The encryption/digest salt. Merchant Support issues it, or you choose one (up to 32 characters) and give them the same value. It signs both the payment link and the webhook. Set it only with the second command, immediately before step 6 of "Prove the address header"; with it unset the webhook answers 500 to every post. |
| `CCBILL_WEBHOOK_IPS` | **Required in production.** With `DENO_ENV=production` the webhook answers 500 (`Webhook not configured`) until it is set (a blank value counts as unset), and it checks before it reads the post. Posts from any other address are rejected with 403, and so is a post with no address at all. **IPv4 only, and every entry has to parse.** An entry is a dotted address (`64.38.212.9`) or an IPv4 block written address/bits with bits from 1 to 32 (`64.38.212.0/24`). Entries are separated by commas or white space and by nothing else: a semicolon does not separate them, and a space inside a block cuts it in two (`64.38.212.0/ 24` reads as `64.38.212.0/` and `24`). Anything else (an IPv6 address, a host name, a block ending in `/0`, `/33` or a bare `/`, an octet above 255) is not skipped: in every environment, production or not, the webhook answers 500 `Webhook not configured` to every post before it reads the post, and logs `Webhook not configured: CCBILL_WEBHOOK_IPS entry "<the entry, cut to 64 characters>" is not an IPv4 address or an IPv4 block written address/1-32`. A caller whose address reads as IPv6 is refused with 403 whatever the list holds. `/0` is refused on purpose, since a list that lets every address in is not a list; the paragraphs after the table in section 2 say what an older deployment did with it. The value in the second command is the postback ranges the code carries as `CCBILL_PUBLISHED_WEBHOOK_RANGES` (`webhook.js`: Ashburn, Amsterdam and Phoenix); they cannot be checked from the repository, so confirm them against CCBill's current webhook documentation before the till opens. Without `DENO_ENV=production` it may be left unset, and then the digest is the only check; that is for posting signed test events at a throwaway instance, not for real traffic. |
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
refund API on these secrets. A second Starter Gem Pack is not credited: the
webhook answers 500 with the text "Duplicate one-per-account sale was not
credited; refund it in CCBill" and writes `Fulfillment failed:
one_per_account_refund_required <transaction id>` to the function's log in the
Supabase dashboard. The response body does not carry the transaction, so the
log is where to find which one to refund in the CCBill admin. The row is not
recorded as `refunded_duplicate`, since that would tell the buyer the money was
already back. Their screen ends on "Still waiting on CCBill" (section 4), which
nothing later corrects: refunding it in the CCBill admin and telling the buyer
is up to you.

## 2. Apply the migrations, then deploy the functions

Merging to `main` reaches the live project in two different ways. Vercel builds
and serves the new web bundle on its own. The SQL and the functions reach the
project only when the Deploy Supabase workflow
(`.github/workflows/deploy-supabase.yml`) runs: its first job applies the
migration files newer than its baseline, its second (which needs the first)
deploys every function, taking each one's `verify_jwt` from
`supabase/config.toml`. It starts on a push to `main` that touches
`supabase/migrations/`, `supabase/functions/`, `supabase/config.toml`,
`scripts/deploy-supabase.sh`, the workflow file or one of the forty-six `src/`
files the functions bundle (the match engine and the card tables it deals from,
the Pub Brawl views and lines, the replay codec, the daily reward table and the
login streak, what `verify-house-reward` replays a fight with, and the booth's
line filter; `src/utils/deployScripts.test.js` walks the functions' imports and fails,
naming the file, when one is missing from the workflow's list), and by hand
from the Actions tab. A push that changes only `docs/`, or `src/` files outside
that list, starts nothing. The two CCBill functions import nothing from `src/`,
but a run deploys every function, so a change to one of those forty-six files
redeploys `ccbill-webhook` and `ccbill-checkout` unchanged, which changes
nothing for a buyer. That workflow may be billing-locked, so open the Actions
tab rather than assuming it ran. From a laptop with
`SUPABASE_ACCESS_TOKEN` set, `npm run deploy:supabase -- --dry-run` lists what
the same two jobs would do, and the command without `--dry-run` does it; it
needs `curl` and `jq` on the machine. Secrets are set by hand and no deploy sets
them: section 1 says which go on before the deploy (none of the CCBill ones
has to) and which wait for the proof.

What each piece does when it arrives alone, and what a player sees meanwhile:

| Piece | Order | State if it arrives alone | What a player sees |
| --- | --- | --- | --- |
| `PAYMENT_PROVIDER=stripe` secret, only if Stripe is selling | Before this version of `create-checkout-session`. Harmless at any time: a version that does not read it ignores it. | Without it that function is shut. | Every Stripe Buy fails with "Gem shop opening soon". Nothing is charged. Payments already taken still settle, since the Stripe webhook does not read it. |
| Migration `20261212110000`, the unique payment reference | Run the read-only query in section 8 before the merge. The migration refuses to apply over duplicate references and changes nothing, but a refusal stops the whole deploy run at that file (below). Safe before or after either version of the webhook: both answer a refused row with 500. | Not applied: a repeated subscription id credits again. | Nothing. |
| Migration `20261212110100`, `gems_reversed` and the restore for a deleted account | Safe before or after the functions: both reversal functions keep their signatures and grants. The file was edited after it was first committed (the first text lacked the deleted-account branch of `restore_gem_purchase`), and the deploy script applies a name once and skips it after, so a project that applied the first text keeps it. Check with the read-only query further down this section; if its third column reads `false`, run the current file by hand in the SQL editor. It is one `ADD COLUMN IF NOT EXISTS`, two `CREATE OR REPLACE FUNCTION`s and the same grants, and no later migration defines either function, so running it alone puts nothing older back. | Not applied: a won Stripe dispute restores the whole bundle even if the reversal took less. First text only: a won dispute for a sale whose account was deleted raises 23502 inside `restore_gem_purchase`, `stripe-webhook` answers 500 "Restoration failed" and Stripe sends the event again, while the row stays `disputed`. | Nothing, until a reversal. Nobody is left to see a restore that failed for a deleted account. |
| Migration `20261222120000`, the gem books follow the save | Before the till opens. It changes no signature (`get_player_save` and `put_player_save` take the arguments they took, `put_player_save` answers what it did, and `get_player_save`'s answer gains `gems_settled` and `writes`), so it is safe before or after the web bundle, and a client from before it keeps working. `DEPLOYMENT.md` has a section for this file, with the check to run first (whether any purchase exists yet). | Not applied: the account's save keeps its gem books (`lastSyncedServerGems`, `pendingGemCharges`, `gemDebt`) as they stood at its first save (the file's header says they were frozen there), so the next device to read it credited old purchases again, and a debt a reversal left on one device did not follow the account. The client works around that (`countedGems` in `src/lib/cloudSave.js` reads the balance after taking the account's save, then the save again to see that nothing landed between), and a server that answers `gems_settled` makes the count unnecessary. | Nothing, until the account is opened on a second device. |
| `ccbill-webhook`, and the second secrets command of section 1 (the salt, `CCBILL_WEBHOOK_IPS`, `DENO_ENV`) | The function arrives with the deploy, whatever the secrets are. The second command goes on at step 6 of section 7, in one command, so the function is never salted without its allowlist. Check the list's entries before the deploy that carries the entry rule (the paragraphs below this table). | No salt: every post answers 500 `Webhook not configured`. Salt and `DENO_ENV=production` with no list: the same 500. A list holding an entry that is not an IPv4 address or an IPv4 block written address/1-32, in any environment: the same 500, and the log names the entry. A list, with a header the platform does not set: 403 on every post, and the log reads `no client address`. Salt set and neither the list nor `DENO_ENV=production`: the digest alone, as the first version of the function did. A refused post credits nothing; how CCBill redelivers one is its own rule and is not in this repository. | Nothing while the till is shut. With it open, a buyer who paid sees "Still waiting on CCBill" after about ten minutes, and the gems arrive at their next sign-in once a post has landed. |
| Web build with `VITE_PAYMENT_PROVIDER=ccbill`, and the FlexForm's promotion to live | Last, the form first: after the gate, the secrets and the functions. | Built before them, the Buy buttons show and `ccbill-checkout` cannot sign a link (503). Unset, the Shop says "Gem shop opening soon". | A "Checkout Failed" toast reading "Couldn't start checkout. You haven't been charged — please try again." Nothing is charged. |
| The return watch (section 4), part of the web bundle | Needs nothing on the server. | A browser still on an older bundle says nothing on a return from CCBill: the gems arrive the same way and are read at its next sign-in. | Nothing, or the notices of section 4. |

In the workflow the migrations run ahead of the functions, which is the order to
keep: the unique index should be in place before the stricter webhook takes its
first live post. No function needs either migration to run, and neither
migration needs a function.

**The list is read more strictly than it used to be, and that is a change a
deploy can make under a secret that did not change.** A `ccbill-webhook`
deployed before the entry rule read the length of a block with `Number()`, so
`64.38.212.0/` (a trailing slash), `64.38.212.0/ 24` (a space after the slash,
which makes two entries, the first of them the same trailing slash) and
`0.0.0.0/0` each matched every address, and since the list admits a caller that
matches any one entry, one such entry opened the whole list. Run against the
code as it stood before the rule, an outsider's address passed all three. An
entry that did not parse (an IPv6 address, a host name) matched nothing and said
nothing. The current function refuses every one of them with 500 `Webhook not
configured` and names the entry in its log (the secrets table has the wording).
So the first deploy that carries the rule can turn a list that worked, by
letting everyone in, into a webhook that takes no post at all, and a buyer then
waits as the last column above says.

`supabase secrets list` does not show the values, so the value cannot be read back.
Before that deploy, set `CCBILL_WEBHOOK_IPS` again, to the value in the second
command of section 1 or to your own list written as the secrets table says: a
secret set to what it already holds changes nothing, and every version reads a
valid list the same way, so this is safe whichever is running. After the
deploy, one empty post from your own machine tells the two states apart, since
the configuration is checked before the address and the address before the
digest:

```bash
curl -4 -sS -o /dev/null -w '%{http_code}\n' -X POST \
  'https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/ccbill-webhook'
```

With `DENO_ENV=production` set, `403` means the salt and the list are there, the
list parsed and your address is not on it (the log shows the address it read),
which is what you want. `500` means the function is not configured: no salt, no
list, or an entry it cannot read, and the function's log in the Supabase
dashboard says which. Which version of `ccbill-webhook` the live project runs,
and whether its secret holds a bad entry, are facts of the live project, not of
this repository: `supabase functions list --project-ref wqdrbywcktxgytkyqcco`
shows when the function was last updated, to compare with the commit dates from
`git log -- supabase/functions/ccbill-webhook/webhook.js`.

**A refusal stops the run.** `scripts/deploy-supabase.sh` sends every pending
migration in filename order and exits at the first one the project refuses (the
log prints the project's message, then `<file> failed with HTTP <code>`); the
workflow's `functions` job needs its `migrate` job, so it does not start. A
refusal at `20261212110000` therefore leaves every later migration unapplied
(`20261212110100` and `110200`, the Pub Brawl files `120000` to `120400`, the
replay and social files `140000` to `150300`, the push allowlist `160000`, the
last two of that day, `170000` and `180000`, and the ten economy files from
`20261214120000` to `20261222130200`, `20261222120000_save_allowance.sql` among
them) and every function undeployed, `ccbill-webhook`, `replay`, `send-push` and
`verify-house-reward` among them, while the new web bundle is already live. The
files before it, `20261212100000` among them, stay applied.
After a fix, run the workflow again (it can be started by hand from the Actions
tab) or `npm run deploy:supabase`: it skips what the project has recorded and
carries on from the refused file. `docs/SOCIAL_SETUP.md` says what a player
meets while the social files wait.

To see what the live project already has, one read-only query. Once both
migrations are in, and in the current text of `20261212110100`, it returns one
row reading `1`, `1` and `true`. The third column is `false` for the first text
of that file (see its row in the table) and empty when `restore_gem_purchase`
does not exist at all:

```sql
SELECT
  (SELECT count(*) FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'purchases_payment_intent_key') AS unique_reference,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'purchases'
      AND column_name = 'gems_reversed') AS gems_reversed,
  (strpos(pg_get_functiondef(to_regprocedure('public.restore_gem_purchase(text)')),
          'v_user_id IS NOT NULL') > 0) AS restore_for_deleted_account;
```

And one for `20261222120000`, which the till waits for (step 9 of "The order to
do it in"). It reads `t` once the file is in and `f` before it:

```sql
SELECT to_regprocedure('public.economy_settle_gems(jsonb,bigint)') IS NOT NULL AS gem_books_follow_the_save;
```

By hand, the functions are deployed with the CLI. `ccbill-webhook` takes
`--no-verify-jwt`, because CCBill does not send a Supabase JWT; of the two
CCBill functions, `supabase/config.toml` sets `verify_jwt = false` for it
only. `ccbill-checkout` keeps JWT verification and also checks the bearer token
itself.

```bash
supabase functions deploy ccbill-checkout --project-ref wqdrbywcktxgytkyqcco --use-api
supabase functions deploy ccbill-webhook --project-ref wqdrbywcktxgytkyqcco --use-api --no-verify-jwt
```

`--use-api` is the flag `scripts/deploy-supabase.sh` passes to every function
deploy it runs, so a by-hand deploy and the script go out the same way.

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

All three reversals are screened the same way before any amount is read. A
post with no subscription id is ignored (`no_subscription`), and so is one
that names a currency other than USD (`currency_mismatch`). The currency is the
first of `billedCurrencyCode`, `billedCurrency`, `accountingCurrencyCode`,
`accountingCurrency` and `currencyCode` that the post carries, so a post that
carries none passes this check, and one that carries only an accounting
currency other than USD is ignored. After that a `Refund` takes the gems only
when both its amounts are present and equal: `billedAmount` against
`billedInitialPrice`. Anything else is ignored: a smaller refund
(`partial_refund`), a larger one (`refund_amount_mismatch`), or one missing
either figure (`refund_amount_unknown`). `Chargeback` and `Void` do not need
the figures: they are ignored on the amounts only when both are present and the
refunded one is smaller (`partial_refund`). A reversal whose purchase is not
recorded yet is answered with HTTP 409, which asks the sender to deliver it
again once the sale is recorded (whether CCBill does is its own rule, not shown
here), while the event is under an hour old by its `timestamp` (a post with no
readable `timestamp` counts as new), and with 200 `not_found` after that. A
second delivery of the same transaction id is a no-op.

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
server-recorded shortcuts, or on a Coin Doubler day (`extend_coin_doubler`, 25
gems from the same balance), are not there to take, and the game turns what the
player's save cannot cover into gems owed (`gemDebt`), paid off from the next
gems that arrive. Only a `disputed` row can be restored, by
`restore_gem_purchase`, which gives back exactly `gems_reversed`, clears it and
sets the row back to `completed`; a `refunded` row is permanent. A row reversed
before the migration has no figure (`gems_reversed` is NULL) and restores as
the whole bundle, which can be more than was taken; nothing records what those
reversals took, so there is no figure to correct it with.

A sale whose account has been deleted is the other edge. `purchases.user_id` is
`ON DELETE SET NULL` and `delete_my_account` keeps the sale, so there is no
balance to take from or give to. Its reversal takes nothing and records
`gems_reversed = 0` (a zero, not NULL, since NULL reads as a row reversed
before the column existed and restores as the whole bundle), and its restore
credits nobody, still sets the row back to `completed` and answers `restored`;
asking again answers `not_reversed`. The first text of
`20261212110100` lacked that branch: its restore raised 23502 on the empty
owner, and the row in the table in section 2 says what that does to a Stripe
dispute. `scripts/check-migrations.sh` runs both orders, the account deleted
after the reversal and before it, and checks that no gems move in either.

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
from it first. For a sale whose account is gone the same call answers `restored`
and credits nobody.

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
5. Do not promote the form to live yet. Leave it as it is until the go-live
   gate is met and the checks in sections 6 and 7 have passed; section 5 gives
   the order. Steps 1 to 4 can be done now.

**What the buyer sees on the way back.** The two addresses are fixed, so unlike
Stripe's they name no payment, and there is no purchase screen to open: the
buyer lands on the menu. The game reads the address once, as the page loads
(`purchaseReturn`, `src/lib/purchaseReturn.js`), cuts it back to `/`, and says
what it can. `src/lib/purchaseReturn.test.js` reads the two addresses above out
of this file and checks that the game recognises them, so keep each on one line
as a full address ending `?purchase=success` or `?purchase=cancelled`. The game
reads two parameters of the address, `purchase` and `session_id`, which a Stripe
return carries and which makes the return a Stripe one (the purchase screen).
The addresses above carry no `session_id`, and whatever else CCBill appends is
ignored.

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
  credit that lands first (another tab's reconcile does it, and so can a Shop
  shortcut's receipt, for the bought gems its own charge went through) leaves
  the watch nothing to find, so it can end on "Still waiting" with the gems
  already on the account.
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

Only once the go-live gate at the top is met (A built, or B proved) and the
checks in sections 6 and 7 have passed. This and the FlexForm's promotion
(section 4, step 5) are the last steps, whatever order the numbers suggest.
Promote the form first, then set the frontend variable and rebuild, so that
nobody is offered a Buy button for a form that is not live. The variable is
public and only chooses the button; the server decides what it will sign.

```bash
VITE_PAYMENT_PROVIDER=ccbill
```

Unset, the shop stays on "Gem shop opening soon".

## 6. Test mode

In the CCBill admin, create a test-transaction user and run a payment with the
test card numbers published in CCBill's Test Transaction Guide. Confirm the
FlexForm shows the bundle price, not a price baked into the form. Everything
in this section, test sale and test posts alike, needs `CCBILL_SALT` on the
project, so it comes after the second command of section 1 (see the box at the
top for why that is safe with the form unpromoted).

CCBill's test posts are not a reason to turn the digest check off. A post
without a matching digest is rejected. To exercise crediting before a live
card, send a signed `NewSaleSuccess` yourself (replace the salt, user id, and
transaction id):

```bash
SUB=0913022401000012345
SALT='your-salt'
DIGEST=$(printf '%s' "${SUB}1${SALT}" | md5sum | awk '{print $1}')
BUYER=<supabase-user-uuid>

curl -4 -sS -X POST \
  'https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/ccbill-webhook' \
  -H 'Content-Type: application/json' \
  -d "{\"eventType\":\"NewSaleSuccess\",\"subscriptionId\":\"${SUB}\",\"transactionId\":\"txn-test-1\",\"billedInitialPrice\":\"0.99\",\"billedCurrencyCode\":\"840\",\"X-userId\":\"${BUYER}\",\"X-bundleId\":\"gems_small\",\"dynamicPricingValidationDigest\":\"${DIGEST}\",\"timestamp\":\"2026-11-07 12:00:00\"}"
```

`BUYER` is the id of an account you own, because the credit and the reversal
land on it; a value that is not a UUID is answered 500 `Invalid user binding`.
In the SQL editor, `SELECT id FROM auth.users WHERE email = '<address>';` with
that account's address gives it. The `user.id` in the session record that
account's browser keeps is the same value (step 7 of section 7 says where that
record is).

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

A live check, once the form is promoted and the shop is built on `ccbill`
(section 5): buy the smallest bundle with a real card and confirm all of these.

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
   deploy it without JWT verification so `curl` can reach it. Put it at
   `supabase/functions/echo-address/index.ts`, the path the CLI deploys from,
   and do not commit it.

   ```ts
   Deno.serve((req) =>
     new Response(JSON.stringify(Object.fromEntries(req.headers), null, 2), {
       headers: { "Content-Type": "application/json" },
     }));
   ```

   ```bash
   supabase functions deploy echo-address --project-ref wqdrbywcktxgytkyqcco --use-api --no-verify-jwt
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
5. Delete the throwaway function, the deployed copy and the local folder:

   ```bash
   supabase functions delete echo-address --project-ref wqdrbywcktxgytkyqcco
   rm -r supabase/functions/echo-address
   ```

   `npm run deploy:supabase` deploys every directory under `supabase/functions`
   that is on your disk, committed or not, and the workflow deploys every one
   that is committed. A folder left behind is put back on the project by the
   next deploy (with JWT verification on, because `supabase/config.toml` has no
   entry for it), and a committed one is deployed by the next merge, so check
   that `git status` shows nothing of it before any later deploy.

6. Prove it on the real function. This is the first step that needs
   `CCBILL_SALT` on the project: run the second command of section 1 now, not
   earlier, and leave the salt set afterwards. Then post the signed
   `NewSaleSuccess` from the test mode section (`curl -4`). From your own
   machine, with your address not on the list, it must be refused with 403
   whatever headers you add. Then add your IPv4 address to `CCBILL_WEBHOOK_IPS`
   as a `/32` and the same post must credit; take the `/32` out again.
7. A post from CCBill itself has to be accepted too, and whether its senders
   reach the function over IPv4 is not something this repository can show. Run
   one CCBill test transaction (section 6) with the form not yet live, and read
   the function's log in the Supabase dashboard. The payment link has to be
   signed by `ccbill-checkout`, so this step needs the salt as well, and the web
   build is not on `ccbill` yet: ask the function for the link yourself, by a
   POST of `{"bundle_id":"gems_small"}` to
   `https://wqdrbywcktxgytkyqcco.supabase.co/functions/v1/ccbill-checkout` with
   your own session token as the bearer (an `Authorization: Bearer <token>`
   header). The token is the `access_token` in the session record that the
   signed-in game page keeps in the browser's local storage under
   `sb-<ref>-auth-token`, where `<ref>` is the first label of the Supabase URL;
   the browser's developer tools show it. It is short-lived (an hour, unless the
   project's token lifetime was changed) and it is a password for that account,
   so keep it out of notes, tickets and commits. The `url` in the answer is the
   link. `Webhook rejected: Forbidden <address>` with an IPv6 address in it
   means the list is shutting out the very caller it exists for; `no client
   address` means the header is not the one the platform sets; `Webhook not
   configured: CCBILL_WEBHOOK_IPS entry "..." is not an IPv4 address or an IPv4
   block written address/1-32` means an entry of the list cannot be read (a
   space inside `address/32` is the usual cause), and then no post reaches the
   address check at all.

B is met only when steps 1 to 7 have all passed. Until then the form stays
unpromoted and the web build stays off `ccbill`. Whether CCBill runs a test
transaction on a form that is not yet promoted is CCBill's rule, and nothing in
this repository shows it. If it refuses, ask CCBill support how to run one
before going live; promoting the form to get past step 7 would put a live form
behind a link that any signed-in player can ask `ccbill-checkout` for.

## 8. Before applying the unique-reference migration

`20261212110000_one_purchase_per_payment_reference.sql` builds a unique index
over `purchases.payment_intent`. If the table already holds two rows for one
reference, the migration stops, names up to twenty of them and changes nothing.
Of the `20261212*` migrations it is the only one written to stop on what it
finds in the data, and a refusal there stops the whole Deploy Supabase run at
that file: no later migration is applied and no function is deployed (section
2, "A refusal stops the run"). So check before the merge, with a read-only
query; it should return no rows:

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

If the run has already stopped there, fix the rows the log names and run the
workflow or `npm run deploy:supabase` again: the files before this one stay
applied, and the run carries on from it.

Building the index holds a SHARE lock on `purchases` while it runs, so writes to
that table, a webhook credit among them, wait for that moment.
