import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { browserLocalStorage } from '@/lib/safeStorage';
import { createStore } from 'zustand/vanilla';
import { shuffleDeck } from '@/utils/deckUtils';
import { getCurrentSeason, getSeason, seasonFromKey } from '@/utils/season';
import { BATTLE_PASS_REWARDS, readyRewards, passOf, describeGrants } from '@/lib/battlePass';
import analytics from '@/utils/analytics';
import { nextDailyRecord, nightlyMilestone } from '@/lib/dailyFight';
import { hasAuthSession } from '@/lib/coinGrants';
import { AFTER_HOURS_CARDS } from '@/data/afterHoursCards';
import { QUICKIE_CARDS } from '@/data/quickieCards';
import { NIGHT_TWO_CARDS } from '@/data/nightTwoCards';
import { HEN_DO_CARDS } from '@/data/henDoHavoc';
import { CHUCK_CATALOG } from '@/data/chuckCrew';
import { LAST_ORDERS_CARDS } from '@/data/expansion-last-orders';
import { MORNING_AFTER_CARDS } from '@/data/expansionMorningAfter';
import { NAUGHTY_LIST_CARDS } from '@/data/naughtyList';
import { LEGACY_WAVE_CARDS } from '@/data/legacyWave';
import { resolveLogin } from '@/lib/loginStreak';
import { DAILY_REWARDS } from '@/lib/dailyRewardTable';
import { effectiveDailyGrant } from '@/lib/nextStool';
import { comebackFor } from '@/lib/comeback';
import { battleCoins } from '@/lib/battleCoins';
import { normalizeRerolls, paidRerollPatch, rerollPatch, weekKeyOf } from '@/lib/questReroll';
import { bookOf, normalizeClaimedSets } from '@/lib/collectionBook';
import { titleById } from '@/lib/titles';
import {
  quoteWardrobe, cardBackId, boardId, finishId, avatarId, lineId,
  DEFAULT_CARD_BACK, DEFAULT_BOARD, DEFAULT_FINISH, DEFAULT_AVATAR, DEFAULT_LINE,
} from '@/lib/wardrobe';
import { clampVolume } from '@/lib/audioMix';
import { eventAt, eventSpentKey, isEventId, scaleReward } from '@/lib/houseEvents';
import { crawlStatus, CRAWL_UNLOCK_BATTLES } from '@/lib/barCrawl';
import {
  bonusForOpen, cardsByRarity, fullSellback, openAllowed, rollPack, settlePull, splitPackCoins, streakCoins,
} from '@/lib/packEconomy';
import {
  CRAWL_SKIPS_PER_DAY, CRAWL_STOP_WAIT_MS, PAID_REROLLS_PER_DAY, REROLL_GEMS,
  convenienceById, crawlBoard, deckSlotsFor, storageSlotsFor,
} from '@/lib/convenience';
import { nextStarTarget, starCost, starSetReady, starringUnlocked, normalizeStars, STAR_CAP } from '@/lib/cardStars';
import { morningAfterDue, MORNING_AFTER } from '@/lib/morningAfter';
import { LEVEL_GOALS, normalizeLevelClaims, rowClaimed, trackRow } from '@/lib/levelTrack';
import { NO_FEATS, backdatedNotice, normalizeFeats, raiseFeats, unpaidAchievements } from '@/lib/achievementProgress';
import {
  compactRewardKeys, rememberRewardKey, rewardAlreadyOnSave, rewardBeforeReset,
  rewardClaimIsCurrentPeriod, rewardPeriodRolled, rewardReearned, rewardReplayDue, rewardUtcDay,
} from '@/lib/rewardReplay';
import { forgetPendingSpecials } from '@/lib/specialCredit';
import { catchUpFor } from '@/lib/catchUp';
import { closedChapters, storyChapters, wellFormedChapters } from '@/lib/storyCampaign';
import { nailedUp, plaqueById, plaqueBonus } from '@/lib/plaques';
import { dropRoll, keepRoll, keptRoll, requestPackRoll, syncConvenience } from '@/lib/packSync';
import { toast } from '@/components/ui/use-toast';

// Nonces this tab already applied. A second look at the same receipt must
// not grant the cards and the coins again.
const appliedPackNonces = new Set();
// Sign-in recovery shares the claim rate limit. One run at a time, and not
// again for a few seconds, so a focus storm cannot spend the minute's quota.
let recoverTurn = null;
let recoverOwner = null;
let recoverAt = 0;
import { collectiblePool, getSeasonSnapshot, isCardAvailable, seasonsForPacks } from '@/lib/seasons';
import { weightedPick, weightedRows } from '@/lib/packRoll';
import { evergreenCards } from '@/data/seasonsCatalog';
import { bumpSeasonQuest, normalizeSeasonQuest, questReady, questsFor } from '@/lib/seasonQuests';
import { PARTY_DOOR_COINS, PARTY_PURSE_CAP } from '@/lib/partyDoor';
import { GRANT_PURSE_CAP, grantPurseDelta } from '@/lib/coinGrants';
import { chalkUp, normalizeFightLog } from '@/lib/fightLog';

export const ALL_CARDS = [
  // Common (Starter Cards)
  { id: 1, name: "Shitstarter Ted", attack: 3, defense: 2, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "Every bar fight in this town starts with Ted. So do most of the divorces." },
  { id: 2, name: "Feral Tim", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'swarm', rarity: 'common', description: "Not housebroken. Humps the jukebox, eats the tips, leaves with your underwear." },
  { id: 3, name: "Fluffy McFuckface", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "Legally changed his name. Won the bet. His wedding vows had to be bleeped." },
  { id: 4, name: "Bar-Fight Barry", attack: 2, defense: 1, type: 'action', cost: 1, ability: 'none', rarity: 'common', description: "Banned from six pubs and the honeymoon suite." },
  { id: 5, name: "Stitches the Snitch", attack: 2, defense: 3, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "Held together by thread and plea deals. Gives up names, dates and positions." },

  // Uncommon
  { id: 6, name: "Shit-Talk Sally", attack: 2, defense: 3, type: 'action', cost: 2, ability: 'taunt', rarity: 'uncommon', description: "The filthiest mouth in the bar, and it takes requests. You have to get past her first." },
  { id: 7, name: "Peeping Pete", attack: 3, defense: 2, type: 'action', cost: 2, ability: 'stealth', rarity: 'uncommon', description: "You can't target what's hiding in your hamper." },
  { id: 8, name: "Chokehold Cuddles", attack: 2, defense: 4, type: 'action', cost: 3, ability: 'shield', rarity: 'uncommon', description: "His hugs are a submission move. His wife taps out smiling and asks for best of three." },
  { id: 9, name: "Shiv-in-a-Pillow", attack: 4, defense: 1, type: 'action', cost: 3, ability: 'piercing', rarity: 'uncommon', description: "Soft on the outside. Very much not on the inside. Nobody sleeps with him twice." },
  { id: 10, name: "Anger-Management Gus", attack: 3, defense: 2, type: 'action', cost: 2, ability: 'fury', rarity: 'uncommon', description: "His therapist told him to find a release. The neighbors heard all three." },

  // Rare
  { id: 11, name: "Restraining-Order Randy", attack: 1, defense: 5, type: 'action', cost: 3, ability: 'protect', rarity: 'rare', description: "You legally cannot get within 50 feet of his friends." },
  { id: 12, name: "'Roid-Rage Reggie", attack: 2, defense: 3, type: 'action', cost: 3, ability: 'fury', rarity: 'rare', description: "The stuffing is 90% pre-workout. The pouch is 90% sock." },
  { id: 13, name: "The F-Bomb", attack: 5, defense: 1, type: 'action', cost: 4, ability: 'none', rarity: 'rare', description: "Drops hard. Offends everyone. No survivors." },
  { id: 14, name: "Slumlord Cotton", attack: 3, defense: 3, type: 'action', cost: 4, ability: 'royal', rarity: 'rare', description: "Owns half the toy chest. Rents it by the hour. Bills by the stain." },
  { id: 15, name: "Tax-Fraud Teddy", attack: 4, defense: 2, type: 'action', cost: 3, ability: 'stealth', rarity: 'rare', description: "Officially, he doesn't exist. Unofficially, he claims the lap dances as physical therapy." },

  // Epic
  { id: 16, name: "Lord Fluffington, Disgraced", attack: 4, defense: 3, type: 'action', cost: 5, ability: 'shield', rarity: 'epic', description: "Lost the estate to a lap dancer. She's technically a duchess now." },
  { id: 17, name: "Blackout Bjorn", attack: 6, defense: 1, type: 'action', cost: 4, ability: 'fury', rarity: 'epic', description: "Remembers nothing. Regrets everyone. Hits like a truck." },
  { id: 18, name: "Grandpa Warcrimes", attack: 2, defense: 6, type: 'action', cost: 5, ability: 'protect', rarity: 'epic', description: "Don't ask what he did in the Pillow Wars. Really don't ask what he did on leave." },
  { id: 19, name: "The Seam Reaper", attack: 5, defense: 3, type: 'action', cost: 5, ability: 'piercing', rarity: 'epic', description: "Every bear's last date. Brings his own scissors, never calls." },

  // Legendary
  { id: 20, name: "The Godfluffer", attack: 5, defense: 5, type: 'action', cost: 6, ability: 'taunt', rarity: 'legendary', description: "Leave the gun. Take the lube." },
  { id: 21, name: "Fluffpocalypse Now", attack: 7, defense: 3, type: 'action', cost: 6, ability: 'fury', rarity: 'legendary', description: "Loves the smell of stuffing in the morning. Never asks whose." },

  // Trap Cards
  { id: 30, name: "Honey Trap", attack: 0, defense: 0, type: 'trap', cost: 2, effect: 'damage', amount: 3, rarity: 'common', description: "He only came up for a nightcap. The nightstand had teeth." },
  { id: 31, name: "Hug With Consequences", attack: 0, defense: 0, type: 'trap', cost: 1, effect: 'damage', amount: 2, rarity: 'common', description: "Starts as a cuddle, ends in fluffy cuffs. You did say surprise me." },
  { id: 32, name: "Premature Detonation", attack: 0, defense: 0, type: 'trap', cost: 3, effect: 'damage', amount: 4, rarity: 'uncommon', description: "It happens to lots of traps. Don't make it weird." },
  { id: 33, name: "Full Metal Buttons", attack: 0, defense: 0, type: 'trap', cost: 2, effect: 'damage', amount: 3, rarity: 'uncommon', description: "A quarter in the love tester. It read out: peaks early, buzzes when touched." },
  { id: 34, name: "Cuddle Homicide", attack: 0, defense: 0, type: 'trap', cost: 4, effect: 'damage', amount: 6, rarity: 'rare', description: "Smothered between two cushions. The coroner said it's how he'd have wanted to go." },

  // Special Cards
  { id: 40, name: "Emergency Fluff Job", attack: 0, defense: 0, type: 'special', cost: 3, effect: 'heal', amount: 5, rarity: 'common', description: "Quick, discreet, cash only." },
  { id: 41, name: "Honey on the Rocks", attack: 0, defense: 0, type: 'special', cost: 2, effect: 'draw', amount: 2, rarity: 'common', description: "The bartender knows what you like, and how hard. Draw two, tell no one." },
  { id: 42, name: "Bloodshot Button Eyes", attack: 0, defense: 0, type: 'special', cost: 1, effect: 'draw', amount: 1, rarity: 'common', description: "Hasn't slept since the divorce. Slept around, yes. Slept, no." },
  { id: 43, name: "Back-Alley Surgery", attack: 0, defense: 0, type: 'special', cost: 4, effect: 'heal', amount: 8, rarity: 'uncommon', description: "No license, no anesthesia, no questions about how it got stuck up there." },
  { id: 44, name: "Profanity Pep Talk", attack: 0, defense: 0, type: 'special', cost: 3, effect: 'buff', amount: 1, rarity: 'uncommon', description: "Every third word is bleeped. The rest is mostly 'fuck' and 'proud of you.'" },
  { id: 45, name: "Fluffing Bender", attack: 0, defense: 0, type: 'special', cost: 4, effect: 'draw', amount: 3, rarity: 'rare', description: "Three deep and still going. Tomorrow you will only recognize one of them." },
  { id: 46, name: "The Full Refluff", attack: 0, defense: 0, type: 'special', cost: 6, effect: 'heal', amount: 15, rarity: 'epic', description: "Head-to-toe restuffing, happy ending included. You didn't hear about the clinic from us." },
  { id: 47, name: "Last Call Blessing", attack: 0, defense: 0, type: 'special', cost: 5, effect: 'buff', amount: 2, rarity: 'legendary', description: "One more round for everybody. Including the two under the pool table." },

  // ——— The Barfly Expansion ———
  // Twenty new bears (ids 50-69). Abilities are restricted to the ones the
  // engine actually implements (taunt/protect/stealth targeting; shield/
  // piercing/fury combat) — see cardSchema.test.js, which enforces this.
  { id: 50, name: "Dumpster Dave", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'stealth', rarity: 'common', description: "Calls the dumpster a hot tub. You won't see him coming. You will smell that he did." },
  { id: 51, name: "Mange Marvin", attack: 3, defense: 2, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "The bald patches are friction burns. The cone is so he leaves himself alone." },
  { id: 52, name: "Two-Beer Tina", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'fury', rarity: 'common', description: "Two beers in, she arm-wrestles your husband. Three beers in, she keeps him." },
  { id: 53, name: "Coupon Carl", attack: 1, defense: 2, type: 'action', cost: 1, ability: 'none', rarity: 'common', description: "Fights dirty, tips in singles, and smells like the carpet." },
  { id: 54, name: "Sticky Mickey", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'protect', rarity: 'common', description: "Nobody asks why he's sticky. He's not going anywhere, and neither is whoever's behind him." },
  { id: 55, name: "Ashtray Annie", attack: 1, defense: 2, type: 'action', cost: 1, ability: 'shield', rarity: 'common', description: "Smells like 1987 and menthols. Burned through three husbands and a mattress." },
  { id: 56, name: "Bouncer Bruno", attack: 2, defense: 4, type: 'action', cost: 3, ability: 'taunt', rarity: 'uncommon', description: "You're not on the list. Nobody is. The only queue is for the pat-down." },
  { id: 57, name: "Hairball Harriet", attack: 3, defense: 2, type: 'action', cost: 3, ability: 'piercing', rarity: 'uncommon', description: "Swallows anything once. Returns most of it." },
  { id: 58, name: "Prison-Wine Pierre", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'fury', rarity: 'uncommon', description: "Ferments it in the toilet. Notes of plum, regret and cellmate." },
  { id: 59, name: "Glitter Lungs", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'stealth', rarity: 'uncommon', description: "Motorboated a burlesque troupe in '09, by invitation. Still coughs glitter." },
  { id: 60, name: "Beargaritaville", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'shield', rarity: 'uncommon', description: "Wasting away again. Salt on the rim, lime in the crease. You're meant to lick first." },
  { id: 61, name: "Snitchslap Sue", attack: 3, defense: 3, type: 'action', cost: 3, ability: 'none', rarity: 'uncommon', description: "Slapped the groom, slept with the best man, wore a wire to both." },
  { id: 62, name: "Chainsmoke Chad", attack: 4, defense: 2, type: 'action', cost: 3, ability: 'fury', rarity: 'rare', description: "Has one before, one during and one after. Lights the next one off your burning deck." },
  { id: 63, name: "Bail-Money Bonnie", attack: 2, defense: 4, type: 'action', cost: 3, ability: 'protect', rarity: 'rare', description: "She knows a guy. She has also known the sheriff, twice, against the filing cabinet." },
  { id: 64, name: "Sgt. Snuggles, Dishonorable", attack: 4, defense: 3, type: 'action', cost: 4, ability: 'shield', rarity: 'rare', description: "Court-martialed for fraternizing. With the entire tribunal." },
  { id: 65, name: "The Debt Collector", attack: 5, defense: 1, type: 'action', cost: 4, ability: 'piercing', rarity: 'rare', description: "Your kneecaps called. They're nervous. Your mother called. She's seeing him Thursday." },
  { id: 66, name: "Mama Mauls", attack: 5, defense: 3, type: 'action', cost: 5, ability: 'taunt', rarity: 'epic', description: "The apron stays on. Nothing else does. Do not touch the pie until she says." },
  { id: 67, name: "Whiskey Priest", attack: 3, defense: 5, type: 'action', cost: 5, ability: 'protect', rarity: 'epic', description: "Absolves anything, if you tell it slowly and leave in the good bits." },
  { id: 68, name: "Duke of Dumpsterfire", attack: 6, defense: 2, type: 'action', cost: 5, ability: 'fury', rarity: 'epic', description: "Royalty of the alley. Exes report a burning sensation. So does the fire marshal." },
  { id: 69, name: "Big Spoon, Last Warning", attack: 6, defense: 4, type: 'action', cost: 6, ability: 'shield', rarity: 'legendary', description: "Always the big spoon. If something digs into your back, it's probably a building." },

  // Five new traps (ids 70-74) and five new specials (ids 75-79). Specials
  // only use effects applySpecialEffect implements: heal / draw / buff.
  { id: 70, name: "Glass in the Gummy Bears", attack: 0, defense: 0, type: 'trap', cost: 2, effect: 'damage', amount: 4, rarity: 'common', description: "Chewy, then a clinic, then a nurse asking which end it went in." },
  { id: 71, name: "Wet Floor, No Sign", attack: 0, defense: 0, type: 'trap', cost: 1, effect: 'damage', amount: 2, rarity: 'common', description: "Beer, glitter and a third liquid. The mop quit rather than ask." },
  { id: 72, name: "Loaded Claw Machine", attack: 0, defense: 0, type: 'trap', cost: 3, effect: 'damage', amount: 4, rarity: 'uncommon', description: "Rigged? Obviously. Everybody pays to get grabbed. Nobody takes the prize home." },
  { id: 73, name: "Last Call Stampede", attack: 0, defense: 0, type: 'trap', cost: 3, effect: 'damage', amount: 4, rarity: 'uncommon', description: "Two-for-one tequila, a hen party, and someone yelling that the stripper is here." },
  { id: 74, name: "The Ol' Honey Bucket", attack: 0, defense: 0, type: 'trap', cost: 4, effect: 'damage', amount: 6, rarity: 'rare', description: "Honey, feathers and a necktie. He told his wife it was a work thing." },
  { id: 75, name: "Hair of the Bear", attack: 0, defense: 0, type: 'special', cost: 2, effect: 'heal', amount: 3, rarity: 'common', description: "Cures what the bar did to you. For what the barmaid did, see a doctor." },
  { id: 76, name: "Minibar Raid", attack: 0, defense: 0, type: 'special', cost: 1, effect: 'heal', amount: 2, rarity: 'common', description: "Tiny bottles, tiny crimes, and an eleven-dollar condom nobody got to use." },
  { id: 77, name: "The Group Chat Leaks", attack: 0, defense: 0, type: 'special', cost: 5, effect: 'draw', amount: 4, rarity: 'rare', description: "You sent it to the work chat. It had a ruler in it. Draw four, lose friends." },
  { id: 78, name: "Bar-Top Baptism", attack: 0, defense: 0, type: 'special', cost: 5, effect: 'heal', amount: 10, rarity: 'rare', description: "Went in a sinner. Came out forgiven, foaming and well over the limit." },
  { id: 79, name: "Suspicious Brownies", attack: 0, defense: 0, type: 'special', cost: 3, effect: 'draw', amount: 2, rarity: 'uncommon', description: "Draw two. Within the hour you will be making out with the fridge." },
  ...AFTER_HOURS_CARDS,
  ...QUICKIE_CARDS,
  ...NIGHT_TWO_CARDS,
  ...HEN_DO_CARDS,
  ...LAST_ORDERS_CARDS,
  ...MORNING_AFTER_CARDS,
  ...CHUCK_CATALOG,
  ...NAUGHTY_LIST_CARDS,
  ...LEGACY_WAVE_CARDS,
];

