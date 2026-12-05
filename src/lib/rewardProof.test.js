import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RETENTION_MARKS } from './retentionMarks';
import { LADDER_RETRY_MS, REWARD_FLOOR_MS, REWARD_RETRY_MS } from './rewardTicket';

const dir = resolve(process.cwd(), 'supabase/migrations');
const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();
// Named, not files.at(-1): a later migration must not make this suite read
// the wrong file.
const MIGRATION = '20261205210000_server_reward_proof.sql';
const sql = readFileSync(resolve(dir, MIGRATION), 'utf8');

function bodyOf(name) {
  const re = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${name}\\s*\\(([\\s\\S]*?)\\)\\s*RETURNS[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
    'i',
  );
  const found = re.exec(sql);
  return found ? { params: found[1], body: found[2] } : null;
}

describe('server reward proof', () => {
  it('is the migration after every one that was already on main', () => {
    expect(files).toContain(MIGRATION);
    expect(files.indexOf(MIGRATION)).toBeGreaterThan(files.indexOf('20261205200000_perf_advisor_money_rls.sql'));
  });

  it('redeems a house win from a server ticket, once, after the floor', () => {
    expect(sql).toMatch(/DROP FUNCTION IF EXISTS public\.record_pack_win\(\)/);
    const win = bodyOf('record_pack_win');
    expect(win.params).toMatch(/p_ticket UUID/);
    expect(win.params).not.toMatch(/p_won/);
    expect(win.body).toMatch(/INTERVAL '15 seconds'/);
    expect(win.body).toMatch(/consume_rate_limit\(v_uid, 'pack_win', 12, 60\)/);
    expect(win.body).toMatch(/v_used < 48/);
    const guard = win.body.indexOf('win_marked_at > pg_catalog.clock_timestamp()');
    const limit = win.body.indexOf("consume_rate_limit(v_uid, 'pack_win'");
    expect(guard).toBeGreaterThan(-1);
    expect(limit).toBeGreaterThan(guard);
    expect(sql).toMatch(/SET search_path = ''/);
    expect(REWARD_FLOOR_MS).toBe(15_000);
    expect(REWARD_RETRY_MS).toBeGreaterThan(REWARD_FLOOR_MS);
  });

  it('caps attested ladder wins and keeps the client retry past the floor', () => {
    const report = bodyOf('report_ladder_result');
    expect(report.params).toMatch(/p_won BOOLEAN/);
    expect(report.params).toMatch(/p_forfeit BOOLEAN/);
    expect(report.body).toMatch(/INTERVAL '15 seconds'/);
    expect(report.body).toMatch(/COALESCE\(v_attested, 0\) >= 24/);
    expect(report.body).toMatch(/social_rate_limit\('social_result'\)/);
    expect(report.body).not.toMatch(/p_rating|p_delta/);
    expect(LADDER_RETRY_MS).toBeGreaterThan(15_000);
  });

  it('locks both ladder rows in uuid order before the attested cap reads one', () => {
    const { body } = bodyOf('report_ladder_result');
    const low = body.indexOf('ladder_touch(v_low)');
    const high = body.indexOf('ladder_touch(v_high)');
    const cap = body.indexOf('SELECT day_attested');
    expect(low).toBeGreaterThan(-1);
    expect(high).toBeGreaterThan(low);
    expect(cap).toBeGreaterThan(high);
    expect(body).not.toMatch(/ladder_touch\(v_uid\)/);
  });

  it('pays a live brawl only when the stored winner agrees', () => {
    const settle = bodyOf('pvp_settle');
    expect(settle.body).toMatch(/v_match\.winner_seat/);
    expect(settle.body).toMatch(/v_match\.state->>'winner'/);
    expect(settle.body).toMatch(/pvp_actions/);
    expect(settle.body).toMatch(/INTERVAL '15 seconds'/);
    expect(settle.body).toMatch(/timeout', 'forfeit'/);
    expect(settle.body).toMatch(/v_match\.result IS NOT NULL/);
  });

  it('refuses a retention mark the server cannot see, and keeps the allowlist', () => {
    const claim = bodyOf('claim_retention_mark');
    expect(claim.body).toMatch(/retention_earned/);
    expect(claim.body).toMatch(/PT403/);
    expect(claim.body).toMatch(/consume_rate_limit\(v_uid, 'retention_mark', 20, 60\)/);
    const earned = bodyOf('retention_earned');
    const gate = claim.body.indexOf('retention_earned');
    const limit = claim.body.indexOf("consume_rate_limit(v_uid, 'retention_mark'");
    expect(gate).toBeGreaterThan(-1);
    expect(limit).toBeGreaterThan(gate);
    expect(earned.body).toMatch(/reward_tickets/);
    expect(earned.body).toMatch(/ladder_matches/);
    expect(earned.body).toMatch(/pvp_matches/);
    expect(earned.body).toMatch(/pack_owned/);
    expect(earned.body).toMatch(/total_damage_dealt/);
    const list = sql.slice(sql.indexOf("v_mark NOT IN"), sql.indexOf('THEN', sql.indexOf('v_mark NOT IN')));
    const ids = [...list.matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1]);
    expect(ids).toEqual([...RETENTION_MARKS]);
  });
});
