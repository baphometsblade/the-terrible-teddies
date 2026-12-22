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
        expect(card.type).toBe('special');
        expect(EFFECTS.has(card.effect)).toBe(true);
      }
    }
  });

  it('files each card on a ladder id the house can publish', () => {
    // Pinned, not read back from the card: swapping two ladder ids would still
    // round-trip, and a saved deck integer would then deal the wrong card.
    const filed = {
      'lg-cuddle': 201, 'lg-betrayal': 202, 'lg-photo': 203, 'lg-butler': 204,
      'lg-pillow': 205, 'lg-gossip': 206, 'lg-duke': 207, 'lg-assassin': 208,
      'lg-bodyguard': 209, 'lg-knight': 210, 'lg-viscount': 211, 'lg-baron': 212,
      'lg-consort': 213, 'lg-veteran': 214, 'lg-lord': 215, 'lg-wretch': 216,
      'lg-stiff': 217, 'lg-remark': 218, 'lg-hush': 219, 'lg-affair': 220,
      'lg-nap': 221, 'lg-blast': 222, 'lg-seducer': 223, 'lg-dominator': 224,
      'lg-honey': 225,
    };
    expect(LEGACY_WAVE_CARDS.map((card) => card.id)).toEqual(Object.keys(filed));
    for (const card of LEGACY_WAVE_CARDS) {
      expect(card.ladderId).toBe(filed[card.id]);
      expect(card.ladderId).toBeGreaterThan(200);
      expect(card.ladderId).toBeLessThanOrEqual(MAX_CARD_ID);
      expect(toLadderId(card.id)).toBe(filed[card.id]);
      expect(fromLadderId(card.ladderId)).toBe(card.id);
      expect(toGhostId(card.id)).toBe(card.ladderId);
      expect(fromGhostId(card.ladderId)).toBe(card.id);
    }
    const known = new Set(ALL_CARDS.map((card) => card.id));
    const deck = LEGACY_WAVE_CARDS.slice(0, 10).map((card) => card.id);
    expect(deckProblem(deck, known)).toBeNull();
  });
});
