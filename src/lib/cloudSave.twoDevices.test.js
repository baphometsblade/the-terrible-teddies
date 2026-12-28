import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// One player, two devices, one account: whole evenings of play, dealt from a
// seed, with devices that go offline and answers that never arrive. The rest of
// cloudSave's tests set up one situation each; this one asks, whatever the
// evening was, whether anything the player ever held is gone at the end of it.

// The account's row, by the rules of put_player_save: a write lands only on the
// rev it was made from.
const account = { row: null, mode: 'ok' };
const FAILED = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' }, status: 0 };
const copy = (value) => JSON.parse(JSON.stringify(value));

vi.mock('@/utils/supabaseClient', () => ({
  getPlayerSave: vi.fn(async () => {
    if (account.mode === 'offline') return FAILED;
    const { rev = 0, save = null, updated_at = null, writes = [] } = account.row ?? {};
    return { data: { rev, save: copy(save), updated_at, gems_settled: true, writes }, error: null, status: 200 };
  }),
  readServerGems: vi.fn(async () => ({ ok: true, gems: 0 })),
  putPlayerSave: vi.fn(async (save, base) => {
    if (account.mode === 'offline') return FAILED;
    const { rev = 0, updated_at = null, writes = [] } = account.row ?? {};
    if (rev !== base) return { data: { ok: false, rev, updated_at }, error: null, status: 200 };
    account.row = {
      rev: rev + 1,
      save: copy(save),
      updated_at: new Date(1_800_000_000_000 + rev * 1000).toISOString(),
      writes: [...writes.slice(-4), save.writeId],
    };
    if (account.mode === 'answer-lost') return FAILED;
    return { data: { ok: true, rev: account.row.rev, updated_at: account.row.updated_at }, error: null, status: 200 };
  }),
  putPlayerSaveKeepalive: vi.fn(async () => FAILED),
}));

const toasts = [];
vi.mock('@/components/ui/use-toast', () => ({ toast: (t) => toasts.push(t.title) }));

const { startCloudSync, stopCloudSync, bindSaveToUser, saveNow, cloudPayload } = await import('./cloudSave');
const { useGameStore, ACHIEVEMENTS } = await import('@/stores/gameStore');
const { settlePastAchievements } = await import('./settleAchievements');
const { lifetimeXp } = await import('./saveEconomy');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const get = () => useGameStore.getState();
const life = (save) => lifetimeXp(save.level, save.xp);

const seeded = (seed) => () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// What only ever grows, and is kept from both sides when two saves meet.
const HELD = {
  cards: (s) => s.ownedCards.map(String),
  achievements: (s) => s.completedAchievements,
  cosmetics: (s) => s.unlockedCosmetics,
};

// Each device's localStorage, on the shelf while the other one is in hand.
const shelves = () => {
  const shelf = {};
  return {
    putDown(name) {
      stopCloudSync();
      shelf[name] = Object.entries({ ...localStorage });
    },
    async pickUp(name) {
      localStorage.clear();
      useGameStore.setState(useGameStore.getInitialState(), true);
      localStorage.clear();
      for (const [key, value] of shelf[name] ?? []) localStorage.setItem(key, value);
      await useGameStore.persist.rehydrate();
      toasts.length = 0;
      bindSaveToUser(A);
      // As the menu does when it mounts.
      get().syncSeason();
      get().syncPeriods();
      return startCloudSync({ userId: A, accessToken: 't', onSettled: () => settlePastAchievements(A) });
    },
  };
};

// One sitting: up to four things a player can do, and what they came to.
const play = (r) => {
  const before = copy(cloudPayload(get()));
  let spent = 0;
  const did = [];
  for (let i = 1 + Math.floor(r() * 4); i > 0; i -= 1) {
    const kind = Math.floor(r() * 9);
    if (kind <= 2) {
      const won = r() < 0.7;
      get().recordBattleResult(won, Math.floor(r() * 60), 5, won ? 12 : 0, 8, 10, null);
      did.push(won ? 'win' : 'loss');
    } else if (kind === 3) {
      get().addCards([1 + Math.floor(r() * 220)]);
      did.push('card');
    } else if (kind === 4) {
      for (const tier of [1, 2, 3, 4, 5]) get().claimBattlePassTier(tier, 'free');
      did.push('pass');
    } else if (kind === 5) {
      for (const id of ['plaque_10', 'plaque_25', 'plaque_50']) get().claimPlaque(id);
      for (let level = 2; level < 12; level += 1) get().claimLevelReward(level);
      did.push('levels');
    } else if (kind === 6) {
      if (get().spendCoins(100)) spent += 100;
      did.push('spend');
    } else if (kind === 7) {
      get().addXP(Math.floor(r() * 300));
      did.push('xp');
    } else {
      get().addGems(3);
      did.push('gems');
    }
  }
  const after = copy(cloudPayload(get()));
  return { before, after, spent, did };
};