// The HP at which the night is nearly over for a side. One number for the
// three things that must agree on it: the battle board's "last call" (the
// house lights come up the first time either side is this low), the comeback
// achievement's rule in recordBattleResult, and the words that rule is
// advertised in. Above ACHIEVEMENTS because the description is built from it.
export const LAST_CALL_HP = 5;

// `icon` names the badge drawn for each, on its unlock toast and in Player
// Stats: src/lib/achievementIcons.js maps the name to a line icon. A name,
// not the component, so the store stays plain data. They were emoji, which
// every platform draws differently.
//
// `locked` is the House's caption under the criterion, drawn by Player Stats
// only while the row is locked (single-quoted, after `icon`).
export const ACHIEVEMENTS = [
  { id: 'first_win', name: 'Someone Got Lucky', description: 'Win your first battle', reward: 100, icon: 'Trophy', locked: 'Zero. Fucking embarrassing.' },
  { id: 'win_10', name: 'Ten Priors', description: 'Win 10 battles', reward: 500, icon: 'Award', locked: 'Squeaky clean. Disgusting.' },
  { id: 'win_50', name: 'Chuck Has a Lawyer', description: 'Win 50 battles', reward: 2000, icon: 'Crown', locked: 'Chuck’s representing himself.' },
  { id: 'win_streak_5', name: 'Burns When You Win', description: 'Win 5 battles in a row', reward: 300, icon: 'Flame', locked: 'Haven’t caught anything yet.' },
  { id: 'collect_20', name: 'Five-Finger Discount', description: 'Collect 20 unique cards', reward: 400, icon: 'Library', locked: 'Hands visible at all times.' },
  { id: 'collect_40', name: 'Keeps Every Hoodie', description: 'Collect 40 unique cards', reward: 1000, icon: 'Archive', locked: 'Gave the hoodie back.' },
  { id: 'collect_55', name: 'Problem Collector', description: 'Collect 55 unique cards', reward: 2500, icon: 'Warehouse', locked: 'No problem. Yet.' },
  { id: 'collect_all', name: 'Has a Guy for That', description: 'Collect all cards', reward: 10000, icon: 'BadgeCheck', locked: 'Your guy is still looking.' },
  { id: 'play_100', name: 'Called in Sick', description: 'Play 100 battles', reward: 1000, icon: 'Gamepad2', locked: 'Your boss still trusts you.' },
  { id: 'deal_1000_damage', name: 'Walks Funny Now', description: 'Deal 1,000 total damage', reward: 500, icon: 'Bomb', locked: 'Everybody walks fine.' },
  { id: 'heal_500', name: 'Fluffer on Call', description: 'Heal 500 total HP', reward: 300, icon: 'HeartPulse', locked: 'Still self-service.' },
  { id: 'perfect_win', name: 'Didn’t Spill a Drop', description: 'Win without losing HP', reward: 1000, icon: 'ShieldCheck', locked: 'Spilled plenty so far.' },
  { id: 'comeback', name: 'Crawled Home Smiling', description: `Win with ${LAST_CALL_HP} or less HP`, reward: 500, icon: 'Swords', locked: 'Never been that desperate.' },
  { id: 'level_10', name: 'Third Date Energy', description: `Reach level ${LEVEL_GOALS.level_10}`, reward: 500, icon: 'ChevronsUp', locked: 'Still free to walk away.' },
  { id: 'level_25', name: 'Too Old for This Shit', description: `Reach level ${LEVEL_GOALS.level_25}`, reward: 1500, icon: 'Medal', locked: 'Nobody lives that long.' },
  { id: 'daily_7', name: 'Seven-Night Stand', description: 'Log in 7 days in a row', reward: 700, icon: 'CalendarCheck', locked: 'Commitment issues.' },
  { id: 'win_100', name: 'Hundred-Night Stand', description: 'Win 100 battles', reward: 4000, icon: 'Skull', locked: 'Hasn’t earned a nickname.' },
  { id: 'win_streak_10', name: 'Won’t Tap Out', description: 'Win 10 battles in a row', reward: 800, icon: 'Zap', locked: 'Tapped out after one. Rude.' },
  { id: 'level_50', name: 'Keeps a Drawer Here', description: `Reach level ${LEVEL_GOALS.level_50}`, reward: 3000, icon: 'KeyRound', locked: 'Still a toothbrush short.' },
  { id: 'daily_30', name: 'They Save Your Stool', description: 'Log in 30 days in a row', reward: 2500, icon: 'CalendarRange', locked: 'Still introducing yourself.' },
  { id: 'comeback_3', name: 'Crawls Back Grinning', description: `Win 3 battles at ${LAST_CALL_HP} HP or less`, reward: 1200, icon: 'Undo2', locked: 'One happy ending was enough.' },
  // Paid small on purpose: every one-off reward in the game, twice over, has to
  // stay under TILL_REACH (saveEconomy.test.js), and these left little of it.
  { id: 'clean_5', name: 'Sheets Still White', description: 'Win 5 battles without losing HP', reward: 200, icon: 'WashingMachine', locked: 'The sheets tell on you.' },
  { id: 'hard_1', name: 'Likes It Rough', description: 'Win a battle on Hard', reward: 100, icon: 'Dumbbell', locked: 'Still asking for gentle.' },
  { id: 'hard_25', name: 'Bring a Mouthguard', description: 'Win 25 battles on Hard', reward: 400, icon: 'Hammer', locked: 'Nothing chipped so far.' },
  { id: 'nightly_3', name: 'Three-Night Minimum', description: 'Win the Nightly 3 nights in a row', reward: 100, icon: 'MoonStar', locked: 'One night, then no call.' },
  { id: 'nightly_7', name: 'Booked All Week', description: 'Win the Nightly 7 nights in a row', reward: 250, icon: 'CalendarHeart', locked: 'Free most evenings. Sad.' },
  { id: 'brawl_1', name: 'Took It Outside', description: 'Win a Pub Brawl', reward: 100, icon: 'Beer', locked: 'Big talk. Coat still on.' },
  { id: 'brawl_10', name: 'Car Park Regular', description: 'Win 10 Pub Brawls', reward: 250, icon: 'CircleParking', locked: 'Just here for the parking.' },
  { id: 'crawl_3', name: 'Lost Both Shoes', description: 'Finish 3 bar crawls', reward: 150, icon: 'Footprints', locked: 'Walked home. In a line.' },
  { id: 'story_3', name: 'Knows Where It’s Kept', description: 'Finish 3 chapters in the back room', reward: 150, icon: 'DoorOpen', locked: 'Hasn’t looked under the bar.' },
  { id: 'crew_5', name: 'Poached His Staff', description: 'Collect 5 of Chuck’s crew', reward: 150, icon: 'UsersRound', locked: 'They still go home with him.' },
  { id: 'hen_5', name: 'Kept the Sash On', description: 'Collect 5 Hen Do cards', reward: 150, icon: 'PartyPopper', locked: 'Not invited. Or sashed.' },
  { id: 'naughty_5', name: 'Coal Was Worth It', description: 'Collect 5 Naughty List cards, in season', reward: 150, icon: 'Snowflake', locked: 'Suspiciously well behaved.' },
  { id: 'stars_10', name: 'Leaves Good Reviews', description: 'Collect 10 card stars', reward: 150, icon: 'ThumbsUp', locked: 'Nobody’s been rated yet.' },
  { id: 'packs_50', name: 'Good With Wrappers', description: 'Open 50 packs', reward: 200, icon: 'PackageOpen', locked: 'Still reading the packet.' },
];

// The seven-day login table is declared in src/lib/dailyRewardTable.js, a module
// with no imports, so that the server's ownership check can read the very rows
// the claim pays from (an edge function cannot import this store). It is
// re-exported, as the one array and not a copy, so every reader of the store
// keeps its import and the two cannot drift. Edit the rows there.
export { DAILY_REWARDS };

/**
 * The day of the seven a daily claim made at `now` pays, and the streak it
 * records. Yesterday continues it. Exactly one missed night continues it too
 * when a shield is banked (resolveLogin). Anything wider starts again at day
 * 1. checkDailyLogin pays from the same resolution, and Daily Rewards lights
 * the same tile as Today before the tap, so the two cannot disagree.
 */
export const dailyClaimDay = (state, now = new Date()) => {
  const resolved = resolveLogin(state, now, DAILY_REWARDS.length);
  return { day: resolved.day, streak: resolved.streak };
};

// Both storefronts (the Shop and the Card Packs table) render from this one
// table: `description` on the Shop's tiles, `short` on the compact Card Packs
// tiles. shopCopy.test.js checks the claims in both against the prices.
export const SHOP_ITEMS = [
  { id: 'pack_1', name: 'Card Pack', description: '5 filthy cards. Open in a stall.', short: '5 cards. Open in a stall.', icon: '📦', price: 200, currency: 'coins', type: 'pack', quantity: 1 },
  { id: 'pack_5', name: '5 Card Packs', description: '25 random cards (10% off). Hide the keys.', short: '25 cards · 10% off. Hide the keys.', icon: '📦', price: 900, currency: 'coins', type: 'pack', quantity: 5 },
  { id: 'pack_10', name: '10 Card Packs', description: '50 random cards (20% off). Call in sick.', short: '50 cards · 20% off. Call in sick.', icon: '📦📦', price: 1600, currency: 'coins', type: 'pack', quantity: 10 },
  // Gem packs match the small coin bag: 10 gems buy 500 coins, and a pack is
  // 200 coins, so one pack is 4 gems and two packs are 8. The large bag is
  // the better coins-per-gem. Same odds either way. See the PR value table.
  { id: 'premium_pack', name: 'Premium Pack', description: '5 cards. Same odds as a Card Pack.', short: '5 cards. Same odds.', icon: '💎', price: 4, currency: 'gems', type: 'premium', quantity: 1 },
  { id: 'legendary_pack', name: 'Legendary Pack', description: '10 cards. Same odds as a Card Pack.', short: '10 cards. Same odds.', icon: '⭐', price: 8, currency: 'gems', type: 'legendary', quantity: 1 },
  { id: 'coins_small', name: 'Small Coin Bag', description: '+500 coins. For the cheap rounds.', icon: '💰', price: 10, currency: 'gems', type: 'coins', quantity: 500 },
  { id: 'coins_large', name: 'Large Coin Bag', description: '+3,000 coins. Unmarked. Like you.', icon: '💰', price: 50, currency: 'gems', type: 'coins', quantity: 3000 },
  // Timed booster rather than a lump sum: pays out only as you play, so it
  // rewards an active day instead of being a flat coin bag (those already
  // exist above at a guaranteed rate). Priced between the two bags — it beats
  // coins_small for anyone who plays more than ~10 battles in the window.
  { id: 'coin_doubler', name: 'Coin Doubler', description: 'Double battle coins for 24h. Sin.', icon: '🪙', price: 25, currency: 'gems', type: 'booster', durationHours: 24 },
];

// One odds table for every pack. Gem packs and earned-coin packs roll this
// same table, share one pity timer and one sell-back. Gems buy time, not cards.
export const PACK_ODDS = {
  standard: [['legendary', 1], ['epic', 5], ['rare', 15], ['uncommon', 30], ['common', 49]],
};

// What each tier holds. The size is the only difference, and it is posted.
// Every card, including the first, rolls on PACK_ODDS.standard.
export const PACK_SLOTS = {
  regular: { size: 5, first: 'standard' },
  premium: { size: 5, first: 'standard' },
  legendary: { size: 10, first: 'standard' },
};

/**
 * One rarity from an odds table: walks the cumulative weights. `roll` is a
 * number in [0, total) — Math.random() scaled by default; tests pass it.
 */
export const rollRarity = (table, roll = Math.random() * table.reduce((n, [, w]) => n + w, 0)) => {
  let edge = 0;
  for (const [rarity, weight] of table) {
    edge += weight;
    if (roll < edge) return rarity;
  }
  return table[table.length - 1][0];
};

// The XP a level takes. Exported for the cloud save's progress measure, which
// counts lifetime XP (src/lib/cloudSave.js).
export const getXPForLevel = (level) => Math.floor(100 * Math.pow(1.5, level - 1));

// Ids for queued level-up announcements. Module-wide and never reset, so an id
// is unique for the whole session, across progress resets and account swaps.
let levelUpSeq = 0;
// The same, for the season-end deliveries syncSeason queues.
let deliverySeq = 0;

// Season XP a battle pays (recordBattleResult), win or lose. Exported so the
// Battle Pass can say how XP is earned from the figures that pay it.
export const BATTLE_XP = { win: 50, loss: 20 };

// Coins refunded when a card pull duplicates one you already own, so paid packs
// always have value even for near-complete collections.
const DUPLICATE_COIN_VALUE = { common: 10, uncommon: 20, rare: 40, epic: 75, legendary: 150 };
// Exported so a reward that is a card can say, before it is claimed, what it
// pays a player who already owns it.
export const coinsForDuplicate = (cardId) => {
  const card = ALL_CARDS.find(c => c.id === cardId);
  return DUPLICATE_COIN_VALUE[card?.rarity] ?? 10;
};

// Returns the Monday of the current week as a date string for weekly reset keys
const getWeekKey = () => {
  const d = new Date();
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  return new Date(d.getFullYear(), d.getMonth(), diff).toDateString();
};

// What the board knows about a fight, as the log keeps it. The board tallies
// its best bear by name; the log keeps a card id, so a card that is renamed
// keeps its record.
const fightFacts = (facts) => ({
  ...facts,
  bear: facts?.bear ? ALL_CARDS.find((card) => card.name === facts.bear)?.id ?? null : null,
});

const initialState = {
  playerName: 'Fresh Meat',
  level: 1,
  xp: 0,
  // Monotonic lifetime XP that never decreases on level-up — drives the Battle
  // Pass tiers, which need cumulative progress (unlike `xp`, which resets each
  // level).
  seasonXP: 0,
  // High-water mark of the authoritative (purchased) gem total we've already
  // credited locally. Login/purchase only credits the positive delta above this
  // mark, so spent gems are never restored by re-reading the server balance.
  lastSyncedServerGems: 0,
  // Coins already credited from the party-door purse. Login and a claim
  // credit only the rise above this, so a door taken on another device
  // lands once and a re-read cannot pay it again. Reset keeps the mark.
  lastSyncedPartyCoins: 0,
  // Coins already credited from claim_daily_bonus / claim_morning_bonus.
  // Only the rise above this is added, so a repeated receipt cannot pay twice.
  lastSyncedGrantCoins: 0,
  // How many times this save has been reset (resetProgress).
  resetCount: 0,
  // Which account this save belongs to. The persisted store is one device-wide
  // localStorage key, so without an owner stamp a second account signing in on
  // the same device inherits the first player's coins, cards, level AND their
  // lastSyncedServerGems high-water mark — which silently breaks their
  // purchases (see bindToUser).
  ownerUserId: null,
  coins: 500,
  gems: 10,
  // Gems a reversed payment took back that had already been spent: the part
  // of the clawback the balance could not cover (reconcileServerGems). The
  // next gems in, bought or earned, pay it off before they reach the balance,
  // so a buy, spend, chargeback, won dispute cannot end with the goods and
  // the gems both. Never negative; while it is above 0, gems is 0.
  gemDebt: 0,
  // Convenience spends already taken off the local balance that the mark
  // (lastSyncedServerGems) has not accounted for. A reconcile that sees the
  // server drop by one of these amounts moves the mark and does not treat it
  // as a chargeback, which is what happened when the receipt response was
  // lost. A receipt or a refusal takes its quote off (adoptConvenienceReceipt).
  pendingGemCharges: [],
  ownedCards: [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42],
  currentDeck: [1, 2, 3, 4, 5, 6, 30, 40, 41, 42],
  savedDecks: [],
  // Pack ledger. Pity, the day's sell-back and the day's opens live here so a
  // reload cannot reset them. Gem packs use the same numbers.
  packPity: 0,
  packOpens: 0,
  packCoinSpent: 0,
  packCoinBack: 0,
  sellbackToday: 0,
  sellbackDay: null,
  earnedOpensToday: 0,
  earnedOpensDay: null,
  packStreakDay: null,
  instantOpen: false,
  decksUnlocked: false,
  storageUnlocked: false,
  bonusDeckSlot: false,
  firstConvenience: false,
  starterOfferDismissed: false,
  skipDay: null,
  skipsToday: 0,
  shieldBoughtDay: null,
  paidRerollDay: null,
  paidRerollsToday: 0,
  crawlTimer: false,
  crawlGateUntil: 0,
  crawlGatedStop: null,
  // All-time stats
  totalWins: 0,
  totalLosses: 0,
  currentWinStreak: 0,
  bestWinStreak: 0,
  totalDamageDealt: 0,
  totalHealingDone: 0,
  totalBattles: 0,
  // The last thirty fights, one small row each (src/lib/fightLog.js), for The
  // Slate in Player Stats. Every way a fight ends writes one, here in the
  // store: recordBattleResult, recordLiveBrawl, or noteFight for the ladder.
  fightLog: [],
  // Daily challenge stats (reset each calendar day)
  todayWins: 0,
  todayBattles: 0,
  todayDamageDealt: 0,
  todayCardsPlayed: 0,
  dailyStatsDate: null,
  // Weekly challenge stats (reset each Monday)
  weekWins: 0,
  weekCoinsEarned: 0,
  weekStreak: 0,      // running win streak scoped to THIS week (resets Mondays / on a loss)
  weekBestStreak: 0,
  weekNewCards: 0,
  weeklyStatsDate: null,
  // Claimed challenge IDs (persisted so players can't double-claim)
  claimedChallenges: [],
  // System
  completedAchievements: [],
  lastLoginDate: null,
  consecutiveLogins: 0,
  // One banked forgiveness. Finishing a 7-night cycle fills it; exactly one
  // missed night spends it and the streak holds. It does not stack.
  streakShields: 0,
  // Wins taken at last call. The one-off comeback achievement does not count
  // them, so a third one can pay a title of its own.
  comebackWins: 0,
  // Hard wins, clean wins, brawls won and crawls finished, ever: what the
  // achievements count that nothing else here did (src/lib/achievementProgress.js).
  feats: { ...NO_FEATS },
  // Daily and weekly quest rerolls (src/lib/questReroll.js). A swap counts
  // only while its day or week key still matches. The free reroll's swap is
  // `dailySwap` / `weeklySwap`; paid ones follow it in `dailyPaid` /
  // `weeklyPaid`, which are written only once there is one.
  questRerolls: {
    dailyKey: null,
    weeklyKey: null,
    dailyUsed: 0,
    weeklyUsed: 0,
    dailySwap: null,
    weeklySwap: null,
  },
  // Rarity sets whose collection-book reward has been claimed.
  claimedSets: [],
  // The house title being worn (src/lib/titles.js), or null.
  equippedTitle: null,
  // One armed limited night (src/lib/houseEvents.js), and the day|id already used.
  eventArmed: null,
  eventSpent: null,
  // Weekly crawl counters. They reset with the other weekly stats.
  weekBattles: 0,
  weekDamage: 0,
  weekCards: 0,
  // Live Pub Brawl wins this week. The ladder rating itself lives on the server.
  weekPvpWins: 0,
  crawlClaimedWeek: null,
  // Card stars, keyed by id string, 1 to 3. Dupes still pay coins.
  cardStars: {},
  claimedStarSets: [],
  lastBattleDate: null,
  morningAfterDate: null,
  firstSeenDate: null,
  catchUpWeek: null,
  // Claim keys this save has already taken from a server receipt, so a replay
  // after a lost answer does not pay the same coins again.
  appliedRewardKeys: [],
  // True once this save has recorded its own claim keys. An older save that
  // never did may already hold a past period's payout.
  rewardKeysRecorded: false,
  // Highest level whose level-up coin bonus this save has already taken.
  // A save from before the field is filled from its current level, so an
  // older client that paid those bonuses locally is not paid again.
  levelBonusThrough: 1,
  // Set on reset. A claim paid before this instant stays wiped.
  rewardClaimsFrom: null,
  // UTC day through which a successful recover has already applied past periods.
  rewardSettledThrough: null,
  claimedLevelRewards: [],
  claimedPlaques: [],
  // The same claims again, under a name the account keeps as it was sent
  // (nailedUp in src/lib/plaques.js says why one list is not enough).
  nailedPlaques: [],
  claimedChapters: [],
  // And the same for the story, for a copy of the game with fewer chapters
  // (closedChapters in src/lib/storyCampaign.js).
  shutChapters: [],
  cardPacks: 1,
  premiumPacks: 0,
  legendaryPacks: 0,
  soundEnabled: true,
  animationsEnabled: true,
  // This device's mixer. Mute wins over both faders. Music stays off until
  // the player asks: a bar that starts singing on a returning phone is a
  // surprise, and these never leave the device (DEVICE_FIELDS).
  musicOn: false,
  musicVolume: 0.7,
  sfxVolume: 1,
  audioMuted: false,
  // A short buzz on a sit-down, a buy, or putting a look on. Off until asked.
  // Many phones, including iOS, have no vibration API and stay quiet.
  hapticsEnabled: false,
  // Display, also this device only. `larger` is the top of three, and the
  // colourblind switch swaps rarity inks for ones that stay apart.
  textSize: 'default',
  colorblindSafe: false,
  // New players start on 'easy' for a gentler first session (the AI is a real
  // threat under the creature-HP combat model); they can ramp up in Settings.
  // Only affects fresh saves — returning players keep their persisted choice.
  difficulty: 'easy',
  tutorialCompleted: false,
  // The easy-mode first fight (Warming Up, then the first legal attack).
  // False on a new save. A save from before the lesson, once it has a battle
  // on it, is treated as already seen (normalizeSave).
  firstFightSeen: false,
  // The nightly fight (src/lib/dailyFight.js). The key is the player's local
  // calendar day. A result of null means tonight has not been sat.
  dailyKey: null,
  dailyResult: null,
  dailyStreak: 0,
  dailyBest: 0,
  // Battle Pass
  hasBattlePassPremium: false,
  claimedBattlePassRewards: { free: [], premium: [] },
  // Cosmetic entitlements (borders, emotes) unlocked from premium Battle Pass
  // tiers, persisted by name (src/lib/cosmetics.js draws them). Before this,
  // claiming an 'exclusive' tier recorded the tier as claimed but granted
  // nothing at all. They are the player's to keep: a season's end resets the
  // pass, never what it unlocked (it used to clear these too, so the borders a
  // 500-gem pass sold vanished at the quarter).
  unlockedCosmetics: [],
  // Which bought (or free) look is on the cards and the cloth. Ids from
  // src/lib/wardrobe.js. They travel with the save; a missing or unknown id
  // is the house look (normalizeSave).
  equippedCardBack: DEFAULT_CARD_BACK,
  equippedBoard: DEFAULT_BOARD,
  equippedFinish: DEFAULT_FINISH,
  equippedAvatar: DEFAULT_AVATAR,
  equippedLine: DEFAULT_LINE,
  // Coin Doubler booster: epoch ms at which the 2x battle-coin multiplier
  // lapses, or null when it has never been bought. A timestamp (not a
  // remaining-duration counter) so the window keeps elapsing while the game is
  // closed — a "24h" booster that only ticks during play would never expire for
  // an occasional player.
  coinDoublerExpiresAt: null,
  // Which season the pass progress belongs to; null until first stamped.
  // When the rolling season advances past this, syncSeason() resets the pass.
  seasonKey: null,
  // Cloud save bookkeeping (src/lib/cloudSave.js): the server rev this save
  // was last in step with (0: never), the fingerprint of the save as it was
  // then (null: never), and when (epoch ms). A save whose own fingerprint
  // differs from cloudSyncedHash has changes the server has not got. Kept in
  // the save itself rather than beside it, so that whatever replaces the save
  // (bindToUser's wipe, an adopted server save) replaces these with it: a
  // wiped save that kept the last account's rev would look in step with that
  // account's server save, and overwrite it.
  cloudRev: 0,
  cloudSyncedHash: null,
  cloudSyncedAt: null,
  // The seasonal quest line. Only the server-active season moves it.
  seasonQuest: { seasonId: '', wins: 0, cards: 0, packs: 0, claimed: [] },
};

