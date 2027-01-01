import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAILY_POOL, WEEKLY_POOL, ALL_CLEAR_BONUS } from '@/stores/challenges';
import { BATTLE_PASS_REWARDS } from './battlePass';
import { ACHIEVEMENTS } from '@/stores/gameStore';
import { LEVEL_TRACK } from './levelTrack';
import { PLAQUES } from './plaques';
import { COLLECTION_SETS } from './collectionBook';
import { STORY_CHAPTERS } from './storyCampaign';
import { latestFunction } from './migrationSql';

const dir = resolve(process.cwd(), 'supabase/migrations');
const file = '20270101080000_server_reward_claims.sql';
const sql = readFileSync(resolve(dir, file), 'utf8');
const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();

describe('server reward claims migration', () => {
  it('lands after the live security audit file', () => {
    expect(files).toContain(file);
    expect(file > '20270101070000_security_audit_hardening.sql').toBe(true);
  });

  it('takes an id and never a client amount', () => {
    expect(sql).toMatch(/claim_challenge\(p_id TEXT\)/);
    expect(sql).toMatch(/claim_battle_pass\(p_tier INTEGER, p_track TEXT\)/);
    expect(sql).not.toMatch(/claim_challenge\([^)]*p_coins/);
    expect(sql).not.toMatch(/claim_battle_pass\([^)]*p_coins/);
    expect(sql).toMatch(/consume_rate_limit\(v_uid, 'reward_claim'/);
    expect(sql).toMatch(/FOR UPDATE/);
    expect(sql).toMatch(/PRIMARY KEY \(user_id, claim_key\)/);
  });

  it('keeps the challenge, pass, achievement and story tables in the SQL', () => {
    for (const row of [...DAILY_POOL, ...WEEKLY_POOL]) {
      expect(sql).toContain(`('${row.id}', '${row.stat}', ${row.target}, '${row.reward.type}', ${row.reward.amount}`);
    }
    expect(sql).toContain(String(ALL_CLEAR_BONUS.daily.coins));
    expect(sql).toContain(String(ALL_CLEAR_BONUS.weekly.gems));
    for (const row of BATTLE_PASS_REWARDS) {
      expect(sql).toContain(`(${row.tier}, 'free', ${row.xpRequired}`);
    }
    for (const row of ACHIEVEMENTS) {
      expect(sql).toContain(`WHEN '${row.id}' THEN ${row.reward}`);
    }
    for (const row of LEVEL_TRACK) {
      expect(sql).toContain(`(${row.mark}, ${row.level}, ${row.coins}, ${row.packs})`);
    }
    for (const row of PLAQUES) {
      expect(sql).toContain(`('${row.id}', ${row.level}, ${row.coins})`);
    }
    for (const row of COLLECTION_SETS) {
      expect(sql).toContain(`('${row.id}', ${row.reward.coins}, ${row.reward.packs})`);
    }
    for (const row of STORY_CHAPTERS) {
      expect(sql).toContain(`('${row.id}', ${row.coins}, ${row.packs}`);
    }
  });

  it('does not grant the claim tables to a client role', () => {
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.reward_claims FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.claim_challenge\(TEXT\) TO authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.settle_achievements\(\) TO authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.apply_verified_house_reward\(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER\) FROM PUBLIC, anon, authenticated/);
  });

  it('returns a paid replay so a lost answer can still land', () => {
    const settle = latestFunction('settle_achievements');
    expect(settle?.file).toBe('20270101100000_reward_claim_replay.sql');
    expect(settle.body).toMatch(/v_out := v_out \|\| pg_catalog\.jsonb_build_array/);
    expect(settle.body).not.toMatch(/replay.*IS NOT TRUE/);
    const bonus = latestFunction('claim_level_bonus');
    expect(bonus?.file).toBe('20270101100000_reward_claim_replay.sql');
    expect(bonus.body).toMatch(/'replay', true/);
    expect(bonus.body).toMatch(/'level', v_from/);
    const recover = latestFunction('recover_reward_claims');
    expect(recover?.file).toBe('20270101100000_reward_claim_replay.sql');
    expect(recover.body).toMatch(/reward_receipt/);
    expect(recover.body).toMatch(/appliedRewardKeys/);
    expect(recover.body).toMatch(/grandfathered = TRUE/);
    const receipt = latestFunction('reward_receipt');
    expect(receipt?.file).toBe('20270101100000_reward_claim_replay.sql');
    expect(receipt.body).toMatch(/claimed_at/);
    const sit = latestFunction('sit_throw_down');
    expect(sit?.file).toBe('20270101100000_reward_claim_replay.sql');
    expect(sit.body).toMatch(/'sit_coins'/);
  });
});
