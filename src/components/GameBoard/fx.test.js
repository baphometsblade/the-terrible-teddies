import { describe, it, expect } from 'vitest';
import { FX_MS, exitFor, landsLate, latestHit, shakeClass } from './fx';

describe('a blow', () => {
  const swing = { id: 10, card: 'a', strike: true };
  const onBear = { id: 11, card: 'b', hit: true };
  const back = { id: 12, card: 'a', hit: true };

  it('lands when the attacker gets there, on everybody it touches', () => {
    const all = [swing, onBear, back];
    expect(landsLate(all, onBear)).toBe(true);
    expect(landsLate(all, back)).toBe(true);
  });

  it('is felt at once when nobody swung: a trap, a potion, the bill', () => {
    expect(landsLate([onBear], onBear)).toBe(false);
    // An older swing, still on screen, is not this hit's.
    expect(landsLate([swing, { id: 30, card: 'b', hit: true }], { id: 30, card: 'b', hit: true })).toBe(false);
    expect(landsLate([swing], null)).toBe(false);
  });

  it('shakes again for a second hit on the same bear', () => {
    expect(latestHit([onBear, { ...onBear, id: 13 }]).id).toBe(13);
    expect(shakeClass({ id: 11 })).not.toBe(shakeClass({ id: 12 }));
    expect(shakeClass(null)).toBe('');
  });
});

describe('a bear leaving the table', () => {
  it('stands until it has been reached, and holds its place for its number', () => {
    const { transition, ...frames } = exitFor('opponent', false);
    expect(transition.duration * 1000).toBe(FX_MS);
    for (const [name, values] of Object.entries(frames)) expect(values, name).toHaveLength(transition.times.length);
    // The attacker is a third of the way through a 460ms lunge when it hits.
    expect(transition.times[1] * FX_MS).toBeGreaterThan(150);
    expect(frames.scale.slice(0, 2)).toEqual([1, 1]);
    expect(frames.opacity.at(-1)).toBe(0);
  });

  it('only fades with motion off', () => {
    const { transition, ...frames } = exitFor('player', true);
    expect(Object.keys(frames)).toEqual(['opacity']);
    expect(transition.duration * 1000).toBe(FX_MS);
  });
});
