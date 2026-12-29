import { describe, expect, it } from 'vitest';
import {
  FLOOR_BUTTON, FLOOR_DUE, FLOOR_KICKER, closesLine, floorClock, floorPacks, floorProgress, ownedOf, weightLine,
} from './seasonFloorCopy';
import { BUNDLED_SEASONS } from '@/data/seasonsCatalog';

describe('the live season floor', () => {
  const lines = [
    FLOOR_KICKER,
    FLOOR_BUTTON,
    FLOOR_DUE,
    floorClock('33d 22h'),
    floorProgress(4, 10),
    floorProgress(10, 10),
    weightLine(3),
    floorPacks(3),
    floorPacks(1),
    closesLine('2027-01-06T14:00:00.000Z', { timeZone: 'Australia/Brisbane', locale: 'en-US' }),
  ];

  it('stays in the house voice and does not invent a drop rate', () => {
    for (const line of lines) {
      expect(line, line).not.toMatch(/!/);
      expect(line, line).not.toMatch(/\d+(\.\d+)?%/);
    }
  });

  // The heading beside it is the season's name: a button that repeats it does
  // not say what a press does.
  it('says what the button does, not the name over it again', () => {
    for (const season of BUNDLED_SEASONS) expect(FLOOR_BUTTON.toLowerCase()).not.toBe(season.name.toLowerCase());
    expect(FLOOR_BUTTON).toMatch(/^(See|Meet|Read|Look)\b/);
  });

  it('counts the list from the cards actually held', () => {
    expect(floorClock('')).toBe('');
    expect(floorClock('33d 22h')).toBe('Leaves in 33d 22h');
    expect(floorProgress(0, 10)).toBe('0 of 10 on your list.');
    expect(floorProgress(10, 10)).toBe('All 10 are on your list.');
    expect(floorProgress(0, 0)).toBe('');
    expect(ownedOf(['xm-santa', 'xm-desk'], ['xm-desk', 190])).toBe(1);
    expect(ownedOf([20], [20])).toBe(1);
  });

  it('says the boost in words taken from the server, and nothing when there is none', () => {
    expect(weightLine(1)).toBe('');
    expect(weightLine(3)).toContain('three times');
    expect(weightLine(3)).toContain('rarity odds do not move');
    expect(weightLine(2)).toContain('twice');
    expect(weightLine(12)).toContain('12 times');
    expect(floorPacks(3)).toContain('same weight');
    expect(floorPacks(1)).toContain('same odds');
    expect(floorPacks(1)).not.toContain('times');
  });

  it('closes at the server end, in the clock it is given', () => {
    const line = closesLine('2027-01-06T14:00:00.000Z', { timeZone: 'Australia/Brisbane', locale: 'en-US' });
    expect(line).toContain('Jan 7');
    expect(line).toContain('12:00');
    expect(line.startsWith('Closes ')).toBe(true);
    expect(closesLine('')).toBe('');
  });
});
