import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';
import {
  DECK_REFUSALS, PASS_CARD_IDS, STARTER_IDS, allowsClaims, claimAllowance, claimDateCeiling,
  dailyCardCeiling, inPool, judgeDeck,
} from './pvpOwnership.js';
import { DAILY_REWARDS } from '../../../src/lib/dailyRewardTable.js';
import { resolveLogin } from '../../../src/lib/loginStreak.js';
import { COMBAT_CATALOG } from '../../../src/lib/combat/catalog.js';
import { cardsFor } from '../../../src/lib/pvp/decks.js';
import { BUNDLED_SEASON_IDS } from '../../../src/data/seasonsCatalog.js';
import { BATTLE_PASS_REWARDS } from '@/lib/battlePass';
import { DAILY_REWARDS as STORE_DAILY_REWARDS, FRESH_START, useGameStore } from '@/stores/gameStore';
import { getCurrentSeason } from '@/utils/season';

// Rated games take a deck only from an account that can show it owns the
// cards. The save cannot show that on its own, because the client writes it
// whole (put_player_save takes any JSON object), and a forged ownedCards used
// to be believed outright: ids 1 to 200 fielded the best deck in the game on
// an account that had opened nothing. What the server can show is the starter
// set, the pack ledger, and the age of the account; pvpOwnership.js derives
// what an honest account can hold beyond the first two from the third.

// By repo path, as the other edge tests do: under jsdom import.meta.url is not
// a file URL.
const ROOT = process.cwd();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const get = () => useGameStore.getState();

const idOf = (card) => String(card.id);
const isStarter = (id) => STARTER_IDS.includes(String(id));
const isPass = (id) => PASS_CARD_IDS.includes(String(id));
// What an account's save claims that no server fact backs: not a starter, and
// not a card the pass hands over.
const unverifiedIn = (ids) => ids.map(String).filter((id) => !isStarter(id) && !isPass(id));

// Evergreen so the season gate stays out of the way of the ownership cases.
const EVERGREEN = COMBAT_CATALOG.filter((card) => !BUNDLED_SEASON_IDS.has(card.id));
const UNVERIFIABLE = EVERGREEN.filter((card) => !isStarter(card.id) && !isPass(card.id));
const deckOf = (ids) => {
  const cards = cardsFor(ids);
  expect(cards).not.toBeNull();
  return cards;
};
const unverifiedDeck = (n) => deckOf(UNVERIFIABLE.slice(0, n).map((card) => card.id));

const judge = (facts) => judgeDeck({
  claimed: [], ledger: [], seasons: [], accountAgeMs: async () => 0, ...facts,
});
// An age lookup that records how often it was asked.
const askingFor = (ms) => vi.fn(async () => ms);

