import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAILY_TABLE, DOUBLER_GEMS, MORNING_COINS } from './coinGrants';

const dir = resolve(process.cwd(), 'supabase/migrations');
const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();
const latest = files[files.length - 1];
const sql = readFileSync(resolve(dir, latest), 'utf8');

function finalBody(name) {
  const all = files.map((name) => readFileSync(resolve(dir, name), 'utf8')).join('\n');
  const re = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${name}\\s*\\(([\\s\\S]*?)\\)\\s*RETURNS[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
    'gi',
  );
  let last = null;
  let match;
  while ((match = re.exec(all))) last = { params: match[1], body: match[2] };
  return last;
}

describe('server coin grant migration', () => {
  it('is later than every other migration on main', () => {
    expect(latest).toBe('20261215190000_server_coin_grants.sql');
    expect(latest > '20261214235900_pvp_timeout_cheap_cron.sql').toBe(true);
  });

  it('discards a forged battle amount and keeps the old signature', () => {
    const sync = finalBody('sync_battle_result');
    expect(sync.params).toMatch(/p_coins_earned INTEGER/);
    expect(sync.params).not.toMatch(/p_user_id/);
    expect(sync.body).toMatch(/check_rate_limit\('battle_result'\)/);
    expect(sync.body).toMatch(/v_coins := LEAST\(25 \+ 5 \* v_current_streak, 1000\)/);
    expect(sync.body).toMatch(/v_coins := 5/);
    expect(sync.body).not.toMatch(/p_coins_earned/);
    const hold = sync.body.indexOf("t.deal ? 'opponent_ids'");
    const credit = sync.body.indexOf('coins = coins + v_coins');
    expect(hold).toBeGreaterThan(-1);
    expect(credit).toBeGreaterThan(hold);
    expect(sync.body).toMatch(/coin_doubler_covers/);
    expect(sync.body).toMatch(/coin_night_terms/);
  });

  it('pays each daily and morning period once, from the server clock', () => {
    const daily = finalBody('claim_daily_bonus');
    expect(daily.params.trim()).toBe('');
    expect(daily.body).toMatch(/auth\.uid\(\)/);
    expect(daily.body).toMatch(/ON CONFLICT \(user_id, kind, period\) DO NOTHING/);
    expect(daily.body).toMatch(/pg_catalog\.now\(\)/);
    for (const coins of DAILY_TABLE) {
      expect(daily.body).toContain(String(coins));
    }
    expect(daily.body).not.toMatch(/p_coins/);
    const morning = finalBody('claim_morning_bonus');
    expect(morning.params.trim()).toBe('');
    expect(morning.body).toMatch(/v_coins := 40/);
    expect(morning.body).toContain(String(MORNING_COINS));
    expect(morning.body).toMatch(/ON CONFLICT \(user_id, kind, period\) DO NOTHING/);
    expect(morning.body).toMatch(/last_battle_on IS DISTINCT FROM/);
  });

  it('sells doubler time from user_gems and does not take an expiry', () => {
    const extend = finalBody('extend_coin_doubler');
    expect(extend.params).toMatch(/p_nonce TEXT/);
    expect(extend.params).not.toMatch(/p_coins|p_expires|p_hours/);
    expect(extend.body).toContain(String(DOUBLER_GEMS));
    expect(extend.body).toMatch(/gems >= 25/);
    expect(extend.body).toMatch(/INTERVAL '24 hours'/);
    expect(extend.body).toMatch(/'replay', true/);
    expect(extend.body).toMatch(/reason', 'gems'/);
  });

  it('adds a verified fight extra from the ticket, with no client amount', () => {
    const bonus = finalBody('claim_verified_fight_bonus');
    expect(bonus.params).toMatch(/p_ticket UUID/);
    expect(bonus.params).not.toMatch(/p_coins|INTEGER/);
    expect(bonus.body).toMatch(/v_ticket\.coins/);
    expect(bonus.body).toMatch(/proof_hash IS NULL/);
    expect(bonus.body).toMatch(/kind = 'fight'/);
    expect(bonus.body).toMatch(/'replay', true/);
    expect(bonus.body).not.toMatch(/p_coins_earned/);
  });

  it('is security definer with an empty search path, and anon cannot call it', () => {
    const names = [
      'claim_daily_bonus()',
      'claim_morning_bonus()',
      'extend_coin_doubler(TEXT)',
      'claim_verified_fight_bonus(UUID)',
      'my_coin_grant_purse()',
      'coin_night_terms(TIMESTAMPTZ)',
      'note_coin_battle_day(UUID)',
    ];
    for (const name of names) {
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${name.replace(/[()]/g, '\\$&')} FROM PUBLIC, anon`));
    }
    expect(sql).toMatch(/SET search_path = ''/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.timed_coin_grants FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.coin_doubler_spans FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.coin_grant_state FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.note_coin_battle_day/);
    expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.coin_night_terms/);
  });
});
