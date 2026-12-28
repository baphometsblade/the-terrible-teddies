import { describe, expect, it } from 'vitest';
import { listedNights, nightNote } from './nightList.js';

const now = new Date(2026, 11, 23, 23, 0);
const at = (...when) => new Date(...when).toISOString();
const time = (date) => date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

describe('nightNote', () => {
  it('says what a night was, when it ended and how it is kept', () => {
    const when = new Date(2026, 11, 23, 21, 40);
    const row = { kind: 'house', privacy: 'participants', starred: false, created_at: when.toISOString() };
    expect(nightNote(row, now)).toBe(`House fight · Today, ${time(when)}`);
    expect(nightNote({ ...row, kind: 'ghost', starred: true }, now)).toBe(`Ladder fight · Today, ${time(when)} · Starred`);
    expect(nightNote({ ...row, kind: 'pvp', privacy: 'friends' }, now)).toBe(`Pub Brawl · Today, ${time(when)} · Shared`);
    expect(nightNote({ ...row, privacy: 'public', starred: true }, now)).toBe(`House fight · Today, ${time(when)} · Starred, shared`);
  });

  it('leaves out what a row does not say', () => {
    expect(nightNote({}, now)).toBe('');
    expect(nightNote({ kind: 'karaoke', created_at: 'last week' }, now)).toBe('');
    expect(nightNote({ starred: true, created_at: null }, now)).toBe('Starred');
  });
});

describe('listedNights', () => {
  it('puts the kept ones first, drops none and keeps the order they came in', () => {
    const rows = [
      { id: 1, created_at: at(2026, 11, 5) },
      { id: 2, starred: true },
      { id: 3, privacy: 'participants' },
      { id: 4, privacy: 'friends' },
      { id: 5, privacy: 'public', starred: true },
    ];
    expect(listedNights(rows).map((row) => row.id)).toEqual([2, 4, 5, 1, 3]);
    expect(rows.map((row) => row.id)).toEqual([1, 2, 3, 4, 5]);
  });
});