/**
 * Every field a save holds, in initialState's order. The cloud save is built
 * from this list (minus the device's own settings and the bookkeeping above),
 * so a field added to initialState travels with the save without anyone
 * having to remember to add it.
 */
export const SAVE_FIELDS = Object.keys(initialState);

/** What a fresh save starts with, for the reset confirmation to compare against. */
export const STARTING_GEMS = initialState.gems;
export const FRESH_START = {
  gems: initialState.gems,
  coins: initialState.coins,
  cardIds: [...initialState.ownedCards],
  cardPacks: initialState.cardPacks,
};

/**
 * What "Reset All Progress" carries over: everything the player paid for, and
 * the ledgers that stop a reward being claimed twice. Settings words its
 * confirmation from this same object, so the copy cannot promise more or less
 * than the reset does.
 *
 * Paid for, so kept:
 *   - Gems, whole. Gems bought and gems earned are one balance and spending is
 *     not attributed, so keeping only "the bought share" would be a guess, and
 *     guessing wrong takes money. Spent gems are already gone, and the
 *     lastSyncedServerGems mark (kept by resetProgress) stops the next login
 *     crediting any purchase a second time. Never below the starting amount,
 *     which is what a reset always handed out, except while gems are owed.
 *   - Gems owed (gemDebt), whole: a reset that wiped them would turn a
 *     reversed payment's spent gems back into free ones, and it does not
 *     hand out the starting 10 against them either.
 *   - Unopened Premium and Legendary packs (sold for gems), an active Coin
 *     Doubler (sold for gems), and cosmetics (sold with the Premium Pass).
 *   - The Shortcuts that stay bought: Instant open, Extra deck slots and Binder
 *     space, with the bonus deck slot the first purchase of gems adds and its
 *     ledger (firstConvenience). They are flags, not counters, so a reset that
 *     cleared them sold the player the same thing twice: the account's own
 *     record of the purchase (convenience_unlocks) is not touched by a reset,
 *     so buying again charged the gems here and nothing there. Streak shields,
 *     rerolls and walk skips are used up, not kept, and go with the rest.
 *   - This season's Premium Pass. A pass stamped for an earlier season is
 *     already over, so it goes, as the rollover would have done.
 *
 * Ledgers, kept because gems now survive the reset: Battle Pass claims (both
 * tracks pay gems) and challenge claims (they pay gems and Legendary packs),
 * with the dates that scope them. Wiped, the same tiers and the same day's
 * challenges could be claimed again straight after the reset, and again after
 * the next one, minting gems from nothing. Season XP and the challenge
 * counters still reset: the tiers and challenges not yet claimed are earned
 * again from zero.
 */
export const keptThroughReset = (state, now = new Date()) => {
  const passIsCurrent = state.seasonKey === getCurrentSeason(now).key;
  const doublerRunning = typeof state.coinDoublerExpiresAt === 'number' && state.coinDoublerExpiresAt > now.getTime();
  const owed = state.gemDebt > 0 ? state.gemDebt : 0;
  return {
    gems: owed > 0 ? state.gems : Math.max(STARTING_GEMS, state.gems),
    gemDebt: owed,
    pendingGemCharges: Array.isArray(state.pendingGemCharges) ? state.pendingGemCharges : [],
    premiumPacks: state.premiumPacks,
    legendaryPacks: state.legendaryPacks,
    coinDoublerExpiresAt: doublerRunning ? state.coinDoublerExpiresAt : null,
    // The shortcuts were sold as permanent, and the account neither sells one
    // twice nor forgets it: a reset that cleared them sold the same thing again
    // (the account's own record, convenience_unlocks, is not touched), and a
    // wiped flag came back with the next save.
    instantOpen: state.instantOpen === true,
    decksUnlocked: state.decksUnlocked === true,
    storageUnlocked: state.storageUnlocked === true,
    bonusDeckSlot: state.bonusDeckSlot === true,
    firstConvenience: state.firstConvenience === true,
    unlockedCosmetics: [...state.unlockedCosmetics],
    equippedCardBack: cardBackId(state.equippedCardBack),
    equippedBoard: boardId(state.equippedBoard),
    equippedFinish: finishId(state.equippedFinish),
    equippedAvatar: avatarId(state.equippedAvatar),
    equippedLine: lineId(state.equippedLine),
    // The server cursor does not rewind on reset. Keeping the paid-through
    // level stops a replay from paying those level-up coins again.
    levelBonusThrough: Math.max(1, Math.floor(Number(state.levelBonusThrough) || 1)),
    rewardClaimsFrom: new Date(now).toISOString(),
    rewardKeysRecorded: state.rewardKeysRecorded === true,
    rewardSettledThrough: typeof state.rewardSettledThrough === 'string' ? state.rewardSettledThrough : null,
    claimedChallenges: [...state.claimedChallenges],
    dailyStatsDate: state.dailyStatsDate,
    weeklyStatsDate: state.weeklyStatsDate,
    ...(passIsCurrent ? {
      seasonKey: state.seasonKey,
      hasBattlePassPremium: state.hasBattlePassPremium,
      claimedBattlePassRewards: {
        free: [...state.claimedBattlePassRewards.free],
        premium: [...state.claimedBattlePassRewards.premium],
      },
    } : {}),
  };
};

/**
 * A save from anywhere (an earlier release's localStorage, or the server's
 * copy of this account's save) as a complete, well-formed one: fields added
 * later filled in, nested shapes repaired, corrupt numbers coerced. Without
 * this a returning player's stale save can crash on reads like
 * claimedBattlePassRewards.premium.includes(...) or surface NaN balances.
 * persist's migrate runs it on an old localStorage save; the cloud save runs
 * it on every server save before it replaces the local one.
 */
export const normalizeSave = (persisted) => {
  const s = { ...initialState, ...(persisted || {}) };

  s.claimedBattlePassRewards = {
    free: persisted?.claimedBattlePassRewards?.free ?? [],
    premium: persisted?.claimedBattlePassRewards?.premium ?? [],
  };
  s.unlockedCosmetics = Array.isArray(persisted?.unlockedCosmetics) ? persisted.unlockedCosmetics : [];
  s.equippedCardBack = cardBackId(persisted?.equippedCardBack);
  s.equippedBoard = boardId(persisted?.equippedBoard);
  s.equippedFinish = finishId(persisted?.equippedFinish);
  s.equippedAvatar = avatarId(persisted?.equippedAvatar);
  s.equippedLine = lineId(persisted?.equippedLine);
  s.hapticsEnabled = persisted?.hapticsEnabled === true;
  s.musicOn = persisted?.musicOn === true;
  s.audioMuted = persisted?.audioMuted === true;
  s.colorblindSafe = persisted?.colorblindSafe === true;
  s.musicVolume = clampVolume(persisted?.musicVolume, initialState.musicVolume);
  s.sfxVolume = clampVolume(persisted?.sfxVolume, initialState.sfxVolume);
  s.textSize = persisted?.textSize === 'large' || persisted?.textSize === 'larger'
    ? persisted.textSize
    : 'default';
  // Booster expiry is a nullable timestamp, so it can't join the
  // numeric-coercion sweep below (that would rewrite every inactive null).
  // Anything that isn't a finite number means "no booster running".
  s.coinDoublerExpiresAt = Number.isFinite(persisted?.coinDoublerExpiresAt)
    ? persisted.coinDoublerExpiresAt
    : null;
  s.claimedChallenges = Array.isArray(persisted?.claimedChallenges) ? persisted.claimedChallenges : [];
  s.fightLog = normalizeFightLog(persisted?.fightLog);
  // Pre-rollover saves have no season stamp — null means "stamp without
  // resetting" on the first syncSeason(), grandfathering their progress.
  s.seasonKey = typeof persisted?.seasonKey === 'string' ? persisted.seasonKey : null;
  s.ownedCards = Array.isArray(persisted?.ownedCards) && persisted.ownedCards.length
    ? persisted.ownedCards : [...initialState.ownedCards];
  s.currentDeck = Array.isArray(persisted?.currentDeck) ? persisted.currentDeck : [...initialState.currentDeck];
  s.savedDecks = Array.isArray(persisted?.savedDecks) ? persisted.savedDecks : [];
  s.completedAchievements = Array.isArray(persisted?.completedAchievements) ? persisted.completedAchievements : [];
  s.questRerolls = normalizeRerolls(persisted?.questRerolls);
  s.claimedSets = normalizeClaimedSets(persisted?.claimedSets);
  s.equippedTitle = titleById(persisted?.equippedTitle) ? persisted.equippedTitle : null;
  s.eventArmed = isEventId(persisted?.eventArmed) ? persisted.eventArmed : null;
  s.eventSpent = typeof persisted?.eventSpent === 'string' && persisted.eventSpent.length <= 80 ? persisted.eventSpent : null;
  s.cardStars = normalizeStars(persisted?.cardStars, ALL_CARDS.map((card) => card.id));
  s.claimedStarSets = normalizeClaimedSets(persisted?.claimedStarSets);
  s.seasonQuest = normalizeSeasonQuest(persisted?.seasonQuest);
  s.crawlClaimedWeek = typeof persisted?.crawlClaimedWeek === 'string' ? persisted.crawlClaimedWeek : null;
  s.lastBattleDate = typeof persisted?.lastBattleDate === 'string' ? persisted.lastBattleDate : null;
  s.morningAfterDate = typeof persisted?.morningAfterDate === 'string' ? persisted.morningAfterDate : null;
  s.firstSeenDate = typeof persisted?.firstSeenDate === 'string' ? persisted.firstSeenDate : null;
  s.catchUpWeek = typeof persisted?.catchUpWeek === 'string' ? persisted.catchUpWeek : null;
  s.rewardSettledThrough = typeof persisted?.rewardSettledThrough === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(persisted.rewardSettledThrough)
    ? persisted.rewardSettledThrough
    : null;
  s.appliedRewardKeys = compactRewardKeys(persisted?.appliedRewardKeys, s.rewardSettledThrough);
  // A save that already listed its keys has recorded them. One that never
  // did stays unmarked. An explicit false survives a later write of an empty list.
  if (persisted?.rewardKeysRecorded === true || persisted?.rewardKeysRecorded === false) {
    s.rewardKeysRecorded = persisted.rewardKeysRecorded;
  } else {
    s.rewardKeysRecorded = Array.isArray(persisted?.appliedRewardKeys);
  }
  {
    const level = Math.max(1, Math.floor(Number(s.level) || 1));
    const through = Number(persisted?.levelBonusThrough);
    // A stored cursor may sit above the level after a reset. Clamping it
    // down would let the next level-up replay those coins.
    s.levelBonusThrough = Number.isFinite(through)
      ? Math.max(1, Math.floor(through))
      : level;
  }
  s.rewardClaimsFrom = typeof persisted?.rewardClaimsFrom === 'string' && persisted.rewardClaimsFrom.length <= 40
    ? persisted.rewardClaimsFrom
    : null;
  s.claimedLevelRewards = normalizeLevelClaims(persisted?.claimedLevelRewards);
  s.claimedPlaques = nailedUp(persisted?.claimedPlaques, persisted?.nailedPlaques);
  s.nailedPlaques = [...s.claimedPlaques];
  s.feats = normalizeFeats(persisted);
  s.claimedChapters = closedChapters(persisted);
  s.shutChapters = wellFormedChapters(persisted);
  // A save from before comeback wins were counted: the one-off achievement
  // means they have done it at least once. Only when the field is absent, so
  // a real zero stays zero.
  if (!persisted || !Object.prototype.hasOwnProperty.call(persisted, 'comebackWins')) {
    s.comebackWins = s.completedAchievements.includes('comeback') ? 1 : 0;
  }

  // seasonXP was added in v3 — for players whose persisted state predates
  // it, seed from cumulative level progress so the Battle Pass doesn't
  // reset to tier 0. Test the *raw* persisted value: the merged `s` has
  // already picked up the initialState default of 0.
  const persistedSeason = persisted?.seasonXP;
  if (typeof persistedSeason !== 'number' || Number.isNaN(persistedSeason)) {
    const baseLevel = Number(persisted?.level) || 1;
    let seeded = Number(persisted?.xp) || 0;
    for (let lvl = 1; lvl < baseLevel; lvl++) seeded += getXPForLevel(lvl);
    s.seasonXP = seeded;
  }

  for (const k of ['coins', 'gems', 'xp', 'level', 'cardPacks', 'premiumPacks',
    'legendaryPacks', 'weekWins', 'weekCoinsEarned', 'weekStreak', 'weekBestStreak', 'weekNewCards',
    'consecutiveLogins', 'totalWins', 'totalLosses', 'currentWinStreak', 'bestWinStreak',
    'lastSyncedServerGems', 'lastSyncedPartyCoins', 'lastSyncedGrantCoins', 'cloudRev', 'gemDebt', 'dailyStreak', 'dailyBest',
    'comebackWins', 'streakShields', 'weekBattles', 'weekDamage', 'weekCards',
    'packPity', 'packOpens', 'packCoinSpent', 'packCoinBack', 'sellbackToday',
    'earnedOpensToday', 'skipsToday', 'paidRerollsToday', 'crawlGateUntil', 'weekPvpWins', 'resetCount']) {
    if (typeof s[k] !== 'number' || Number.isNaN(s[k])) s[k] = initialState[k];
  }
  s.comebackWins = Math.max(0, Math.floor(s.comebackWins));
  // One shield, or none. A forged 9 is still one.
  s.streakShields = s.streakShields >= 1 ? 1 : 0;
  s.instantOpen = persisted?.instantOpen === true;
  s.decksUnlocked = persisted?.decksUnlocked === true;
  s.storageUnlocked = persisted?.storageUnlocked === true;
  s.bonusDeckSlot = persisted?.bonusDeckSlot === true;
  s.firstConvenience = persisted?.firstConvenience === true;
  s.starterOfferDismissed = persisted?.starterOfferDismissed === true;
  s.crawlTimer = persisted?.crawlTimer === true;
  const dayish = (value) => (typeof value === 'string' && value.length > 0 && value.length < 48 ? value : null);
  s.sellbackDay = dayish(persisted?.sellbackDay);
  s.earnedOpensDay = dayish(persisted?.earnedOpensDay);
  s.packStreakDay = dayish(persisted?.packStreakDay);
  s.skipDay = dayish(persisted?.skipDay);
  s.shieldBoughtDay = dayish(persisted?.shieldBoughtDay);
  s.paidRerollDay = dayish(persisted?.paidRerollDay);
  s.crawlGatedStop = dayish(persisted?.crawlGatedStop);
  // A debt is a count of gems: never negative, which would be a credit.
  s.gemDebt = Math.max(0, s.gemDebt);
  // A party-door mark is a whole number of doors, never a credit and never
  // past the purse the server will admit.
  {
    const whole = Number.isInteger(s.lastSyncedPartyCoins) ? s.lastSyncedPartyCoins : 0;
    const stepped = whole - (whole % PARTY_DOOR_COINS);
    s.lastSyncedPartyCoins = Math.min(PARTY_PURSE_CAP, Math.max(0, stepped));
  }
  {
    const whole = Number.isInteger(s.lastSyncedGrantCoins) ? s.lastSyncedGrantCoins : 0;
    s.lastSyncedGrantCoins = Math.min(GRANT_PURSE_CAP, Math.max(0, whole));
  }
  s.pendingGemCharges = Array.isArray(persisted?.pendingGemCharges)
    ? persisted.pendingGemCharges.filter((n) => typeof n === 'number' && n > 0 && n < 100000).slice(0, 20)
    : [];
  // The sync bookkeeping is nullable like the booster's expiry: anything
  // malformed means "never in step", which at worst sends the save again.
  s.cloudSyncedHash = typeof persisted?.cloudSyncedHash === 'string' ? persisted.cloudSyncedHash : null;
  s.cloudSyncedAt = Number.isFinite(persisted?.cloudSyncedAt) ? persisted.cloudSyncedAt : null;
  // musicEnabled was a Settings switch nothing ever read. Drop it so a v3
  // save cannot write the dead field back on the next persist.
  delete s.musicEnabled;
  s.dailyKey = typeof persisted?.dailyKey === 'string' ? persisted.dailyKey : null;
  s.dailyResult = persisted?.dailyResult === 'win' || persisted?.dailyResult === 'loss' ? persisted.dailyResult : null;
  // The first-fight lesson. Absent on an older save: anyone who has already
  // fought has had their onboarding, and is not sat through it again.
  if (!persisted || !Object.prototype.hasOwnProperty.call(persisted, 'firstFightSeen')) {
    s.firstFightSeen = (Number(persisted?.totalBattles) || 0) > 0;
  } else {
    s.firstFightSeen = persisted.firstFightSeen === true;
  }
  return s;
};

