import { describe, it, expect } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import * as booth from '@/lib/booth';
import { CAPTION_MAX, PICTURE_CAPTIONS, pictureCaption } from './pictureCaptions';
import { PICTURE_OUT_CAPTION, PICTURES_OUT, pictureIsOut } from './picturesOut';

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
    // Every card's own line, a card whose picture is away included: its line
    // waits in the table for the new one.
    const lines = ALL_CARDS.map((card) => flat(PICTURE_CAPTIONS[card.id]));
    expect(new Set(lines).size).toBe(lines.length);
    const said = new Set(ALL_CARDS.map((card) => flat(card.description)));
    const walk = (value) => {
      if (typeof value === 'string') said.add(flat(value));
      else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk({ ...booth });
    expect(lines.filter((line) => said.has(line))).toEqual([]);
  });

  it('does not joke about a picture that is away being redrawn', () => {
    const away = ALL_CARDS.filter((card) => pictureIsOut(card.id));
    expect(away).toHaveLength(PICTURES_OUT.length);
    for (const card of away) expect(pictureCaption(card), card.name).toBe(PICTURE_OUT_CAPTION);
    for (const card of ALL_CARDS) {
      if (!pictureIsOut(card.id)) expect(pictureCaption(card), card.name).toBe(PICTURE_CAPTIONS[card.id]);
    }
  });

  it('is nothing for no card', () => {
    expect(pictureCaption(null)).toBe('');
    expect(pictureCaption({ id: 'nobody' })).toBe('');
  });
});
