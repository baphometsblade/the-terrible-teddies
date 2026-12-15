import { describe, expect, it } from 'vitest';
import { handNameStripStyle } from './handNameStrip';

describe('handNameStripStyle', () => {
  it('uses the whole visible slice, where the old strip gave up 8px', () => {
    expect(handNameStripStyle(74).width).toBe(74); // 320x568, nine cards
    expect(handNameStripStyle(52).width).toBe(52); // 390x844, nine cards
  });

  it('never goes under 44px', () => {
    expect(handNameStripStyle(30).width).toBe(44);
  });

  it('steps the type down only when the slice is narrow', () => {
    expect(handNameStripStyle(52).fontSize).toBe(8.5);
    expect(handNameStripStyle(74).fontSize).toBe(10);
    expect(handNameStripStyle(60).fontSize).toBe(10);
  });
});
