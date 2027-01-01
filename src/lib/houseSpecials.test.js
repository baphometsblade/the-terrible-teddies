import { describe, expect, it } from 'vitest';
import {
  SPECIAL_PICK, SPECIAL_POOL, parseSpecialBoard, parseSpecialClaim, specialProgress,
  specialsForWeek, utcWeekKey,
} from './houseSpecials';

describe('House Specials', () => {
  it('names an ISO week in UTC', () => {
    expect(utcWeekKey(new Date('2026-12-28T00:00:00Z'))).toBe('2026-W53');
    expect(utcWeekKey(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
    expect(utcWeekKey(new Date('2027-01-04T00:00:00Z'))).toBe('2027-W01');
  });

  it('posts three distinct specials from the pool', () => {
    const rows = specialsForWeek('2026-W53');
    expect(rows).toHaveLength(SPECIAL_PICK);
    expect(new Set(rows.map((row) => row.id)).size).toBe(SPECIAL_PICK);
    for (const row of rows) expect(SPECIAL_POOL).toContainEqual(row);
    expect(specialsForWeek('2026-W53').map((row) => row.id)).toEqual(rows.map((row) => row.id));
  });

  it('reads progress only for a known stat', () => {
    expect(specialProgress('sits', { sits: 4 })).toBe(4);
    expect(specialProgress('nope', { sits: 4 })).toBe(0);
  });

  it('refuses a board the house did not post', () => {
    const week = '2026-W53';
    const rows = SPECIAL_POOL.slice(0, 3).map((row) => ({
      ...row, progress: 1, claimed: false,
    }));
    expect(parseSpecialBoard({ ok: true, week, rows })?.rows).toHaveLength(3);
    expect(parseSpecialBoard({ ok: true, week, rows: rows.map((row) => ({ ...row, coins: 999 })) })).toBeNull();
    expect(parseSpecialClaim({ ok: true, id: 'sits-3', week, coins: 80, replay: false })?.coins).toBe(80);
    expect(parseSpecialClaim({ ok: true, id: 'sits-3', week, coins: 9999 })).toBeNull();
  });
});
