// Whether a server claim receipt still belongs on this save. A replay pays
// only when the save has not already recorded that claim, and a recover
// after a reset does not put wiped rewards back.

import { unpaidAchievements } from './achievementProgress';
import { bookOf } from './collectionBook';
import { starSetReady } from './cardStars';
import { LEVEL_TRACK } from './levelTrack';
import { plaqueById } from './plaques';
import { weekKeyOf } from './questReroll';
import { storyChapters } from './storyCampaign';
import { getCurrentSeason } from '@/utils/season';

const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);

const utcWeekStart = (now = new Date()) => {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() - (weekday - 1));
  return day.toISOString().slice(0, 10);
};

const list = (value) => (Array.isArray(value) ? value : []);

const settledNow = (through) => (
  typeof through === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(through)
    ? new Date(`${through}T12:00:00.000Z`)
    : null
);

/** A receipt paid before this save's last reset stays wiped. */
export const rewardBeforeReset = (state, receipt) => {
  const from = state?.rewardClaimsFrom;
  if (!from) return false;
  const at = receipt?.claimed_at;
  // A receipt with no server time is not proof the claim predates the reset.
  if (!at) return false;
  return String(at) < String(from);
};

/** A challenge, crawl, catch-up or nightly whose day or week has already turned. */
export const rewardPeriodRolled = (key, now = new Date()) => {
  const id = String(key || '');
  if (id.startsWith('ch:')) {
    const stamp = id.split(':')[1];
    return Boolean(stamp) && stamp !== utcDay(now) && stamp !== utcWeekStart(now);
  }
  if (id.startsWith('crawl:') || id.startsWith('catch:')) {
    const stamp = id.slice(id.indexOf(':') + 1);
    return Boolean(stamp) && stamp !== utcWeekStart(now);
  }
  if (id.startsWith('night:')) {
    const stamp = id.split(':')[2];
    return Boolean(stamp) && stamp !== utcDay(now);
  }
  return false;
};

const PERIOD_KEEP_DAYS = 120;

const periodStamp = (key) => {
  const id = String(key || '');
  if (id.startsWith('ch:') || id.startsWith('night:')) return id.split(':')[id.startsWith('night:') ? 2 : 1];
  if (id.startsWith('crawl:') || id.startsWith('catch:')) return id.slice(id.indexOf(':') + 1);
  return '';
};

/** A period claim old enough that its key is no longer kept. */
export const rewardPeriodExpired = (key, now = new Date()) => {
  const stamp = periodStamp(key);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(stamp)) return false;
  const age = (Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.parse(`${stamp}T00:00:00.000Z`)) / 86400000;
  return age > PERIOD_KEEP_DAYS;
};

/** A past period this save already recovered through. */
export const rewardPeriodSettled = (state, key) => {
  const at = settledNow(state?.rewardSettledThrough);
  return Boolean(at) && rewardPeriodRolled(key, at);
};

/** Drop period keys older than the recovery window. */
export const compactRewardKeys = (keys, _through, now = new Date()) => (
  list(keys).filter((key) => typeof key === 'string' && key.length <= 80 && !rewardPeriodExpired(key, now))
);

export const rememberRewardKey = (keys, key, through) => {
  const held = list(keys);
  const next = key && !held.includes(key) ? [...held, key] : held;
  return compactRewardKeys(next, through);
};

const stillEarned = (state, key, cards) => {
  if (key.startsWith('set:')) {
    return bookOf(cards, state?.ownedCards).some((row) => row.id === key.slice(4) && row.complete);
  }
  if (key.startsWith('star:')) {
    return starSetReady(cards, state?.ownedCards, state?.cardStars, key.slice(5));
  }
  if (key.startsWith('story:')) {
    return storyChapters(state).some((row) => row.id === key.slice(6) && (row.ready || row.claimed));
  }
  if (key.startsWith('plaque:')) {
    const plaque = plaqueById(key.slice(7));
    return Boolean(plaque && (state?.level || 1) >= plaque.level);
  }
  if (key.startsWith('level:')) {
    const mark = Number(key.slice(6));
    const row = LEVEL_TRACK.find((item) => item.mark === mark || item.level === mark);
    return Boolean(row && (state?.level || 1) >= row.level);
  }
  if (key.startsWith('bp:')) {
    const tier = Number(key.split(':')[3]);
    if (!Number.isFinite(tier) || tier < 1) return false;
    // A save that never recorded keys may already have taken last season.
    if (key.split(':')[1] !== getCurrentSeason().key && state?.rewardKeysRecorded !== true) return false;
    return true;
  }
  if (key.startsWith('quest:')) return Boolean(state?.seasonQuest);
  return true;
};

/** Reset wiped this reward, and the save has earned it again. */
export const rewardReearned = (state, key, achievements, cards) => {
  const id = String(key || '');
  if (id.startsWith('ach:')) {
    return unpaidAchievements(achievements, state, cards).some((row) => row.id === id.slice(4));
  }
  if (id.startsWith('set:') || id.startsWith('star:') || id.startsWith('story:')
    || id.startsWith('plaque:') || id.startsWith('level:')) {
    return stillEarned(state, id, cards);
  }
  return false;
};

