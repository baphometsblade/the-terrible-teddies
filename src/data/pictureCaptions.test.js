import { describe, it, expect } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import * as booth from '@/lib/booth';
import { CAPTION_MAX, PICTURE_CAPTIONS, pictureCaption } from './pictureCaptions';

// Every picture in the game carries a line (the owner's rule: every card, every
// picture). A card added without one fails here, not in front of a player.
const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, '');

describe('picture captions', () => {
  it('has one for every card in the catalog, and none for a card that is not there', () => {
    const missing = ALL_CARDS.filter((card) => !pictureCaption(card).trim()).map((card) => card.name);
    expect(missing).toEqual([]);
    const ids = new Set(ALL_CARDS.map((card) => String(card.id)));
    expect(Object.keys(PICTURE_CAPTIONS).filter((id) => !ids.has(id))).toEqual([]);
  });

  it('fits the slot, and stays in the house\'s voice: no exclamation marks', () => {
    for (const card of ALL_CARDS) {
      const line = pictureCaption(card);
      expect(line.length, card.name).toBeLessThanOrEqual(CAPTION_MAX);
      expect(line, card.name).not.toContain('!');
      expect(line, `${card.name} uses a straight quote`).not.toMatch(/['"]/);
    }
  });

  it('says each thing once: no two alike, and never the card\'s own line or the booth\'s', () => {
    const lines = ALL_CARDS.map((card) => flat(pictureCaption(card)));
    expect(new Set(lines).size).toBe(lines.length);
    const said = new Set(ALL_CARDS.map((card) => flat(card.description)));
    const walk = (value) => {
      if (typeof value === 'string') said.add(flat(value));
      else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk({ ...booth });
    expect(lines.filter((line) => said.has(line))).toEqual([]);
  });

  it('is nothing for no card', () => {
    expect(pictureCaption(null)).toBe('');
    expect(pictureCaption({ id: 'nobody' })).toBe('');
  });
});
