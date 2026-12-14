import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOUSE_BATTLE_XP } from './houseBattle';
import { battleCoins } from './battleCoins';

const sql = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261214120000_house_reward_replay.sql'),
  'utf8',
);

function bodyOf(name) {
  const re = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${name}\\s*\\(([\\s\\S]*?)\\)\\s*RETURNS[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
    'i',
  );
  const found = re.exec(sql);
  return found ? { params: found[1], body: found[2] } : null;
}

describe('house reward replay migration', () => {
  it('pays coins and XP from the server streak, matching the board', () => {
    const pay = bodyOf('apply_verified_house_reward');
    expect(pay).toBeTruthy();
    expect(pay.body).toMatch(/v_coins := 25 \+ 5 \* v_streak/);
    expect(pay.body).toMatch(/v_xp := 50/);
    expect(pay.body).toMatch(/v_coins := 5/);
    expect(pay.body).toMatch(/v_xp := 20/);
    expect(battleCoins(true, 1)).toBe(30);
    expect(battleCoins(false, 9)).toBe(5);
    expect(HOUSE_BATTLE_XP).toEqual({ win: 50, loss: 20 });
  });

  it('does not let the client count a win or write the deal', () => {
    const win = bodyOf('record_pack_win');
    expect(win.body).toMatch(/unverified/);
    expect(win.body).not.toMatch(/wins = wins \+ 1/);
    const lock = bodyOf('lock_reward_deal');
    expect(lock.params).toMatch(/p_user UUID/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.lock_reward_deal\(UUID, UUID, JSONB\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.apply_verified_house_reward\(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.apply_verified_house_reward\(UUID, UUID, TEXT, BOOLEAN, INTEGER, INTEGER\) TO service_role/);
  });

  it('keeps the floor, the cap, the hash, and auth.uid on the player calls', () => {
    const pay = bodyOf('apply_verified_house_reward');
    expect(pay.body).toMatch(/INTERVAL '15 seconds'/);
    expect(pay.body).toMatch(/v_used < 48/);
    expect(pay.body).toMatch(/proof_hash/);
    expect(pay.body).toMatch(/p_hash IS DISTINCT FROM p_hash|proof_hash IS DISTINCT FROM p_hash/);
    const issue = bodyOf('issue_reward_ticket');
    expect(issue.body).toMatch(/auth\.uid\(\)/);
    expect(sql).toMatch(/SET search_path = ''/);
    const sync = bodyOf('sync_battle_result');
    expect(sync.body).toMatch(/check_rate_limit\('battle_result'\)/);
    expect(sync.body).not.toMatch(/coins = coins \+/);
    expect(sync.params).not.toMatch(/p_user_id/);
  });

  it('stops sync_player_level from climbing past battle XP the server granted', () => {
    const level = bodyOf('sync_player_level');
    expect(level.body).toMatch(/battle_xp/);
    expect(level.body).toMatch(/experience\s*=\s*LEAST\s*\(\s*GREATEST\s*\(\s*COALESCE\s*\(\s*experience/);
    expect(level.body).toMatch(/check_rate_limit\('level_sync'\)/);
    expect(level.body).toMatch(/auth\.uid\(\)/);
  });
});
