import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { CARD_ART } from '@/data/cardArt';
import { ABILITY_RULES } from '@/lib/abilities';
import { LEGACY_WAVE_CARDS, toLadderId, fromLadderId } from '@/data/legacyWave';
import { MAX_CARD_ID, deckProblem } from '@/lib/social/ladder';
import { toGhostId, fromGhostId } from '@/lib/social/ghostDeck';

const BANNED = /\b(child|children|kid|kids|cubs?|minor|minors|school|teen|teens|underage|loli|shota|toddler|infant|preteen|jailbait|ageplay|incest|non-?consent|bestiality)\b/i;
const ABILITIES = new Set(['none', ...Object.keys(ABILITY_RULES)]);
const EFFECTS = new Set(['heal', 'draw', 'buff', 'topUp', 'lastOrders', 'cutOff', 'onTab']);

describe('legacy wave', () => {
  it('lands twenty-five grown cards and leaves Guard Cub in the archive', () => {
    expect(LEGACY_WAVE_CARDS).toHaveLength(25);
    expect(LEGACY_WAVE_CARDS.some((card) => /guard cub/i.test(card.name))).toBe(false);
    for (const card of LEGACY_WAVE_CARDS) {
      expect(card.id).toMatch(/^lg-[a-z0-9-]+$/);
      expect(ALL_CARDS.find((row) => row.id === card.id)).toMatchObject(card);
      expect(`${card.name} ${card.description}`).not.toMatch(BANNED);
      expect(card.description.length).toBeLessThanOrEqual(100);
      expect(CARD_ART[card.id]?.visual?.length).toBeGreaterThan(0);
      expect(CARD_ART[card.id]?.scene?.length).toBeGreaterThan(0);
      if (card.type === 'action') {
        expect(ABILITIES.has(card.ability)).toBe(true);
        expect(CARD_ART[card.id].fur.length).toBeGreaterThan(0);
      } else if (card.type === 'trap') {
        expect(card.effect).toBe('damage');
      } else {
        expect(EFFECTS.has(card.effect)).toBe(true);
      }
    }
  });

  it('files each card on a ladder id the house can publish', () => {
    for (const card of LEGACY_WAVE_CARDS) {
      expect(card.ladderId).toBeGreaterThan(200);
      expect(card.ladderId).toBeLessThanOrEqual(MAX_CARD_ID);
      expect(toLadderId(card.id)).toBe(card.ladderId);
      expect(fromLadderId(card.ladderId)).toBe(card.id);
      expect(toGhostId(card.id)).toBe(card.ladderId);
      expect(fromGhostId(card.ladderId)).toBe(card.id);
    }
    const known = new Set(ALL_CARDS.map((card) => card.id));
    const deck = LEGACY_WAVE_CARDS.slice(0, 10).map((card) => card.id);
    expect(deckProblem(deck, known)).toBeNull();
  });
});