/**
 * The patch that adds `amount` gems to `state`: what is owed (gemDebt) is
 * paid first, and only the rest reaches the balance. Every way gems come in
 * goes through this (a purchase or a won dispute through the reconcile,
 * challenge, Battle Pass and login rewards), so a debt cannot be skipped by
 * earning gems another way.
 */
export const creditGems = (state, amount) => {
  const n = Math.max(0, Number(amount) || 0);
  const owed = state.gemDebt > 0 ? state.gemDebt : 0;
  const pay = Math.min(owed, n);
  return { gems: state.gems + n - pay, gemDebt: owed - pay };
};

// The shortcuts the server only honours when the price comes out of the
// purchased pool (user_gems, the gems that were bought; lastSyncedServerGems
// is the pool as this save last read it). Binder space is the one the server
// enforces: settle_pack_open caps the binder from the account's unlock, and
// buy_convenience records that unlock only when it can debit the pool. Earned
// gems are never in the pool, so a Binder space paid for with them is a
// charge here for a flag the server will not honour. The others are effects
// this device applies by itself, which is why they can still be bought with
// what was earned.
//
// For each: the flag its purchase sets here, which an account that refuses
// the price (adoptConvenienceReceipt) takes back along with the gems, and what
// the player is told when it does. The notice is plain: a rule and a refund.
// A toast over a dialog is one line of title and two of description, so the
// title is short and the description fits the 48 characters the refusals at
// the shop's tile keep to.
export const BINDER_REFUSED_NOTICE = Object.freeze({
  title: 'Binder space refused',
  description: 'It needs bought gems. Your gems are back.',
});
// The same unwinding when the account could not be asked at all, or answered
// with something that rules on nothing about the pool (a session it no longer
// takes, a limit, a backend without the function). The call rolled back or
// never ran, so the account recorded no unlock either, and the pool is not
// what to blame.
export const BINDER_NOT_BOUGHT_NOTICE = Object.freeze({
  title: 'Binder space not bought',
  description: 'The bar could not take it. Your gems are back.',
});
const POOL_PRICED_SHORTCUTS = new Map([
  ['storage', { flag: 'storageUnlocked', notice: BINDER_REFUSED_NOTICE, otherwise: BINDER_NOT_BOUGHT_NOTICE }],
]);

// The shortcut charges this page has sent to the account and had no answer to
// yet, one entry per request. A shortcut bought before the first one's receipt
// is applied still reads the pool as this save last saw it, with that charge
// not yet taken out of it (the receipt moves the mark when it lands), and
// would be sold against gems the first charge has already spoken for.
// boughtGemsShort takes these off the mark, so it asks for the pool that is
// left. Outside the store's state on purpose, as lastServerCredit is: it is
// about this page's requests, so it persists nowhere and goes to no cloud save.
// And not the persisted pendingGemCharges, which can outlive their receipts (an
// answer that never came): a stale entry there would refuse a purchase the pool
// can cover. A request lets go of its entry when it settles, whatever it
// settles with.
let inFlightCharges = [];
// Achievement ids a signed-in settle has asked the server for and not yet heard back.
const settlingAchievements = new Set();

// What the page is waiting on belongs to the save in hand, so whatever ends or
// replaces that save forgets it: a reset, a sign-out, another account's
// sign-in. An answer that still arrives is dropped by the owner check in
// adoptConvenienceReceipt.
const forgetInFlightCharges = () => {
  inFlightCharges = [];
};

/**
 * True when `item` is a shortcut the pool has to pay for and the pool, as this
 * save last read it and less what this page has sent and not had answered,
 * cannot cover its price. buyConvenience refuses it before charging, and the
 * shop draws the tile from the same answer, so the two cannot disagree. The
 * pending charges are not taken off the pool: an entry can outlive its receipt
 * (a save from before they were cleared), and a stale one would refuse a
 * purchase the pool can cover.
 */
export const boughtGemsShort = (state, item) => {
  if (!item || !POOL_PRICED_SHORTCUTS.has(item.id)) return false;
  const sent = inFlightCharges.reduce((sum, charge) => sum + charge.gems, 0);
  return (Number(state.lastSyncedServerGems) || 0) - sent < item.gems;
};

// A shortcut's charge sent to the account, and its answer read by the store
// that made it. The charge is on the in-flight record until the request
// settles, whatever it settles with (a receipt, a refusal, no answer, a failed
// call), and is off it before the answer is read, so that nothing reading the
// pool while the answer is applied counts the same charge twice.
const sendShortcut = (get, nonce, sku, quoted, owner) => {
  const charge = { gems: quoted };
  inFlightCharges = [...inFlightCharges, charge];
  const settle = () => {
    inFlightCharges = inFlightCharges.filter((c) => c !== charge);
  };
  // One step, not a finally and then a then: the answer is read in the first
  // tick it can be, as it always was, so a save that is sent right after the
  // press has the answer's write in it (cloudSave.test.js sends one).
  syncConvenience(nonce, sku, owner)
    .then(
      (data) => {
        settle();
        return get().adoptConvenienceReceipt(data, quoted, owner, sku);
      },
      settle,
    )
    .catch(() => {});
};

// Which pending convenience spends add up to a server drop. Null when the
// drop is not one of those spends (a chargeback, or a mix this cannot see).
const consumePendingCharges = (pending, drop) => {
  const amounts = (Array.isArray(pending) ? pending : []).filter((n) => typeof n === 'number' && n > 0);
  if (amounts.length === 0 || drop <= 0 || amounts.length > 20) return null;
  const reach = new Map([[0, 0]]);
  for (let i = 0; i < amounts.length; i += 1) {
    const entries = [...reach.entries()];
    for (const [sum, mask] of entries) {
      const next = sum + amounts[i];
      if (next > drop || reach.has(next)) continue;
      reach.set(next, mask | (1 << i));
    }
  }
  if (!reach.has(drop)) return null;
  const mask = reach.get(drop);
  return { left: amounts.filter((_, i) => (mask & (1 << i)) === 0) };
};

// The pending quotes less one of `quoted`, if there is one.
const withoutQuote = (state, quoted) => {
  const pending = [...(state.pendingGemCharges || [])];
  const at = pending.indexOf(quoted);
  if (at >= 0) pending.splice(at, 1);
  return pending;
};

// The patch that hands the price of one press back, if its quote still waits.
// Gone already means a reconcile found the drop it was waiting for.
const returnQuote = (state, quoted) => {
  const pending = withoutQuote(state, quoted);
  if (pending.length === (state.pendingGemCharges || []).length) return {};
  return { ...creditGems(state, quoted), pendingGemCharges: pending };
};

// Whether the fall from this save's mark to the server's `balance` needs one
// of `quoted` to explain it.
const dropStillDue = (state, quoted, balance) => {
  const pending = state.pendingGemCharges || [];
  const matched = consumePendingCharges(pending, state.lastSyncedServerGems - balance);
  const waiting = (list) => list.filter((n) => n === quoted).length;
  return matched !== null && waiting(matched.left) < waiting(pending);
};

/**
 * The patch that settles a spend quoted at `quoted` for which the server took
 * `charged`. The gems left the balance at the press, so only the mark is
 * still to follow.
 *
 * By the amount, never to the balance the receipt names. That balance can be
 * older than what this save has reconciled since, or include a purchase this
 * save has not been credited, and copying it paid a purchase twice in the
 * first case and never in the second.
 *
 * A quote still pending is a spend the mark has not seen, so the mark comes
 * down by the charge. One that is gone was matched to a drop by a reconcile
 * (consumePendingCharges), which moved the mark by the quote, so only a
 * difference between the two is left.
 */
const settleGemSpend = (state, quoted, charged) => {
  const pending = withoutQuote(state, quoted);
  const matched = pending.length === (state.pendingGemCharges || []).length;
  const mark = state.lastSyncedServerGems - (matched ? charged - quoted : charged);
  // The player confirmed the quote. Less is given back; more is the house's
  // to eat, and the mark still follows it, so that it is never read as a
  // chargeback either.
  const back = Math.max(0, quoted - charged);
  // The server cannot take gems it does not hold, so a charge past the mark
  // was paid with bought gems this save has never been credited. They are
  // credited here, because the mark stops at zero: the account's save keeps
  // no less.
  const unseen = Math.max(0, -mark);
  return {
    ...creditGems(state, back + unseen),
    pendingGemCharges: pending,
    lastSyncedServerGems: Math.max(0, mark),
  };
};

/**
 * Whether something `owner` asked the server for may still be written to the
 * save in the store, now that the answer is here. Not once another account
 * has signed in on this device: bindToUser has wiped the store for them. An
 * owner of null is a save from before accounts, and the account that signs in
 * adopts it whole.
 *
 * persist writes the whole save on every set, and a hidden tab's copy can be
 * older than what the tab in front has written, so a hidden tab reads the
 * save again first, and its owner with it. With localStorage that is done
 * before rehydrate returns.
 */
const answerIsFor = (get, owner) => {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    useGameStore.persist?.rehydrate?.();
  }
  const now = get().ownerUserId;
  return !owner || !now || now === owner;
};

// How the last server credit on this page was split between what was owed
// and the balance (reconcileServerGems writes it). Outside the store's
// state on purpose: it is about this page only, so it persists nowhere and
// goes to no cloud save.
let lastServerCredit = null;

/**
 * How the credit that brought `serverBalance` onto this device was split:
 * `{ toDebt, toBalance }`, or null when no credit on this page did. For the
 * screens that announce a purchase. With gems owed, "550 gems added" over a
 * counter that rose by 10 reads as a purchase that never arrived. Asked by
 * balance rather than taken from the caller's own reconcile, because App's
 * login sync often credits the purchase first, and the caller's reconcile
 * then finds nothing left to add.
 */
export const serverCreditAt = (serverBalance) => {
  const c = lastServerCredit;
  if (!c || c.serverBalance !== serverBalance) return null;
  // A credit read for another account's save says nothing about this one.
  if (c.ownerUserId !== useGameStore.getState().ownerUserId) return null;
  return { toDebt: c.toDebt, toBalance: c.toBalance };
};

// The store's own state and actions, held apart from persistence so that
// scratchGameStore (below) can run them on a save that is not the one in play.
let gameState = null;
const keepGameState = (creator) => {
  gameState = creator;
  return creator;
};

const scriptedPack = (size) => {
  const queue = globalThis.__TEDDIES_PACK_SCRIPT;
  if (!Array.isArray(queue) || queue.length < size) return null;
  const cards = queue.slice(0, size).map((id) => ALL_CARDS.find((card) => card.id === id));
  if (cards.some((card) => !card)) return null;
  globalThis.__TEDDIES_PACK_SCRIPT = queue.slice(size);
  return cards;
};