describe('the tables the check reads (claims against reality)', () => {
  it('opens every account on the store\'s starter set', () => {
    expect([...STARTER_IDS]).toEqual(FRESH_START.cardIds.map(String));
  });

  it('names exactly the cards the Battle Pass tiers hand over', () => {
    const handed = BATTLE_PASS_REWARDS
      .flatMap((row) => [row.free, row.premium])
      .filter((reward) => reward?.type === 'card')
      .map((reward) => String(reward.cardId));
    expect([...PASS_CARD_IDS].sort()).toEqual([...new Set(handed)].sort());
    expect(cardsFor([...PASS_CARD_IDS].map(Number))).not.toBeNull();
  });

  // The server cannot import the store, so the seven-day table lives in a
  // module of its own, which the store imports and re-exports. This is what
  // keeps it one table: the store's export is that module's array. A copy that
  // matched it today would pass a toEqual and drift the first time either was
  // retuned, with the allowance counting cards the claim no longer pays.
  it('reads the very table the daily claim pays from: the store re-exports it, not a copy', () => {
    expect(STORE_DAILY_REWARDS).toBe(DAILY_REWARDS);
  });

  // The allowance counts cards that arrive with no ledger row. If a new way to
  // grant a card turns up in the store, an honest player who earned it would
  // be refused at the door unless it is counted or listed here, so the scan
  // fails until someone has decided which.
  describe('the ways a card reaches a save without the server rolling it', () => {
    const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name.startsWith('__') ? [] : files(path);
      return /\.jsx?$/.test(entry.name) && !/\.(test|spec)\.jsx?$/.test(entry.name) ? [path] : [];
    });
    const code = (path) => readFileSync(path, 'utf8').split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
    const where = (pattern) => files(join(ROOT, 'src')).flatMap((path) => {
      const hits = code(path).filter((line) => pattern.test(line)).length;
      return hits ? [[relative(ROOT, path), hits]] : [];
    });
    const advice = 'Count it in pvpOwnership.js (claimAllowance) or list it in PASS_CARD_IDS, '
      + 'or a player who earned it is refused at the Pub Brawl door.';

    it('has four calls to add a card, all in the store: a pass tier, the forwarder, the daily claim and a server receipt', () => {
      expect(where(/\baddCards?\(/), advice).toEqual([['src/stores/gameStore.js', 4]]);
    });

    it('has one table that pays a card by id: the Battle Pass', () => {
      expect(where(/type:\s*['"]card['"]|\bcardId:/), advice).toEqual([['src/lib/battlePass.js', 9]]);
    });
  });

  // pvp.ts runs on Deno, which resolves no extensionless import and has no
  // bundler to find one. The check imports from the store's data modules, so
  // the whole chain is walked.
  it('imports only files Deno can resolve, all the way down', () => {
    const seen = new Set();
    const walk = (path) => {
      if (seen.has(path)) return;
      seen.add(path);
      const source = readFileSync(path, 'utf8');
      for (const [, specifier] of source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
        expect(specifier, `${relative(ROOT, path)} imports ${specifier}`).toMatch(/^\.{1,2}\/.*\.js$/);
        walk(resolve(dirname(path), specifier));
      }
    };
    walk(resolve(ROOT, 'supabase/functions/_shared/pvpOwnership.js'));
    expect(seen.size).toBeGreaterThan(3);
  });
});

describe('dailyCardCeiling', () => {
  // The store's own bookkeeping for a claim, replayed on every pattern of
  // claiming and skipping `dates` consecutive local dates.
  const best = (dates) => {
    let top = 0;
    for (let mask = 0; mask < 2 ** dates; mask += 1) {
      let state = { lastLoginDate: null, consecutiveLogins: 0, streakShields: 0 };
      let cards = 0;
      for (let i = 0; i < dates; i += 1) {
        if (!((mask >> i) & 1)) continue;
        const now = new Date(2026, 5, 1 + i, 12);
        const claim = resolveLogin(state, now, DAILY_REWARDS.length);
        cards += DAILY_REWARDS[claim.day - 1].cards;
        state = { lastLoginDate: now.toDateString(), consecutiveLogins: claim.streak, streakShields: claim.shields };
      }
      top = Math.max(top, cards);
    }
    return top;
  };

  it('is the most any pattern of claiming and missing nights can pay, as an exhaustive search finds it', () => {
    for (let dates = 0; dates <= 14; dates += 1) {
      expect(dailyCardCeiling(dates), `${dates} dates`).toBe(best(dates));
    }
  });

  it('is never below a player who claims every night', () => {
    let always = 0;
    for (let dates = 1; dates <= 70; dates += 1) {
      always += DAILY_REWARDS[(dates - 1) % DAILY_REWARDS.length].cards;
      expect(dailyCardCeiling(dates), `${dates} dates`).toBeGreaterThanOrEqual(always);
    }
  });

  it('only grows, and pays nothing for no dates', () => {
    expect(dailyCardCeiling(0)).toBe(0);
    for (let dates = 1; dates <= 70; dates += 1) {
      expect(dailyCardCeiling(dates)).toBeGreaterThanOrEqual(dailyCardCeiling(dates - 1));
    }
  });

  it('refuses a count it cannot read, rather than reading it as none or as endless', () => {
    expect(() => dailyCardCeiling(Number.NaN)).toThrow(RangeError);
    expect(() => claimDateCeiling(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => claimDateCeiling(Number.NaN)).toThrow(RangeError);
  });
});

describe('claimDateCeiling', () => {
  // A device's local date is floor((instant + offset) / 24h) with the offset
  // anywhere in UTC-12 to UTC+14, changed at will. Over an account's life the
  // dates it can have shown are every date the interval from (creation - 12h)
  // to (end + 14h) touches.
  const shownOver = (life) => {
    let most = 0;
    for (let created = 0; created < DAY; created += 10 * 60_000) {
      const first = Math.floor((created - 12 * HOUR) / DAY);
      const last = Math.floor((created + life + 14 * HOUR) / DAY);
      most = Math.max(most, last - first + 1);
    }
    return most;
  };

  it('never counts fewer dates than a clock could have shown, however the account is timed', () => {
    for (let life = 0; life <= 4 * DAY; life += 30 * 60_000) {
      expect(claimDateCeiling(life), `life ${life / HOUR}h`).toBeGreaterThanOrEqual(shownOver(life));
    }
  });

  it('is generous by at most the one date a whole number of days leaves over', () => {
    for (let life = 0; life <= 4 * DAY; life += 30 * 60_000) {
      expect(claimDateCeiling(life) - shownOver(life), `life ${life / HOUR}h`).toBeLessThanOrEqual(1);
    }
  });

  it('reads a clock that runs behind the server as a new account, never a negative one', () => {
    expect(claimDateCeiling(-5 * DAY)).toBe(claimDateCeiling(0));
  });
});

describe('the allowance', () => {
  it('only grows with the age of the account', () => {
    let before = claimAllowance(0);
    for (let age = 0; age <= 60 * DAY; age += 6 * HOUR) {
      const now = claimAllowance(age);
      expect(now, `age ${age / HOUR}h`).toBeGreaterThanOrEqual(before);
      before = now;
    }
  });

  it('gives an account made this minute at least the card its second night pays', () => {
    expect(claimAllowance(0)).toBeGreaterThanOrEqual(dailyCardCeiling(2));
    expect(claimAllowance(0)).toBeGreaterThan(0);
  });

  it('covers a whole deck of daily cards within about ten days, and not within two', () => {
    const days = [...Array(40).keys()].find((day) => allowsClaims(day * DAY, 10));
    expect(days).toBeGreaterThanOrEqual(8);
    expect(days).toBeLessThanOrEqual(14);
    expect(allowsClaims(2 * DAY, 10)).toBe(false);
  });

  it('asks for the same work of an old account as a young one', () => {
    const t = performance.now();
    expect(allowsClaims(6 * 365 * DAY, 10)).toBe(true);
    expect(performance.now() - t).toBeLessThan(250);
  });

  it('agrees with the exact allowance wherever both are cheap', () => {
    for (let age = 0; age <= 20 * DAY; age += 5 * HOUR) {
      const allowance = claimAllowance(age);
      for (const count of [1, 3, 6, 10, 12]) {
        expect(allowsClaims(age, count), `age ${age / HOUR}h, ${count}`).toBe(allowance >= count);
      }
    }
  });
});

describe('judgeDeck', () => {
  it('fields the starter set with no save, no ledger and no lookup', async () => {
    const age = askingFor(0);
    const verdict = await judge({ cards: deckOf([1, 2, 3, 4, 5, 6, 30, 31, 40, 41]), claimed: undefined, ledger: undefined, accountAgeMs: age });
    expect(verdict).toEqual({ ok: true, reason: null, message: null });
    expect(age).not.toHaveBeenCalled();
  });

  it('fields a card the pack ledger lists, however new the account and whatever the save says', async () => {
    const age = askingFor(0);
    const cards = unverifiedDeck(10);
    const verdict = await judge({ cards, ledger: cards.map(idOf), claimed: [], accountAgeMs: age });
    expect(verdict.ok).toBe(true);
    expect(age).not.toHaveBeenCalled();
  });

  it('fields every card of a collection built from many packs, on the day the account was made', async () => {
    const age = askingFor(0);
    const owned = UNVERIFIABLE.slice(0, 80).map(idOf);
    for (const start of [0, 20, 40, 70]) {
      const cards = deckOf(owned.slice(start, start + 10));
      const verdict = await judge({ cards, ledger: owned, claimed: owned, accountAgeMs: age });
      expect(verdict.ok, `deck from ${start}`).toBe(true);
    }
    expect(age).not.toHaveBeenCalled();
  });

  it('believes a pass card the save claims, with no lookup', async () => {
    const age = askingFor(0);
    const verdict = await judge({ cards: deckOf([...PASS_CARD_IDS].map(Number)), claimed: [...PASS_CARD_IDS].map(Number), accountAgeMs: age });
    expect(verdict.ok).toBe(true);
    expect(age).not.toHaveBeenCalled();
  });

  it('does not hand a pass card to a save that never mentions it', async () => {
    const verdict = await judge({ cards: deckOf([...PASS_CARD_IDS].map(Number).slice(0, 3)), claimed: [] });
    expect(verdict).toEqual({ ok: false, reason: 'not-owned', message: DECK_REFUSALS['not-owned'] });
  });

  it('refuses a card the account does not even claim, without a lookup', async () => {
    const age = askingFor(1000 * DAY);
    const [claimedCard, other] = UNVERIFIABLE;
    const verdict = await judge({ cards: deckOf([claimedCard.id, other.id]), claimed: [claimedCard.id], accountAgeMs: age });
    expect(verdict.reason).toBe('not-owned');
    expect(age).not.toHaveBeenCalled();
  });

  it('reads a save the way a client wrote it: numbers, strings, or nothing at all', async () => {
    const cards = unverifiedDeck(2);
    const ids = cards.map((card) => card.id);
    expect((await judge({ cards, claimed: ids, accountAgeMs: async () => 30 * DAY })).ok).toBe(true);
    expect((await judge({ cards, claimed: ids.map(String), accountAgeMs: async () => 30 * DAY })).ok).toBe(true);
    for (const claimed of [undefined, null, {}, 'all of them', 7]) {
      expect((await judge({ cards, claimed })).reason).toBe('not-owned');
    }
  });

  it('knows a card by the integer the ladder files it under as well as by its id', async () => {
    const [prefixed] = COMBAT_CATALOG.filter((card) => typeof card.id === 'string' && !BUNDLED_SEASON_IDS.has(card.id));
    const cards = deckOf([prefixed.filed]);
    expect(String(cards[0].id)).toBe(String(prefixed.id));
    expect((await judge({ cards, claimed: [prefixed.id] })).ok).toBe(true);
    expect((await judge({ cards, claimed: [prefixed.filed] })).ok).toBe(true);
    expect((await judge({ cards, ledger: [prefixed.filed] })).ok).toBe(true);
    expect((await judge({ cards, ledger: [prefixed.id] })).ok).toBe(true);
  });

  it('counts a card once however many copies the deck holds', async () => {
    const [one] = unverifiedDeck(1);
    const verdict = await judge({ cards: [one, one], claimed: [one.id] });
    expect(verdict.ok).toBe(true);
  });

  describe('a save with cards the server cannot corroborate', () => {
    for (const age of [0, 1 * HOUR, 1 * DAY, 2 * DAY, 3 * DAY, 6 * DAY, 9 * DAY]) {
      it(`fields as many as the allowance of an account ${age / HOUR}h old, and refuses one more`, async () => {
        const allowance = claimAllowance(age);
        expect(allowance).toBeLessThan(10);
        const cards = unverifiedDeck(allowance + 1);
        const claimed = cards.map((card) => card.id);

        const asked = askingFor(age);
        const within = await judge({ cards: cards.slice(0, allowance), claimed, accountAgeMs: asked });
        expect(within.ok).toBe(true);
        // Asked only for what a brand-new account would not be allowed.
        expect(asked).toHaveBeenCalledTimes(allowance > claimAllowance(0) ? 1 : 0);

        const over = await judge({ cards, claimed, accountAgeMs: askingFor(age) });
        expect(over).toEqual({ ok: false, reason: 'unverified', message: DECK_REFUSALS.unverified });
      });
    }

    it('believes an old account\'s save whole', async () => {
      // The residual, on the record: the allowance only bites while it is
      // smaller than a deck. It ends when the server grants the daily and pass
      // cards itself and writes them to pack_owned.
      const cards = unverifiedDeck(10);
      const verdict = await judge({ cards, claimed: cards.map((card) => card.id), accountAgeMs: async () => 30 * DAY });
      expect(verdict.ok).toBe(true);
    });

    it('asks for the age once, when the deck has more of them than a new account may hold', async () => {
      const age = askingFor(0);
      const mixed = [...deckOf([1, 2]), ...unverifiedDeck(claimAllowance(0) + 1), ...deckOf([7])];
      await judge({ cards: mixed, claimed: mixed.map(idOf), accountAgeMs: age });
      expect(age).toHaveBeenCalledTimes(1);
    });

    it('does not ask for it when a new account could hold as many', async () => {
      const age = askingFor(0);
      const mixed = [...deckOf([1, 2]), ...unverifiedDeck(claimAllowance(0)), ...deckOf([7])];
      const verdict = await judge({ cards: mixed, claimed: mixed.map(idOf), accountAgeMs: age });
      expect(verdict.ok).toBe(true);
      expect(age).not.toHaveBeenCalled();
    });
  });

  describe('when the age cannot be read', () => {
    const beyondNew = () => unverifiedDeck(claimAllowance(0) + 1);

    it('fails the request instead of refusing the deck', async () => {
      const cards = beyondNew();
      await expect(judge({ cards, claimed: cards.map(idOf), accountAgeMs: async () => { throw new Error('auth unreachable'); } }))
        .rejects.toThrow('auth unreachable');
    });

    it('does not read an unreadable age as a new account or as an old one', async () => {
      const cards = beyondNew();
      for (const age of [Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(judge({ cards, claimed: cards.map(idOf), accountAgeMs: async () => age })).rejects.toThrow(RangeError);
      }
    });
  });

  describe('the season gate', () => {
    const seasonal = COMBAT_CATALOG.find((card) => BUNDLED_SEASON_IDS.has(card.id));
    const season = (status, ids = [...BUNDLED_SEASON_IDS]) => [{ card_ids: ids, status }];

    it('keeps a season\'s card out until the server says the season is active', async () => {
      const cards = deckOf([seasonal.id]);
      const facts = { cards, ledger: [seasonal.id], claimed: [seasonal.id] };
      expect((await judge({ ...facts, seasons: season('active') })).ok).toBe(true);
      for (const seasons of [[], season('ended'), season('upcoming'), undefined]) {
        const verdict = await judge({ ...facts, seasons });
        expect(verdict).toEqual({ ok: false, reason: 'out-of-season', message: DECK_REFUSALS['out-of-season'] });
      }
    });

    it('treats a card the server lists as seasonal as seasonal, even if this build never heard of the season', () => {
      expect(inPool('99', [{ card_ids: [99], status: 'ended' }])).toBe(false);
      expect(inPool('99', [{ card_ids: ['99'], status: 'active' }])).toBe(true);
      expect(inPool('99', [{ card_ids: [98], status: 'ended' }])).toBe(true);
      expect(inPool('99', undefined)).toBe(true);
    });

    it('says a card is not owned before it says the season is wrong', async () => {
      const cards = deckOf([seasonal.id]);
      expect((await judge({ cards, claimed: [], seasons: [] })).reason).toBe('not-owned');
    });

    // open_card_pack is the one read pvp.ts makes that some decks can do
    // without: only a seasonal card needs to know whether its season is on.
    // When it fails, `seasons` arrives as null, which is not an empty list: an
    // empty list is the server saying no season is on the books, and that is a
    // refusal; null is the server not saying, and that is a retry.
    describe('when the season snapshot could not be read', () => {
      const SEASONAL = COMBAT_CATALOG.filter((card) => BUNDLED_SEASON_IDS.has(card.id));
      const holding = (cards) => ({ cards, ledger: cards.map(idOf), claimed: cards.map(idOf) });

      it('fails the request instead of calling a seasonal card out of season', async () => {
        expect(SEASONAL.length).toBeGreaterThan(0);
        for (const card of SEASONAL) {
          const facts = holding(deckOf([card.id]));
          await expect(judge({ ...facts, seasons: null }), card.id).rejects.toThrow('season snapshot unavailable');
          expect((await judge({ ...facts, seasons: [] })).reason, card.id).toBe('out-of-season');
        }
      });

      it('fails it for one seasonal card among nine, held under the integer the ladder files it by', async () => {
        const [first] = SEASONAL;
        const cards = deckOf([first.filed, 1, 2, 3, 4, 5, 6, 30, 31, 40]);
        expect(String(cards[0].id)).toBe(first.id);
        await expect(judge({ ...holding(cards), seasons: null })).rejects.toThrow('season snapshot unavailable');
      });

      it('decides a deck with no seasonal card as it would with the snapshot, whichever way that goes', async () => {
        const forged = unverifiedDeck(claimAllowance(0) + 1);
        const decks = [
          ['starters', { cards: deckOf(STARTER_IDS.slice(0, 10).map(Number)) }, { ok: true }],
          ['ledgered', holding(unverifiedDeck(10)), { ok: true }],
          ['forged', { cards: forged, claimed: forged.map(idOf) }, { ok: false, reason: 'unverified' }],
          ['unowned', { cards: unverifiedDeck(3), claimed: [] }, { ok: false, reason: 'not-owned' }],
        ];
        for (const [name, facts, expected] of decks) {
          for (const seasons of [null, []]) {
            expect(await judge({ ...facts, seasons }), `${name}, seasons ${JSON.stringify(seasons)}`).toMatchObject(expected);
          }
        }
      });

      it('says a card is not owned before it says the snapshot is missing', async () => {
        const cards = deckOf([seasonal.id]);
        expect((await judge({ cards, claimed: [], seasons: null })).reason).toBe('not-owned');
      });
    });
  });

  describe('what a refused player is told', () => {
    it('is plain, ends where a sentence ends, and does not shout', () => {
      for (const message of Object.values(DECK_REFUSALS)) {
        expect(message).toMatch(/\.$/);
        expect(message).not.toMatch(/!/);
        expect(message.length).toBeLessThanOrEqual(90);
        expect(message).not.toMatch(/\b[A-Z]{3,}\b/);
      }
      expect(new Set(Object.values(DECK_REFUSALS)).size).toBe(Object.keys(DECK_REFUSALS).length);
    });

    it('says which of the three things is wrong', () => {
      expect(DECK_REFUSALS['not-owned']).toMatch(/do not own/);
      expect(DECK_REFUSALS['out-of-season']).toMatch(/out of season/);
      expect(DECK_REFUSALS.unverified).toMatch(/cannot confirm/);
    });
  });
});

describe('a forged save', () => {
  const everyCard = COMBAT_CATALOG.map((card) => card.id);

  it('does not field a deck on a new account that claims every card in the game', async () => {
    for (const age of [0, 5 * 60_000, 1 * DAY]) {
      const verdict = await judge({ cards: unverifiedDeck(10), claimed: everyCard, accountAgeMs: async () => age });
      expect(verdict, `age ${age / HOUR}h`).toEqual({ ok: false, reason: 'unverified', message: DECK_REFUSALS.unverified });
    }
  });

  it('does not field a deck from ids written past the end of the catalog', async () => {
    const claimed = Array.from({ length: 2000 }, (_, i) => String(i + 1));
    const verdict = await judge({ cards: unverifiedDeck(10), claimed, accountAgeMs: async () => 0 });
    expect(verdict.reason).toBe('unverified');
  });

  describe('claiming the ten strongest cards', () => {
    const strongest = [...EVERGREEN]
      .sort((a, b) => (b.attack + b.defense) - (a.attack + a.defense) || b.attack - a.attack)
      .slice(0, 10);
    const needed = unverifiedIn(strongest.map((card) => card.id)).length;

    it('has more cards outside the pass than a new account can be allowed', () => {
      // The premise, derived rather than assumed: the cheat only fails while
      // the deck needs more than the allowance.
      expect(needed).toBeGreaterThan(claimAllowance(0));
    });

    for (const age of [0, 1 * DAY, 2 * DAY]) {
      it(`is refused on an account ${age / HOUR}h old`, async () => {
        expect(needed).toBeGreaterThan(claimAllowance(age));
        const verdict = await judge({ cards: deckOf(strongest.map((card) => card.id)), claimed: everyCard, accountAgeMs: async () => age });
        expect(verdict.reason).toBe('unverified');
      });
    }

    it('is also refused when the deck is every strongest card the pass does not sell', async () => {
      const outside = strongest.filter((card) => !isPass(card.id));
      const verdict = await judge({ cards: deckOf(outside.map((card) => card.id)), claimed: everyCard, accountAgeMs: async () => 0 });
      expect(verdict.reason).toBe('unverified');
    });
  });

  it('gets only the cards that are free to claim: starters and the pass\'s', async () => {
    // The residual the policy accepts. Six of the pass's nine cards are among
    // the ten strongest, so a forged save still fields those on day one.
    const cards = deckOf([...STARTER_IDS.slice(0, 4), ...PASS_CARD_IDS].map(Number));
    const verdict = await judge({ cards, claimed: everyCard, accountAgeMs: async () => 0 });
    expect(verdict.ok).toBe(true);
  });
});

// The reverse of the forgery cases, and the one that matters most: an account
// that earned its cards the way the game hands them out is never refused. The
// real store plays the account, so a change to what the store grants is felt
// here and not guessed at.
describe('an honest account, played through the real store', () => {
  const noon = (day) => new Date(2026, 10, 2 + day, 12, 0, 0);

  // A small seeded generator, so the daily draws are the same on every run.
  const seeded = (seed) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  beforeEach(() => {
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockImplementation(seeded(20261212));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const buyPass = () => {
    useGameStore.setState({
      seasonKey: getCurrentSeason().key, seasonXP: 1e9, hasBattlePassPremium: true, animationsEnabled: false,
    });
    for (const row of BATTLE_PASS_REWARDS) {
      expect(get().claimBattlePassTier(row.tier, 'premium')).toMatchObject({ ok: true });
    }
  };

  // The deck a player would build from everything they hold, with the cards
  // the server cannot corroborate first: the one most likely to be refused.
  const bestDeckFrom = (ownedIds) => {
    const held = ownedIds.map(String).filter((id) => !isStarter(id));
    const ordered = [...held.filter((id) => !isPass(id)), ...held.filter(isPass)].slice(0, 10);
    return deckOf(ordered.map((id) => (/^\d+$/.test(id) ? Number(id) : id)));
  };

  it('is never refused over a card the daily login drew, on any day of a 30-day streak, with every pass card as well', async () => {
    vi.setSystemTime(noon(0));
    buyPass();
    for (const id of PASS_CARD_IDS) expect(get().ownedCards.map(String)).toContain(id);

    for (let day = 0; day <= 30; day += 1) {
      vi.setSystemTime(noon(day));
      get().checkDailyLogin();
      const age = day * DAY;
      const owned = get().ownedCards;
      const unverified = unverifiedIn(owned);
      expect(unverified.length, `day ${day}`).toBeLessThanOrEqual(claimAllowance(age));
      const verdict = await judge({ cards: bestDeckFrom(owned), claimed: owned, accountAgeMs: async () => age });
      expect(verdict, `day ${day}`).toEqual({ ok: true, reason: null, message: null });
    }
    // The run drew cards on the days the table pays them, so it tested something.
    expect(unverifiedIn(get().ownedCards).length).toBeGreaterThan(10);
  });

  it('is never refused on the second day, for the card its second night paid', async () => {
    vi.setSystemTime(noon(0));
    get().checkDailyLogin();
    expect(unverifiedIn(get().ownedCards)).toHaveLength(0);
    vi.setSystemTime(noon(1));
    get().checkDailyLogin();
    const owned = get().ownedCards;
    expect(unverifiedIn(owned)).toHaveLength(DAILY_REWARDS[1].cards);
    const verdict = await judge({ cards: bestDeckFrom(owned), claimed: owned, accountAgeMs: async () => DAY });
    expect(verdict.ok).toBe(true);
  });

  it('is never refused when the account is made a minute before midnight and claims across it', async () => {
    // The tightest honest case: a day and a half of dates inside three minutes.
    vi.setSystemTime(new Date(2026, 10, 2, 23, 58, 0));
    get().checkDailyLogin();
    vi.setSystemTime(new Date(2026, 10, 3, 0, 1, 0));
    get().checkDailyLogin();
    const owned = get().ownedCards;
    expect(unverifiedIn(owned).length).toBeGreaterThan(0);
    const age = 3 * 60_000;
    expect(unverifiedIn(owned).length).toBeLessThanOrEqual(claimAllowance(age));
    const verdict = await judge({ cards: bestDeckFrom(owned), claimed: owned, accountAgeMs: async () => age });
    expect(verdict.ok).toBe(true);
  });

  it('is never refused for a missed night, a shielded one or a streak that began again', async () => {
    // Every pattern of nights the table can reward is inside dailyCardCeiling,
    // which the exhaustive search above pins; this plays three of them out.
    const plans = [
      [0, 1, 2, 4, 5, 6, 7, 8],
      [0, 1, 2, 3, 4, 5, 6, 8, 9, 10],
      [0, 3, 4, 5, 9, 10, 11, 12, 13],
    ];
    for (const plan of plans) {
      localStorage.clear();
      useGameStore.setState(useGameStore.getInitialState(), true);
      for (const day of plan) {
        vi.setSystemTime(noon(day));
        get().checkDailyLogin();
        const age = day * DAY;
        expect(unverifiedIn(get().ownedCards).length, `plan ${plan} day ${day}`).toBeLessThanOrEqual(claimAllowance(age));
      }
    }
  });
});

describe('the Pub Brawl function', () => {
  const source = readFileSync(resolve(ROOT, 'supabase/functions/_shared/pvp.ts'), 'utf8');

  it('decides a deck with the check, not from what the save says about itself', () => {
    expect(source).toMatch(/from "\.\/pvpOwnership\.js"/);
    expect(source).toMatch(/judgeDeck\(/);
    // The old rule: a save that listed any cards replaced the starter set with
    // whatever it listed, so owning "a record" was owning the cards in it.
    expect(source).not.toMatch(/hasRecord/);
    expect(source).not.toMatch(/const STARTERS/);
  });

  it('learns how old the account is from auth, which a player\'s own requests cannot write', () => {
    expect(source).toMatch(/auth\.admin\.getUserById\(/);
    expect(source).toMatch(/created_at/);
  });

  it('stops the request when a read it decides on fails, instead of reading it as nothing owned', () => {
    const fieldable = source.slice(source.indexOf('async function fieldable'), source.indexOf('async function rpc('));
    expect(fieldable).toMatch(/save\.error\) throw/);
    expect(fieldable).toMatch(/packed\.error\) throw/);
  });
});
