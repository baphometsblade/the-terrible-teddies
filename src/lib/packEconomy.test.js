import { describe, expect, it } from 'vitest';
import { ALL_CARDS, DAILY_REWARDS, FRESH_START, PACK_ODDS, PACK_SLOTS, SAVE_FIELDS } from '@/stores/gameStore';
import { latestFunction } from './migrationSql';
import {
  BONUS_COINS, BONUS_EVERY, EARNED_OPENS_PER_DAY, PITY_EVERY, SELLBACK_RATE, fullSellback, splitPackCoins, steadyReturn,
} from './packEconomy';
import { simulateProfiles } from './packSim';

const STARTER = [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42];

describe('pack economy parity and the 30-day loop', () => {
  it('gem packs and earned packs share one table, one pity and one sell-back', () => {
    for (const slots of Object.values(PACK_SLOTS)) {
      expect(slots.first).toBe('standard');
    }
    expect(Object.keys(PACK_ODDS)).toEqual(['standard']);
    expect(PITY_EVERY).toBe(10);
    expect(SELLBACK_RATE).toBeCloseTo(0.4);
    expect(BONUS_EVERY).toBe(6);
    expect(EARNED_OPENS_PER_DAY).toBeGreaterThan(0);
  });

  it('a full binder still earns a small margin on the bulk pack', () => {
    const perPack = steadyReturn({
      table: PACK_ODDS.standard,
      cards: ALL_CARDS,
      size: 5,
      samples: 2400,
      seed: 11,
    });
    const margin = (perPack - 160) / 160;
    expect(margin, `steady return ${perPack.toFixed(1)}`).toBeGreaterThan(0.04);
    expect(margin, `steady return ${perPack.toFixed(1)}`).toBeLessThan(0.12);
  });

  it('paying finishes a set sooner and nobody gets a higher ceiling', () => {
    const run = simulateProfiles({
      cards: ALL_CARDS,
      table: PACK_ODDS.standard,
      rewards: DAILY_REWARDS,
      days: 30,
      seed: 0x71ed,
      starter: STARTER,
    });
    for (const name of ['casual', 'dedicated', 'paying']) {
      expect(run[name].starCap).toBe(3);
      expect(run[name].deckCeiling).toBe(5);
      expect(run[name].storageCeiling).toBe(ALL_CARDS.length);
      expect(run[name].maxStar).toBeLessThanOrEqual(3);
    }
    expect(run.dedicated.margin).toBeGreaterThan(0.05);
    expect(run.dedicated.margin).toBeLessThan(0.1);
    expect(run.casual.margin).toBeGreaterThan(0.05);
    expect(run.casual.margin).toBeLessThan(0.1);
    expect(run.casual.coins).toBeGreaterThan(500);
    expect(run.dedicated.coins).toBeGreaterThan(500);
    expect(run.casual.gates.crawlWait).toBeGreaterThan(0);
    expect(run.dedicated.gates.atCap + run.dedicated.gates.diminished + run.dedicated.gates.crawlWait).toBeGreaterThan(0);
    expect(run.paying.daysToCommonSet).toBeLessThan(run.dedicated.daysToCommonSet);
    expect(run.casual.daysToCommonSet == null || run.casual.daysToCommonSet > run.dedicated.daysToCommonSet).toBe(true);
    expect(run.paying.maxStar).toBe(run.dedicated.maxStar);
    expect(run.dedicated.owned).toBeGreaterThan(run.casual.owned);
    // A dedicated free player can hold the catalog. Paying does not hold more.
    expect(run.dedicated.storage).toBe(ALL_CARDS.length);
    expect(run.paying.storage).toBe(ALL_CARDS.length);
    expect(run.paying.deckSlots).toBe(run.dedicated.deckSlots);
  });
});

// A receipt from settle_pack_open names one figure for the lot. The newest one
// says how much of it was the sixth pack's bonus; an older server, and a
// replayed receipt from before it, does not.
describe('what a server receipt paid for', () => {
  const COMMON = { id: 70, rarity: 'common' };
  const NEW = { id: 71, rarity: 'common' };
  const split = (receipt) => splitPackCoins({ cards: [COMMON, NEW], keptIds: ['71'], ...receipt });
  const repeat = fullSellback('common');

  it('takes the bonus the receipt names, and never more than it paid', () => {
    expect(split({ coins: repeat + BONUS_COINS, bonus: BONUS_COINS })).toEqual({ dupeCoins: repeat, bonusCoins: BONUS_COINS });
    expect(split({ coins: repeat, bonus: 0 })).toEqual({ dupeCoins: repeat, bonusCoins: 0 });
    expect(split({ coins: 10, bonus: 999 })).toEqual({ dupeCoins: 0, bonusCoins: 10 });
    expect(split({ coins: -5, bonus: -5 })).toEqual({ dupeCoins: 0, bonusCoins: 0 });
  });

  it('works it out from an older receipt: no repeats could have sold for that much', () => {
    expect(split({ coins: repeat + BONUS_COINS })).toEqual({ dupeCoins: repeat, bonusCoins: BONUS_COINS });
    expect(split({ coins: repeat })).toEqual({ dupeCoins: repeat, bonusCoins: 0 });
    expect(split({ cards: [NEW], coins: BONUS_COINS, bonus: null })).toEqual({ dupeCoins: 0, bonusCoins: BONUS_COINS });
  });

  it('counts the second copy of a card new to this pack as sold', () => {
    expect(splitPackCoins({ cards: [NEW, NEW], keptIds: ['71'], coins: repeat })).toEqual({ dupeCoins: repeat, bonusCoins: 0 });
  });
});

// The page and the database each decide which cards of a pack are repeats, and
// the coins are the database's. Where the two lists differ the player is shown
// a card they hold selling for nothing.
describe('what the database counts as a repeat', () => {
  const { body } = latestFunction('settle_pack_open');

  it('is every card a new player starts with', () => {
    const listed = /v_held\s+TEXT\[\] := ARRAY\[([^\]]*)\]/.exec(body)[1];
    expect(listed.split(',').map((id) => id.trim().replace(/'/g, '')))
      .toEqual(FRESH_START.cardIds.map(String));
  });

  it('is what the save holds, under the name the save keeps it by', () => {
    expect(SAVE_FIELDS).toContain('ownedCards');
    expect(body).toMatch(/v_save->'ownedCards'/);
  });

  it('sells for what the page sells it for, and says the same bonus', () => {
    for (const rarity of ['common', 'uncommon', 'rare', 'epic']) {
      expect(body, rarity).toContain(`WHEN '${rarity}' THEN ${fullSellback(rarity)}\n`);
    }
    expect(body).toMatch(new RegExp(`ELSE ${fullSellback('legendary')}\\s+END;`));
    expect(body).toContain(`% ${BONUS_EVERY} = 0 THEN ${BONUS_COINS} ELSE 0`);
  });

  it('refuses a 31st pack in a rolling day unless Instant Open is sold', () => {
    expect(body).toMatch(/instant_open/);
    expect(body).toMatch(/INTERVAL '24 hours'/);
    expect(body).toMatch(/v_recent >= 30/);
    expect(body).toMatch(/ERRCODE = 'PT429'/);
    const lockAt = body.indexOf("hashtext('pack-day:' || v_uid::text)");
    const countAt = body.indexOf("INTERVAL '24 hours'");
    expect(lockAt).toBeGreaterThan(-1);
    expect(countAt).toBeGreaterThan(lockAt);
  });
});
