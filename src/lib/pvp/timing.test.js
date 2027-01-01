import { describe, expect, it } from 'vitest';
import { latestFunction, migrations, sourceOf } from '../migrationSql.js';
import {
  INVITE_TTL_MS, LIVE_POLL_MS, POLL_MS, QUEUE_HIDDEN_POLL_MS, QUEUE_LIVE_POLL_MS, QUEUE_POLL_MS, STOOL_STALE_MS, WINDOW_EVERY_MS, pollDelay,
} from './timing.js';

describe('pollDelay', () => {
  it('asks nothing from a hidden tab that is seated or doing nothing', () => {
    expect(pollDelay({ inMatch: true, live: true, hidden: true })).toBeNull();
    expect(pollDelay({ inMatch: true, queued: true, hidden: true })).toBeNull();
    expect(pollDelay({ hidden: true })).toBeNull();
  });

  // The bar gives a stool to nobody it has not heard from (seen_at), and a tab
  // that is only hidden is somebody. A browser lets a tab hidden for a while run
  // its timers once a minute, on the minute: a wait of a whole minute would miss
  // every other one.
  it('keeps a hidden tab on its stool with a word about once a minute', () => {
    expect(pollDelay({ queued: true, hidden: true })).toBe(QUEUE_HIDDEN_POLL_MS);
    expect(pollDelay({ queued: true, live: true, hidden: true })).toBe(QUEUE_HIDDEN_POLL_MS);
    expect(QUEUE_HIDDEN_POLL_MS).toBeGreaterThanOrEqual(45_000);
    expect(QUEUE_HIDDEN_POLL_MS).toBeLessThan(60_000);
  });

  it('leaves room for four late minutes before the database calls the stool empty', () => {
    const stale = /seen_at\s*(?:<|>=)\s*pg_catalog\.now\(\)\s*-\s*INTERVAL '(\d+) minutes'/g;
    const minutes = (sql) => [...sql.matchAll(stale)].map((match) => Number(match[1]) * 60_000);
    expect(minutes(latestFunction('pvp_claim_pairs').body)).toEqual([STOOL_STALE_MS]);
    // pvp_timeout_due lives in the private schema, which latestFunction does not read.
    const due = migrations().filter(({ sql }) => /FUNCTION private\.pvp_timeout_due\(\)\s+RETURNS/.test(sql)).at(-1).sql;
    expect(minutes(due.slice(due.indexOf('FUNCTION private.pvp_timeout_due()')))).toEqual([STOOL_STALE_MS]);
    expect(minutes(sourceOf('supabase/ops/pub_brawl_schedule.sql'))).toEqual([STOOL_STALE_MS]);
    expect(STOOL_STALE_MS).toBeGreaterThanOrEqual(4 * 60_000);
  });

  it('lets an invite sit for half an hour, the same as the SQL', () => {
    const ttl = /created_at\s*<\s*pg_catalog\.now\(\)\s*-\s*INTERVAL '(\d+) minutes'/;
    expect(Number(ttl.exec(latestFunction('pvp_invite_get').body)[1]) * 60_000).toBe(INVITE_TTL_MS);
    expect(INVITE_TTL_MS).toBe(30 * 60_000);
  });

  it('polls the queue slowly with the socket up, faster without it, and never at the old 750 ms', () => {
    expect(pollDelay({ queued: true, live: true })).toBe(QUEUE_LIVE_POLL_MS);
    expect(pollDelay({ queued: true, live: false })).toBe(QUEUE_POLL_MS);
    expect(QUEUE_POLL_MS).toBeGreaterThanOrEqual(3_000);
    expect(QUEUE_LIVE_POLL_MS).toBeGreaterThanOrEqual(QUEUE_POLL_MS);
  });

  it('still drives the matchmaker once per rating-window step while the socket carries the match', () => {
    expect(QUEUE_LIVE_POLL_MS).toBeLessThanOrEqual(WINDOW_EVERY_MS);
  });

  it('keeps the in-match schedule: a safety-net sync with the socket, the fast poll without', () => {
    expect(pollDelay({ inMatch: true, live: true })).toBe(LIVE_POLL_MS);
    expect(pollDelay({ inMatch: true, live: false })).toBe(POLL_MS);
  });

  it('a seat in a match is not also a queued seat', () => {
    expect(pollDelay({ inMatch: true, queued: true, live: true })).toBe(LIVE_POLL_MS);
  });

  it('cuts a waiting stool from 80 calls a minute to at most 20, and 12 with the socket', () => {
    const perMinute = (ms) => 60_000 / ms;
    expect(perMinute(POLL_MS)).toBe(80);
    expect(perMinute(pollDelay({ queued: true }))).toBeLessThanOrEqual(20);
    expect(perMinute(pollDelay({ queued: true, live: true }))).toBeLessThanOrEqual(12);
  });
});
