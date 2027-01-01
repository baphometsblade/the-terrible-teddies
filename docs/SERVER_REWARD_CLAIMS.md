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

Signed in, Challenges and the Battle Pass ask the server and apply the
receipt. If the function is missing or the answer is empty, the page keeps
the local grant so a tab on the previous server still pays. Practice and a
signed-out hand stay local: there is no account to pay.

Achievements, the Back Room and the collection book still write the local
save, and the sign-in asks the server to settle the same claims. A claim
already on the save is not paid twice.
