import { describe, it, expect } from 'vitest';
import { menuRows, neighborInRows } from './menuKeys';
import { MENU_GROUPS } from './menuLines';

// The menu's own groups: two of four and a row of three.
const groups = MENU_GROUPS.map((g) => ({ count: g.tiles.length, columns: g.columns, half: !g.quiet }));
const PHONE = [[0, 1], [2, 3], [4, 5], [6, 7], [8, 9, 10]];
const WIDE = [[0, 1, 4, 5], [2, 3, 6, 7], [8, 9, 10]];

describe('the rows the menu draws', () => {
  it('stacks the groups on a phone, and stands the first two side by side from md', () => {
    expect(menuRows(groups, false)).toEqual(PHONE);
    expect(menuRows(groups, true)).toEqual(WIDE);
  });

  it('holds every tile exactly once, whichever way it is drawn', () => {
    for (const wide of [true, false]) {
      expect(menuRows(groups, wide).flat().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }
  });

  it('gives a half with nothing beside it rows of its own', () => {
    const half = { count: 2, columns: 2, half: true };
    expect(menuRows([half, { count: 1, columns: 1, half: false }, half], true)).toEqual([[0, 1], [2], [3, 4]]);
    expect(menuRows([half, half, half], true)).toEqual([[0, 1, 2, 3], [4, 5]]);
  });
});

describe('menu arrow keys', () => {
  it('moves across and down on a phone, and stops at the edge', () => {
    expect(neighborInRows(PHONE, 0, 'ArrowRight')).toBe(1);
    expect(neighborInRows(PHONE, 1, 'ArrowLeft')).toBe(0);
    expect(neighborInRows(PHONE, 0, 'ArrowLeft')).toBeNull();
    expect(neighborInRows(PHONE, 1, 'ArrowRight')).toBeNull();
    expect(neighborInRows(PHONE, 0, 'ArrowUp')).toBeNull();
    expect(neighborInRows(PHONE, 1, 'ArrowDown')).toBe(3);
    // Out of one group and into the next.
    expect(neighborInRows(PHONE, 3, 'ArrowDown')).toBe(5);
    expect(neighborInRows(PHONE, 10, 'ArrowRight')).toBeNull();
    expect(neighborInRows(PHONE, 9, 'ArrowDown')).toBeNull();
  });

  it('crosses from one group to the one beside it from md', () => {
    expect(neighborInRows(WIDE, 1, 'ArrowRight')).toBe(4);
    expect(neighborInRows(WIDE, 4, 'ArrowLeft')).toBe(1);
    expect(neighborInRows(WIDE, 5, 'ArrowRight')).toBeNull();
    expect(neighborInRows(WIDE, 4, 'ArrowDown')).toBe(6);
  });

  it('goes to the tile underneath when the rows are not the same length', () => {
    expect([2, 3, 6, 7].map((i) => neighborInRows(WIDE, i, 'ArrowDown'))).toEqual([8, 9, 9, 10]);
    expect([8, 9, 10].map((i) => neighborInRows(WIDE, i, 'ArrowUp'))).toEqual([2, 6, 7]);
    expect([6, 7].map((i) => neighborInRows(PHONE, i, 'ArrowDown'))).toEqual([8, 10]);
    expect([8, 9, 10].map((i) => neighborInRows(PHONE, i, 'ArrowUp'))).toEqual([6, 7, 7]);
  });

  it('ignores anything that is not an arrow, and a tile that is not there', () => {
    expect(neighborInRows(PHONE, 0, 'Enter')).toBeNull();
    expect(neighborInRows(WIDE, 0, 'Tab')).toBeNull();
    expect(neighborInRows(PHONE, -1, 'ArrowRight')).toBeNull();
    expect(neighborInRows(PHONE, 11, 'ArrowLeft')).toBeNull();
    expect(neighborInRows([], 0, 'ArrowRight')).toBeNull();
  });
});
