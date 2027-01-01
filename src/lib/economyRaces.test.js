// The race fixes live in two migrations. These pins fail if a later edit
// puts the cap back on a path a parallel first-call can skip, or lets a
// client pass its own limit into the helper that actually counts. The pack
// opening has been written again since, so it is read where it was last defined.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { latestFunction } from './migrationSql';

const rateSql = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261205191000_atomic_rate_limits.sql'),
  'utf8',
);
const storeSql = readFileSync(resolve(process.cwd(), 'src/stores/gameStore.js'), 'utf8');
const spendSql = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261205191100_pack_spend_races.sql'),
  'utf8',
);

const bodyOf = (sql, name) => {
  const re = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${name}\\s*\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
    'i',
  );
  const found = re.exec(sql);
  return found ? found[1] : '';
};

describe('atomic rate limits', () => {
  it('locks the missing row before anyone is allowed through', () => {
    const body = bodyOf(rateSql, 'consume_rate_limit');
    expect(body).toMatch(/pg_advisory_xact_lock/);
    const lockAt = body.indexOf('pg_advisory_xact_lock');
    const readAt = body.indexOf('FROM public.rate_limits');
    expect(lockAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(lockAt);
    expect(body).not.toMatch(/ON CONFLICT \(user_id, action_type\) DO UPDATE\s+SET request_count = public\.rate_limits\.request_count \+ 1/);
    expect(body).toMatch(/v_count >= p_max/);
    expect(body).toMatch(/clock_timestamp\(\)/);
    expect(body).not.toMatch(/window_start = pg_catalog\.now\(\)/);
    expect(rateSql).toMatch(/FUNCTION public\.consume_rate_limit\([\s\S]*?SET search_path = ''/);
  });

  it('keeps the checkout window on the server, inside check_rate_limit', () => {
    const body = bodyOf(rateSql, 'check_rate_limit');
    expect(body).toMatch(/CASE\s+p_action_type/);
    expect(body).toMatch(/WHEN 'checkout'/);
    expect(body).toMatch(/WHEN 'pack_open'/);
    expect(body).toMatch(/WHEN 'convenience'/);
    expect(body).toMatch(/consume_rate_limit\(v_uid, p_action_type, v_max, v_window\)/);
    expect(body).not.toMatch(/p_max_requests|p_window_seconds/);
  });

  it('does not grant the helper that trusts a user id', () => {
    expect(rateSql).toMatch(
      /REVOKE ALL ON FUNCTION public\.consume_rate_limit\(UUID, TEXT, INTEGER, INTEGER\) FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(rateSql).toMatch(
      /REVOKE ALL ON FUNCTION public\.consume_push_hour\(UUID\) FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(rateSql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.consume_rate_limit/);
    expect(rateSql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.consume_push_hour/);
  });

  it('counts a push before the debounce can be skipped', () => {
    const body = bodyOf(rateSql, 'push_enqueue');
    const lockAt = body.indexOf("hashtext('push-hour')");
    const debounceAt = body.indexOf('FROM public.push_debounce');
    expect(lockAt).toBeGreaterThan(-1);
    expect(debounceAt).toBeGreaterThan(lockAt);
    expect(body).toMatch(/consume_push_hour\(p_user\)/);
    expect(body).not.toMatch(/SET sent = sent \+ 1/);
  });
});

describe('pack and gem races', () => {
  it('replays a pack nonce only after the lock', () => {
    const body = latestFunction('settle_pack_open').body;
    const lockAt = body.indexOf('pg_advisory_xact_lock');
    const readAt = body.indexOf('FROM public.pack_receipts');
    expect(lockAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(lockAt);
    expect(body).toMatch(/pack_pick_card/);
    expect(body).toMatch(/FOR UPDATE/);
    expect(body).not.toMatch(/p_cards|integer\[\]/i);
  });

  it('charges a shortcut once, under the cap, without crossing zero', () => {
    const body = bodyOf(spendSql, 'buy_convenience');
    const capAt = body.indexOf('FROM public.convenience_uses');
    const debitAt = body.indexOf('UPDATE public.user_gems');
    expect(capAt).toBeGreaterThan(-1);
    expect(debitAt).toBeGreaterThan(capAt);
    expect(body).toMatch(/FOR UPDATE/);
    expect(body).toMatch(/gems >= v_price/);
    expect(body).toMatch(/pg_advisory_xact_lock/);
    expect(body).not.toMatch(/withdraw|cash_out|payout/i);
  });

  it('collapses a retried binder win before it spends the rate limit', () => {
    const body = bodyOf(spendSql, 'record_pack_win');
    const guard = body.indexOf('IF v_marked IS NOT NULL AND v_marked > pg_catalog.clock_timestamp()');
    const back = body.indexOf('RETURN;', guard);
    const limitAt = body.indexOf("check_rate_limit('pack_win')");
    expect(guard).toBeGreaterThan(-1);
    expect(back).toBeGreaterThan(guard);
    expect(limitAt).toBeGreaterThan(back);
    expect(spendSql).toMatch(/ADD COLUMN IF NOT EXISTS win_marked_at TIMESTAMPTZ/);
  });

  it('uses one receipt lock and will not replay a pack as a shortcut', () => {
    const pack = latestFunction('settle_pack_open').body;
    const shortcut = bodyOf(spendSql, 'buy_convenience');
    const key = "hashtext('receipt:' || v_uid::text)";
    expect(pack).toContain(key);
    expect(shortcut).toContain(key);
    expect(pack).toMatch(/v_kind = 'shortcut'/);
    expect(shortcut).toMatch(/v_kind = 'pack'/);
    expect(pack).toMatch(/'pity', v_pity/);
    expect(spendSql).toMatch(/ADD COLUMN IF NOT EXISTS pity INTEGER/);
  });

  it('counts a rolling day of pack opens under one lock per account', () => {
    const pack = latestFunction('settle_pack_open').body;
    const lockAt = pack.indexOf("hashtext('pack-day:' || v_uid::text)");
    const countAt = pack.indexOf("INTERVAL '24 hours'");
    const insertAt = pack.indexOf('INSERT INTO public.pack_receipts');
    expect(lockAt).toBeGreaterThan(-1);
    expect(countAt).toBeGreaterThan(lockAt);
    expect(insertAt).toBeGreaterThan(countAt);
  });

  it('gives every pack open its own nonce and does not apply one twice', () => {
    expect(storeSql).toMatch(/pack-\$\{Date\.now\(\)\.toString\(36\)\}-\$\{Math\.random\(\)/);
    expect(storeSql).toMatch(/appliedPackNonces/);
    expect(storeSql).toMatch(/receipt\.replay && appliedPackNonces\.has\(nonce\)/);
  });
});