const evening = async (seed, { offline }) => {
  const r = seeded(seed);
  account.row = null;
  account.mode = 'ok';
  const devices = shelves();
  await devices.pickUp('phone');
  const start = copy(cloudPayload(get()));
  devices.putDown('phone');
  const want = { life: life(start), coins: start.coins, battles: 0, spent: 0 };
  for (const [key, of] of Object.entries(HELD)) want[key] = new Set(of(start));
  const trace = [];
  for (let sittings = 5 + Math.floor(r() * 5); sittings > 0; sittings -= 1) {
    const name = ['phone', 'laptop'][Math.floor(r() * 2)];
    account.mode = offline && r() < 0.35 ? 'offline' : 'ok';
    const outcome = await devices.pickUp(name);
    const { before, after, spent, did } = play(r);
    account.mode = account.mode === 'offline' ? 'offline' : (offline && r() < 0.25 ? 'offline' : (r() < 0.3 ? 'answer-lost' : 'ok'));
    const sent = await saveNow({ timeoutMs: 5000 });
    trace.push(`${name} ${outcome} [${toasts}] ${did.join('+')}, send ${account.mode}: ${sent}`);
    want.life += life(after) - life(before);
    want.coins += after.coins - before.coins;
    want.battles += after.totalBattles - before.totalBattles;
    want.spent += spent;
    for (const [key, of] of Object.entries(HELD)) for (const item of of(after)) want[key].add(item);
    devices.putDown(name);
  }
  // Both devices find the network again, and are each picked up twice.
  account.mode = 'ok';
  const ends = {};
  for (const name of ['phone', 'laptop', 'phone', 'laptop']) {
    const outcome = await devices.pickUp(name);
    await saveNow({ timeoutMs: 5000 });
    ends[name] = copy(cloudPayload(get()));
    trace.push(`end ${name} ${outcome} [${toasts}]`);
    devices.putDown(name);
  }
  return { want, ends, trace };
};

const said = (seed, trace) => `seed ${seed}\n${trace.join('\n')}`;

describe('one account, two devices', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    stopCloudSync();
    vi.restoreAllMocks();
  });

  it('played in turn, with answers lost: both end with every bit of it', async () => {
    for (const seed of [1, 2, 3, 4]) {
      const { want, ends, trace } = await evening(seed, { offline: false });
      for (const save of Object.values(ends)) {
        expect([life(save), save.coins, save.totalBattles], said(seed, trace)).toEqual([want.life, want.coins, want.battles]);
        for (const [key, of] of Object.entries(HELD)) expect(new Set(of(save)), said(seed, trace)).toEqual(want[key]);
      }
    }
  });

  // The seeds that lost cards from every device and every backup before the kept
  // save took over what the other one held (takeOver, saveMerge.js), and two more.
  it.each([1001, 1002, 1022, 1060, 1062, 1108])('played apart, offline and back (seed %i): no card, achievement or cosmetic is lost, nothing is paid twice', async (seed) => {
    const { want, ends, trace } = await evening(seed, { offline: true });
    for (const save of Object.values(ends)) {
      for (const [key, of] of Object.entries(HELD)) {
        const held = new Set(of(save));
        expect([...want[key]].filter((item) => !held.has(item)), `${key}, ${said(seed, trace)}`).toEqual([]);
      }
      // Amounts are one save's own, so never more than the two devices were paid
      // between them, and an achievement that the cards of both have earned.
      const together = ACHIEVEMENTS.filter((a) => save.completedAchievements.includes(a.id) && !want.achievements.has(a.id));
      expect(save.coins, said(seed, trace)).toBeLessThanOrEqual(want.coins + want.spent + together.reduce((sum, a) => sum + a.reward, 0));
      expect(life(save), said(seed, trace)).toBeLessThanOrEqual(want.life);
    }
  });
});
