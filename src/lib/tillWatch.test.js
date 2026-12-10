import { describe, it, expect } from 'vitest';
import {
  TILL_KEY, readTill, noteTillClosed, tillNews, tillAnnouncementDue,
  markTillAnnounced, markTillTold, TILL_OPEN_TOAST, TILL_BADGE,
  noteWanted, countWanted, wantedLine, WANT_NONE,
} from './tillWatch';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
};

describe('the gem shop\'s opening night', () => {
  it('tells nobody who never saw the shop closed', () => {
    const s = memory();
    expect(tillNews(true, s)).toBe(false);
    expect(tillAnnouncementDue(true, s)).toBe(false);
    markTillTold(s);
    expect(s.m.has(TILL_KEY)).toBe(false);
  });

  it('has no news while the till is still closed', () => {
    const s = memory();
    noteTillClosed(s);
    expect(readTill(s).closedSeen).toBe(true);
    expect(tillNews(false, s)).toBe(false);
    expect(tillAnnouncementDue(false, s)).toBe(false);
  });

  it('announces once, and badges until the Shop is opened', () => {
    const s = memory();
    noteTillClosed(s);
    expect(tillAnnouncementDue(true, s)).toBe(true);
    markTillAnnounced(s);
    expect(tillAnnouncementDue(true, s)).toBe(false);
    expect(tillNews(true, s)).toBe(true);
    markTillTold(s);
    expect(tillNews(true, s)).toBe(false);
    noteTillClosed(s);
    expect(readTill(s)).toEqual({ closedSeen: true, toasted: true, told: true, wanted: null, counted: false });
  });

  it('reads anything unreadable as never seen closed, and survives a throwing storage', () => {
    const s = memory();
    s.setItem(TILL_KEY, '{nope');
    expect(readTill(s)).toEqual({ closedSeen: false, toasted: false, told: false, wanted: null, counted: false });
    const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    expect(() => noteTillClosed(broken)).not.toThrow();
    expect(tillNews(true, broken)).toBe(false);
  });

  it('keeps the closed shop\'s pick, says whether it moved, and ignores anything not shaped like a bundle', () => {
    const s = memory();
    expect(noteWanted('gems_large', s)).toBe(true);
    expect(noteWanted('gems_large', s)).toBe(false);
    expect(readTill(s).wanted).toBe('gems_large');
    expect(noteWanted(WANT_NONE, s)).toBe(true);
    expect(readTill(s).wanted).toBe('none');
    for (const bad of ['', 'GEMS', 'gems_large!', '<script>', null, 7]) {
      expect(noteWanted(bad, s)).toBe(false);
    }
    expect(readTill(s).wanted).toBe('none');
    // The pick rides beside the opening-night flags without disturbing them.
    noteTillClosed(s);
    expect(readTill(s)).toEqual({ closedSeen: true, toasted: false, told: false, wanted: 'none', counted: false });
    s.setItem(TILL_KEY, JSON.stringify({ v: 1, wanted: 'drop table' }));
    expect(readTill(s).wanted).toBeNull();
    const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    expect(() => noteWanted('gems_small', broken)).not.toThrow();
  });

  // Whether the pick was sent is kept with it, so the line can say "counted"
  // only of a pick that was, and a pick made before analytics was allowed is
  // sent the first time it can be. It used to be dropped, and then claimed.
  it('marks a pick counted only once it is sent, and sends it once', () => {
    const s = memory();
    const sent = [];
    const refuse = (choice) => { sent.push(['refused', choice]); return false; };
    const accept = (choice) => { sent.push(['sent', choice]); return true; };
    noteWanted('gems_large', s);
    expect(readTill(s).counted).toBe(false);
    expect(countWanted('gems_large', refuse, s)).toBe(false);
    expect(readTill(s).counted).toBe(false);
    expect(countWanted('gems_large', accept, s)).toBe(true);
    expect(readTill(s)).toMatchObject({ wanted: 'gems_large', counted: true });
    expect(countWanted('gems_large', accept, s)).toBe(true);
    expect(sent).toEqual([['refused', 'gems_large'], ['sent', 'gems_large']]);
    // A new pick is a new count.
    noteWanted(WANT_NONE, s);
    expect(readTill(s)).toMatchObject({ wanted: 'none', counted: false });
    expect(countWanted('none', accept, s)).toBe(true);
    expect(sent.at(-1)).toEqual(['sent', 'none']);
    expect(countWanted('drop table', accept, s)).toBe(false);
  });

  it('reads a pick kept before counts were remembered as not counted yet', () => {
    const s = memory();
    s.setItem(TILL_KEY, JSON.stringify({ v: 1, closedSeen: true, wanted: 'gems_small' }));
    expect(readTill(s)).toMatchObject({ wanted: 'gems_small', counted: false });
  });

  it('still sends a pick the storage will not keep, and says whether it went', () => {
    const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    expect(countWanted('gems_small', () => true, broken)).toBe(true);
    expect(countWanted('gems_small', () => false, broken)).toBe(false);
  });

  it('answers a pick plainly, and claims a count only when one is made', () => {
    const bag = { label: '500 gems', price: '$9.99' };
    expect(wantedLine(bag, false)).toBe('Noted: 500 gems at $9.99. This device hears when the till opens.');
    expect(wantedLine(bag, true)).toMatch(/counted/);
    expect(wantedLine({ label: 'None of these', price: null }, false)).toMatch(/^Noted: none of these\./);
    expect(wantedLine({ label: 'None of these', price: null }, false)).not.toMatch(/counted/);
    for (const counted of [true, false]) expect(wantedLine(bag, counted)).not.toMatch(/!/);
  });

  it('speaks in the House voice: plain, no exclamation marks, short enough for one toast', () => {
    for (const text of [TILL_OPEN_TOAST.title, TILL_OPEN_TOAST.description, TILL_BADGE]) {
      expect(text).not.toMatch(/!/);
    }
    expect(TILL_OPEN_TOAST.title.length).toBeLessThanOrEqual(24);
    expect(TILL_OPEN_TOAST.description.length).toBeLessThanOrEqual(48);
    expect(TILL_BADGE.length).toBeLessThanOrEqual(10);
  });
});
