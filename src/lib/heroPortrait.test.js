import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { ALL_CARDS, FRESH_START } from '@/stores/gameStore';
import { PICTURES_OUT } from '@/data/picturesOut';
import { CHUCK_FACE, FACE_ON, canPose, captainOf, rivalFace } from './heroPortrait';

const card = (id) => ALL_CARDS.find((c) => String(c.id) === String(id));

describe('the faces on the battle board', () => {
  it('are of cards that exist, whose picture is up and on disk', () => {
    expect(new Set(FACE_ON).size).toBe(FACE_ON.length);
    for (const id of [CHUCK_FACE, ...FACE_ON]) {
      expect(existsSync(resolve('public/cards', `${id}.webp`)), id).toBe(true);
      expect(PICTURES_OUT.map(String), id).not.toContain(id);
      expect(canPose(id), id).toBe(true);
    }
    for (const id of FACE_ON) expect(card(id), id).toBeTruthy();
  });

  it('a deck is spoken for by its rarest bear, then its dearest', () => {
    const deck = [
      { id: '1', rarity: 'common', cost: 9 },
      { id: '2', rarity: 'epic', cost: 2 },
      { id: '3', rarity: 'epic', cost: 4 },
      { id: 'nobody', rarity: 'legendary', cost: 10 },
    ];
    expect(captainOf(deck)).toBe('3');
    expect(captainOf([...deck].reverse())).toBe('3');
  });

  it('there is always somebody, and the starting deck has its own', () => {
    expect(canPose(captainOf([]))).toBe(true);
    expect(canPose(captainOf(undefined))).toBe(true);
    const starters = FRESH_START.cardIds.map(card);
    expect(FRESH_START.cardIds.map(String)).toContain(captainOf(starters));
  });

  it('a rival keeps one face, and it is never Chuck or his crew', () => {
    const faces = new Set();
    for (let i = 0; i < 300; i++) {
      const face = rivalFace(`Rival ${i}`);
      expect(rivalFace(`Rival ${i}`)).toBe(face);
      expect(face.startsWith('ck-')).toBe(false);
      expect(canPose(face)).toBe(true);
      faces.add(face);
    }
    expect(faces.size).toBeGreaterThan(20);
    expect(canPose(rivalFace(''))).toBe(true);
    expect(canPose(rivalFace(undefined))).toBe(true);
  });
});