/** True when this save has already taken the claim named by `key`. */
export const rewardAlreadyOnSave = (state, key, now = new Date()) => {
  const id = String(key || '');
  if (!id) return false;
  if (list(state?.appliedRewardKeys).includes(id)) return true;
  if (rewardPeriodSettled(state, id)) return true;
  if (state?.rewardKeysRecorded === true && rewardPeriodExpired(id, now)) return true;
  if (id.startsWith('ach:')) return list(state?.completedAchievements).includes(id.slice(4));
  if (id.startsWith('ch:')) {
    const stamp = id.split(':')[1];
    const challenge = id.split(':')[2];
    const current = stamp === utcDay(now) || stamp === utcWeekStart(now);
    return current && list(state?.claimedChallenges).includes(challenge);
  }
  if (id.startsWith('set:')) return list(state?.claimedSets).includes(id.slice(4));
  if (id.startsWith('star:')) return list(state?.claimedStarSets).includes(id.slice(5));
  if (id.startsWith('story:')) {
    const chapter = id.slice(6);
    return list(state?.claimedChapters).includes(chapter) || list(state?.shutChapters).includes(chapter);
  }
  if (id.startsWith('plaque:')) {
    const plaque = id.slice(7);
    return list(state?.claimedPlaques).includes(plaque) || list(state?.nailedPlaques).includes(plaque);
  }
  if (id.startsWith('level:')) {
    const mark = id.slice(6);
    return list(state?.claimedLevelRewards).includes(Number(mark)) || list(state?.claimedLevelRewards).includes(mark);
  }
  if (id.startsWith('bp:')) {
    const season = id.split(':')[1];
    const track = id.split(':')[2];
    const tier = Number(id.split(':')[3]);
    // A past season's tier is not this season's claim list. Its key is the
    // record, and that key is never compacted away.
    if (season !== getCurrentSeason(now).key) return list(state?.appliedRewardKeys).includes(id);
    return list(state?.claimedBattlePassRewards?.[track]).includes(tier);
  }
  if (id.startsWith('quest:')) return list(state?.seasonQuest?.claimed).includes(id.slice(6));
  if (id.startsWith('crawl:')) {
    return id.slice(6) === utcWeekStart(now) && state?.crawlClaimedWeek === weekKeyOf(now);
  }
  if (id.startsWith('catch:')) {
    return id.slice(6) === utcWeekStart(now) && state?.catchUpWeek === weekKeyOf(now);
  }
  if (id.startsWith('night:') || id.startsWith('dailyx:') || id.startsWith('throw:') || id.startsWith('special:')) {
    return list(state?.appliedRewardKeys).includes(id);
  }
  return false;
};

/**
 * A recover or replay receipt the save should still take. After a reset the
 * earn conditions fail, so wiped rewards stay wiped until they are earned
 * again; a lost answer during play still lands, including the next day.
 */
export const rewardReplayDue = (state, receipt, achievements, cards, now = new Date()) => {
  if (!receipt || receipt.ok !== true || receipt.grandfathered) return false;
  const key = String(receipt.key || '');
  if (!key || key.startsWith('dailyx:')) return false;
  if (rewardBeforeReset(state, receipt) && !rewardReearned(state, key, achievements, cards)) return false;
  if (rewardAlreadyOnSave(state, key, now)) return false;
  if (!receipt.replay) return true;
  if (key.startsWith('ach:')) {
    const id = key.slice(4);
    return unpaidAchievements(achievements, state, cards).some((row) => row.id === id);
  }
  if (key.startsWith('ch:') || key.startsWith('crawl:') || key.startsWith('catch:') || key.startsWith('night:')) {
    // A save that has never recorded claim keys may already hold a payout
    // from an earlier period. Paying that replay again would double it.
    // Once this save records its own keys, a missing key is a lost answer.
    if (rewardPeriodRolled(key, now) && state?.rewardKeysRecorded !== true) return false;
    if (key.startsWith('night:')) {
      const night = Number(key.split(':')[1]);
      return Number.isFinite(night) && (state?.dailyStreak || 0) >= night;
    }
    return true;
  }
  return stillEarned(state, key, cards);
};

/** Coins a throw-down sit still owes this save. */
export const throwSitCoins = (receipt) => {
  const named = Number(receipt?.sit_coins);
  if (Number.isInteger(named) && named > 0) return named;
  const coins = Number(receipt?.coins);
  return Number.isInteger(coins) && coins > 0 ? coins : 0;
};

export const rewardClaimIsCurrentPeriod = (key, now = new Date()) => {
  const id = String(key || '');
  if (id.startsWith('ch:')) {
    const stamp = id.split(':')[1];
    return stamp === utcDay(now) || stamp === utcWeekStart(now);
  }
  if (id.startsWith('crawl:') || id.startsWith('catch:')) return id.slice(id.indexOf(':') + 1) === utcWeekStart(now);
  if (id.startsWith('bp:')) return id.split(':')[1] === getCurrentSeason(now).key;
  return true;
};

export const rewardUtcDay = utcDay;
