import { describe, expect, it } from 'vitest';
import { authFitHeight } from './authFit';

// Measured on the sign-in screen with the cookie bar up.
describe('authFitHeight', () => {
  it('ends the frame in the gap above Forgot password at 320x568', () => {
    const rects = [{ top: 208, bottom: 256 }, { top: 301, bottom: 349 }, { top: 357, bottom: 401 }, { top: 417, bottom: 465 }];
    expect(authFitHeight(0, 390, rects)).toBe(351);
  });

  it('ends the frame above Sign In at 390x664', () => {
    const rects = [{ top: 365, bottom: 413 }, { top: 421, bottom: 465 }, { top: 481, bottom: 529 }, { top: 481, bottom: 529 }];
    expect(authFitHeight(0, 506, rects)).toBe(475);
  });

  it('ends the frame above Play a hand first at 390x844', () => {
    const rects = [{ top: 591, bottom: 639 }, { top: 651, bottom: 699 }];
    expect(authFitHeight(0, 686, rects)).toBe(645);
  });

  it('leaves the frame alone when its edge falls in a gap', () => {
    const rects = [{ top: 413, bottom: 457 }, { top: 473, bottom: 521 }];
    expect(authFitHeight(0, 462, rects)).toBeNull();
  });

  it('leaves the frame alone when every control is above the edge', () => {
    expect(authFitHeight(0, 798, [{ top: 687, bottom: 735 }])).toBeNull();
  });

  it('ignores hidden controls and never shrinks the frame below 160px', () => {
    expect(authFitHeight(0, 390, [{ top: 0, bottom: 0 }])).toBeNull();
    expect(authFitHeight(0, 390, [{ top: 120, bottom: 400 }])).toBeNull();
  });
});
