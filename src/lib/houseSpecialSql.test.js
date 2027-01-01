import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SPECIAL_POOL } from './houseSpecials';
import { THROW_HOST_COINS, THROW_POSTS_PER_WEEK, THROW_SIT_COINS, THROW_SITS_PER_WEEK } from './throwDown';

const dir = resolve(process.cwd(), 'supabase/migrations');
const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();
const file = '20270101010000_house_specials_and_throw_downs.sql';
const sql = readFileSync(resolve(dir, file), 'utf8');

describe('house specials and throw-downs migration', () => {
  it('lands after the latest replay migration', () => {
    expect(files).toContain(file);
    expect(file > '20261228160000_replay_open_says_whose.sql').toBe(true);
  });

  it('counts only replayed tickets and pays the pool, never a client amount', () => {
    expect(sql).toMatch(/proof_hash IS NOT NULL/);
    expect(sql).toMatch(/claim_house_special\(p_id TEXT\)/);
    expect(sql).not.toMatch(/p_coins/);
    expect(sql).not.toMatch(/p_progress/);
    for (const row of SPECIAL_POOL) {
      expect(sql).toContain(`('${row.id}', '${row.stat}', ${row.target}, ${row.coins})`);
    }
  });

  it('pays a throw-down sit from the table, once per pair', () => {
    expect(sql).toContain(String(THROW_SIT_COINS));
    expect(sql).toContain(String(THROW_HOST_COINS));
    expect(sql).toContain(`v_n >= ${THROW_POSTS_PER_WEEK}`);
    expect(sql).toContain(`v_n >= ${THROW_SITS_PER_WEEK}`);
    expect(sql).toMatch(/PRIMARY KEY \(throw_id, user_id\)/);
    expect(sql).toMatch(/reason', 'self'/);
  });

  it('keeps the tables off the client roles and the helpers off authenticated', () => {
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.house_special_claims FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.throw_downs FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.throw_sits FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.house_specials_board\(\) TO authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.claim_house_special\(TEXT\) TO authenticated/);
    expect(sql).toMatch(/SET search_path = ''/);
    expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.house_special_counts/);
  });
});
