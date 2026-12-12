import { beforeEach, describe, it, expect, vi } from 'vitest';
import { COMBAT_CATALOG } from '../../../src/lib/combat/catalog.js';
import { DECK_REFUSALS, PASS_CARD_IDS, STARTER_IDS } from './pvpOwnership.js';

// pvp.ts is Deno code with remote imports, so it never ran under a test, and
// the rule that decides whether an account may field a deck lived in it:
// whatever the save said it owned was believed. This runs the real file (its
// handleQueue and handleInvite) against an in-memory stand-in for the
// service-role client, the two remote modules mocked, and asks the one
// question each case is about: did the deck reach the queue?

const world = vi.hoisted(() => ({
  save: null,
  ledger: [],
  seasons: [],
  made: null,
  down: new Set(),
  ageAsked: 0,
  calls: [],
}));

const service = vi.hoisted(() => ({
  async rpc(name) {
    world.calls.push(name);
    if (world.down.has(name)) return { data: null, error: { message: `${name} is down` } };
    switch (name) {
      case 'pvp_save_of': return { data: world.save, error: null };
      case 'open_card_pack': return { data: { seasons: world.seasons }, error: null };
      case 'pvp_rating_of': return { data: 1000, error: null };
      // Reaching either of these is all "the deck was allowed" means here.
      case 'pvp_enqueue': return { data: { ok: false, error: 'reached-the-queue' }, error: null };
      case 'pvp_invite_create': return { data: { ok: false, error: 'reached-the-invite' }, error: null };
      default: return { data: null, error: { message: `unexpected call ${name}` } };
    }
  },
  from(table) {
    return {
      select: () => ({
        eq: async () => (world.down.has(table)
          ? { data: null, error: { message: `${table} is down` } }
          : { data: world.ledger.map((card_id) => ({ card_id })), error: null }),
      }),
    };
  },
  auth: {
    admin: {
      async getUserById() {
        world.ageAsked += 1;
        if (world.down.has('auth')) return { data: { user: null }, error: { message: 'auth is down' } };
        return { data: { user: world.made === undefined ? null : { created_at: world.made } }, error: null };
      },
    },
  },
}));

vi.hoisted(() => {
  globalThis.Deno = { env: { get: () => undefined } };
});
vi.mock('https://esm.sh/@supabase/supabase-js@2.104.1', () => ({ createClient: () => service }));
vi.mock('./jwt.ts', () => ({ userIdFromAuth: async () => null, sameSecret: () => false }));

const { handleQueue, handleInvite } = await import('./pvp.ts');

const DAY = 86_400_000;
const USER = '00000000-0000-4000-8000-000000000001';
const STARTER_DECK = [1, 2, 3, 4, 5, 6, 30, 31, 40, 41];

const isStarter = (id) => STARTER_IDS.includes(String(id));
const isPass = (id) => PASS_CARD_IDS.includes(String(id));
const numeric = COMBAT_CATALOG
  .filter((card) => typeof card.id === 'number' && !isStarter(card.id) && !isPass(card.id))
  .map((card) => card.id);
const STRANGERS = numeric.slice(0, 10);

const ageOf = (ms) => new Date(Date.now() - ms).toISOString();
const queue = (deck) => handleQueue(USER, { op: 'join', deck, name: 'Tester' });
const invite = (deck) => handleInvite(USER, { op: 'create', kind: 'friend', rule: 'standard', deck, name: 'Tester' });
const refused = (message) => ({ ok: false, error: 'deck', message });
const reached = { ok: false, error: 'reached-the-queue' };

beforeEach(() => {
  world.save = null;
  world.ledger = [];
  world.seasons = [];
  world.made = ageOf(60_000);
  world.down.clear();
  world.ageAsked = 0;
  world.calls = [];
});

