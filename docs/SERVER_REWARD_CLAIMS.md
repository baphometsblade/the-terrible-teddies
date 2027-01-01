# Server reward claims

Quests, the Battle Pass, collection sets, star sets, achievements, level
rewards, plaques, story chapters, the bar crawl, catch-up, season quests,
nightly streak packs, level-up coins and the daily plaque bonus are paid by
Postgres RPCs. The client sends an id. The server checks verified fights,
pack receipts, the pack ledger, login state and UTC time, writes a unique
claim key, and pays once.

## Existing players

A claim the accepted save already lists is recorded as grandfathered and is
not paid again. Coins, packs, gems and cards already on the save stay.
Level-up bonuses for levels already reached are marked paid on the first
`grandfather_reward_claims` call.

## Older clients

An older client never calls the new RPCs. It still grants those rewards on
the device, as it did before. The save allowance still accepts those amounts.
When that player later opens this client, the grandfather step sees the
claims already on the save and does not pay them a second time.

While both clients are live, an older tab can still grant locally. A newer
tab on another device asks the server. The cloud save keeps one device's
coin balance rather than adding the two, which is the same rule as before.

## What this client does

Signed in, every claim on this list asks the server and applies the receipt.
The page sends an id. A missing function falls back to the local grant so a
tab on the previous server still pays. A refusal or a failed call does not
pay locally. Practice and a signed-out hand stay local: there is no account
to pay.

The signed-in challenge board is the UTC deal, the same shuffle the date
rotation uses. A reroll is recorded on the account before the replacement
can be claimed. The first swap of a period is free. A later swap needs a
quest reroll the account has already charged.

Premium and legendary packs a claim pays sit in `premium_bank` and
`legendary_bank` until the next upload takes them. They are not ordinary
packs, and they are not paid for with gems a second time.

Older clients never call these functions. They still grant on the device.
When that player later opens this client, grandfathering sees the claims
already on the save and does not pay them again. Coins and items already
held stay.

A lost or timed-out answer is recovered by asking again. Every replay
returns the original receipt, including `claimed_at`. The save applies that
receipt only when the claim is not already recorded. A challenge, crawl or
catch-up whose answer was lost still lands the next day, once the save has
recorded its own claim keys. A save that never listed those keys may already
hold that period's payout, so recover grandfathers the past-period row
instead of paying it again. A reset stamps
`rewardClaimsFrom` and keeps `levelBonusThrough`, so recover cannot put the
wiped payout back and a later level-up cannot replay the old bonus.
Sign-in runs `recover_reward_claims`, then settles achievements, level-up
coins and a nightly milestone that is due. House Specials and throw-down
sits credit a replay only on the device that still has the lost answer
pending.

The save allowance still accepts amounts an older client granted on the
device. A read-only check on 1 January 2027 found 8 live saves, 7 of them
without `appliedRewardKeys`. `reward_client_strict` stays false, and
`20270101151000_old_client_reward_hold.sql` stays held, until those saves
have gone idle.

Form achievements and nightly streaks count verified fights recorded with
the new ticket facts. A fight from before those facts were stored does not
fill a clean, hard, last-call or nightly count. An achievement already on
the save stays claimed.
