import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261215120000_ladder_ghost_replay.sql'),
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

describe('ladder ghost replay migration', () => {
  it('keeps the attested path, with the old caps, for a client that locked nothing', () => {
    const report = bodyOf('report_ladder_result');
    const book = bodyOf('ladder_book_result');
    expect(report).toBeTruthy();
    expect(book).toBeTruthy();
    expect(report.params).toMatch(/p_won BOOLEAN/);
    expect(report.params).toMatch(/p_forfeit BOOLEAN/);
    expect(report.params).not.toMatch(/p_rating|p_delta/);
    expect(report.body).toMatch(/TODO\(ladder-legacy\)/);
    expect(report.body).toMatch(/auth\.uid\(\)/);
    const legacy = report.body.indexOf('TODO(ladder-legacy)');
    const attested = report.body.indexOf('ladder_book_result(v_uid, p_match_id, COALESCE(p_won, false)');
    expect(legacy).toBeGreaterThan(-1);
    expect(attested).toBeGreaterThan(legacy);
    expect(book.body).toMatch(/INTERVAL '15 seconds'/);
    expect(book.body).toMatch(/COALESCE\(v_attested, 0\) >= 24/);
    expect(book.body).toMatch(/social_rate_limit\('social_result'\)/);
    expect(book.body).toMatch(/ladder_delta\(/);
    expect(book.body).toMatch(/ladder_grant\(/);
    const issue = bodyOf('issue_reward_ticket');
    expect(issue.body).toMatch(/'house', 'practice', 'ladder'/);
  });

  it('pays a locked deal only from the replay, and a forfeit only as one loss', () => {
    const report = bodyOf('report_ladder_result');
    const pay = bodyOf('apply_verified_house_reward');
    const unverified = report.body.indexOf("'unverified'");
    const forfeit = report.body.indexOf('ladder_book_result(v_uid, p_match_id, false, true)');
    const reported = report.body.indexOf("v_match.status = 'reported'");
    expect(reported).toBeGreaterThan(-1);
    expect(reported).toBeLessThan(forfeit);
    expect(forfeit).toBeLessThan(unverified);
    expect(report.body).not.toMatch(/ladder_grant/);
    const proof = pay.body.indexOf('v_ticket.proof_hash IS NOT NULL OR v_ticket.redeemed_at IS NOT NULL');
    const booked = pay.body.indexOf('ladder_book_result');
    expect(proof).toBeGreaterThan(-1);
    expect(booked).toBeGreaterThan(proof);
    expect(pay.body.match(/ladder_book_result/g)).toHaveLength(1);
    expect(pay.body).not.toMatch(/ladder_grant/);
    expect(pay.body).toMatch(/coins = COALESCE\(coins, 0\) \+ v_coins/);
    const ladderReturn = pay.body.indexOf('RETURN v_book');
    const till = pay.body.indexOf('coins = COALESCE(coins, 0) + v_coins');
    expect(ladderReturn).toBeGreaterThan(-1);
    expect(till).toBeGreaterThan(ladderReturn);
  });

  it('prunes closed receipts after 30 days and open tickets after 2, and keeps a live receipt', () => {
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION private\.prune_reward_tickets\(\)/);
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path = ''/);
    const prune = sql.slice(sql.indexOf('FUNCTION private.prune_reward_tickets'));
    expect(prune).toMatch(/INTERVAL '30 days'/);
    expect(prune).toMatch(/INTERVAL '2 days'/);
    expect(prune).toMatch(/proof_hash IS NOT NULL/);
    expect(prune).toMatch(/t\.won IS NOT NULL/);
    const keep = prune.indexOf('Receipt still inside the repeat-lookup window');
    const del = prune.indexOf('DELETE FROM public.reward_tickets');
    expect(keep).toBeGreaterThan(del);
    expect(sql).toMatch(/cron\.unschedule\(v_jobid\)/);
    expect(sql).toMatch(/'reward-ticket-prune'/);
    expect(sql.indexOf('cron.unschedule(v_jobid)')).toBeLessThan(sql.indexOf("'reward-ticket-prune',\n    '40 4 * * *'"));
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION private\.prune_reward_tickets\(\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.ladder_book_result\(UUID, UUID, BOOLEAN, BOOLEAN\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.ladder_book_result\(UUID, UUID, BOOLEAN, BOOLEAN\) TO service_role/);
    expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.ladder_book_result\(UUID, UUID, BOOLEAN, BOOLEAN\) TO authenticated/);
  });
});