describe('a forged cloud save', () => {
  // put_player_save takes any JSON object the player sends.
  const forged = () => ({ ownedCards: Array.from({ length: 200 }, (_, i) => i + 1), note: 'forged' });

  it('does not field a deck the account never earned', async () => {
    world.save = forged();
    expect(await queue(STRANGERS)).toEqual(refused(DECK_REFUSALS.unverified));
    expect(world.ageAsked).toBe(1);
  });

  it('does not field it as an invite either', async () => {
    world.save = forged();
    expect(await invite(STRANGERS)).toEqual(refused(DECK_REFUSALS.unverified));
  });

  it('does not field the ten strongest cards the pass does not sell', async () => {
    world.save = forged();
    const strongest = COMBAT_CATALOG
      .filter((card) => typeof card.id === 'number' && !isStarter(card.id) && !isPass(card.id))
      .sort((a, b) => (b.attack + b.defense) - (a.attack + a.defense) || b.attack - a.attack)
      .slice(0, 10)
      .map((card) => card.id);
    expect(await queue(strongest)).toEqual(refused(DECK_REFUSALS.unverified));
  });

  it('fields only starters and pass cards, which are free to claim', async () => {
    world.save = forged();
    expect(await queue([1, 2, 3, 4, 7, 19, 20, 21, 66, 69])).toEqual(reached);
    expect(world.ageAsked).toBe(0);
  });

  it('is believed once the account is old enough that a deck of daily cards is possible', async () => {
    world.save = forged();
    world.made = ageOf(30 * DAY);
    expect(await queue(STRANGERS)).toEqual(reached);
  });
});

describe('an honest account', () => {
  it('fields starters with no save and no ledger, and never looks up its age', async () => {
    expect(await queue(STARTER_DECK)).toEqual(reached);
    expect(world.ageAsked).toBe(0);
  });

  it('fields the cards its pack ledger lists on the day it was made', async () => {
    world.ledger = STRANGERS.map(String);
    expect(await queue(STRANGERS)).toEqual(reached);
    expect(await invite(STRANGERS)).toEqual({ ok: false, error: 'reached-the-invite' });
    expect(world.ageAsked).toBe(0);
  });

  it('fields two daily cards and two pass cards a day in', async () => {
    world.made = ageOf(DAY + 3_600_000);
    world.save = { ownedCards: [...STARTER_IDS.map(Number), 7, 62, numeric[5], numeric[6]] };
    expect(await queue([1, 2, 3, 4, 5, 7, 62, numeric[5], numeric[6], 30])).toEqual(reached);
    expect(world.ageAsked).toBe(1);
  });

  it('fields one card only its save vouches for without a lookup, on any day', async () => {
    world.save = { ownedCards: [...STARTER_IDS.map(Number), numeric[5]] };
    expect(await queue([1, 2, 3, 4, 5, 6, 30, 31, 40, numeric[5]])).toEqual(reached);
    expect(world.ageAsked).toBe(0);
  });

  it('is told plainly when the deck has a card it does not hold', async () => {
    world.save = { ownedCards: STARTER_IDS.map(Number) };
    world.made = ageOf(40 * DAY);
    expect(await queue(STRANGERS)).toEqual(refused(DECK_REFUSALS['not-owned']));
    expect(world.ageAsked).toBe(0);
  });

  it('is told when a card is out of season, however it came by it', async () => {
    world.ledger = STARTER_DECK.map(String);
    world.seasons = [{ card_ids: ['1'], status: 'ended' }];
    expect(await queue(STARTER_DECK)).toEqual(refused(DECK_REFUSALS['out-of-season']));
  });
});

// A read that fails used to be read as "owns nothing": an honest player was
// refused as a cheat, and a missing ledger was ignored as though it were empty.
describe('when a read the decision rests on fails', () => {
  beforeEach(() => {
    world.save = { ownedCards: [...STARTER_IDS.map(Number), numeric[2], numeric[4]] };
    world.ledger = [String(numeric[3])];
    world.made = ageOf(DAY);
  });
  const deck = () => [1, 2, 3, 4, 5, 6, 30, numeric[2], numeric[4], numeric[3]];

  it('fails the request instead of refusing the deck: the save', async () => {
    world.down.add('pvp_save_of');
    await expect(queue(deck())).rejects.toThrow('pvp_save_of');
  });

  it('fails the request instead of refusing the deck: the ledger', async () => {
    world.down.add('pack_owned');
    await expect(queue(deck())).rejects.toThrow('pack_owned');
  });

  it('fails the request instead of refusing the deck: the account\'s age', async () => {
    world.down.add('auth');
    await expect(queue(deck())).rejects.toThrow('account age');
  });

  it('does not read an account with no creation time as a new one or an old one', async () => {
    for (const made of [null, undefined, 'not a date', '']) {
      world.made = made;
      await expect(queue(deck())).rejects.toThrow('account age');
    }
  });

  it('answers the same deck once the reads come back', async () => {
    expect(await queue(deck())).toEqual(reached);
  });
});