export const useGameStore = create(
  persist(
    keepGameState((set, get) => ({
      ...initialState,

      // Not persisted — populated only in the current session
      pendingAchievements: [],

      // Not persisted either: what a season's end delivered (see syncSeason),
      // waiting for App to say so.
      pendingSeasonDeliveries: [],

      setPlayerName: (name) => set({ playerName: name }),

      // Not persisted either: level-ups waiting to be announced. App toasts
      // them, except while the battle screen is up — the game-over panel shows
      // its own, and takes them off this queue (dismissLevelUp) as it does.
      pendingLevelUps: [],

      // Returns what changed, so a caller can show it: the level and XP before
      // and after, each level's XP need (the progress bar's denominators), the
      // coin bonus the level-ups paid, the season XP either side (the Battle
      // Pass tier), and the id of the queued announcement, if any. Level-ups
      // used to happen silently — 100 × the new level in coins credited with
      // no word to the player anywhere.
      addXP: (amount) => {
        // Roll the Battle Pass season first so this XP lands in the correct
        // season's progress (get() below must see the post-rollover state).
        get().syncSeason();
        const state = get();
        let newXP = state.xp + amount;
        let newLevel = state.level;
        let bonusCoins = 0;

        while (newXP >= getXPForLevel(newLevel)) {
          newXP -= getXPForLevel(newLevel);
          newLevel++;
          bonusCoins += 100 * newLevel;
        }

        const levelsGained = newLevel - state.level;
        const levelUp = levelsGained > 0
          ? { id: ++levelUpSeq, level: newLevel, levelsGained, bonusCoins }
          : null;
        const signedIn = Boolean(state.ownerUserId) && hasAuthSession();
        set((s) => ({
          xp: newXP,
          level: newLevel,
          seasonXP: state.seasonXP + amount,
          coins: state.coins + (signedIn ? 0 : bonusCoins),
          ...(!signedIn && levelsGained > 0 ? { levelBonusThrough: Math.max(state.levelBonusThrough || 1, newLevel) } : {}),
          ...(levelUp ? { pendingLevelUps: [...s.pendingLevelUps, levelUp] } : {}),
        }));
        if (signedIn && bonusCoins > 0) {
          get().claimPendingLevelBonus();
        }
        // One event per level reached, so a jump of two still counts both.
        for (let lvl = state.level + 1; lvl <= newLevel; lvl++) analytics.trackLevelUp(lvl);
        get().settleAchievements();

        return {
          levelBefore: state.level,
          xpBefore: state.xp,
          xpNeededBefore: getXPForLevel(state.level),
          levelAfter: newLevel,
          xpAfter: newXP,
          xpNeededAfter: getXPForLevel(newLevel),
          levelsGained,
          bonusCoins,
          seasonXPBefore: state.seasonXP,
          seasonXPAfter: state.seasonXP + amount,
          levelUpId: levelUp?.id ?? null,
        };
      },

      // Take an announcement off the queue because the caller has shown it.
      dismissLevelUp: (id) => {
        if (id == null) return;
        set((s) => ({ pendingLevelUps: s.pendingLevelUps.filter((l) => l.id !== id) }));
      },

      getXPForNextLevel: () => getXPForLevel(get().level),

      // Cumulative experience in the leaderboard's flat 100-per-level scale, so
      // a rival row's calculateLevel() (floor(experience/100)+1 in
      // Leaderboard.jsx) reproduces this player's true store level. The store's
      // own `xp` is within-level on a 1.5^level curve, which the flat leaderboard
      // formula can't read directly — writing it raw left every rival computing
      // Level 1. Capped just under 10000 to match sync_player_level's clamp.
      getLeaderboardExperience: () => {
        const { level, xp } = get();
        const within = Math.min(99, Math.floor((100 * xp) / getXPForLevel(level)));
        return Math.min(9999, (level - 1) * 100 + within);
      },

      addCoins: (amount) => set((state) => ({ coins: state.coins + amount })),

      // A server claim receipt. Grandfathered rows pay nothing: the save
      // already holds what an older client granted. A replay pays only when
      // this save has not already recorded that claim.
      applyServerReward: (receipt) => {
        if (!receipt || receipt.ok !== true || receipt.grandfathered) return receipt;
        const state = get();
        const key = String(receipt.key || '');
        if (rewardBeforeReset(state, receipt) && !rewardReearned(state, key, ACHIEVEMENTS, ALL_CARDS)) return receipt;
        if (rewardAlreadyOnSave(state, key) || (receipt.replay && !rewardReplayDue(state, receipt, ACHIEVEMENTS, ALL_CARDS))) {
          return receipt;
        }
        const coins = Math.max(0, Number(receipt.coins) || 0);
        const gems = Math.max(0, Number(receipt.gems) || 0);
        const packs = Math.max(0, Number(receipt.packs) || 0);
        const premium = Math.max(0, Number(receipt.premium) || 0);
        const legendary = Math.max(0, Number(receipt.legendary) || 0);
        const xp = Math.max(0, Number(receipt.xp) || 0);
        // Cards, cosmetics and XP land before the mark. A reload after the
        // mark and before those grants would refuse the replay and lose them.
        if (xp) get().addXP(xp);
        if (receipt.card) {
          const id = /^\d+$/.test(String(receipt.card)) ? Number(receipt.card) : receipt.card;
          if (!get().ownedCards.includes(id)) get().addCard(id);
        }
        if (receipt.cosmetic) get().unlockCosmetic(receipt.cosmetic);
        // Coins, packs, gems and the claim mark land in one write, so a
        // reload cannot keep the payout and lose the mark, or the reverse.
        set((s) => {
          const patch = {
            coins: s.coins + coins,
            cardPacks: s.cardPacks + packs,
            premiumPacks: s.premiumPacks + premium,
            legendaryPacks: s.legendaryPacks + legendary,
            ...(gems ? creditGems(s, gems) : {}),
          };
          if (key.startsWith('ach:')) {
            const id = key.slice(4);
            if (!s.completedAchievements.includes(id)) patch.completedAchievements = [...s.completedAchievements, id];
          } else if (key.startsWith('ch:')) {
            const id = key.split(':')[2];
            // claimedChallenges is this period's ledger. A recovered earlier
            // day must not make today's same id look already claimed.
            if (id && rewardClaimIsCurrentPeriod(key) && !s.claimedChallenges.includes(id)) {
              patch.claimedChallenges = [...s.claimedChallenges, id];
            }
          } else if (key.startsWith('set:')) {
            const id = key.slice(4);
            if (!s.claimedSets.includes(id)) patch.claimedSets = [...s.claimedSets, id];
          } else if (key.startsWith('star:')) {
            const id = key.slice(5);
            if (!s.claimedStarSets.includes(id)) patch.claimedStarSets = [...s.claimedStarSets, id];
          } else if (key.startsWith('story:')) {
            const id = key.slice(6);
            const closed = s.claimedChapters || [];
            const shut = s.shutChapters || [];
            if (!closed.includes(id)) patch.claimedChapters = [...closed, id];
            if (!shut.includes(id)) patch.shutChapters = [...shut, id];
          } else if (key.startsWith('plaque:')) {
            const id = key.slice(7);
            const up = [...new Set([...(s.claimedPlaques || []), ...(s.nailedPlaques || []), id])];
            patch.claimedPlaques = up;
            patch.nailedPlaques = up;
          } else if (key.startsWith('level:')) {
            const mark = Number(key.slice(6));
            if (Number.isFinite(mark) && !s.claimedLevelRewards.includes(mark)) {
              patch.claimedLevelRewards = [...s.claimedLevelRewards, mark];
            }
          } else if (key.startsWith('bp:')) {
            const track = key.split(':')[2];
            const tier = Number(key.split(':')[3]);
            const claimed = s.claimedBattlePassRewards || { free: [], premium: [] };
            const held = claimed[track] || [];
            // Last season's receipt still pays, and must not mark this season's tier.
            if (rewardClaimIsCurrentPeriod(key) && track && Number.isFinite(tier) && !held.includes(tier)) {
              patch.claimedBattlePassRewards = { ...claimed, [track]: [...held, tier] };
            }
          } else if (key.startsWith('quest:')) {
            const id = key.slice(6);
            const quest = s.seasonQuest || { claimed: [] };
            if (!quest.claimed?.includes(id)) patch.seasonQuest = { ...quest, claimed: [...(quest.claimed || []), id] };
          } else if (key.startsWith('crawl:')) {
            if (rewardClaimIsCurrentPeriod(key)) patch.crawlClaimedWeek = weekKeyOf(new Date());
            patch.feats = raiseFeats(s.feats, 'crawls');
          } else if (key.startsWith('catch:')) {
            if (rewardClaimIsCurrentPeriod(key)) patch.catchUpWeek = weekKeyOf(new Date());
          }
          if (key) {
            patch.appliedRewardKeys = rememberRewardKey(s.appliedRewardKeys, key, s.rewardSettledThrough);
          }
          return patch;
        });
        return receipt;
      },

      applyLevelBonusReceipt: (receipt) => {
        if (!receipt || receipt.ok !== true) return receipt;
        const state = get();
        const through = Math.max(1, Math.floor(Number(state.levelBonusThrough) || 1));
        const named = Math.floor(Number(receipt.level));
        // An older server's replay names no level. Inferring one from the
        // save would pay a bonus that save already holds.
        if (receipt.replay && !Number.isFinite(named)) return receipt;
        const reached = Math.min(
          Math.max(1, Math.floor(Number(state.level) || 1)),
          Math.max(through, Number.isFinite(named) ? named : (state.level || 1)),
        );
        if (receipt.grandfathered) {
          set({ levelBonusThrough: Math.max(through, reached) });
          return receipt;
        }
        let coins = 0;
        for (let level = through + 1; level <= reached; level += 1) coins += 100 * level;
        set({
          coins: state.coins + coins,
          levelBonusThrough: Math.max(through, reached),
        });
        return receipt;
      },

      claimPendingLevelBonus: ({ localFallback = true } = {}) => {
        const owner = get().ownerUserId;
        if (!owner || !hasAuthSession()) return Promise.resolve(null);
        return import('@/lib/rewardClaimClient').then(async (mod) => {
          let receipt = await mod.claimLevelBonusOnServer(owner);
          const { rehydrateSave } = await import('@/lib/saveBinding');
          if (get().ownerUserId !== owner) return receipt;
          for (let attempt = 0; (receipt?.reason === 'pending' || receipt?.failed) && attempt < 8; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            receipt = await mod.claimLevelBonusOnServer(owner);
            if (get().ownerUserId !== owner) return receipt;
          }
          if (mod.serverPaid(receipt) || (localFallback && mod.serverUnavailable(receipt))) {
            rehydrateSave();
            if (get().ownerUserId !== owner) return receipt;
          }
          if (mod.serverPaid(receipt)) return get().applyLevelBonusReceipt(receipt);
          if (localFallback && mod.serverUnavailable(receipt)) {
            const state = get();
            const through = Math.max(1, Math.floor(Number(state.levelBonusThrough) || 1));
            let coins = 0;
            for (let level = through + 1; level <= state.level; level += 1) coins += 100 * level;
            set({
              coins: state.coins + coins,
              levelBonusThrough: Math.max(through, state.level),
            });
          }
          return receipt;
        });
      },

      recoverServerRewards: () => {
        const owner = get().ownerUserId;
        if (!owner || !hasAuthSession()) return Promise.resolve(null);
        if (recoverTurn?.owner === owner) return recoverTurn.promise;
        if (recoverOwner === owner && Date.now() - recoverAt < 15000) return Promise.resolve(null);
        const promise = import('@/lib/rewardClaimClient').then(async (mod) => {
          const { rehydrateSave } = await import('@/lib/saveBinding');
          const grandfather = await mod.grandfatherRewardClaims(owner);
          if (get().ownerUserId !== owner) return grandfather;
          const recovered = await mod.recoverRewardClaims(owner);
          if (recovered?.paid) {
            rehydrateSave();
            if (get().ownerUserId !== owner) return recovered;
            // An older save may already hold a past period's payout. Record
            // those keys without paying, once the account copy lists keys.
            if (get().rewardKeysRecorded !== true && recovered.keys === true) {
              const keys = [...(get().appliedRewardKeys || [])];
              for (const row of recovered.paid) {
                const key = String(row?.key || '');
                if (rewardPeriodRolled(key) && key && !keys.includes(key)) keys.push(key);
              }
              set({ appliedRewardKeys: compactRewardKeys(keys, get().rewardSettledThrough), rewardKeysRecorded: true });
            }
            for (const row of recovered.paid) get().applyServerReward(row);
            const through = rewardUtcDay();
            set({
              rewardSettledThrough: through,
              appliedRewardKeys: compactRewardKeys(get().appliedRewardKeys, through),
            });
          }
          const settled = await mod.settleAchievementsOnServer(owner);
          if (settled?.paid) {
            rehydrateSave();
            if (get().ownerUserId !== owner) return settled;
            for (const row of settled.paid) get().applyServerReward(row);
          }
          await get().claimPendingLevelBonus({ localFallback: false });
          // A nightly an older client already granted is not in appliedRewardKeys.
          // Recover those packs from recover_reward_claims only when this save
          // has already taken a server claim; a first-pay receipt still lands.
          const nightly = await mod.claimNightlyOnServer(owner);
          if (mod.serverPaid(nightly) && (!nightly.replay || (get().appliedRewardKeys || []).length > 0)) {
            rehydrateSave();
            if (get().ownerUserId === owner) get().applyServerReward(nightly);
          }
          return recovered;
        }).finally(() => {
          if (recoverTurn?.promise === promise) recoverTurn = null;
          recoverOwner = owner;
          recoverAt = Date.now();
        });
        recoverTurn = { owner, promise };
        return promise;
      },
      spendCoins: (amount) => {
        const state = get();
        if (state.coins >= amount) {
          set({ coins: state.coins - amount });
          return true;
        }
        return false;
      },

      // Pays any gems owed first (creditGems).
      addGems: (amount) => set((state) => creditGems(state, amount)),
      setGems: (amount) => set({ gems: amount }),

      // Credit only newly-purchased gems (the amount the authoritative server
      // balance has risen since we last synced), then advance the high-water
      // mark. Re-reading the server balance after spending therefore can't
      // restore spent gems, while purchases made on another device still land.
      // Claim this save for `userId`, wiping it first if it belongs to someone
      // else. Must run BEFORE reconcileServerGems on login.
      //
      // The bug this closes: the store persists to a single device-wide key with
      // no user scoping, and signing out clears nothing. A second account on the
      // same device therefore inherited the first player's progress and, worse,
      // their lastSyncedServerGems mark. reconcileServerGems credits
      // `serverBalance - lastSyncedServerGems`, so if player A had synced 500 and
      // player B then bought 500 gems, B's delta was 500 - 500 = 0: B paid real
      // money and received nothing. Preserving the mark across resetProgress
      // (correct on its own, it stops purchases being re-credited) made that
      // state unrecoverable from inside the app.
      //
      // A null owner means a save from before this existed — claim it rather
      // than wiping it, so existing players keep their progress.
      bindToUser: (userId) => {
        if (!userId) {                             // signed out: keep state for their return
          forgetInFlightCharges();
          return;
        }
        const state = get();
        if (state.ownerUserId === userId) return;  // same player, nothing to do
        if (state.ownerUserId === null) {
          set({ ownerUserId: userId });            // adopt a pre-existing save
          return;
        }
        forgetInFlightCharges();
        set({ ...initialState, ownerUserId: userId, pendingAchievements: [], pendingLevelUps: [], pendingSeasonDeliveries: [] });
      },
      // `forUserId` is the account the balance was READ for. When given, it
      // must still match the account the save is bound to, or the reconcile is
      // dropped.
      //
      // The race this closes is the shared-device one bindToUser exists for,
      // arriving through the async tail. A's balance request is in flight when
      // A signs out and B signs in; bindToUser(B) wipes the save and zeroes the
      // mark; A's response then resolves and, unguarded, credits B with the
      // gems A paid for AND sets B's mark to A's total — so B's own next
      // purchase computes a delta of zero and credits nothing. That is exactly
      // the "paid real money and received nothing" failure the bindToUser
      // comment above says must not happen.
      //
      // Checked here rather than in the caller because this store is what knows
      // who owns the save, and it is the only place all callers pass through.
      reconcileServerGems: (serverBalance, forUserId = null) => {
        if (typeof serverBalance !== 'number' || Number.isNaN(serverBalance)) return;
        const state = get();
        if (forUserId && state.ownerUserId && state.ownerUserId !== forUserId) return;
        const delta = serverBalance - state.lastSyncedServerGems;
        if (delta > 0) {
          // A purchase, or a reversal undone (a dispute won): it pays off
          // whatever an earlier reversal left owed before it adds anything.
          const credit = creditGems(state, delta);
          const toBalance = credit.gems - state.gems;
          lastServerCredit = {
            serverBalance, ownerUserId: state.ownerUserId, toDebt: delta - toBalance, toBalance,
          };
          // The first time bought gems land, the house adds one saved-deck
          // slot. It is a shelf, not a card.
          const bonus = state.firstConvenience ? {} : { firstConvenience: true, bonusDeckSlot: true };
          set({ ...credit, ...bonus, lastSyncedServerGems: serverBalance });
        } else if (delta < 0) {
          // A drop that matches convenience spends whose receipt never came
          // back is the server applying those spends, not a chargeback.
          const drop = -delta;
          const pending = Array.isArray(state.pendingGemCharges) ? state.pendingGemCharges : [];
          const usable = consumePendingCharges(pending, drop);
          if (usable) {
            set({ pendingGemCharges: usable.left, lastSyncedServerGems: serverBalance });
          } else {
            const after = state.gems + delta;
            const owed = state.gemDebt > 0 ? state.gemDebt : 0;
            set({
              gems: Math.max(0, after),
              gemDebt: owed + Math.max(0, -after),
              lastSyncedServerGems: serverBalance,
            });
          }
        }
      },

      // Credit party-door coins the server has recorded and this save has
      // not. A purse that falls, or that is not a whole number of the
      // door's coins, changes nothing: doors are not clawed back, and a
      // made-up total is not a purse.
      reconcilePartyDoor: (purse, forUserId = null) => {
        if (!Number.isInteger(purse) || purse < 0 || purse > PARTY_PURSE_CAP) return;
        if (purse % PARTY_DOOR_COINS !== 0) return;
        const state = get();
        if (forUserId && state.ownerUserId && state.ownerUserId !== forUserId) return;
        const delta = purse - state.lastSyncedPartyCoins;
        if (delta > 0) set({ coins: state.coins + delta, lastSyncedPartyCoins: purse });
      },

      // Daily and morning coins the server computed. A purse that is not a
      // whole number inside the cap, or that does not rise, adds nothing.
      // `already` is what the claim behind this purse has paid from the day's
      // table: the rise is noted whole, and only what is over it is added.
      // Returns what was added.
      reconcileCoinGrants: (purse, forUserId = null, { already = 0 } = {}) => {
        const state = get();
        if (forUserId && state.ownerUserId && state.ownerUserId !== forUserId) return 0;
        const delta = grantPurseDelta(purse, state.lastSyncedGrantCoins);
        if (delta <= 0) return 0;
        const added = Math.max(0, delta - already);
        set({ coins: state.coins + added, lastSyncedGrantCoins: purse });
        return added;
      },
      // A claim paid here because nobody answered. The server may have granted
      // it all the same, and its purse would then pay it over again with the
      // next one, so the mark goes ahead by what was paid.
      noteGrantUnheard: (coins) => set((state) => ({
        lastSyncedGrantCoins: Math.min(GRANT_PURSE_CAP, state.lastSyncedGrantCoins + coins),
      })),
      spendGems: (amount) => {
        const state = get();
        if (state.gems >= amount) {
          set({ gems: state.gems - amount });
          return true;
        }
        return false;
      },

      // Roll the Battle Pass over when the calendar season has advanced:
      // progress, claims, and premium are per-season. What it unlocked
      // (cosmetics, cards) is not, and every tier the player reached but did
      // not claim is delivered before the reset rather than dropped: they
      // used to be forfeited without a word. Returns that delivery (and
      // queues it on pendingSeasonDeliveries for App to announce), or null.
      syncSeason: () => {
        const { key } = getCurrentSeason();
        const state = get();
        if (state.seasonKey === key) return null;
        if (state.seasonKey === null) {
          // Un-stamped save (fresh player or pre-rollover release). Any
          // existing pass progress was earned under the ORIGINAL hardcoded
          // Season 1 — it may only be grandfathered while Season 1 is still
          // the current season. Once the calendar is past it, stamping
          // without a reset would attach legacy progress (tiers, claims,
          // premium) to the new season.
          const hasLegacyProgress =
            state.seasonXP > 0 ||
            state.hasBattlePassPremium ||
            state.claimedBattlePassRewards.free.length > 0 ||
            state.claimedBattlePassRewards.premium.length > 0;
          if (key === 'season-1' || !hasLegacyProgress) {
            set({ seasonKey: key });
            return null;
          }
          // fall through: legacy Season-1 progress in a later season → reset
        }
        // The season this save's pass belongs to (an un-stamped legacy save's
        // is the original Season 1), and what it still owes: every tile it
        // could claim right now, by the same rule the dialog offers them by.
        // One season's worth however many were skipped: the save only ever
        // holds the pass it was last played in.
        const ended = seasonFromKey(state.seasonKey) ?? getSeason(1);
        const owed = readyRewards(passOf(state));
        // Stamp the new season BEFORE handing anything over. The grants below
        // write through other actions, and a second call (StrictMode's second
        // effect pass, another screen mounting in the same tick) has to find
        // the rollover done, not deliver it again.
        set({
          seasonKey: key,
          seasonXP: 0,
          claimedBattlePassRewards: { free: [], premium: [] },
          hasBattlePassPremium: false,
        });
        if (owed.length === 0) return null;
        const receipts = owed.map(({ tier, track, reward }) => ({ tier, track, reward, ...get().grantReward(reward) }));
        const delivery = { id: ++deliverySeq, season: ended.name, receipts, summary: describeGrants(receipts) };
        // A delivery of nothing new (only cosmetics already owned) is not news.
        if (delivery.summary) {
          set((s) => ({ pendingSeasonDeliveries: [...s.pendingSeasonDeliveries, delivery] }));
        }
        return delivery;
      },

      // Take a delivery off the queue because the caller has announced it.
      dismissSeasonDelivery: (id) => {
        if (id == null) return;
        set((s) => ({ pendingSeasonDeliveries: s.pendingSeasonDeliveries.filter((d) => d.id !== id) }));
      },

      // Roll the season first so a purchase right at a quarter boundary (or
      // from a dialog held open across it) lands in the season the player is
      // actually buying — not stamped onto the expired one and wiped moments
      // later.
      setBattlePassPremium: (value) => {
        get().syncSeason();
        set({ hasBattlePassPremium: value });
      },
      // Atomic buy: check ownership and debit in one store-side step, matching
      // claimBattlePassReward's "don't trust the component's render" rule.
      //
      // Split across the component as `if (spendGems(price)) setBattlePassPremium(true)`
      // this double-charges. Both handlers read `hasBattlePassPremium` from the
      // same render closure, so two clicks landing before React re-renders each
      // see `false`, and spendGems reads live store state — so a player holding
      // 1000 gems pays twice for one pass. Reading ownership through get() here
      // means the second call sees the first call's write and bails.
      purchaseBattlePassPremium: (price) => {
        get().syncSeason();
        const state = get();
        if (state.hasBattlePassPremium) return 'already-owned';
        if (state.gems < price) return 'insufficient-gems';
        set({ gems: state.gems - price, hasBattlePassPremium: true });
        return 'purchased';
      },
      // Atomic claim with store-side eligibility. Rolls the season first so a
      // dialog held open across a quarter boundary can't claim expired-season
      // tiers into the fresh pass; validates XP and premium ownership here
      // rather than trusting the component's (possibly stale) render.
      claimBattlePassReward: (tier, isPremium, xpRequired = 0) => {
        get().syncSeason();
        const state = get();
        if (state.seasonXP < xpRequired) return false;
        if (isPremium && !state.hasBattlePassPremium) return false;
        const key = isPremium ? 'premium' : 'free';
        if (state.claimedBattlePassRewards[key].includes(tier)) return false;
        set({
          claimedBattlePassRewards: {
            ...state.claimedBattlePassRewards,
            [key]: [...state.claimedBattlePassRewards[key], tier],
          },
        });
        return true;
      },

      // Claim one Battle Pass tile and hand its reward over, in one step.
      // Eligibility comes from the reward table and the store, never from the
      // caller's render: the tier reached, the pass owned for the premium
      // track, the tile not already claimed (claimBattlePassReward records
      // it atomically, so a double tap cannot pay twice). Returns
      // { ok: true, tier, track, reward, ...receipt } — the receipt says what
      // was really handed over (see grantReward) — or { ok: false, reason }.
      claimBattlePassTier: (tier, track) => {
        const row = BATTLE_PASS_REWARDS.find((r) => r.tier === tier);
        const reward = row?.[track];
        if (!reward) return { ok: false, reason: 'unknown' };
        get().syncSeason();
        const state = get();
        if (state.seasonXP < row.xpRequired) return { ok: false, reason: 'not-reached' };
        if (track === 'premium' && !state.hasBattlePassPremium) return { ok: false, reason: 'needs-premium' };
        if (!get().claimBattlePassReward(tier, track === 'premium', row.xpRequired)) {
          return { ok: false, reason: 'already-claimed' };
        }
        return { ok: true, tier, track, reward, ...get().grantReward(reward) };
      },

      // Hand one Battle Pass reward over, and say what was really handed
      // over: a card the player already owns pays its duplicate coins instead
      // (addCards' rule), so its receipt says alreadyOwned and the coins; a
      // cosmetic already owned is not granted twice. The claim's toast and a
      // season's delivery are worded from this, not from the table — the
      // pass used to toast "Card Unlocked!" for a card that had turned into
      // coins.
      grantReward: (reward) => {
        switch (reward?.type) {
          case 'coins':
            get().addCoins(reward.amount);
            return { coins: reward.amount };
          case 'gems':
            get().addGems(reward.amount);
            return { gems: reward.amount };
          case 'pack':
            get().addCardPack(reward.amount);
            return { packs: reward.amount };
          case 'card': {
            // Same gate as a pack: a seasonal card the server has not marked
            // active is not handed over. The tile still pays, as coins.
            if (!isCardAvailable(reward.cardId)) {
              const coins = 50;
              get().addCoins(coins);
              return { withheld: true, coins };
            }
            const card = { id: reward.cardId, name: reward.name };
            const dupeCoins = get().addCard(reward.cardId);
            return dupeCoins > 0 ? { card, alreadyOwned: true, coins: dupeCoins } : { card };
          }
          case 'exclusive': {
            const alreadyOwned = get().unlockedCosmetics.includes(reward.name);
            get().unlockCosmetic(reward.name);
            return { cosmetic: reward.name, ...(alreadyOwned ? { alreadyOwned } : {}) };
          }
          default:
            return {};
        }
      },

      // Record a cosmetic entitlement (idempotent). The Battle Pass 'exclusive'
      // tiers grant borders/emotes; storing the name here makes the claim a real
      // grant rather than a no-op.
      unlockCosmetic: (name) => {
        if (!name) return;
        const state = get();
        if (state.unlockedCosmetics.includes(name)) return;
        set({ unlockedCosmetics: [...state.unlockedCosmetics, name] });
      },

      // Buy a card back or a table cloth with coins or gems already held, or
      // put on one the player already owns. The quote is the whole decision
      // (src/lib/wardrobe.js); applying it is one write, so a second tap sees
      // the first. Gems are real money: the wardrobe confirms those before
      // it calls this. Returns the quote's reason, or 'unknown'.
      purchaseWardrobe: (id) => {
        const quote = quoteWardrobe(get(), id);
        if (!quote.ok) return quote.reason;
        set(quote.patch);
        return quote.reason;
      },

      addCard: (cardId) => get().addCards([cardId]),

      // Grant cards: new ids are added to the collection, duplicates are refunded
      // as coins so a pull is never worthless. Returns the coins awarded.
      addCards: (cardIds) => {
        // Roll the week over first, so cards collected after a week boundary
        // count toward the NEW week's "Collect N New Cards" — not the old one,
        // which would leave the counter stuck high and the challenge re-claimable.
        get().syncPeriods();
        const state = get();
        const newCards = [];
        let dupeCoins = 0;
        const owned = new Set(state.ownedCards);
        for (const id of cardIds) {
          if (owned.has(id)) {
            dupeCoins += coinsForDuplicate(id);
          } else {
            owned.add(id);
            newCards.push(id);
          }
        }

        if (newCards.length === 0 && dupeCoins === 0) return 0;

        const newOwnedCards = [...state.ownedCards, ...newCards];
        set({
          ownedCards: newOwnedCards,
          coins: state.coins + dupeCoins,
          // Count cards collected this week for the weekly "new cards" challenge.
          weekNewCards: state.weekNewCards + newCards.length,
        });
        if (newCards.length > 0) get().settleAchievements();
        return dupeCoins;
      },

      // Only owned cards may enter the active deck — guards against loading a
      // stale saved deck (or any non-UI writer) that references unowned cards.
      setCurrentDeck: (cardIds) =>
        set((state) => ({ currentDeck: cardIds.filter(id => state.ownedCards.includes(id)) })),

      saveDeck: (name, cardIds) => {
        const state = get();
        const cap = deckSlotsFor(state.totalWins || 0, state.decksUnlocked === true, state.bonusDeckSlot === true);
        const replacing = state.savedDecks.some((deck) => deck.name === name);
        if (!replacing && state.savedDecks.length >= cap) return false;
        set((s) => ({
          savedDecks: [...s.savedDecks.filter(d => d.name !== name), { name, cards: cardIds }]
        }));
        return true;
      },

      deleteDeck: (name) => {
        set((state) => ({
          savedDecks: state.savedDecks.filter(d => d.name !== name)
        }));
      },

      // damageTaken defaults to 0 so existing 5-arg callers keep working; the
      // battle board passes the real figure, which is what 'Flawless' needs.
      // `facts` is what the fight log keeps beyond the result (fightFacts), and
      // `facts.difficulty` is what the fight was dealt at: the switch in the store
      // is what the next one will be, and another tab may have moved it since.
      recordBattleResult: (won, damageDealt = 0, healingDone = 0, finalHP = 0, cardsPlayed = 0, damageTaken = 0, facts = null) => {
        const state = get();

        // All-time counters
        const newWins = won ? state.totalWins + 1 : state.totalWins;
        const newLosses = won ? state.totalLosses : state.totalLosses + 1;
        const newStreak = won ? state.currentWinStreak + 1 : 0;
        const newBestStreak = Math.max(state.bestWinStreak, newStreak);
        const newTotalDamage = state.totalDamageDealt + damageDealt;
        const newTotalHealing = state.totalHealingDone + healingDone;
        const newTotalBattles = state.totalBattles + 1;

        // Coins earned this battle (also drives the weekly coins challenge).
        // The Coin Doubler booster multiplies the payout while its window is
        // open; the doubled figure is the real grant, so it is what the weekly
        // total counts too.
        const baseCoins = battleCoins(won, newStreak);
        const doublerActive = typeof state.coinDoublerExpiresAt === 'number'
          && state.coinDoublerExpiresAt > Date.now();
        const now = new Date();
        const today = now.toDateString();
        // An armed night pays on this one fight, then it is spent. A stale
        // arm (the hour ended) is dropped and does not pay.
        let coinsThisBattle = doublerActive ? baseCoins * 2 : baseCoins;
        let eventApplied = null;
        let nextArmed = state.eventArmed || null;
        let nextSpent = state.eventSpent || null;
        if (nextArmed) {
          const live = eventAt(now, getSeasonSnapshot().seasons);
          if (live && live.id === nextArmed && nextSpent !== eventSpentKey(now, live.id)) {
            coinsThisBattle = scaleReward(coinsThisBattle, live.coins, live.coinsDen);
            eventApplied = live;
            nextArmed = null;
            nextSpent = eventSpentKey(now, live.id);
          } else {
            nextArmed = null;
          }
        }

        // Daily stats — auto-reset when the calendar date changes
        const dailyReset = state.dailyStatsDate !== today;
        const newTodayWins = (dailyReset ? 0 : state.todayWins) + (won ? 1 : 0);
        const newTodayBattles = (dailyReset ? 0 : state.todayBattles) + 1;
        const newTodayDamage = (dailyReset ? 0 : state.todayDamageDealt) + damageDealt;
        const newTodayCards = (dailyReset ? 0 : state.todayCardsPlayed) + cardsPlayed;

        // Weekly stats — auto-reset on Mondays
        const weekKey = getWeekKey();
        const weeklyReset = state.weeklyStatsDate !== weekKey;
        const newWeekWins = (weeklyReset ? 0 : state.weekWins) + (won ? 1 : 0);
        const newWeekCoins = (weeklyReset ? 0 : state.weekCoinsEarned) + coinsThisBattle;
        // Best streak achieved *this week* — weekly challenges must measure
        // weekly progress. Track a week-scoped running streak (resets on the
        // Monday rollover and on a loss) rather than folding in the all-time
        // currentWinStreak: a streak carried over from last week would otherwise
        // satisfy the weekly streak challenge after a single win, making its pack
        // rewards re-claimable every week for one game.
        const priorWeekStreak = weeklyReset ? 0 : (state.weekStreak ?? 0);
        const newWeekStreak = won ? priorWeekStreak + 1 : 0;
        const newWeekBestStreak = Math.max(weeklyReset ? 0 : state.weekBestStreak, newWeekStreak);
        const newWeekBattles = (weeklyReset ? 0 : (state.weekBattles || 0)) + 1;
        const newWeekDamage = (weeklyReset ? 0 : (state.weekDamage || 0)) + Math.max(0, damageDealt || 0);
        const newWeekCards = (weeklyReset ? 0 : (state.weekCards || 0)) + Math.max(0, cardsPlayed || 0);
        const comebackWin = Boolean(won) && finalHP <= LAST_CALL_HP;
        const newComebacks = (state.comebackWins || 0) + (comebackWin ? 1 : 0);
        // A clean win is "without losing HP", so it must key off damage
        // actually taken. finalHP === 30 alone is wrong: heal caps at 30, so a
        // player who got hit and healed back finished at full and claimed it.
        const newFeats = raiseFeats(
          state.feats,
          won && finalHP === 30 && damageTaken === 0 ? 'clean' : null,
          won && (facts?.difficulty ?? state.difficulty) === 'hard' ? 'hard' : null,
        );

        // Clear claimed challenges for any period that just rolled over, so the
        // same daily/weekly challenge ids become claimable again. Challenge ids
        // are prefixed 'd' (daily) or 'w' (weekly).
        let newClaimedChallenges = state.claimedChallenges;
        if (dailyReset) newClaimedChallenges = newClaimedChallenges.filter(id => !id.startsWith('d'));
        if (weeklyReset) newClaimedChallenges = newClaimedChallenges.filter(id => !id.startsWith('w'));

        const beforeCrawl = crawlStatus(state, weekKey);
        const afterCrawl = crawlStatus({
          ...state,
          totalBattles: newTotalBattles,
          weekBattles: newWeekBattles,
          weekWins: newWeekWins,
          weekDamage: newWeekDamage,
          weekCards: newWeekCards,
        }, weekKey);
        const newlyMet = afterCrawl.stops.find((stop, i) => stop.met && !beforeCrawl.stops[i].met);
        let nextTimer = state.crawlTimer === true;
        let nextGate = state.crawlGateUntil || 0;
        let nextGated = state.crawlGatedStop || null;
        if (weeklyReset) {
          nextTimer = true;
          nextGate = 0;
          nextGated = null;
        }
        if (nextTimer && newlyMet && nextGate <= Date.now()) {
          nextGate = Date.now() + CRAWL_STOP_WAIT_MS;
          nextGated = newlyMet.id;
        }
        const activeSeason = (getSeasonSnapshot().seasons || []).find((season) => season.status === 'active') || null;
        const nextSeasonQuest = bumpSeasonQuest(state.seasonQuest, activeSeason, {
          wins: won ? 1 : 0,
          cards: cardsPlayed,
        });

        set({
          // All-time
          totalBattles: newTotalBattles,
          totalWins: newWins,
          totalLosses: newLosses,
          currentWinStreak: newStreak,
          bestWinStreak: newBestStreak,
          totalDamageDealt: newTotalDamage,
          totalHealingDone: newTotalHealing,
          fightLog: chalkUp(state.fightLog, won, fightFacts({ health: finalHP, ...facts })),
          // Daily
          todayWins: newTodayWins,
          todayBattles: newTodayBattles,
          todayDamageDealt: newTodayDamage,
          todayCardsPlayed: newTodayCards,
          dailyStatsDate: today,
          // Weekly
          weekWins: newWeekWins,
          weekCoinsEarned: newWeekCoins,
          weekStreak: newWeekStreak,
          weekBestStreak: newWeekBestStreak,
          weekNewCards: weeklyReset ? 0 : state.weekNewCards,
          weekBattles: newWeekBattles,
          weekDamage: newWeekDamage,
          weekCards: newWeekCards,
          weekPvpWins: weeklyReset ? 0 : (state.weekPvpWins || 0),
          weeklyStatsDate: weekKey,
          comebackWins: newComebacks,
          feats: newFeats,
          lastBattleDate: today,
          eventArmed: nextArmed,
          eventSpent: nextSpent,
          // Re-claimable challenges after a period rollover
          claimedChallenges: newClaimedChallenges,
          crawlTimer: nextTimer,
          crawlGateUntil: nextGate,
          crawlGatedStop: nextGated,
          seasonQuest: nextSeasonQuest,
        });

        const baseXp = won ? BATTLE_XP.win : BATTLE_XP.loss;
        const xpGain = eventApplied ? scaleReward(baseXp, eventApplied.xp, eventApplied.xpDen) : baseXp;
        // Pays the achievements this fight earned as well (settleAchievements):
        // the counts they read were set above.
        const progress = get().addXP(xpGain);
        // One grant for both outcomes — coinsThisBattle already encodes the
        // consolation amount on a loss. Granting a separate hardcoded 5 there
        // would drift from the figure weekCoinsEarned tracks the moment any
        // multiplier (like the Coin Doubler) applies.
        get().addCoins(coinsThisBattle);
        // The binder win is redeemed by the board, with the ticket the server
        // issued when the fight was dealt. A bare call is not a win.

        // `progress` is addXP's account of the XP (level, bar, bonus coins,
        // season XP), for the game-over panel.
        return { xpGain, coinsGain: coinsThisBattle, progress, event: eventApplied ? eventApplied.id : null };
      },

      // A ladder fight's row in the fight log, and nothing else: the ladder
      // pays its own rating, and the totals, the streak and the challenges
      // have never counted one (settleBrawl in GameBoard).
      noteFight: (won, facts) => set((state) => ({ fightLog: chalkUp(state.fightLog, won, fightFacts(facts)) })),

      // A finished live brawl. Same week and crawl counters as a house fight.
      // No Coin Doubler and no gem: the deck was the whole argument. A themed
      // night the server named still scales the purse, the way the poster said.
      recordLiveBrawl: ({ won, damage = 0, healing = 0, cards = 0, finalHP = 30, night = null, turns, quit = false, deck = null }) => {
        const state = get();
        const now = new Date();
        const today = now.toDateString();
        const weekKey = getWeekKey();
        const dailyReset = state.dailyStatsDate !== today;
        const weeklyReset = state.weeklyStatsDate !== weekKey;
        const baseCoins = won ? 25 : 5;
        let coinsThisBattle = baseCoins;
        let eventApplied = null;
        const live = night && eventAt(now);
        if (live && live.id === night.id) {
          coinsThisBattle = scaleReward(coinsThisBattle, live.coins, live.coinsDen);
          eventApplied = live;
        }
        const newWins = won ? state.totalWins + 1 : state.totalWins;
        const newLosses = won ? state.totalLosses : state.totalLosses + 1;
        const newStreak = won ? state.currentWinStreak + 1 : 0;
        let claimed = state.claimedChallenges;
        if (dailyReset) claimed = claimed.filter((id) => !id.startsWith('d'));
        if (weeklyReset) claimed = claimed.filter((id) => !id.startsWith('w'));
        const weekStreak = won ? (weeklyReset ? 0 : (state.weekStreak ?? 0)) + 1 : 0;
        set({
          totalBattles: state.totalBattles + 1,
          totalWins: newWins,
          totalLosses: newLosses,
          currentWinStreak: newStreak,
          bestWinStreak: Math.max(state.bestWinStreak, newStreak),
          totalDamageDealt: state.totalDamageDealt + damage,
          totalHealingDone: state.totalHealingDone + healing,
          fightLog: chalkUp(state.fightLog, won, { mode: 'pub', health: finalHP, turns, quit, deck }),
          todayWins: (dailyReset ? 0 : state.todayWins) + (won ? 1 : 0),
          todayBattles: (dailyReset ? 0 : state.todayBattles) + 1,
          todayDamageDealt: (dailyReset ? 0 : state.todayDamageDealt) + damage,
          todayCardsPlayed: (dailyReset ? 0 : state.todayCardsPlayed) + cards,
          dailyStatsDate: today,
          weekWins: (weeklyReset ? 0 : state.weekWins) + (won ? 1 : 0),
          weekCoinsEarned: (weeklyReset ? 0 : state.weekCoinsEarned) + coinsThisBattle,
          weekStreak,
          weekBestStreak: Math.max(weeklyReset ? 0 : state.weekBestStreak, weekStreak),
          weekNewCards: weeklyReset ? 0 : state.weekNewCards,
          weekBattles: (weeklyReset ? 0 : (state.weekBattles || 0)) + 1,
          weekDamage: (weeklyReset ? 0 : (state.weekDamage || 0)) + Math.max(0, damage || 0),
          weekCards: (weeklyReset ? 0 : (state.weekCards || 0)) + Math.max(0, cards || 0),
          weekPvpWins: (weeklyReset ? 0 : (state.weekPvpWins || 0)) + (won ? 1 : 0),
          weeklyStatsDate: weekKey,
          lastBattleDate: today,
          claimedChallenges: claimed,
          feats: raiseFeats(state.feats, won ? 'brawls' : null),
        });
        const baseXp = won ? BATTLE_XP.win : BATTLE_XP.loss;
        const xpGain = eventApplied ? scaleReward(baseXp, eventApplied.xp, eventApplied.xpDen) : baseXp;
        const progress = get().addXP(xpGain);
        get().addCoins(coinsThisBattle);
        return { xpGain, coinsGain: coinsThisBattle, progress, finalHP };
      },

      // Pay for every achievement the save has earned and not been paid for,
      // whatever earned it, and queue the announcements. Everything that moves
      // a fact an achievement counts calls this; it changes nothing when there
      // is nothing to pay. (The server's packs and the live brawls used to skip
      // the checks a local pack and a house fight made.)
      //
      // `together`: say several as one line. That is the sign-in's sweep
      // (src/lib/settleAchievements.js), for a player who had already done them
      // when they started to count. A fight that lands more than a handful at
      // once is the same case, met before the sweep.
      settleAchievements: ({ together = false } = {}) => {
        const fresh = unpaidAchievements(ACHIEVEMENTS, get(), ALL_CARDS)
          .filter((a) => !settlingAchievements.has(a.id));
        if (fresh.length === 0) return fresh;
        const asOne = fresh.length > (together ? 1 : 4);
        const signedIn = Boolean(get().ownerUserId) && hasAuthSession();
        const purse = fresh.reduce((sum, a) => sum + a.reward, 0);
        // Signed in, the server pays and the receipt marks the achievement.
        // Marking it here first made a failed claim look already paid.
        set((s) => ({
          ...(signedIn ? {} : {
            completedAchievements: [...s.completedAchievements, ...fresh.map((a) => a.id)],
            coins: s.coins + purse,
          }),
          pendingAchievements: [...s.pendingAchievements, ...(asOne ? [backdatedNotice(fresh)] : fresh)],
        }));
        if (signedIn) {
          const owner = get().ownerUserId;
          for (const row of fresh) settlingAchievements.add(row.id);
          import('@/lib/rewardClaimClient').then(async (mod) => {
            try {
              let receipt = await mod.settleAchievementsOnServer(owner);
              const { rehydrateSave } = await import('@/lib/saveBinding');
              if (get().ownerUserId !== owner) return;
              if (receipt?.failed) {
                receipt = await mod.settleAchievementsOnServer(owner);
                if (get().ownerUserId !== owner) return;
              }
              if (receipt?.paid || mod.serverUnavailable(receipt)) {
                rehydrateSave();
                if (get().ownerUserId !== owner) return;
              }
              if (receipt?.paid) {
                for (const row of receipt.paid) get().applyServerReward(row);
              } else if (mod.serverUnavailable(receipt)) {
                set((s) => ({
                  completedAchievements: [...s.completedAchievements, ...fresh.map((a) => a.id)],
                  coins: s.coins + purse,
                }));
              }
            } finally {
              for (const row of fresh) settlingAchievements.delete(row.id);
            }
          });
        }
        return fresh;
      },

      // Pop and return the next queued achievement notification
      shiftPendingAchievement: () => {
        const state = get();
        if (state.pendingAchievements.length === 0) return null;
        const [first, ...rest] = state.pendingAchievements;
        set({ pendingAchievements: rest });
        return first;
      },

      claimChallenge: (challengeId) => {
        const state = get();
        if (state.claimedChallenges.includes(challengeId)) return false;
        set({ claimedChallenges: [...state.claimedChallenges, challengeId] });
        return true;
      },

      // Reset daily/weekly challenge stats and re-open their claimed ledger when
      // the calendar has rolled over. Driven by the date at read time (e.g. when
      // opening the Challenges panel) so state is correct even before the first
      // battle of the day. recordBattleResult performs the same reset inline.
      syncPeriods: () => {
        const state = get();
        const today = new Date().toDateString();
        const weekKey = getWeekKey();

        // A null stamp means "never anchored to a period" — stamp it to now
        // WITHOUT resetting, grandfathering current progress. A non-null stamp
        // that no longer matches is a genuine rollover: reset that period.
        //
        // Stamping on null (rather than early-returning) is the fix for a
        // free-gems path: weekNewCards is bumped by addCards, but a player who
        // only collects cards and never battles had weeklyStatsDate stuck at
        // null forever, so syncPeriods early-returned and the counter never
        // reset across real week boundaries — leaving "Collect N New Cards"
        // permanently satisfied and re-claimable every rotation.
        const dailyReset = state.dailyStatsDate !== null && state.dailyStatsDate !== today;
        const weeklyReset = state.weeklyStatsDate !== null && state.weeklyStatsDate !== weekKey;
        const dailyStamp = state.dailyStatsDate === null;
        const weeklyStamp = state.weeklyStatsDate === null;
        if (!dailyReset && !weeklyReset && !dailyStamp && !weeklyStamp) return;

        let claimed = state.claimedChallenges;
        const patch = {};
        if (dailyReset) {
          claimed = claimed.filter(id => !id.startsWith('d'));
          Object.assign(patch, {
            todayWins: 0, todayBattles: 0, todayDamageDealt: 0, todayCardsPlayed: 0,
            dailyStatsDate: today,
          });
        } else if (dailyStamp) {
          patch.dailyStatsDate = today; // first anchor, keep progress
        }
        if (weeklyReset) {
          claimed = claimed.filter(id => !id.startsWith('w'));
          Object.assign(patch, {
            weekWins: 0, weekCoinsEarned: 0, weekStreak: 0, weekBestStreak: 0, weekNewCards: 0,
            weekBattles: 0, weekDamage: 0, weekCards: 0, weekPvpWins: 0,
            weeklyStatsDate: weekKey,
          });
        } else if (weeklyStamp) {
          patch.weeklyStatsDate = weekKey; // first anchor, keep progress
        }
        set({ ...patch, claimedChallenges: claimed });
      },

      checkDailyLogin: () => {
        const state = get();
        const now = new Date();
        const today = now.toDateString();
        if (state.lastLoginDate === today) return null;

        const resolution = resolveLogin(state, now, DAILY_REWARDS.length);
        const { day, streak: newConsecutive } = resolution;
        const dayIndex = day - 1;
        const reward = DAILY_REWARDS[dayIndex];
        // The table is the day's rate. A long bender adds a percentage of it,
        // and an absence of three nights or more adds the comeback tab. Both
        // are part of this one claim, so neither can be taken twice.
        const comeback = resolution.usedShield ? null : comebackFor(resolution.gap);
        const plaqueCoins = plaqueBonus(state.claimedPlaques);
        // The same grant the "tomorrow" line quotes, so a full collection is
        // not promised a card the claim will pay as coins.
        const availableCards = reward.cards > 0
          ? collectiblePool(ALL_CARDS).filter(c => !state.ownedCards.includes(c.id))
          : [];
        const grant = effectiveDailyGrant({
          reward,
          streak: newConsecutive,
          availableCards: reward.cards > 0 ? availableCards.length : Infinity,
          plaqueCoins,
          comebackCoins: comeback?.coins || 0,
          comebackPacks: comeback?.packs || 0,
        });

        set({
          lastLoginDate: today,
          consecutiveLogins: newConsecutive,
          streakShields: resolution.shields,
          coins: state.coins + grant.coins,
          ...creditGems(state, grant.gems),
          cardPacks: state.cardPacks + grant.packs,
          ...(state.firstSeenDate ? {} : { firstSeenDate: today }),
        });

        // Which cards, not only how many: the panel shows them. It used to
        // get a count, so a day that handed over a rare said "+1" and never
        // which card it was. The shortfall is already in grant.coins.
        let cardIds = [];
        if (grant.cards > 0) {
          cardIds = shuffleDeck(availableCards).slice(0, grant.cards).map(c => c.id);
          if (cardIds.length > 0) get().addCards(cardIds);
        }

        get().settleAchievements();
        return {
          ...reward,
          cards: cardIds.length,
          cardIds,
          coins: grant.coins,
          gems: grant.gems,
          packs: grant.packs,
          substitutedCards: grant.substitutedCards,
          day: dayIndex + 1,
          consecutive: newConsecutive,
          bonusCoins: grant.bonusCoins,
          plaqueCoins,
          comeback,
          usedShield: resolution.usedShield,
          shieldRefilled: resolution.shieldRefilled,
          shields: resolution.shields,
        };
      },

      // Swap one unfinished, unclaimed quest for another from the same pool.
      // One a day, one a week. Returns the swap, or null when it is refused.
      rerollQuest: (period, fromId) => {
        const next = rerollPatch(get(), period, fromId, new Date());
        if (!next) return null;
        set({ questRerolls: next });
        return period === 'weekly' ? next.weeklySwap : next.dailySwap;
      },

      // The collection book's reward for owning every evergreen card of one
      // rarity. Seasonal cards are a separate list and never block this.
      // Coins and ordinary packs only: a premium or legendary pack would
      // survive a reset while the claim ledger would not, and mint another.
      claimCollectionSet: (setId) => {
        const state = get();
        const row = bookOf(evergreenCards(ALL_CARDS), state.ownedCards).find((set) => set.id === setId);
        if (!row?.complete) return null;
        if (state.claimedSets.includes(setId)) return null;
        set({ claimedSets: [...state.claimedSets, setId] });
        if (row.reward.coins) {
          get().addCoins(row.reward.coins);
          set((s) => ({ packCoinBack: (s.packCoinBack || 0) + row.reward.coins }));
        }
        if (row.reward.packs) get().addCardPack(row.reward.packs);
        return { ...row.reward };
      },

      // Wear a title the player has earned, or null to take it off. The
      // account mirror is the caller's (setHouseTitle); this is the save.
      equipTitle: (id) => {
        if (id == null || id === '') {
          set({ equippedTitle: null });
          return null;
        }
        const title = titleById(id);
        if (!title) return false;
        if (!get().completedAchievements.includes(title.achievementId)) return false;
        set({ equippedTitle: id });
        return id;
      },

      // Say you are in for tonight's limited night. One fight spends it.
      armHouseEvent: () => {
        const now = new Date();
        const live = eventAt(now, getSeasonSnapshot().seasons);
        if (!live) return null;
        const state = get();
        if (state.eventSpent === eventSpentKey(now, live.id)) return null;
        if (state.eventArmed === live.id) return live;
        set({ eventArmed: live.id });
        return live;
      },

      claimBarCrawl: () => {
        get().syncPeriods();
        const state = get();
        if ((state.totalBattles || 0) < CRAWL_UNLOCK_BATTLES) return null;
        const key = weekKeyOf(new Date());
        const status = crawlBoard(state, new Date());
        if (!status.done || status.claimed || status.waiting) return null;
        set({ crawlClaimedWeek: key, feats: raiseFeats(state.feats, 'crawls') });
        if (status.reward.coins) get().addCoins(status.reward.coins);
        if (status.reward.packs) get().addCardPack(status.reward.packs);
        get().settleAchievements();
        return { ...status.reward };
      },

      skipCrawlTimer: () => {
        const state = get();
        const now = new Date();
        const today = now.toDateString();
        const board = crawlBoard(state, now);
        if (!board.waiting) return { ok: false, reason: 'clear' };
        const skips = state.skipDay === today ? state.skipsToday : 0;
        if (skips >= CRAWL_SKIPS_PER_DAY) return { ok: false, reason: 'cap' };
        if (state.gems < board.skipGems) return { ok: false, reason: 'short' };
        set({
          gems: state.gems - board.skipGems,
          crawlGateUntil: 0,
          skipDay: today,
          skipsToday: skips + 1,
          pendingGemCharges: [...(state.pendingGemCharges || []), board.skipGems].slice(-20),
        });
        sendShortcut(get, `crawl-${today}-${skips}`, 'crawl_skip', board.skipGems, state.ownerUserId ?? null);
        return { ok: true, gems: board.skipGems };
      },

      buyConvenience: (id) => {
        const item = convenienceById(id);
        if (!item) return { ok: false, reason: 'unknown' };
        const state = get();
        const today = new Date().toDateString();
        if (state.gems < item.gems) return { ok: false, reason: 'short' };
        if (id === 'instant_open') {
          if (state.instantOpen) return { ok: false, reason: 'owned' };
          set({
            gems: state.gems - item.gems,
            instantOpen: true,
            pendingGemCharges: [...(state.pendingGemCharges || []), item.gems].slice(-20),
          });
        } else if (id === 'deck_slots') {
          if (state.decksUnlocked) return { ok: false, reason: 'owned' };
          set({
            gems: state.gems - item.gems,
            decksUnlocked: true,
            pendingGemCharges: [...(state.pendingGemCharges || []), item.gems].slice(-20),
          });
        } else if (id === 'storage') {
          if (state.storageUnlocked) return { ok: false, reason: 'owned' };
          // Before any gem is taken: the server would refuse a price the
          // purchased pool cannot cover, and the flag set here would be a
          // paid-for unlock only this device believes in.
          if (boughtGemsShort(state, item)) return { ok: false, reason: 'pool' };
          set({
            gems: state.gems - item.gems,
            storageUnlocked: true,
            pendingGemCharges: [...(state.pendingGemCharges || []), item.gems].slice(-20),
          });
        } else if (id === 'streak_shield') {
          if (state.streakShields >= 1) return { ok: false, reason: 'full' };
          if (state.shieldBoughtDay === today) return { ok: false, reason: 'cap' };
          set({
            gems: state.gems - item.gems,
            streakShields: 1,
            shieldBoughtDay: today,
            pendingGemCharges: [...(state.pendingGemCharges || []), item.gems].slice(-20),
          });
        } else {
          return { ok: false, reason: 'unknown' };
        }
        sendShortcut(get, `${id}-${today}`, id, item.gems, state.ownerUserId ?? null);
        return { ok: true };
      },

      // A reroll past the free one, kept after it and after any paid one
      // already made, so none of them undoes another and a quest swapped out
      // this period never comes back. Same rules as the free reroll: only an
      // unfinished, unclaimed quest. Three a day, priced in gems, and it does
      // not change the quest's reward. Returns the swap, or null.
      buyQuestReroll: (period, fromId) => {
        const state = get();
        const date = new Date();
        const today = date.toDateString();
        const used = state.paidRerollDay === today ? state.paidRerollsToday : 0;
        if (used >= PAID_REROLLS_PER_DAY) return null;
        if (state.gems < REROLL_GEMS) return null;
        const next = paidRerollPatch(state, period, fromId, date, used);
        if (!next) return null;
        const paid = next[`${period}Paid`];
        const swap = paid[paid.length - 1];
        set({
          gems: state.gems - REROLL_GEMS,
          questRerolls: next,
          paidRerollDay: today,
          paidRerollsToday: used + 1,
          pendingGemCharges: [...(state.pendingGemCharges || []), REROLL_GEMS].slice(-20),
        });
        sendShortcut(get, `reroll-${today}-${used}`, 'quest_reroll', REROLL_GEMS, state.ownerUserId ?? null);
        return swap;
      },

      // Spend the dupe price to take one more card in the set home again.
      raiseCardStar: (setId) => {
        const state = get();
        if (!starringUnlocked(state.ownedCards)) return null;
        const card = nextStarTarget(evergreenCards(ALL_CARDS), state.ownedCards, state.cardStars, setId);
        if (!card) return null;
        const cost = starCost(card.id, state.cardStars, coinsForDuplicate);
        if (cost == null || state.coins < cost) return null;
        const have = Math.min(STAR_CAP, Math.floor(Number(state.cardStars[String(card.id)]) || 0));
        set({
          coins: state.coins - cost,
          cardStars: { ...state.cardStars, [String(card.id)]: have + 1 },
        });
        get().settleAchievements();
        return { id: card.id, name: card.name, stars: have + 1, cost };
      },

      claimStarSet: (setId) => {
        const state = get();
        if (state.claimedStarSets.includes(setId)) return null;
        if (!starSetReady(evergreenCards(ALL_CARDS), state.ownedCards, state.cardStars, setId)) return null;
        const reward = { coins: 300, packs: 1 };
        set({ claimedStarSets: [...state.claimedStarSets, setId] });
        get().addCoins(reward.coins);
        get().addCardPack(reward.packs);
        return reward;
      },

      claimMorningAfter: () => {
        const now = new Date();
        const state = get();
        if (!morningAfterDue(state, now)) return null;
        set({
          morningAfterDate: now.toDateString(),
          coins: state.coins + MORNING_AFTER.coins,
        });
        return { coins: MORNING_AFTER.coins, name: MORNING_AFTER.name, line: MORNING_AFTER.line };
      },

      claimLevelReward: (level) => {
        const row = trackRow(level);
        const state = get();
        if (!row || state.level < row.level || rowClaimed(state.claimedLevelRewards, row)) return null;
        set({ claimedLevelRewards: normalizeLevelClaims([...state.claimedLevelRewards, row.level]) });
        if (row.coins) get().addCoins(row.coins);
        if (row.packs) get().addCardPack(row.packs);
        return { level: row.level, coins: row.coins, packs: row.packs };
      },

      claimPlaque: (id) => {
        const plaque = plaqueById(id);
        const state = get();
        const nailed = nailedUp(state.claimedPlaques, state.nailedPlaques);
        if (!plaque || state.level < plaque.level || nailed.includes(id)) return null;
        const up = nailedUp(nailed, [id]);
        set({ claimedPlaques: up, nailedPlaques: up, coins: state.coins + plaque.coins });
        return { id: plaque.id, coins: plaque.coins, name: plaque.name };
      },

      dismissStarterOffer: () => set({ starterOfferDismissed: true }),

      claimStory: (id) => {
        const chapter = storyChapters(get()).find((row) => row.id === id);
        if (!chapter || chapter.claimed || !chapter.ready) return null;
        const state = get();
        set({
          claimedChapters: [...closedChapters(state), id],
          shutChapters: [...wellFormedChapters(state), id],
        });
        if (chapter.coins) get().addCoins(chapter.coins);
        if (chapter.packs) get().addCardPack(chapter.packs);
        get().settleAchievements();
        return { id, coins: chapter.coins, packs: chapter.packs };
      },

      claimCatchUp: () => {
        const now = new Date();
        const key = weekKeyOf(now);
        const offer = catchUpFor(get(), now, key);
        if (!offer) return null;
        const state = get();
        set({
          catchUpWeek: key,
          coins: state.coins + offer.coins,
          cardPacks: state.cardPacks + offer.packs,
        });
        return offer;
      },

      addCardPack: (amount = 1, packType = 'regular') => {
        if (packType === 'premium') {
          set((state) => ({ premiumPacks: state.premiumPacks + amount }));
        } else if (packType === 'legendary') {
          set((state) => ({ legendaryPacks: state.legendaryPacks + amount }));
        } else {
          set((state) => ({ cardPacks: state.cardPacks + amount }));
        }
      },

      openCardPack: (requestedType = 'regular', random = Math.random) => {
        // Atomically claim exactly one pack inside a single update so rapid
        // double-clicks can't open two packs or drive a counter negative.
        // The daily open cap is checked in that same update: a second tap
        // cannot slip a pack out past it. Instant open is the gem skip.
        const field = { legendary: 'legendaryPacks', premium: 'premiumPacks', regular: 'cardPacks' };
        const today = new Date().toDateString();
        // The week the cards land in is this one (weekNewCards below).
        get().syncPeriods();
        let packType = null;
        let blocked = false;
        set((s) => {
          for (const t of [requestedType, 'legendary', 'premium', 'regular']) {
            const key = field[t];
            if (key && s[key] > 0) {
              packType = t;
              if (!openAllowed({
                earnedOpensToday: s.earnedOpensToday,
                earnedOpensDay: s.earnedOpensDay,
                today,
                instant: s.instantOpen === true,
              })) {
                blocked = true;
                return {};
              }
              return { [key]: s[key] - 1 };
            }
          }
          return {};
        });
        if (!packType) return null;
        if (blocked) return { blocked: 'cap', cards: [], dupeCoins: 0 };

        const state = get();
        const slots = PACK_SLOTS[packType];
        const script = scriptedPack(slots.size);
        let rolledCards;
        let nextPity = state.packPity || 0;
        if (script) {
          rolledCards = script;
        } else {
          // Offline fallback only. A signed-in open uses settle_pack_open.
          // Seasonal ids stay out until that server snapshot says active.
          // The pick is the same within-rarity weight the server applies
          // (pack_weight_boost), so a quiet server still deals the party.
          const pick = (rarity, rng) => weightedPick(
            weightedRows(ALL_CARDS, rarity, seasonsForPacks(getSeasonSnapshot())),
            rng,
          );
          const rolled = rollPack({
            size: slots.size,
            table: PACK_ODDS.standard,
            rng: random,
            pity: nextPity,
            cardsByRarity: cardsByRarity(collectiblePool(ALL_CARDS)),
            pick,
          });
          rolledCards = rolled.cards;
          nextPity = rolled.pity;
        }

        const ownedBefore = new Set(state.ownedCards);
        const storage = storageSlotsFor(state.totalWins || 0, state.storageUnlocked === true, ALL_CARDS.length);
        const soldToday = state.sellbackDay === today ? state.sellbackToday : 0;
        const settled = settlePull({
          cards: rolledCards,
          owned: ownedBefore,
          soldToday,
          storageLeft: Math.max(0, storage - ownedBefore.size),
        });
        const openNo = (state.packOpens || 0) + 1;
        // Three reasons for a coin, kept apart so the reveal can say which.
        const dupeCoins = settled.coins;
        const bonusCoins = bonusForOpen(openNo);
        const streakPaid = state.packStreakDay !== today
          ? streakCoins(Math.min(7, Math.max(1, state.consecutiveLogins || 1)))
          : 0;
        const paid = dupeCoins + bonusCoins + streakPaid;
        const seenNew = new Set();
        const pulledCards = rolledCards.map((card) => {
          const isNew = settled.keptIds.includes(card.id) && !ownedBefore.has(card.id) && !seenNew.has(card.id);
          if (isNew) seenNew.add(card.id);
          return { ...card, isNew };
        });
        const fresh = settled.keptIds.filter((id) => !ownedBefore.has(id));
        set({
          ownedCards: [...settled.owned],
          coins: state.coins + paid,
          weekNewCards: state.weekNewCards + fresh.length,
          packPity: nextPity,
          packOpens: openNo,
          packCoinBack: (state.packCoinBack || 0) + paid,
          sellbackToday: settled.soldToday,
          sellbackDay: today,
          earnedOpensToday: (state.earnedOpensDay === today ? state.earnedOpensToday : 0) + 1,
          earnedOpensDay: today,
          packStreakDay: today,
        });
        get().settleAchievements();
        const activeSeason = (getSeasonSnapshot().seasons || []).find((season) => season.status === 'active') || null;
        if (activeSeason) {
          set({ seasonQuest: bumpSeasonQuest(get().seasonQuest, activeSeason, { packs: 1 }) });
        }
        return { cards: pulledCards, dupeCoins, bonusCoins, streakCoins: streakPaid, pity: nextPity };
      },

      // Signed-in opens ask the server to roll. The client does not send card
      // ids. Offline, and a quiet server, use the same local rules. An opener
      // who is no longer the one signed in gets null: the pack on the shelf
      // now is somebody else's, whichever way it would be rolled.
      //
      // A pack rolled here because nobody answered says so (`unanswered`), and
      // the next one of its kind asks for that same roll (packSync's keptRoll).
      // `ask: false` rolls here at once.
      openCardPackFromServer: async (requestedType = 'regular', { ask = true } = {}) => {
        const today = new Date().toDateString();
        const state = get();
        if (!openAllowed({
          earnedOpensToday: state.earnedOpensToday,
          earnedOpensDay: state.earnedOpensDay,
          today,
          instant: state.instantOpen === true,
        })) {
          const field = { legendary: 'legendaryPacks', premium: 'premiumPacks', regular: 'cardPacks' };
          const has = [requestedType, 'legendary', 'premium', 'regular'].some((t) => state[field[t]] > 0);
          return has ? { blocked: 'cap', cards: [], dupeCoins: 0 } : null;
        }
        if (!ask) return get().openCardPack(requestedType);
        const owner = state.ownerUserId;
        const kept = keptRoll(owner, requestedType);
        const nonce = kept
          ?? `pack-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${requestedType}`;
        keepRoll(owner, requestedType, nonce, { out: true });
        let unanswered = false;
        // Refused, or never asked: nothing was rolled for it, unless it was kept
        // from a time when nobody answered.
        let owed = true;
        try {
          const receipt = await requestPackRoll(nonce, requestedType, owner);
          unanswered = receipt?.unanswered === true;
          if (receipt?.refused) {
            // A kept nonce from an unanswered open stays owed: a 429 means
            // this nonce was not replayed, and the earlier call may still land.
            if (!kept) owed = false;
            if (!answerIsFor(get, owner)) return null;
            return { blocked: 'slow', cards: [], dupeCoins: 0 };
          }
          if (!receipt && !kept) owed = false;
          if (receipt && !unanswered && answerIsFor(get, owner)) {
            if (receipt.replay && appliedPackNonces.has(nonce)) {
              owed = false;
              return { cards: [], dupeCoins: 0, pity: receipt.pity, replay: true };
            }
            const applied = get().applyServerPack(requestedType, receipt);
            if (applied) {
              appliedPackNonces.add(nonce);
              owed = false;
            }
            return applied;
          }
        } catch { /* the local roll still opens the pack */ } finally {
          if (owed) keepRoll(owner, requestedType, nonce);
          else dropRoll(nonce);
        }
        if (!answerIsFor(get, owner)) return null;
        const rolled = get().openCardPack(requestedType);
        return rolled && unanswered ? { ...rolled, unanswered } : rolled;
      },

      applyServerPack: (packType, receipt) => {
        const field = { legendary: 'legendaryPacks', premium: 'premiumPacks', regular: 'cardPacks' };
        const today = new Date().toDateString();
        get().syncPeriods();
        let opened = false;
        set((s) => {
          const key = field[packType];
          if (!key || s[key] <= 0) return {};
          opened = true;
          return { [key]: s[key] - 1 };
        });
        if (!opened) return null;
        const ids = Array.isArray(receipt.card_ids) ? receipt.card_ids : [];
        const keptIds = (Array.isArray(receipt.kept_ids) ? receipt.kept_ids : []).map((id) => String(id));
        const state = get();
        const owned = new Set(state.ownedCards);
        // The account's ledger outlives a reset and a switch to a backup save,
        // so it calls a card this page has not got a repeat, and sells it. Here
        // it is new while the binder has room, and then its coins are not paid
        // too.
        const room = storageSlotsFor(state.totalWins || 0, state.storageUnlocked === true, ALL_CARDS.length);
        let unsold = 0;
        const pulledCards = [];
        for (const id of ids) {
          const card = ALL_CARDS.find((c) => String(c.id) === String(id));
          if (!card) continue;
          const kept = keptIds.includes(String(card.id));
          const isNew = (kept || owned.size < room)
            && ![...owned].some((held) => String(held) === String(card.id));
          if (isNew) owned.add(card.id);
          if (isNew && !kept) unsold += fullSellback(card.rarity);
          pulledCards.push({ ...card, isNew });
        }
        const split = splitPackCoins({
          cards: pulledCards, keptIds, coins: receipt.coins, bonus: receipt.bonus,
        });
        const dupeCoins = Math.max(0, split.dupeCoins - unsold);
        const { bonusCoins } = split;
        const paid = dupeCoins + bonusCoins;
        const openNo = (state.packOpens || 0) + 1;
        set({
          ownedCards: [...owned],
          coins: state.coins + paid,
          weekNewCards: state.weekNewCards + pulledCards.filter((card) => card.isNew).length,
          packOpens: openNo,
          packCoinBack: (state.packCoinBack || 0) + paid,
          earnedOpensToday: (state.earnedOpensDay === today ? state.earnedOpensToday : 0) + 1,
          earnedOpensDay: today,
          packStreakDay: today,
          packPity: Number.isFinite(receipt.pity) ? receipt.pity : state.packPity,
        });
        get().settleAchievements();
        const activeSeason = (getSeasonSnapshot().seasons || []).find((season) => season.status === 'active') || null;
        if (activeSeason) {
          set({ seasonQuest: bumpSeasonQuest(get().seasonQuest, activeSeason, { packs: 1 }) });
        }
        return { cards: pulledCards, dupeCoins, bonusCoins, streakCoins: 0, pity: receipt.pity };
      },

      // The server's answer (gemCharge.js, through syncConvenience) for a shortcut
      // `owner` was already charged for here, at the quote. Returns whether it
      // was a receipt for the save in play. An answer that arrives after the
      // save has gone to another account is dropped (answerIsFor), because
      // everything below moves the balance and the mark of the save in hand.
      //
      // No answer at all (null: a call that went out and failed, a gateway that
      // gave up) leaves the quote pending, for the reconcile that sees the drop
      // if there was one. A call that never went out (no session, or another
      // account's: reason 'not-sent') took nothing, and is a refusal like any
      // other.
      //
      // A refusal took nothing, so there is no drop to wait for: the quote
      // comes off. What else happens depends on what the refusal says
      // (`reason`, which gemCharge.js reads from the two PT403 messages
      // buy_convenience raises):
      //   owned  the account already holds this unlock (a reset used to clear
      //          the flag and the player bought it again). This press's price
      //          goes back (returnQuote: through creditGems, paying anything
      //          owed first, and only while its quote still waits), and the
      //          unlock stays.
      //   short  the purchased pool could not cover the price: what was spent
      //          was earned, not bought, or the pool was not what this save
      //          last read. For a shortcut the pool has to pay for (`sku`,
      //          Binder space) the account holds no unlock and will cap the
      //          binder without one, so the price goes back, the flag goes,
      //          and one announcement says why. For the others the spend and
      //          its effect stand, paid with gems the server does not hold, as
      //          for any other refusal.
      //   any other refusal (the account could not be asked, a session it no
      //          longer takes, a limit, a backend without the function): the
      //          call took nothing and recorded nothing. For a shortcut the
      //          pool has to pay for that is the same as short, with a line
      //          that does not blame the pool; for the others the spend stands.
      // The mark is left to the next reconcile: a refusal says the pool was
      // short, not by how much.
      //
      // A receipt: the mark comes down by what the server charged and the
      // spend is settled by the amount, never by the balance the receipt names
      // (settleGemSpend). The player never pays more than the price they
      // confirmed: less is given back through creditGems, paying anything owed
      // first, and more is the house's to eat. A replay (a nonce the server had
      // already seen) charged nothing this time: while the charge it repeats is
      // still to reach the mark the quote waits for the reconcile that sees it,
      // and once it has, this press would be a second payment, so the price
      // goes back.
      adoptConvenienceReceipt: (data, quoted, owner = null, sku = null) => {
        if (typeof data?.ok !== 'boolean') return false;
        if (!answerIsFor(get, owner)) return false;
        if (!data.ok) {
          const pooled = data.reason === 'owned' ? null : POOL_PRICED_SHORTCUTS.get(sku);
          if (data.reason === 'owned') {
            set((s) => returnQuote(s, quoted));
          } else if (pooled) {
            set((s) => ({ ...returnQuote(s, quoted), [pooled.flag]: false }));
            toast({ queue: true, ...(data.reason === 'short' ? pooled.notice : pooled.otherwise) });
          } else {
            set((s) => ({ pendingGemCharges: withoutQuote(s, quoted) }));
          }
          return false;
        }
        if (!data.replay) {
          const charged = Number.isFinite(data.charged) && data.charged >= 0 ? data.charged : quoted;
          set((s) => settleGemSpend(s, quoted, charged));
        } else if (Number.isFinite(data.balance)) {
          // A replay was charged some time before, perhaps from another
          // device. While that charge is still to reach the mark, the quote
          // waits for the reconcile that sees it. Once it has (a save taken
          // from the account carries both), nothing is left to match, and
          // this press would be a second payment.
          set((s) => (dropStillDue(s, quoted, data.balance) ? {} : returnQuote(s, quoted)));
        }
        return true;
      },

      claimSeasonQuest: (questId) => {
        const active = (getSeasonSnapshot().seasons || []).find((season) => season.status === 'active') || null;
        const quest = questsFor(active?.id).find((row) => row.id === questId);
        if (!quest) return null;
        const state = get();
        const progress = state.seasonQuest?.seasonId === active.id
          ? state.seasonQuest
          : { seasonId: active.id, wins: 0, cards: 0, packs: 0, claimed: [] };
        if (!questReady(quest, progress)) return null;
        set({
          seasonQuest: { ...progress, claimed: [...progress.claimed, quest.id] },
          coins: state.coins + (quest.reward.coins || 0),
          cardPacks: state.cardPacks + (quest.reward.packs || 0),
        });
        return { ...quest.reward };
      },

      // Helper to get total available packs of all types
      getTotalPacks: () => {
        const state = get();
        return state.cardPacks + state.premiumPacks + state.legendaryPacks;
      },

      // Get the next pack type to open (prioritizes special packs)
      getNextPackType: () => {
        const state = get();
        if (state.legendaryPacks > 0) return 'legendary';
        if (state.premiumPacks > 0) return 'premium';
        if (state.cardPacks > 0) return 'regular';
        return null;
      },

      // Every pack on the shelf, in the order a one-by-one open would take
      // them. Instant open is what allows it. The rolls are the same rolls.
      openAllPacks: async () => {
        if (get().instantOpen !== true) return null;
        const opened = [];
        // One wait for the lot: once the server has left a pack unanswered, the
        // rest are rolled here.
        let ask = true;
        for (let i = 0; i < 40; i += 1) {
          const next = get().getNextPackType();
          if (!next) break;
          const result = await get().openCardPackFromServer(next, { ask });
          if (!result || result.blocked) break;
          if (result.unanswered) ask = false;
          opened.push(result);
        }
        return opened;
      },

      buyShopItem: (itemId) => {
        const state = get();
        const item = SHOP_ITEMS.find(i => i.id === itemId);
        if (!item) return { success: false, message: "Item not found" };

        if (item.currency === 'coins') {
          if (state.coins < item.price) return { success: false, message: "Not enough coins" };
          const spentPack = item.type === 'pack' ? item.price : 0;
          set({ coins: state.coins - item.price, packCoinSpent: (state.packCoinSpent || 0) + spentPack });
        } else if (item.currency === 'gems') {
          if (state.gems < item.price) return { success: false, message: "Not enough gems" };
          set({ gems: state.gems - item.price });
        }

        if (item.type === 'pack') {
          set((s) => ({ cardPacks: s.cardPacks + item.quantity }));
          return { success: true, message: `Got ${item.quantity} ${item.quantity === 1 ? 'pack' : 'packs'}.`, type: item.type };
        }
        if (item.type === 'premium') {
          set((s) => ({ premiumPacks: s.premiumPacks + item.quantity }));
          return { success: true, message: `Got ${item.quantity} premium ${item.quantity === 1 ? 'pack' : 'packs'}.`, type: item.type };
        }
        if (item.type === 'legendary') {
          set((s) => ({ legendaryPacks: s.legendaryPacks + item.quantity }));
          return { success: true, message: `Got ${item.quantity} legendary ${item.quantity === 1 ? 'pack' : 'packs'}.`, type: item.type };
        }
        if (item.type === 'coins') {
          set((s) => ({ coins: s.coins + item.quantity }));
          return { success: true, message: `Got ${item.quantity.toLocaleString()} coins.` };
        }
        if (item.type === 'booster') {
          // Re-buying while one is already running EXTENDS it rather than
          // restarting from now — otherwise a player who buys a second day
          // early silently burns the remainder of the one they already paid for.
          const current = typeof state.coinDoublerExpiresAt === 'number' ? state.coinDoublerExpiresAt : 0;
          const from = Math.max(Date.now(), current);
          const until = from + item.durationHours * 60 * 60 * 1000;
          set({ coinDoublerExpiresAt: until });
          // The server span is what the leaderboard doubles from. It charges
          // user_gems and names the end. A refusal leaves the local window,
          // which does not move the leaderboard. Vitest does not place the call.
          if (import.meta.env.MODE !== 'test') {
            const nonce = `doubler-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            const price = item.price;
            const owner = state.ownerUserId;
            set((s) => ({ pendingGemCharges: [...(s.pendingGemCharges || []), price].slice(-20) }));
            // On the in-flight record like a Shortcut's charge: it comes out of
            // the same purchased pool, so a Binder space bought before this
            // answer must not count the pool as if it were still whole.
            const charge = { gems: price };
            inFlightCharges = [...inFlightCharges, charge];
            const settle = () => { inFlightCharges = inFlightCharges.filter((c) => c !== charge); };
            import('@/lib/coinGrantClient').then(
              (m) => m.extendCoinDoubler(nonce, owner),
              () => ({ ok: false, reason: 'not-sent' }),   // the chunk never loaded
            ).then((data) => {
              settle();
              if (!get().adoptConvenienceReceipt(data, price, owner)) return;
              // Not once a later day has been bought: a receipt that lands
              // after that one names an end the player is already past. An
              // earlier end than this purchase's, or none, is only a save
              // answered in between that had not heard of it.
              const ends = Date.parse(data.ends_at);
              if (Number.isFinite(ends) && (get().coinDoublerExpiresAt ?? 0) <= until) set({ coinDoublerExpiresAt: ends });
            }).catch(settle);
          }
          return { success: true, message: `${item.name} active for ${item.durationHours}h.`, type: item.type };
        }

        return { success: false, message: "Unknown item type" };
      },

      // True while the Coin Doubler window is still open. Read at battle-end and
      // by the Shop; derived from the timestamp so it self-expires with no timer.
      isCoinDoublerActive: () => {
        const expiry = get().coinDoublerExpiresAt;
        return typeof expiry === 'number' && expiry > Date.now();
      },

      // Whole hours left on the booster (0 when inactive) — for the Shop badge.
      coinDoublerHoursLeft: () => {
        const expiry = get().coinDoublerExpiresAt;
        if (typeof expiry !== 'number') return 0;
        return Math.max(0, Math.ceil((expiry - Date.now()) / (60 * 60 * 1000)));
      },

      setSoundEnabled: (enabled) => set({ soundEnabled: enabled }),
      setAnimationsEnabled: (enabled) => set({ animationsEnabled: enabled }),
      setMusicOn: (on) => set({ musicOn: on === true }),
      setMusicVolume: (volume) => set({ musicVolume: clampVolume(volume, 0) }),
      setSfxVolume: (volume) => set({ sfxVolume: clampVolume(volume, 0) }),
      setAudioMuted: (muted) => set({ audioMuted: muted === true }),
      setHapticsEnabled: (on) => set({ hapticsEnabled: on === true }),
      setTextSize: (size) => set({ textSize: size === 'large' || size === 'larger' ? size : 'default' }),
      setColorblindSafe: (on) => set({ colorblindSafe: on === true }),
      setDifficulty: (difficulty) => set({ difficulty }),
      setTutorialCompleted: (completed) => set({ tutorialCompleted: completed }),
      markFirstFightSeen: () => set({ firstFightSeen: true }),
      // How to play's "Replay the lesson". Clears the persisted flag and
      // arms the coach for the fight that starts now, even on a difficulty
      // that would not teach it. coachNextFight is not saved (partialize).
      replayFirstFight: () => set({ firstFightSeen: false, coachNextFight: true }),
      // One sitting booked, and the streak's packs with it when this win
      // reaches a paying night (dailyFight.js's NIGHTLY_MILESTONES). One set,
      // so the streak and the packs land together. No ledger: nextDailyRecord
      // books each night once and moves the streak by one, so a run crosses
      // each paying night once. Only a battle's result calls this, never a
      // mount, so it is not a rollover. `paid` is what the result panel names.
      recordDailyResult: (won, key) => {
        const patch = nextDailyRecord(get(), won, key);
        if (!patch) return null;
        const paid = won ? nightlyMilestone(patch.dailyStreak) : null;
        const signedIn = Boolean(get().ownerUserId) && hasAuthSession();
        set(paid && !signedIn ? { ...patch, cardPacks: (get().cardPacks || 0) + paid.packs } : patch);
        if (paid && signedIn) {
          const owner = get().ownerUserId;
          import('@/lib/rewardClaimClient').then(async (mod) => {
            let receipt = await mod.claimNightlyOnServer(owner);
            const { rehydrateSave } = await import('@/lib/saveBinding');
            if (get().ownerUserId !== owner) return;
            if (receipt?.failed) {
              receipt = await mod.claimNightlyOnServer(owner);
              if (get().ownerUserId !== owner) return;
            }
            if (mod.serverPaid(receipt) || mod.serverUnavailable(receipt)) {
              rehydrateSave();
              if (get().ownerUserId !== owner) return;
            }
            if (mod.serverPaid(receipt)) get().applyServerReward(receipt);
            else if (mod.serverUnavailable(receipt)) get().addCardPack(paid.packs);
          });
        }
        get().settleAchievements();
        // The result names packs only once they are on the save. A signed-in
        // streak the server has not counted yet is not announced as paid.
        return { ...patch, paid: signedIn ? null : paid };
      },

      // Wiping progress must NOT wipe the server-gem high-water mark. That mark
      // records how much purchased currency has already been credited locally;
      // zeroing it makes the next login's reconcileServerGems see the player's
      // entire purchase history as a fresh positive delta and credit it again.
      // Reset, relog, collect — repeatable, so one real purchase mints gems
      // forever. Progress resets; what the player already paid for does not
      // un-happen.
      //
      // Nor is it taken away: keptThroughReset (above) carries the gems, the
      // season's Premium Pass and the other paid items through. This used to
      // spread initialState over all of them, so a buyer who reset lost every
      // purchased gem for good — the kept mark meant no login could return them.
      resetProgress: () => {
        // The page's wait on the account is no part of the save, and a reset
        // starts the save over, so it is forgotten (boughtGemsShort reads it).
        // The money is not: the gems, the mark and the pending charges are kept
        // below, so an answer that still arrives is read as it would have been.
        forgetInFlightCharges();
        forgetPendingSpecials(get().ownerUserId);
        set({
          ...initialState,
          ...keptThroughReset(get()),
          // Keep the save bound to the CURRENT account. Spreading initialState
          // would null ownerUserId, leaving an "unowned" save that still carries
          // this player's lastSyncedServerGems mark — the next DIFFERENT account to
          // sign in would then hit bindToUser's null-owner "adopt" branch (which
          // keeps state) instead of the wipe branch, inheriting the stale mark. A
          // brand-new buyer (no user_gems row → login reconcile is skipped) whose
          // purchase total lands at or below that mark would then be credited 0
          // gems: pay real money, receive nothing. Preserving the owner makes the
          // next different sign-in take the wiping branch that zeroes the mark.
          ownerUserId: get().ownerUserId,
          lastSyncedServerGems: get().lastSyncedServerGems,
          // Same rule as the gem mark: wiping it would pay every door again
          // on the next reconcile, after the reset had already taken the coins.
          lastSyncedPartyCoins: get().lastSyncedPartyCoins,
          // Same rule: wiping the grant mark would pay every server daily and
          // morning bonus again on the next receipt.
          lastSyncedGrantCoins: get().lastSyncedGrantCoins,
          // And the cloud save's bookkeeping, so the reset reaches the account
          // as an ordinary change from the rev this device was in step with.
          // Zeroed, the reset save would read as one this device never synced,
          // and holding no progress, the next login would take the account's
          // pre-reset save back without a word (src/lib/cloudSave.js, rule 5).
          cloudRev: get().cloudRev,
          cloudSyncedHash: get().cloudSyncedHash,
          cloudSyncedAt: get().cloudSyncedAt,
          // Tells the player's other devices that this was a reset, so they do
          // not put back what they were still holding for the account
          // (addShortfall in src/lib/saveEconomy.js).
          resetCount: get().resetCount + 1,
          pendingAchievements: [],
          pendingLevelUps: [],
          pendingSeasonDeliveries: [],
        });
      },
    })),
    {
      name: 'terrible-teddies-storage',
      // The default storage calls localStorage while the module is loading.
      // Safari private mode and Lockdown Mode throw from that call, and the
      // exception escapes before React mounts. This one does not throw.
      storage: createJSONStorage(() => browserLocalStorage()),
      // 6 is the polish wardrobe. 7 runs normalizeSave for the back room.
      // 8 records the party-door purse mark.
      // 9 records the server daily/morning coin purse.
      // 10 is the level track's new levels, and the counts achievements read.
      // 11 fills levelBonusThrough from the save's level, so an older save
      // that already paid those bonuses locally is not paid again.
      // 12 keeps a stored level-bonus cursor across a reset and records
      // when that reset happened, so a later recover cannot repay it.
      // 13 marks a save that has recorded its own claim keys, so a past
      // period already paid on an older save is not paid again.
      version: 13,
      // Don't persist in-flight UI state
      partialize: (state) => {
        const {
          pendingAchievements, pendingLevelUps, pendingSeasonDeliveries, coachNextFight: _coachNextFight, ...rest
        } = state;
        return rest;
      },
      // Normalize state persisted by any earlier release (normalizeSave).
      migrate: (persisted) => normalizeSave(persisted),
    }
  )
);

/**
 * A copy of the store holding `save` that persists nothing and touches no
 * screen: the store's own actions, run on a save other than the one in play.
 * The cloud save asks it what the calendar's rollovers (syncSeason,
 * syncPeriods) make of the save it last synced, so that it never has to keep
 * a second copy of that logic which could drift from this one.
 */
export const scratchGameStore = (save) => {
  const store = createStore(gameState);
  store.setState(normalizeSave(save));
  return store;
};

export default useGameStore;
