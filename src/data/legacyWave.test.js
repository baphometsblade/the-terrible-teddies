import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { CARD_ART } from '@/data/cardArt';
import { ABILITY_RULES } from '@/lib/abilities';
import {
  LEGACY_WAVE, LEGACY_WAVE_CARDS, fromLadderId, pageHasCard, toLadderId,
} from '@/data/legacyWave';
import { MAX_CARD_ID, deckProblem } from '@/lib/social/ladder';
import { toGhostId, fromGhostId } from '@/lib/social/ghostDeck';
import { BOOTH } from '@/lib/booth';
import { simulateField } from '@/utils/battleSim';
import { rewardCatalog } from '@/lib/houseCards';
import { prepareHouseDeal } from '@/lib/houseDeal';

const BANNED = /\b(child|children|kid|kids|cubs?|minor|minors|school|teen|teens|underage|loli|shota|toddler|infant|preteen|jailbait|ageplay|incest|non-?consent|bestiality)\b/i;
const ABILITIES = new Set(['none', ...Object.keys(ABILITY_RULES)]);
const EFFECTS = new Set(['heal', 'draw', 'buff', 'topUp', 'lastOrders', 'cutOff', 'onTab']);

describe('legacy wave', () => {
  it('lands thirteen grown cards and leaves Guard Cub in the archive', () => {
    expect(LEGACY_WAVE_CARDS).toHaveLength(13);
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
      'lg-cuddle': 201,
      'lg-betrayal': 202,
      'lg-butler': 204,
      'lg-duke': 207,
      'lg-bodyguard': 209,
      'lg-knight': 210,
      'lg-consort': 213,
      'lg-lord': 215,
      'lg-wretch': 216,
      'lg-stiff': 217,
      'lg-remark': 218,
      'lg-hush': 219,
      'lg-dominator': 224,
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

  it('keeps every new bear between 45% and 58%, and every trap and drink with its own kind', () => {
    const { rows } = simulateField({ games: 40000, seed: 20261222, deckSize: 10 });
    const rate = new Map(rows.map((row) => [row.id, row.rate]));
    const mean = (cards) => cards.reduce((sum, card) => sum + rate.get(card.id), 0) / cards.length;
    const own = new Set(LEGACY_WAVE_CARDS.map((card) => card.id));
    // Traps and specials win less than bears in this field, the old ones too,
    // so they are held to the ones already in the game.
    const usual = mean(ALL_CARDS.filter((card) => card.type !== 'action' && !own.has(card.id)));
    const report = LEGACY_WAVE_CARDS.map((card) => `${card.name} ${(rate.get(card.id) * 100).toFixed(1)}%`).join('\n');
    for (const card of LEGACY_WAVE_CARDS) {
      const [low, high] = card.type === 'action' ? [0.45, 0.58] : [usual - 0.07, usual + 0.07];
      expect(rate.get(card.id), report).toBeGreaterThanOrEqual(low);
      expect(rate.get(card.id), report).toBeLessThanOrEqual(high);
    }
  }, 60000);

  it('says nothing the booth already says', () => {
    const booth = new Set(Object.values(BOOTH).flatMap((book) => Object.values(book).flat()));
    for (const card of LEGACY_WAVE_CARDS) expect(booth.has(card.description), card.id).toBe(false);
  });

  it('keeps the held cards out of the game, with their numbers still free', () => {
    const { cards } = JSON.parse(readFileSync('art/held/legacy-wave.json', 'utf8'));
    expect(Array.isArray(cards)).toBe(true); // may be empty: a held card leaves when its picture is right
    const live = new Set(ALL_CARDS.map((card) => card.id));
    const used = new Set(LEGACY_WAVE_CARDS.map((card) => card.ladderId));
    for (const { card, hold } of cards) {
      expect(hold.length, card.id).toBeGreaterThan(10);
      expect(live.has(card.id), card.id).toBe(false);
      expect(CARD_ART[card.id], card.id).toBeUndefined();
      expect(used.has(card.ladderId), card.id).toBe(false);
      expect(existsSync(`public/cards/${card.id}.webp`), card.id).toBe(false);
      expect(`${card.name} ${card.description}`).not.toMatch(BANNED);
      expect(card.description.length).toBeLessThanOrEqual(100);
    }
  });

  // A tab opened before the wave shipped has none of these cards: it could not
  // build the fight, and the result would go unpaid.
  it('is dealt only to a page that says it has the wave', () => {
    const catalog = rewardCatalog();
    const dealt = (waves) => {
      const ids = new Set();
      for (let seed = 1; seed <= 400; seed += 1) {
        for (const difficulty of ['easy', 'normal', 'hard']) {
          const prepared = prepareHouseDeal({
            seed, difficulty, catalog, waves, playerIds: [1, 6, 30, 40, 9],
          });
          expect(prepared.ok).toBe(true);
          prepared.deal.opponent_ids.forEach((id) => ids.add(id));
        }
      }
      return [...ids].filter((id) => String(id).startsWith('lg-'));
    };
    const bears = LEGACY_WAVE_CARDS.filter((card) => card.type === 'action').map((card) => card.id);
    expect(dealt([LEGACY_WAVE]).sort()).toEqual([...bears].sort());
    for (const older of [[], ['other'], null, 'lg']) expect(dealt(older)).toEqual([]);
    expect(pageHasCard([], 1)).toBe(true);
  });

  it('is asked for by name: the page sends it and the server reads it', () => {
    expect(readFileSync('src/lib/houseClient.js', 'utf8')).toMatch(/op: 'issue', waves: \[LEGACY_WAVE\]/);
    const server = readFileSync('supabase/functions/verify-house-reward/index.ts', 'utf8');
    expect(server).toContain('const waves = Array.isArray(body.waves) ? body.waves : [];');
    // The probe and the deal it locks.
    expect(server.match(/seasons: rows,\n\s+waves,/g)).toHaveLength(2);
  });
});
