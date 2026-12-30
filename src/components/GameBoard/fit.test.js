import { describe, it, expect } from 'vitest';
import { FIELD_ROW_HEIGHT, ROW_ZOOM_MAX, ROW_ZOOM_MIN, fitRows, laneBox } from './fit';

describe('fitRows', () => {
  it('draws a full table inside the felt, at any size of felt and of text', () => {
    for (const text of [1, 1.15, 1.3]) for (let width = 250; width <= 1800; width += 47) for (let height = 170; height <= 900; height += 31) {
      const { zoom, rowH, rowW } = fitRows({ width, height, text });
      expect(rowH).toBeCloseTo(FIELD_ROW_HEIGHT * text * zoom, 5);
      if (zoom > ROW_ZOOM_MIN / text) {
        expect(2 * rowH).toBeLessThanOrEqual(height + 0.001);
        expect(rowW).toBeLessThanOrEqual(width + 0.001);
      }
      expect(zoom * text).toBeLessThanOrEqual(ROW_ZOOM_MAX + 0.001);
    }
  });

  it('grows with the felt and stops at both ends', () => {
    expect(fitRows({ width: 4000, height: 4000 }).zoom).toBe(ROW_ZOOM_MAX);
    expect(fitRows({ width: 10, height: 10 }).zoom).toBe(ROW_ZOOM_MIN);
    expect(fitRows({ width: 900, height: 500 }).zoom).toBeGreaterThan(fitRows({ width: 900, height: 300 }).zoom);
  });
});

describe('laneBox', () => {
  const geom = {
    width: 800, height: 420, rowW: 320, rowH: 150, gap: 8,
    pad: { top: 16, right: 16, bottom: 16, left: 16 },
    centre: { top: 180, bottom: 240 },
  };

  it('frames each row on its own side of the centre line', () => {
    const foe = laneBox(geom, 'opponent');
    const own = laneBox(geom, 'player');
    expect(foe.top + foe.height).toBeLessThanOrEqual(geom.centre.top);
    expect(own.top).toBeGreaterThanOrEqual(geom.centre.bottom);
    for (const lane of [foe, own]) {
      expect(lane.width).toBeGreaterThan(geom.rowW);
      expect(lane.left + lane.width / 2).toBeCloseTo(geom.width / 2, 0);
    }
  });

  it('never runs wider than the cloth, and is nothing before the cloth is measured', () => {
    const lane = laneBox({ ...geom, width: 300 }, 'player');
    expect(lane.left).toBeGreaterThanOrEqual(geom.pad.left);
    expect(lane.width).toBeLessThanOrEqual(300 - 32);
    expect(laneBox(null, 'player')).toBeNull();
  });
});
