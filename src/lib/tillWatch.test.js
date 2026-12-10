import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  TILL_KEY, readTill, noteTillClosed, tillNews, tillAnnouncementDue,
  markTillAnnounced, markTillTold, TILL_OPEN_TOAST, TILL_BADGE,
  noteWanted, countWanted, wantedLine, WANT_NONE, resetPickSendsForTests,
} from './tillWatch';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
};

// countWanted's `send`, as analytics answers it: refused (product analytics
// off, or not allowed), taken by a loaded SDK (onSent at once), or queued
// until the SDK loads (onSent when `land` hands it over, if ever).
const refuse = () => false;
const deliver = (_choice, onSent) => { onSent(); return true; };
const queue = () => {
  const held = [];
  const send = (choice, onSent) => { held.push(onSent); send.sent.push(choice); return true; };
  send.sent = [];
  send.land = () => { for (const onSent of held.splice(0)) onSent(); };
  send.landOne = () => held.shift()();
  return send;
};

beforeEach(() => resetPickSendsForTests());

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
    const refusing = (choice) => { sent.push(['refused', choice]); return refuse(); };
    const accept = (choice, onSent) => { sent.push(['sent', choice]); return deliver(choice, onSent); };
    noteWanted('gems_large', s);
    expect(readTill(s).counted).toBe(false);
    expect(countWanted('gems_large', refusing, undefined, s)).toBe(false);
    expect(readTill(s).counted).toBe(false);
    expect(countWanted('gems_large', accept, undefined, s)).toBe(true);
    expect(readTill(s)).toMatchObject({ wanted: 'gems_large', counted: true });
    expect(countWanted('gems_large', accept, undefined, s)).toBe(true);
    expect(sent).toEqual([['refused', 'gems_large'], ['sent', 'gems_large']]);
    // A new pick is a new count.
    noteWanted(WANT_NONE, s);
    expect(readTill(s)).toMatchObject({ wanted: 'none', counted: false });
    expect(countWanted('none', accept, undefined, s)).toBe(true);
    expect(sent.at(-1)).toEqual(['sent', 'none']);
    expect(countWanted('drop table', accept, undefined, s)).toBe(false);
  });

  // Analytics holds an event until its SDK has loaded, which may be never:
  // no key, a chunk that will not load, a tab closed first. Handing a pick
  // over is not counting it. It used to be marked counted on the hand-over,
  // and the line claimed a count PostHog never got.
  it('counts a queued pick only once analytics has it, and marks only the pick still kept', () => {
    const s = memory();
    const send = queue();
    const heard = [];
    const hear = (choice) => heard.push(choice);
    noteWanted('gems_large', s);
    expect(countWanted('gems_large', send, hear, s)).toBe(false);
    expect(readTill(s).counted).toBe(false);
    expect(heard).toEqual([]);
    send.land();
    expect(readTill(s)).toMatchObject({ wanted: 'gems_large', counted: true });
    expect(heard).toEqual(['gems_large']);

    // A pick that lands after the player moved on marks nothing; the one
    // kept is marked when it lands.
    noteWanted('gems_small', s);
    expect(countWanted('gems_small', send, hear, s)).toBe(false);
    noteWanted(WANT_NONE, s);
    expect(countWanted('none', send, hear, s)).toBe(false);
    send.landOne();
    expect(readTill(s)).toMatchObject({ wanted: 'none', counted: false });
    expect(heard).toEqual(['gems_large', 'gems_small']);
    send.landOne();
    expect(readTill(s)).toMatchObject({ wanted: 'none', counted: true });
    expect(heard).toEqual(['gems_large', 'gems_small', 'none']);
  });

  // The poll's mount and the Shop's both send a kept pick that is not
  // counted, and a queued one is not counted until it lands.
  it('sends a pick on its way once, whoever asks, and tells each of them when it lands', () => {
    const s = memory();
    const send = queue();
    const first = vi.fn();
    const second = vi.fn();
    noteWanted('gems_huge', s);
    expect(countWanted('gems_huge', send, first, s)).toBe(false);
    expect(countWanted('gems_huge', send, second, s)).toBe(false);
    expect(countWanted('gems_huge', send, undefined, s)).toBe(false);
    expect(send.sent).toEqual(['gems_huge']);
    send.land();
    expect(first).toHaveBeenCalledWith('gems_huge');
    expect(second).toHaveBeenCalledWith('gems_huge');
    expect(countWanted('gems_huge', send, undefined, s)).toBe(true);
    expect(send.sent).toEqual(['gems_huge']);

    // One that analytics refused is not on its way: it goes when it can.
    noteWanted('gems_mega', s);
    expect(countWanted('gems_mega', refuse, undefined, s)).toBe(false);
    expect(countWanted('gems_mega', send, undefined, s)).toBe(false);
    expect(send.sent).toEqual(['gems_huge', 'gems_mega']);
  });

  // The record keeps a counted pick from going again on a later page load;
  // within one, memory does, whatever the storage does. A storage that will
  // not keep the count had the poll's mount and the Shop's send the kept
  // pick twice on every open.
  it('sends a pick once a page load, whatever the storage keeps', () => {
    const s = memory();
    s.setItem(TILL_KEY, JSON.stringify({ v: 1, closedSeen: true, wanted: 'gems_large' }));
    const readOnly = { getItem: (k) => s.getItem(k), setItem() { throw new Error('QuotaExceededError'); } };
    const sent = [];
    const accept = (choice, onSent) => { sent.push(choice); return deliver(choice, onSent); };
    expect(countWanted('gems_large', accept, undefined, readOnly)).toBe(true);
    expect(countWanted('gems_large', accept, undefined, readOnly)).toBe(true);
    expect(countWanted('gems_large', accept, undefined, readOnly)).toBe(true);
    expect(sent).toEqual(['gems_large']);
    expect(readTill(readOnly).counted).toBe(false);
    // The next page load sends it again, once: nothing kept says it went.
    resetPickSendsForTests();
    expect(countWanted('gems_large', accept, undefined, readOnly)).toBe(true);
    expect(countWanted('gems_large', accept, undefined, readOnly)).toBe(true);
    expect(sent).toEqual(['gems_large', 'gems_large']);

    // Per pick: one picked again after another, in the same page load, has
    // gone already, and is counted without going twice.
    const w = memory();
    noteWanted('gems_small', w);
    countWanted('gems_small', accept, undefined, w);
    noteWanted(WANT_NONE, w);
    countWanted('none', accept, undefined, w);
    noteWanted('gems_small', w);
    expect(readTill(w).counted).toBe(false);
    expect(countWanted('gems_small', accept, undefined, w)).toBe(true);
    expect(readTill(w)).toMatchObject({ wanted: 'gems_small', counted: true });
    expect(sent.slice(2)).toEqual(['gems_small', 'none']);
  });

  it('keeps a failing listener from the count and from the others', () => {
    const s = memory();
    const send = queue();
    const after = vi.fn();
    noteWanted('gems_medium', s);
    countWanted('gems_medium', send, () => { throw new Error('a listener\'s bug'); }, s);
    countWanted('gems_medium', send, after, s);
    expect(() => send.land()).not.toThrow();
    expect(readTill(s)).toMatchObject({ wanted: 'gems_medium', counted: true });
    expect(after).toHaveBeenCalledWith('gems_medium');
  });

  it('reads a pick kept before counts were remembered as not counted yet', () => {
    const s = memory();
    s.setItem(TILL_KEY, JSON.stringify({ v: 1, closedSeen: true, wanted: 'gems_small' }));
    expect(readTill(s)).toMatchObject({ wanted: 'gems_small', counted: false });
  });

  it('still sends a pick the storage will not keep, and says whether it went', () => {
    const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    expect(countWanted('gems_small', refuse, undefined, broken)).toBe(false);
    expect(countWanted('gems_small', deliver, undefined, broken)).toBe(true);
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
