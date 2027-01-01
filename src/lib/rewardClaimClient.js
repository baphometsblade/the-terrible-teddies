// Server claims. The page sends an id and applies the receipt once.
// A missing function or a null stub leaves the caller on the local grant,
// so an older server and the hermetic e2e suite keep working.

import { supabase } from '@/utils/supabaseClient';
import { sessionIsFor } from '@/lib/gemCharge';

async function withSession(run, forUserId = null) {
  try {
    if (!supabase?.auth?.getSession || typeof supabase.rpc !== 'function') return null;
    const { data } = await supabase.auth.getSession();
    if (!sessionIsFor(data?.session, forUserId)) return null;
    return await run();
  } catch {
    return null;
  }
}

const call = (fn, args, forUserId = null) => withSession(async () => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { ok: false, reason: error.code || 'error' };
  return data ?? null;
}, forUserId);

export const grandfatherRewardClaims = (forUserId = null) => call('grandfather_reward_claims', {}, forUserId);
export const claimChallengeOnServer = (id, forUserId = null) => call('claim_challenge', { p_id: id }, forUserId);
export const claimBattlePassOnServer = (tier, track, forUserId = null) => (
  call('claim_battle_pass', { p_tier: tier, p_track: track }, forUserId)
);
export const settleAchievementsOnServer = (forUserId = null) => call('settle_achievements', {}, forUserId);
export const claimLevelRewardOnServer = (mark, forUserId = null) => call('claim_level_reward', { p_mark: mark }, forUserId);
export const claimPlaqueOnServer = (id, forUserId = null) => call('claim_plaque', { p_id: id }, forUserId);
export const claimCollectionSetOnServer = (id, forUserId = null) => call('claim_collection_set', { p_id: id }, forUserId);
export const claimStarSetOnServer = (id, forUserId = null) => call('claim_star_set', { p_id: id }, forUserId);
export const claimStoryOnServer = (id, forUserId = null) => call('claim_story', { p_id: id }, forUserId);
export const claimBarCrawlOnServer = (forUserId = null) => call('claim_bar_crawl', {}, forUserId);
export const claimCatchUpOnServer = (forUserId = null) => call('claim_catch_up', {}, forUserId);
export const claimSeasonQuestOnServer = (id, forUserId = null) => call('claim_season_quest', { p_id: id }, forUserId);
export const claimNightlyOnServer = (forUserId = null) => call('claim_nightly_milestone', {}, forUserId);
export const claimLevelBonusOnServer = (forUserId = null) => call('claim_level_bonus', {}, forUserId);
export const claimDailyExtrasOnServer = (forUserId = null) => call('claim_daily_extras', {}, forUserId);

/** True when the receipt is a real server answer the page should apply. */
export const serverPaid = (receipt) => Boolean(receipt && receipt.ok === true);
