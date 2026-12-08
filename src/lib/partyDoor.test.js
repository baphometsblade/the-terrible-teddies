import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PARTY_BUTTON, PARTY_DONE, PARTY_DOOR_COINS, PARTY_KICKER, PARTY_PURSE_CAP, PARTY_QUIET, PARTY_SEE,
  brisbaneDate, cellLabel, doorWindow, lastBrisbaneMidnight, msUntilBrisbaneDate, parsePartyDoor, partyDoorStale,
  partyNight, partyOffer, partyPaid, partyShut, shiftIsoDate,
} from './partyDoor';

const openDoor = (patch = {}) => parsePartyDoor({
  ok: true,
  open: true,
  season_id: 'naughty-list',
  door_date: '2026-12-05',
  night: 5,
  nights: 37,
  coins: PARTY_DOOR_COINS,
  purse: 0,
  opened: [],
  ...patch,
});

describe('the party door', () => {
  it('ignores a closed night, a wrong coin, and a purse that does not match the opened list', () => {
    expect(parsePartyDoor(null)).toBeNull();
    expect(parsePartyDoor({ ok: true, open: false })).toBeNull();
    expect(parsePartyDoor({ ok: false, reason: 'signed_out' })).toBeNull();
    expect(openDoor({ coins: 400 })).toBeNull();
    expect(openDoor({ purse: PARTY_DOOR_COINS, opened: [] })).toBeNull();
    expect(openDoor({ purse: PARTY_PURSE_CAP + PARTY_DOOR_COINS, opened: [] })).toBeNull();
  });

  it('treats today as claimed only when the server lists that date', () => {
    expect(openDoor().claimed).toBe(false);
    const claimed = openDoor({
      purse: PARTY_DOOR_COINS,
      opened: ['2026-12-05'],
      claimed: false,
    });
    expect(claimed.claimed).toBe(true);
    expect(claimed.purse).toBe(PARTY_DOOR_COINS);
  });

  it('windows seven nights around tonight and does not invent a past door', () => {
    const door = openDoor({
      purse: PARTY_DOOR_COINS,
      opened: ['2026-12-01'],
    });
    const cells = doorWindow(door);
    expect(cells).toHaveLength(7);
    expect(cells.map((cell) => cell.night)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(cells.find((cell) => cell.night === 5).state).toBe('ready');
    expect(cells.find((cell) => cell.date === '2026-12-01')).toBeUndefined();
    const early = doorWindow(openDoor({ door_date: '2026-12-01', night: 1 }));
    expect(early[0]).toMatchObject({ night: 1, state: 'ready' });
    expect(shiftIsoDate('2026-12-05', -4)).toBe('2026-12-01');
  });

  it('stays in the house voice and names the coins the server pays', () => {
    const lines = [
      PARTY_KICKER, PARTY_BUTTON, PARTY_DONE, PARTY_SEE, PARTY_QUIET,
      partyNight(5, 37), partyOffer(PARTY_DOOR_COINS), partyPaid(PARTY_DOOR_COINS), partyShut(5, 37),
      cellLabel({ night: 4, state: 'missed' }),
    ];
    for (const line of lines) {
      expect(line, line).not.toMatch(/!/);
      expect(line, line).not.toMatch(/\d+(\.\d+)?%/);
    }
    expect(partyOffer(PARTY_DOOR_COINS)).toContain(String(PARTY_DOOR_COINS));
  });

  it('is the version the hosted database recorded, so a later push does not re-apply it', () => {
    const files = readdirSync(resolve(process.cwd(), 'supabase/migrations'))
      .filter((name) => name.includes('party_doors'));
    expect(files).toEqual(['20261205132039_party_doors.sql']);
  });

  it('rolls the door at Brisbane midnight, and treats an older night as stale', () => {
    const before = new Date('2026-12-04T13:59:00.000Z');
    const after = new Date('2026-12-04T14:00:00.000Z');
    expect(brisbaneDate(before)).toBe('2026-12-04');
    expect(brisbaneDate(after)).toBe('2026-12-05');
    expect(msUntilBrisbaneDate(before.getTime())).toBe(60_000);
    expect(msUntilBrisbaneDate(after.getTime())).toBe(24 * 60 * 60 * 1000);
    expect(partyDoorStale('2026-12-04', before)).toBe(false);
    expect(partyDoorStale('2026-12-04', after)).toBe(true);
    expect(partyDoorStale('', after)).toBe(false);
    // The boundary a read must start after to answer for tonight.
    expect(lastBrisbaneMidnight(before.getTime())).toBe(Date.parse('2026-12-03T14:00:00.000Z'));
    expect(lastBrisbaneMidnight(after.getTime())).toBe(after.getTime());
    expect(lastBrisbaneMidnight(after.getTime() + 1)).toBe(after.getTime());
  });

  it('matches the migration: fixed coins, no client date, definer, and no anon execute', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261205132039_party_doors.sql'), 'utf8');
    expect(sql).toMatch(new RegExp(`v_coins\\s+integer\\s*:=\\s*${PARTY_DOOR_COINS}`, 'i'));
    expect(sql).toMatch(/FUNCTION public\.claim_party_door\(\)/);
    expect(sql).toMatch(/FUNCTION public\.party_door_view\(\)/);
    expect(sql).toMatch(/auth\.uid\(\)/);
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path = ''/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.party_doors FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.claim_party_door\(\) FROM PUBLIC, anon/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.party_door_payload\(BOOLEAN\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/Australia\/Brisbane/);
    expect(sql).not.toMatch(/p_date|p_coins|p_day/);
  });
});
