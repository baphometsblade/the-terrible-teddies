import { describe, expect, it } from 'vitest';
import { DOOR_DUE, DOOR_KICKER, DOOR_UNKNOWN, doorClock } from '@/lib/seasonDoorCopy';
import { FLOOR_DUE, FLOOR_KICKER, floorClock } from '@/lib/seasonFloorCopy';
import { seasonTease } from './seasonTease';

describe('seasonTease', () => {
  it('says nothing without a name', () => {
    expect(seasonTease({ name: '', upcoming: false, clock: '1d 2h' })).toBe('');
  });

  it('counts a shut door from the clock it was given, and does not post odds', () => {
    const line = seasonTease({ name: 'The Naughty List', upcoming: true, clock: '3d 14h' });
    expect(line).toBe(`${DOOR_KICKER}. The Naughty List. ${doorClock('3d 14h')}`);
    expect(line).not.toMatch(/%|odds/i);
  });

  it('says the door is due without opening anything', () => {
    expect(seasonTease({ name: 'The Naughty List', upcoming: true, clock: '' }))
      .toBe(`${DOOR_KICKER}. The Naughty List. ${DOOR_DUE}`);
  });

  it('says when the server has not given a time', () => {
    expect(seasonTease({ name: 'The Naughty List', upcoming: true, clock: null }))
      .toContain(DOOR_UNKNOWN);
  });

  it('counts an open season down, and a preview stays a costume', () => {
    expect(seasonTease({ name: 'The Naughty List', upcoming: false, clock: '32d 4h' }))
      .toBe(`${FLOOR_KICKER}. The Naughty List. ${floorClock('32d 4h')}`);
    expect(seasonTease({ name: 'The Naughty List', upcoming: false, preview: true, clock: '32d 4h' }))
      .toBe('Limited. The Naughty List. Preview. Packs still wait for the server.');
    expect(seasonTease({ name: 'The Naughty List', upcoming: false, clock: '' }))
      .toContain(FLOOR_DUE);
  });
});
