import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PREMIUM_PASS_GEMS, SAVE_WRITES_PER_WINDOW, SAVE_WRITE_WINDOW_SECS, TILL_NOTICE, TILL_REACH } from './saveEconomy';

const migration = (name) => readFileSync(resolve(process.cwd(), 'supabase/migrations', name), 'utf8');
const sql = migration('20261215200000_server_save_economy.sql');

function body(name, from = sql) {
  const re = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${name}\\s*\\(([\\s\\S]*?)\\)\\s*RETURNS[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
    'i',
  );
  const match = re.exec(from);
  return match ? { params: match[1], body: match[2] } : null;
}

describe('server save economy migration', () => {
  it('is the migration after the coin grants', () => {
    expect(sql).toMatch(/player_save/);
    expect('20261215200000_server_save_economy.sql' > '20261215190000_server_coin_grants.sql').toBe(true);
  });

  it('clamps an upload inside put_player_save and rate-limits with the session user', () => {
    const put = body('put_player_save');
    expect(put.params).toMatch(/p_save JSONB, p_base_rev BIGINT/);
    expect(put.params).not.toMatch(/p_user/);
    expect(put.body).toMatch(/auth\.uid\(\)/);
    expect(put.body).toMatch(
      new RegExp(`consume_rate_limit\\(v_uid, 'player_save', ${SAVE_WRITES_PER_WINDOW}, ${SAVE_WRITE_WINDOW_SECS}\\)`),
    );
    expect(put.body).toMatch(/PT429/);
    expect(put.body).toMatch(/reconcile_uploaded_save\(v_uid, p_save\)/);
    expect(put.body).toMatch(/anchor_economy_wallet\(v_uid, p_save\)/);
    const limit = put.body.indexOf('consume_rate_limit');
    const write = put.body.indexOf('INSERT INTO public.player_saves');
    expect(limit).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(limit);
  });

  it('rejects economy the ledgers cannot explain and logs it', () => {
    const reconcile = body('reconcile_uploaded_save');
    expect(reconcile.params).toMatch(/p_uid UUID/);
    expect(reconcile.body).not.toMatch(/auth\.uid\(\)/);
    expect(reconcile.body).toMatch(/v_coins > v_ceiling/);
    expect(reconcile.body).toMatch(/v_life > v_base_life \+ v_room/);
    expect(reconcile.body).toMatch(/v_dropped := true/);
    expect(reconcile.body).toMatch(/economy_stamp_ms/);
    expect(reconcile.body).toMatch(/economyMac/);
    expect(reconcile.body).toMatch(/economyRev/);
    expect(reconcile.body).toMatch(/economy_log\(p_uid, 'economy'/);
    expect(reconcile.body).toMatch(/economy_log\(p_uid, 'integrity'/);
    expect(reconcile.body).toMatch(/economy_log\(p_uid, 'replay'/);
    expect(reconcile.body).toMatch(/economy_log\(p_uid, 'timestamp'/);
    expect(sql).toContain(TILL_NOTICE);
  });

  it('keeps the HMAC key and the tamper log off the client', () => {
    expect(sql).toMatch(/hmac/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.economy_mac_key FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.economy_wallet FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.save_tamper_log FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/SET search_path = ''/);
    expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.economy_hmac/);
    expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.reconcile_uploaded_save/);
    expect(sql).not.toMatch(/GRANT SELECT ON TABLE public\.economy_mac_key/);
    for (const key of ['rating', 'pvpRating', 'ladderRating', 'mmr']) {
      expect(sql).toContain(`'${key}'`);
    }
  });

  it('credits daily and morning coins onto players.coins once', () => {
    const trigger = body('economy_credit_timed_grant');
    expect(trigger.body).toMatch(/NEW\.kind NOT IN \('daily', 'morning'\)/);
    expect(trigger.body).toMatch(/coins = LEAST\(2000000000, COALESCE\(coins, 0\) \+ LEAST\(NEW\.coins, 2000\)\)/);
    expect(trigger.body).not.toMatch(/auth\.uid\(\)/);
    expect(sql).toMatch(/CREATE CONSTRAINT TRIGGER economy_credit_timed_grant/);
    expect(sql).toMatch(/AFTER INSERT ON public\.timed_coin_grants/);
    expect(sql).toMatch(/DEFERRABLE INITIALLY DEFERRED/);
  });
});

// What the database does with it is checked on a real Postgres, by
// scripts/check-migrations.sh.
describe('save allowance migration', () => {
  const allowance = migration('20261222120000_save_allowance.sql');

  it('allows a day what the game trusts between two uploads', () => {
    const caps = JSON.parse(/'(\{[\s\S]*?\})'::jsonb/.exec(body('economy_allowance', allowance).body)[1]);
    const { doublerMs, ...amounts } = TILL_REACH;
    expect(caps).toMatchObject(amounts);
    expect(caps.doublerDays * 86_400_000).toBe(doublerMs);
    expect(caps.passGems).toBe(PREMIUM_PASS_GEMS);
  });

  it('changes nothing else in the two functions it writes again', () => {
    const put = body('put_player_save', allowance).body.replace('economy_take_upload', 'reconcile_uploaded_save');
    expect(put).toBe(body('put_player_save').body);
    const get = body('get_player_save', allowance).body.replace(/,\n\s*'gems_settled', true,\n\s*'writes', .*/, '');
    expect(get).toBe(body('get_player_save').body);
  });

  it('adds nothing a client can call', () => {
    const granted = [...allowance.matchAll(/GRANT EXECUTE ON FUNCTION public\.(\w+)/g)].map((m) => m[1]);
    expect(granted.sort()).toEqual(['get_player_save', 'put_player_save']);
    const made = [...allowance.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)/g)].map((m) => m[1]);
    expect(made).toHaveLength(9);
    for (const name of made) {
      expect(allowance).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\([^\\n]*FROM PUBLIC, anon`));
    }
  });
});
