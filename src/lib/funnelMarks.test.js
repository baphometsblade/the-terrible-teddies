import { describe, expect, it } from 'vitest';
import {
  DAY2_PENDING_KEY, DAY2_SENT_KEY, DOOR_PASS_KEY, EMAIL_CONFIRM_KEY, FIRST_VISIT_KEY, LANDING_ENTER_KEY, VISIT_DAY_KEY,
  dropFunnelMarks, isConfirmLanding, markDoorPass, markEmailConfirm, markLandingEnter, noteDayTwoVisit, noteVisitDay, rememberVisitDay, takeDayTwoPending, takeMark,
} from './funnelMarks';

const mem = (seed = {}) => {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    dump: () => data,
  };
};

describe('funnel marks', () => {
  it('keeps landing, door and confirm as flags, then takes each once', () => {
    const local = mem();
    expect(markLandingEnter(local)).toBe(true);
    expect(markDoorPass(local)).toBe(true);
    expect(markEmailConfirm(local)).toBe(true);
    expect(local.getItem(LANDING_ENTER_KEY)).toBe('1');
    expect(takeMark(LANDING_ENTER_KEY, local)).toBe(true);
    expect(takeMark(LANDING_ENTER_KEY, local)).toBe(false);
    expect(takeMark(DOOR_PASS_KEY, local)).toBe(true);
    expect(takeMark(EMAIL_CONFIRM_KEY, local)).toBe(true);
  });

  it('does not mark a visit after analytics were refused, and a refusal drops what was kept', () => {
    const local = mem({ 'terrible-teddies-consent': JSON.stringify({ v: 1, analytics: false, at: 1 }) });
    expect(markEmailConfirm(local)).toBe(false);
    expect(local.getItem(EMAIL_CONFIRM_KEY)).toBeNull();
    const kept = mem();
    markLandingEnter(kept);
    markDoorPass(kept);
    kept.setItem('terrible-teddies-funnel-pending', '[]');
    dropFunnelMarks(kept);
    expect(kept.getItem(LANDING_ENTER_KEY)).toBeNull();
    expect(kept.getItem(DOOR_PASS_KEY)).toBeNull();
    expect(kept.getItem('terrible-teddies-funnel-pending')).toBeNull();
  });

  it('counts a later calendar day as a return, and never sends the day', () => {
    const local = mem();
    const first = new Date(2027, 0, 1, 22, 0, 0);
    const same = new Date(2027, 0, 1, 23, 0, 0);
    const next = new Date(2027, 0, 2, 9, 0, 0);
    rememberVisitDay(first, local);
    expect(noteVisitDay(first, local)).toEqual({ day2: false, today: '2027-01-01' });
    expect(noteVisitDay(same, local).day2).toBe(false);
    expect(noteVisitDay(next, local)).toEqual({ day2: true, today: '2027-01-02' });
    expect(noteVisitDay(next, local).day2).toBe(false);
    const later = mem();
    rememberVisitDay(first, later);
    expect(noteVisitDay(new Date(2027, 0, 3, 9, 0, 0), later).day2).toBe(false);
    const unknown = mem();
    expect(noteVisitDay(first, unknown).day2).toBe(false);
    expect(noteVisitDay(next, unknown).day2).toBe(false);
    const delayed = mem();
    rememberVisitDay(first, delayed);
    expect(delayed.getItem(FIRST_VISIT_KEY)).toBe('2027-01-01');
    expect(noteVisitDay(next, delayed).day2).toBe(true);
    rememberVisitDay(new Date(2027, 0, 4, 9, 0, 0), delayed);
    expect(delayed.getItem(FIRST_VISIT_KEY)).toBe('2027-01-01');
    const held = mem();
    rememberVisitDay(first, held);
    expect(noteDayTwoVisit(next, held)).toBe(true);
    const denied = mem({
      [FIRST_VISIT_KEY]: '2027-01-01',
      'terrible-teddies-consent': JSON.stringify({ v: 1, analytics: false, at: 1 }),
    });
    expect(noteDayTwoVisit(next, denied)).toBe(false);
    expect(denied.getItem(DAY2_PENDING_KEY)).toBeNull();
    expect(held.getItem(DAY2_PENDING_KEY)).toBe('1');
    expect(noteVisitDay(new Date(2027, 0, 3, 9, 0, 0), held).day2).toBe(false);
    expect(takeDayTwoPending(held)).toBe(true);
    expect(held.getItem(DAY2_SENT_KEY)).toBeTruthy();
    expect(takeDayTwoPending(held)).toBe(false);
    expect(local.getItem(VISIT_DAY_KEY)).toBe('2027-01-02');
    expect(local.getItem(DAY2_SENT_KEY)).toBe('2027-01-02');
  });

  it('knows a confirmation landing without keeping the tokens', () => {
    expect(isConfirmLanding('https://terribleteddies.vercel.app/#access_token=tok&type=signup')).toBe(true);
    expect(isConfirmLanding('https://terribleteddies.vercel.app/?code=abc&type=signup')).toBe(true);
    expect(isConfirmLanding('https://terribleteddies.vercel.app/#access_token=tok&type=magiclink')).toBe(false);
    expect(isConfirmLanding('https://terribleteddies.vercel.app/#access_token=tok&type=email')).toBe(false);
    expect(isConfirmLanding('https://terribleteddies.vercel.app/#access_token=tok&type=recovery')).toBe(false);
    expect(isConfirmLanding('https://terribleteddies.vercel.app/')).toBe(false);
    expect(isConfirmLanding('not a url')).toBe(false);
  });
});
