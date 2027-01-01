# Card balance and AI

Headless report from `npm run balance:sim -- 4000 20270101 200`. Both seats
play the Pub Brawl combat engine (hands, mulligan, traps, specials, moves).
House rows use the house engine. Seed `20270101`.

Printed card stats were left as they shipped. A Pub Brawl tape stores deck
ids and re-deals from the combat catalog, and `ENGINE_VERSION` stays 1, so a
stat change would make a stored `stateHash` walk to a different end. House
engines 1–4 keep the mind they were dealt with. Engine 5 is the live table:
same difficulty figures as 4, sharper Normal and Hard.

## Combat field (unchanged stats)

| | Before | After |
| --- | --- | --- |
| Games | 4000 | 4000 |
| Average turns | 14.57 | 14.57 |
| First-player win rate | 67.5% | 67.5% |
| Draws / unfinished | 0 / 0 | 0 / 0 |
| Never played | 0 | 0 |

Archetypes, style deck as seat A:

| Style | Win rate | Turns |
| --- | --- | --- |
| Fast | 44.2% | 12.5 |
| Steady | 63.9% | 17.7 |
| Stubborn | 69.7% | 15.2 |

Cards the field flags, with about 400 hands each:

| Card | Win rate | Note |
| --- | --- | --- |
| Knight of the Boudoir | 62.3% | Highest bear |
| Sgt. Snuggles, Dishonorable | 61.3% | Shield 4/3 |
| Last-Round Rita | 60.6% | Rush |
| Hug With Consequences | 37.8% | 1-cost trap, 2 damage |
| The Unsent Thread | 39.8% | Draw 4, played 22 times |
| Mama Mauls | 40.4% | Taunt 5/3 |
| Honey on the Rocks | 40.8% | Draw 2 |

First player wins two fights in three on this engine. That is the turn order
and the opening draw, not a card.

## House fights, competent policy, 200 seeds

Starter deck:

| Difficulty | Before | After |
| --- | --- | --- |
| Easy | 100% | 100% |
| Normal | 58.0% | 37.5% |
| Hard | 8.0% | 8.0% |

New-player policy on Easy stayed 57.5%. Easy still plays one cheap card and
does not press moves. Normal now scores the turn instead of playing the top
card, so a player who knows the game wins less often. Hard still holds a
buff until a body is down and sets a trap when the face is already low.

Style decks, competent, after:

| Deck | Easy | Normal | Hard |
| --- | --- | --- | --- |
| Fast | 100% | 55.5% | 30.5% |
| Steady | 100% | 41.5% | 15.5% |
| Stubborn | 100% | 32.5% | 1.5% |

Hard stays the stool a competent player rarely beats. Easy stays the lesson.
