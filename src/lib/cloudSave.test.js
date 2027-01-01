import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The account's save, as the migration's two functions keep it: one row per
// account, written only by a compare-and-swap on rev. Every response has
// supabase-js's own shape, so the module is tested on what it really gets.
const server = {
  rows: new Map(),
  as: null,          // the signed-in account the calls act for
  mode: 'ok',        // 'ok' | 'missing' | 'offline' | 'null' | 'lose-answer'
  calls: [],
  reset() {
    this.afterGet = null;
    this.gate = null;
    this.rows = new Map();
    this.as = null;
    this.mode = 'ok';
    this.calls = [];
    this.clampSave = null;   // the save as the server keeps it
    this.projectSave = null; // and as it reads it back
    this.settled = false;    // 20261222120000_save_allowance.sql: gems_settled and writes
    this.gems = 500;         // bought gems on the account's books (user_gems)
  },
  // Another device writing to the account, through the same rules, under a
  // name of its own.
  write(uid, save) {
    return this.store(uid, { ...save, writeId: `other-${(this.rows.get(uid)?.rev ?? 0) + 1}` });
  },
  store(uid, save) {
    const row = this.rows.get(uid);
    const rev = (row?.rev ?? 0) + 1;
    const page = (id) => id.split('-')[0];
    const writes = [...(row?.writes ?? []).filter((id) => page(id) !== page(save.writeId ?? '')), ...(save.writeId ? [save.writeId] : [])];
    this.rows.set(uid, { rev, save: JSON.parse(JSON.stringify(save)), updated_at: new Date().toISOString(), writes });
    return rev;
  },
  failure() {
    if (this.mode === 'missing') {
      return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.get_player_save' }, status: 404 };
    }
    if (this.mode === 'offline') return { data: null, error: { code: '', message: 'TypeError: Failed to fetch' }, status: 0 };
    if (this.mode === 'null') return { data: null, error: null, status: 200 };
    if (this.mode === 'slow') return { data: null, error: { code: 'PT429', message: 'slow down' }, status: 429 };
    return null;
  },
  get() {
    this.calls.push({ fn: 'get' });
    const fail = this.failure();
    if (fail) return fail;
    const row = this.rows.get(this.as);
    const answer = {
      data: row ? { rev: row.rev, save: JSON.parse(JSON.stringify(this.projectSave ? this.projectSave(row.save) : row.save)), updated_at: row.updated_at } : { rev: 0, save: null, updated_at: null },
      error: null,
      status: 200,
    };
    if (this.settled) Object.assign(answer.data, { gems_settled: true, writes: row?.writes ?? [] });
    // Another device writing just after this read was answered.
    const after = this.afterGet;
    this.afterGet = null;
    after?.();
    return answer;
  },
  put(save, base, extra = {}) {
    this.calls.push({ fn: 'put', base, save, ...extra });
    if (this.mode !== 'lose-answer') {
      const fail = this.failure();
      if (fail) return fail;
    }
    const row = this.rows.get(this.as);
    const current = row?.rev ?? 0;
    let answer;
    if (current !== base) {
      answer = { ok: false, rev: current, updated_at: row?.updated_at ?? null };
    } else {
      const stored = this.clampSave ? this.clampSave(save) : save;
      const rev = this.store(this.as, stored);
      answer = { ok: true, rev, updated_at: this.rows.get(this.as).updated_at };
      if (this.clampSave) {
        answer.save = stored;
        answer.clamped = true;
        answer.notice = 'The house corrected the till. What you keep is what this account has earned.';
      }
    }
    // The write landed, but the answer never came back.
    if (this.mode === 'lose-answer') return { data: null, error: { code: '', message: 'TypeError: Failed to fetch' }, status: 0 };
    return { data: answer, error: null, status: 200 };
  },
  readGems() {
    this.calls.push({ fn: 'gems' });
    return this.failure() ? { ok: false, gems: null } : { ok: true, gems: this.gems };
  },
  puts() {
    return this.calls.filter((c) => c.fn === 'put');
  },
};

vi.mock('@/utils/supabaseClient', () => ({
  getPlayerSave: vi.fn(async () => server.get()),
  readServerGems: vi.fn(async () => server.readGems()),
  // `gate`: a plain (not keepalive) write waits on it before it reaches the
  // server, as one still out when the page goes.
  putPlayerSave: vi.fn(async (save, base) => {
    if (server.gate) await server.gate;
    return server.put(save, base);
  }),
  putPlayerSaveKeepalive: vi.fn(async (save, base, token) => server.put(save, base, { keepalive: true, token })),
}));

const toasts = [];
vi.mock('@/components/ui/use-toast', () => ({ toast: (t) => toasts.push(t) }));

const {
  decideSync, progressOf, isFreshSave, holdsPaidItems, cloudPayload, saveHash, classifyRpc,
  startCloudSync, stopCloudSync, bindSaveToUser, switchToBackupSave, saveNow, readBackup, readBackups, backupKey, BACKUPS_KEPT,
  useCloudSave, describeSaveStatus, PUSH_DEBOUNCE_MS, RETRY_BASE_MS, RECHECK_MIN_MS, CLOUD_FIELDS, CLOUD_SAVE_MAX_BYTES,
  lastSyncedSave, rollForward,
} = await import('./cloudSave');
const { useGameStore, BATTLE_XP, STARTING_GEMS, scratchGameStore, keptThroughReset } = await import('@/stores/gameStore');
const { BATTLE_PASS_REWARDS } = await import('@/lib/battlePass');
const { getCurrentSeason, getSeason } = await import('@/utils/season');
const { anchorEconomy, overlayServerSave, reconcileEconomy } = await import('@/lib/saveEconomy');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const get = () => useGameStore.getState();
const phase = () => useCloudSave.getState().phase;
const payloadNow = () => cloudPayload(get());
const STORAGE_KEY = 'terrible-teddies-storage';

// The day, week and season stamps a save opened today carries: the menu
// writes them on every device (syncPeriods, syncSeason) before anything else.
const stampedToday = () => {
  const s = scratchGameStore({});
  s.getState().syncSeason();
  s.getState().syncPeriods();
  const { dailyStatsDate, weeklyStatsDate, seasonKey } = s.getState();
  return { dailyStatsDate, weeklyStatsDate, seasonKey };
};

// A save that has played: what another device would have sent today.
const played = (over = {}) => cloudPayload({
  ...useGameStore.getInitialState(),
  level: 7, xp: 40, totalBattles: 30, totalWins: 20,
  ownedCards: [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42, 7, 8, 9, 10, 11, 12],
  coins: 4321, gems: 210, lastSyncedServerGems: 500, tutorialCompleted: true,
  playerName: 'Phone Bear',
  ...stampedToday(),
  ...over,
});

const setVisibility = (state) => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

// Start the cloud save the way App does: bind, then start, collecting what
// onSettled hears. `reconcile` stands in for App's gem reconcile.
const signIn = async (uid = A, { balance = null } = {}) => {
  server.as = uid;
  const settled = [];
  bindSaveToUser(uid);
  const out = await startCloudSync({
    userId: uid,
    accessToken: `token-${uid}`,
    onSettled: (o) => {
      settled.push(o);
      if (balance !== null) get().reconcileServerGems(balance, uid);
    },
  });
  return { out, settled };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  server.reset();
  toasts.length = 0;
  delete document.documentElement.dataset.screen;
});

afterEach(() => {
  stopCloudSync();
  delete document.visibilityState;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the decision table', () => {
  const local = (over = {}) => ({ hash: 'L', syncedHash: 'S', rev: 4, progress: 1000, fresh: false, ...over });
  const remote = (over = {}) => ({ rev: 5, hash: 'R', progress: 1000, ...over });

  it('1: no save on the account yet → send this one from rev 0', () => {
    expect(decideSync({ local: local(), server: { rev: 0, hash: null, progress: 0 } }))
      .toEqual({ action: 'push', baseRev: 0, rule: 1 });
  });

  it('2: the same save on both sides → in step', () => {
    expect(decideSync({ local: local({ hash: 'R' }), server: remote() })).toMatchObject({ action: 'in-sync', baseRev: 5 });
  });

  it('3: the account holds what this device last synced → send this one on top', () => {
    expect(decideSync({ local: local({ rev: 5, syncedHash: 'R' }), server: remote() }))
      .toMatchObject({ action: 'push', baseRev: 5, rule: 3 });
    // Same rev but a different save there (the row was recreated): not ours.
    expect(decideSync({ local: local({ rev: 5, syncedHash: 'X', hash: 'X' }), server: remote() }).action).toBe('adopt');
    expect(decideSync({
      local: local({ rev: 5, syncedHash: 'X', hash: 'X', syncedAt: 1000 }), server: remote({ updatedAt: 2000 }),
    }).action).toBe('adopt');
  });

  it('3: the account corrected the amounts in what this device last synced → still that write, not another save', () => {
    const same = { rev: 5, syncedHash: 'X', syncedAt: 1000 };
    expect(decideSync({ local: local(same), server: remote({ updatedAt: 1000 }) }))
      .toEqual({ action: 'push', baseRev: 5, rule: 3 });
    expect(decideSync({ local: local({ ...same, hash: 'X' }), server: remote({ updatedAt: 1000 }) }))
      .toEqual({ action: 'keep', baseRev: 5, rule: 3 });
    // This device's own write, whose answer never came.
    expect(decideSync({ local: local(), server: remote({ writeId: 'w1' }), seen: new Set(['w1']) }))
      .toEqual({ action: 'push', baseRev: 5, rule: 3 });
    expect(decideSync({ local: local(), server: remote({ writeId: 'w2' }), seen: new Set(['w1']) }).rule).toBe(6);
    // An older client's write carries no name, which is nobody's.
    expect(decideSync({ local: local(), server: remote({ writeId: null }), seen: new Set(['w1']) }).rule).toBe(6);
  });

  it('3: the account holds a save this device sent (an answer it never got) → send on top, no backup', () => {
    const verdict = decideSync({ local: local(), server: remote(), seen: new Set(['R']) });
    expect(verdict).toEqual({ action: 'push', baseRev: 5, rule: 3 });
  });

  it('4: untouched here since the last sync, the account moved → take the account\'s', () => {
    expect(decideSync({ local: local({ hash: 'S' }), server: remote({ progress: 1 }) })).toEqual({ action: 'adopt', rule: 4 });
    // Changed only by the calendar: the last synced save, rolled forward to today.
    expect(decideSync({ local: local({ hash: 'S+today', rolledHashes: ['S+today'] }), server: remote({ progress: 1 }) }))
      .toEqual({ action: 'adopt', rule: 4 });
    // Anything else is a change of this device's own.
    expect(decideSync({ local: local({ hash: 'L', rolledHashes: ['S+today'] }), server: remote({ progress: 1 }) }).rule).toBe(6);
  });

  it('5: a never-synced save with nothing in it → take the account\'s, no backup', () => {
    expect(decideSync({ local: local({ syncedHash: null, fresh: true, progress: 9999 }), server: remote() }))
      .toEqual({ action: 'adopt', rule: 5 });
  });

  it('6: both moved → keep more progress, back up the other; a tie keeps this device\'s', () => {
    expect(decideSync({ local: local({ progress: 2000 }), server: remote() }))
      .toEqual({ action: 'push', baseRev: 5, backup: 'server', rule: 6 });
    expect(decideSync({ local: local({ progress: 1000 }), server: remote({ progress: 1000 }) }))
      .toMatchObject({ action: 'push', backup: 'server' });
    expect(decideSync({ local: local({ progress: 999 }), server: remote() }))
      .toEqual({ action: 'adopt', backup: 'local', rule: 6 });
  });
});

describe('progress and the empty save', () => {
  it('only goes up in play: XP, level-ups, cards and battles', () => {
    const seen = [progressOf(get())];
    const step = () => seen.push(progressOf(get()));
    get().addXP(30); step();
    get().addXP(5000); step(); // several level-ups at once
    get().addCards([7, 8, 9]); step();
    get().addCards([7]); step(); // a duplicate adds coins, not progress
    get().recordBattleResult(false); step();
    get().recordBattleResult(true); step();
    for (let i = 1; i < seen.length; i += 1) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(seen.at(-1)).toBeGreaterThan(seen[0]);
    // A reset is the one thing that lowers it.
    get().resetProgress();
    expect(progressOf(get())).toBeLessThan(seen.at(-1));
  });

  it('counts a card as much as a won battle\'s XP', () => {
    const base = progressOf(get());
    get().addCards([7]);
    expect(progressOf(get()) - base).toBe(BATTLE_XP.win);
  });

  it('a new save is empty; coins from a first daily reward leave it empty', () => {
    expect(isFreshSave(get())).toBe(true);
    get().addCoins(50);
    expect(isFreshSave(get())).toBe(true);
    get().recordBattleResult(true);
    expect(isFreshSave(get())).toBe(false);
  });

  it('a wiped save still holding what a reset keeps is not empty (keptThroughReset)', () => {
    useGameStore.setState({ gems: 3000, lastSyncedServerGems: 3000, level: 9 });
    get().resetProgress();
    expect(progressOf(get())).toBe(progressOf(useGameStore.getInitialState()));
    expect(holdsPaidItems(get())).toBe(true);
    expect(isFreshSave(get())).toBe(false);
    // Each paid item on its own.
    for (const over of [{ premiumPacks: 1 }, { legendaryPacks: 1 }, { unlockedCosmetics: ['Gold Border'] },
      { coinDoublerExpiresAt: Date.now() + 60_000 }]) {
      expect(holdsPaidItems({ ...useGameStore.getInitialState(), ...over })).toBe(true);
    }
  });

  // A reset also keeps the Shortcuts bought with gems, which are flags and not
  // counters. The gems that bought one are spent, so on a save never synced the
  // flag is the only sign the player paid: holdsPaidItems has to see it, or
  // rule 5 takes the account's save and the unlock goes with the old one.
  describe('the Shortcuts a reset keeps', () => {
    const fresh = () => useGameStore.getInitialState();

    for (const flag of ['instantOpen', 'decksUnlocked', 'storageUnlocked', 'bonusDeckSlot']) {
      it(`${flag}, held alone, is something paid for`, () => {
        const save = { ...fresh(), [flag]: true };
        expect(holdsPaidItems(save)).toBe(true);
        expect(isFreshSave(save)).toBe(false);
      });
    }

    // How the game writes it: the first bought gems to land add the slot and
    // its ledger together, and a reset keeps the pair. Every gem spent, the
    // slot is what is left to show for the purchase.
    it('counts the slot a first purchase left behind, every gem spent, and after a reset', () => {
      get().reconcileServerGems(50);
      get().spendGems(get().gems);
      expect([get().bonusDeckSlot, get().firstConvenience]).toEqual([true, true]);
      expect(holdsPaidItems(get())).toBe(true);
      get().resetProgress();
      expect(holdsPaidItems(get())).toBe(true);
      expect(isFreshSave(get())).toBe(false);
    });

    // firstConvenience is not one of them. keptThroughReset calls it the
    // bonus slot's ledger: the record that the house has added the slot, so
    // that it adds it once. The slot is bonusDeckSlot, counted above; the
    // ledger alone holds nothing a player would miss. Counted, it would make
    // a save with nothing in it worth a backup and a "Two saves didn't match"
    // over the account's. The game never writes it without the slot, so this
    // only settles what a save that has it alone is.
    it('does not count firstConvenience alone: it is the slot\'s ledger, not the slot', () => {
      const save = { ...fresh(), firstConvenience: true };
      expect(holdsPaidItems(save)).toBe(false);
      expect(isFreshSave(save)).toBe(true);
    });
  });

  it('counts this season\'s Premium Pass, and not one a reset would drop as over', () => {
    const NOW = new Date('2026-11-02T12:00:00Z'); // Season 3
    const pass = { ...useGameStore.getInitialState(), hasBattlePassPremium: true };
    expect(holdsPaidItems({ ...pass, seasonKey: getCurrentSeason(NOW).key }, NOW)).toBe(true);
    expect(holdsPaidItems({ ...pass, seasonKey: getSeason(2).key }, NOW)).toBe(false);
  });

  // keptThroughReset is decided in the store and what makes a never-synced
  // save worth keeping is decided in holdsPaidItems, which reads the flags off
  // the kept object. They drifted once: the reset started to keep the
  // Shortcuts and this did not know. So every key the reset returns is named
  // here with a save that has only that key set, and holdsPaidItems has to
  // answer for it: yes for something held, no for a record that holds nothing.
  // A key in neither list fails until someone has decided which; a name in the
  // wrong list fails too, so the decision cannot be written down and then not
  // made (a paid counter listed under HELD that holdsPaidItems still ignores,
  // or a boolean listed under RECORDS that it still counts).
  it('has been told about every key keptThroughReset returns, and holdsPaidItems answers for each', () => {
    const NOW = new Date('2026-11-02T12:00:00Z');
    const base = { ...useGameStore.getInitialState(), seasonKey: getCurrentSeason(NOW).key };
    const kept = keptThroughReset(base, NOW);
    const HELD = {
      gems: { gems: STARTING_GEMS + 1 },
      premiumPacks: { premiumPacks: 1 },
      legendaryPacks: { legendaryPacks: 1 },
      coinDoublerExpiresAt: { coinDoublerExpiresAt: NOW.getTime() + 3_600_000 },
      unlockedCosmetics: { unlockedCosmetics: ['Gold Border'] },
      instantOpen: { instantOpen: true },
      decksUnlocked: { decksUnlocked: true },
      storageUnlocked: { storageUnlocked: true },
      bonusDeckSlot: { bonusDeckSlot: true },
      hasBattlePassPremium: { hasBattlePassPremium: true },
    };
    // Gems owed, the ledgers of what was claimed (and the dates that scope
    // them), the looks on the cards (what a look cost is in unlockedCosmetics)
    // and the bonus slot's ledger. An empty fragment is a key with nothing a
    // test could set that would matter: the save is the new one and must stay
    // empty.
    const RECORDS = {
      gemDebt: { gemDebt: 7, gems: 0 },
      pendingGemCharges: { pendingGemCharges: [10] },
      firstConvenience: { firstConvenience: true },
      claimedChallenges: { claimedChallenges: ['d1'] },
      claimedBattlePassRewards: { claimedBattlePassRewards: { free: [1], premium: [] } },
      dailyStatsDate: {},
      weeklyStatsDate: {},
      seasonKey: {},
      equippedCardBack: {},
      equippedBoard: {},
      equippedFinish: {},
      equippedAvatar: {},
      equippedLine: {},
      levelBonusThrough: {},
      rewardClaimsFrom: {},
      rewardKeysRecorded: { rewardKeysRecorded: true },
      rewardSettledThrough: {},
    };
    expect(Object.keys(kept).sort()).toEqual([...Object.keys(HELD), ...Object.keys(RECORDS)].sort());
    expect(holdsPaidItems(base, NOW), 'a new save holds nothing').toBe(false);
    for (const [key, fragment] of Object.entries(HELD)) {
      expect(holdsPaidItems({ ...base, ...fragment }, NOW), `${key} should count`).toBe(true);
    }
    for (const [key, fragment] of Object.entries(RECORDS)) {
      expect(holdsPaidItems({ ...base, ...fragment }, NOW), `${key} should not count`).toBe(false);
    }
  });
});

describe('what goes to the account', () => {
  it('leaves out the device\'s own settings and the bookkeeping, and carries the gem mark', () => {
    for (const k of ['soundEnabled', 'animationsEnabled', 'musicOn', 'musicVolume', 'sfxVolume', 'masterVolume', 'audioMuted', 'textSize', 'colorblindSafe', 'hapticsEnabled', 'ownerUserId', 'cloudRev', 'cloudSyncedHash', 'cloudSyncedAt']) {
      expect(CLOUD_FIELDS).not.toContain(k);
    }
    expect(CLOUD_FIELDS).toContain('lastSyncedServerGems');
    expect(CLOUD_FIELDS).toContain('ownedCards');
    expect(CLOUD_FIELDS).toContain('equippedCardBack');
    expect(CLOUD_FIELDS).toContain('equippedBoard');
    expect(CLOUD_FIELDS).toContain('equippedFinish');
    expect(CLOUD_FIELDS).toContain('equippedAvatar');
    expect(CLOUD_FIELDS).toContain('equippedLine');
  });

  it('fingerprints a save the same whatever order its keys come back in', () => {
    const save = played();
    const reordered = Object.fromEntries(Object.entries(save).reverse());
    expect(saveHash(reordered)).toBe(saveHash(save));
    expect(saveHash({ ...save, coins: save.coins + 1 })).not.toBe(saveHash(save));
  });

  it('reads PostgREST\'s answers', () => {
    const ok = (d) => (d ? { ok: true } : null);
    expect(classifyRpc({ data: null, error: { code: 'PGRST202' }, status: 404 }, ok).kind).toBe('unavailable');
    expect(classifyRpc({ data: null, error: { code: '42501' }, status: 403 }, ok).kind).toBe('unavailable');
    expect(classifyRpc({ data: null, error: null, status: 200 }, ok).kind).toBe('unavailable');
    expect(classifyRpc({ data: null, error: { code: 'PT413' }, status: 413 }, ok).kind).toBe('too-large');
    expect(classifyRpc({ data: null, error: { code: '' }, status: 0 }, ok).kind).toBe('error');
    expect(classifyRpc({ data: null, error: { code: 'PGRST301' }, status: 401 }, ok).kind).toBe('error');
    expect(classifyRpc({ data: null, error: { code: '' }, status: 503 }, ok).kind).toBe('error');
    expect(classifyRpc({ data: {}, error: null, status: 200 }, ok).kind).toBe('ok');
  });

  // A request that went out with the anon key (no usable session: an expired
  // token whose refresh is failing) is refused with 42501 too, as 401. That
  // read as "no cloud saves here" and turned them off for the session; only
  // a refusal of the user's own token (403) means that.
  it('retries a refusal of the anon key, and a call with no session, rather than switching off', () => {
    const ok = (d) => (d ? { ok: true } : null);
    expect(classifyRpc({ data: null, error: { code: '42501' }, status: 401 }, ok).kind).toBe('error');
    expect(classifyRpc({ data: null, error: { code: 'NO_SESSION' }, status: 0 }, ok).kind).toBe('error');
  });

  it('carries the gems a reversed payment left owed with the save', () => {
    expect(CLOUD_FIELDS).toContain('gemDebt');
  });
});

describe('a return to the game', () => {
  // Desktop windows: one beside another, or on a second monitor, gets focus
  // back without its tab ever hiding, so no visibilitychange. The laptop kept
  // the save the phone had moved on from, and the next change here was met
  // as "Two saves didn't match".
  it('re-reads the account on window focus, and takes a save another device moved on', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    server.write(A, played({ level: 9 }));
    server.gems = null; // nothing bought: nothing more to ask
    toasts.length = 0;
    await vi.advanceTimersByTimeAsync(RECHECK_MIN_MS);
    server.calls = [];
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(server.calls.filter((c) => c.fn === 'get')).toHaveLength(1);
    expect(get().level).toBe(9);
    expect(toasts.map((t) => t.title)).toEqual(['Save loaded from your account']);
  });

  it('reads once for a return that brings focus and visibilitychange together', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    await vi.advanceTimersByTimeAsync(RECHECK_MIN_MS);
    server.calls = [];
    setVisibility('visible');
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(server.calls.filter((c) => c.fn === 'get')).toHaveLength(1);
  });

  // Every return re-reads the save from localStorage (useRehydrateOnFocus),
  // and persist hands back new arrays for the same save: "Saving…" for three
  // seconds, and nothing sent.
  it('does not call a re-read of the same save a change', async () => {
    useGameStore.setState({ ownerUserId: A, ownedCards: [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42, 7] });
    await signIn(A);
    expect(phase()).toBe('saved');
    server.calls = [];
    await useGameStore.persist.rehydrate();
    expect(get().ownedCards).toHaveLength(12);
    expect(phase()).toBe('saved');
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS * 2);
    expect(server.calls).toHaveLength(0);
    // A real change still is one.
    get().addCoins(1);
    expect(phase()).toBe('pending');
  });
});

describe('what Settings says', () => {
  it('names where the save is in each phase', () => {
    const now = new Date(2026, 9, 23, 15, 0);
    const today = new Date(2026, 9, 23, 14, 2).getTime();
    const earlier = new Date(2026, 9, 20, 9, 30).getTime();
    expect(describeSaveStatus({ phase: 'saved', savedAt: today }, now))
      .toBe(`Saved to your account · ${new Date(today).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`);
    expect(describeSaveStatus({ phase: 'saved', savedAt: earlier }, now)).toMatch(/^Saved to your account · .+, .+/);
    expect(describeSaveStatus({ phase: 'pending' }, now)).toBe('Saving…');
    expect(describeSaveStatus({ phase: 'saving' }, now)).toBe('Saving…');
    expect(describeSaveStatus({ phase: 'offline' }, now)).toBe('Couldn’t reach the server — saved on this device, will retry');
    expect(describeSaveStatus({ phase: 'unavailable' }, now)).toBe('Saved on this device only');
    expect(describeSaveStatus({ phase: 'too-large' }, now)).toMatch(/^Saved on this device only/);
    expect(describeSaveStatus({ phase: 'slow' }, now)).toBe('The till is busy. This save will try again in a moment.');
  });
});

describe('signing in', () => {
  it('sends this device\'s save when the account has none', async () => {
    useGameStore.setState({ ownerUserId: A, level: 3, coins: 900 });
    const { out, settled } = await signIn(A);
    expect(out).toBe('pushed');
    expect(server.rows.get(A).rev).toBe(1);
    expect(saveHash(cloudPayload(server.rows.get(A).save))).toBe(saveHash(payloadNow()));
    expect(get().cloudRev).toBe(1);
    expect(phase()).toBe('saved');
    expect(settled).toEqual(['pushed']);
  });

  it('takes the account\'s save on a new device, with its gem mark: no gem is credited twice', async () => {
    // The phone bought 500 gems (mark 500) and has 210 left after spending.
    server.write(A, played({ gems: 210, lastSyncedServerGems: 500 }));
    // A fresh browser: the reconcile alone would see 500 - 0 and credit all of it again.
    const { out, settled } = await signIn(A, { balance: 500 });
    expect(out).toBe('adopted');
    expect(settled).toEqual(['adopted']);
    expect(get().level).toBe(7);
    expect(get().playerName).toBe('Phone Bear');
    expect(get().lastSyncedServerGems).toBe(500);
    expect(get().gems).toBe(210);
    expect(toasts.at(-1).title).toBe('Save loaded from your account');
    // Nothing to send back: the device is in step.
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS * 2);
    expect(server.puts()).toHaveLength(0);
  });

  it('still credits a purchase the account\'s save has not counted yet', async () => {
    server.write(A, played({ gems: 210, lastSyncedServerGems: 500 }));
    await signIn(A, { balance: 800 }); // 300 more bought since that save was sent
    expect(get().gems).toBe(510);
    expect(get().lastSyncedServerGems).toBe(800);
  });

  // The fight log (src/lib/fightLog.js) is a field the server has never heard
  // of. It corrects the amounts round it and hands it back as it was sent.
  it('carries the fight log to the account, past a corrected till, and on to a second device', async () => {
    useGameStore.setState({ ownerUserId: A });
    server.clampSave = (save) => ({ ...save, coins: 100 });
    await signIn(A);
    get().recordBattleResult(false, 0, 0, 0, 3, 0, { mode: 'house', difficulty: 'hard', turns: 6, health: 9, quit: true });
    const { fightLog } = get();
    expect(fightLog).toHaveLength(1);
    expect(await saveNow()).toBe('pushed');
    expect(server.rows.get(A).save.fightLog).toEqual(fightLog);
    expect(get().fightLog).toEqual(fightLog);

    stopCloudSync();
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    expect((await signIn(A)).out).toBe('adopted');
    expect(get().fightLog).toEqual(fightLog);
  });

  // A device that last synced on a client without the log holds a record and a
  // fingerprint with no such field in them. That is not a change it has made.
  it('is not at odds with the account over a field it has only just learned of', async () => {
    const before = (save) => { const { fightLog: _new, ...rest } = save; return rest; };
    useGameStore.setState({ ownerUserId: A, level: 2, ...stampedToday() });
    await signIn(A);
    stopCloudSync();
    const old = before(payloadNow());
    useGameStore.setState({ cloudSyncedHash: saveHash(old) });
    localStorage.setItem(`terrible-teddies-cloud-synced:${A}`, JSON.stringify({ hash: saveHash(old), save: old }));
    server.rows.get(A).save = old;
    server.write(A, before(played({ level: 9 }))); // the other device has not updated either
    toasts.length = 0;
    expect((await signIn(A)).out).toBe('adopted');
    expect(get()).toMatchObject({ level: 9, fightLog: [] });
    expect(readBackup(A)).toBeNull();
    expect(toasts.map((t) => t.title)).toEqual(['Save loaded from your account']);
  });

  // A phone whose tab has been open since before the last release knows none of
  // the newest fields, nor the later chapters, and its uploads leave them out.
  describe('after play on a device with an older copy of the game open', () => {
    const olderCopy = (over) => {
      const { feats: _f, nailedPlaques: _n, shutChapters: _c, fightLog: _l, ...rest } = played({ claimedChapters: ['story_first_round'], ...over });
      return rest;
    };
    const mine = {
      level: 7, claimedChapters: ['story_first_round', 'story_missing_belt'],
      feats: { hard: 12, clean: 3, brawls: 2, crawls: 1 }, nailedPlaques: ['plaque_10'],
      fightLog: [{ t: 1797980000, w: 1, m: 'house' }],
    };
    const syncedThenPlayedThere = async (theirs) => {
      useGameStore.setState({ ownerUserId: A, ...stampedToday(), ...mine });
      const held = payloadNow();
      await signIn(A);
      stopCloudSync();
      server.write(A, theirs);
      expect((await signIn(A)).out).toBe('adopted');
      return held;
    };

    it('keeps the counts, the plaques, the log and the chapters that copy dropped', async () => {
      const held = await syncedThenPlayedThere(olderCopy({ level: 9 }));
      const { feats, nailedPlaques, fightLog, claimedChapters, level } = get();
      expect(level).toBe(9);
      expect({ feats, nailedPlaques, fightLog }).toEqual({ feats: held.feats, nailedPlaques: held.nailedPlaques, fightLog: held.fightLog });
      expect([...claimedChapters].sort()).toEqual([...held.claimedChapters].sort());
      expect([...get().shutChapters].sort()).toEqual([...held.claimedChapters].sort());
      const { coins } = get();
      get().claimPlaque('plaque_10');
      expect(get().coins).toBe(coins);
    });

    it('does not treat a save that only lacks this release\'s claim fields as an older copy', async () => {
      const theirs = played({ level: 9, appliedRewardKeys: ['set:common'], claimedSets: ['common'] });
      delete theirs.levelBonusThrough;
      delete theirs.rewardClaimsFrom;
      delete theirs.rewardKeysRecorded;
      delete theirs.rewardSettledThrough;
      await syncedThenPlayedThere(theirs);
      expect(get().level).toBe(9);
      expect(get().claimedSets).toContain('common');
      expect(get().appliedRewardKeys).toContain('set:common');
      expect(get().levelBonusThrough).toBe(9);
    });

    it('takes a save from a copy that knows them exactly as it is', async () => {
      await syncedThenPlayedThere(played({ level: 9, claimedChapters: ['story_first_round'] }));
      expect(get()).toMatchObject({ nailedPlaques: [], fightLog: [], claimedChapters: ['story_first_round'] });
      expect(get().feats.hard).toBe(0);
    });

    it('brings nothing back past a reset made there', async () => {
      await syncedThenPlayedThere(olderCopy({ level: 9, resetCount: 1, claimedChapters: [] }));
      expect(get()).toMatchObject({ nailedPlaques: [], fightLog: [], claimedChapters: [] });
      expect(get().feats.hard).toBe(0);
    });
  });

  it('keeps this device\'s settings when it takes the account\'s save', async () => {
    useGameStore.setState({ soundEnabled: false, animationsEnabled: false });
    server.write(A, played({ soundEnabled: true, animationsEnabled: true }));
    await signIn(A);
    expect(get().soundEnabled).toBe(false);
    expect(get().animationsEnabled).toBe(false);
  });

  it('takes the account\'s save when this device has not changed since its last sync', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);                    // rev 1: this device's save
    stopCloudSync();
    server.write(A, played({ level: 11 })); // rev 2: another device played on
    toasts.length = 0;
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(get().level).toBe(11);
    expect(readBackup(A)).toBeNull();   // nothing of this device's was lost, so no backup
  });

  it('when both moved, keeps the save with more progress and backs up the other, saying so', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 12 }));     // the other device, far ahead
    useGameStore.setState({ level: 3, coins: 777 }); // this device moved too, a little
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(get().level).toBe(12);
    const backup = readBackup(A);
    expect(backup.save.level).toBe(3);
    expect(backup.save.coins).toBe(777);
    expect(useCloudSave.getState().backups).toMatchObject([{ level: 3 }]);
    expect(toasts.at(-1).title).toBe('Two saves didn’t match');
    expect(toasts.at(-1).description).toContain('Level 12');
  });

  it('when this device is further ahead, sends it over the account\'s and backs that one up', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 4, totalBattles: 1, ownedCards: [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42] }));
    useGameStore.setState({ level: 20, totalBattles: 200 });
    const { out } = await signIn(A);
    expect(out).toBe('pushed');
    expect(server.rows.get(A).rev).toBe(3);
    expect(server.rows.get(A).save.level).toBe(20);
    expect(readBackup(A).save.level).toBe(4);
    expect(server.puts().at(-1).base).toBe(2);
  });

  it('sends a reset to the account instead of taking the pre-reset save back', async () => {
    useGameStore.setState({ ownerUserId: A, level: 9, totalBattles: 80, gems: 3000, lastSyncedServerGems: 3000 });
    await signIn(A);
    get().resetProgress();
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    const row = server.rows.get(A);
    expect(row.rev).toBe(2);
    expect(row.save.level).toBe(1);
    expect(row.save.gems).toBe(3000);          // kept through the reset
    expect(row.save.lastSyncedServerGems).toBe(3000);
    // And a later sign-in leaves it reset.
    stopCloudSync();
    await signIn(A);
    expect(get().level).toBe(1);
  });

  it('never discards a never-synced wiped save that still holds paid items', async () => {
    // A save from before cloud saves, reset after buying: no progress, but
    // 3,000 gems and a Legendary pack it kept. Not an empty save to replace.
    useGameStore.setState({ ownerUserId: A, gems: 3000, lastSyncedServerGems: 3000, legendaryPacks: 1, level: 9 });
    get().resetProgress();
    expect(get().cloudSyncedHash).toBeNull();
    server.write(A, played({ level: 10, totalBattles: 90 }));
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(readBackup(A).save).toMatchObject({ gems: 3000, legendaryPacks: 1 });
    expect(toasts.at(-1).title).toBe('Two saves didn’t match');
  });

  it('never discards a never-synced wiped save whose only paid items are Shortcuts', async () => {
    // Bought gems, spent every one on Instant open and Binder space, reset: no
    // progress and no gems past the starting ones, so the flags are all the
    // money left to show. Rule 5 used to read that as an empty save and take
    // the account's, dropping both unlocks with no backup and no word.
    useGameStore.setState({
      ownerUserId: A, level: 9, instantOpen: true, storageUnlocked: true, bonusDeckSlot: true, firstConvenience: true,
    });
    get().resetProgress();
    expect(get().cloudSyncedHash).toBeNull();
    server.write(A, played({ level: 10, totalBattles: 90 }));
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(readBackup(A).save).toMatchObject({ instantOpen: true, storageUnlocked: true, bonusDeckSlot: true });
    expect(toasts.at(-1).title).toBe('Two saves didn’t match');
  });

  it('never undoes a reset without a word: the account moved on, so the reset save is kept and the player told', async () => {
    useGameStore.setState({ ownerUserId: A, level: 9, totalBattles: 80 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 10, totalBattles: 90 })); // another device played on
    get().resetProgress();                                      // this device reset, offline
    toasts.length = 0;
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(readBackup(A).save.level).toBe(1);
    expect(toasts.at(-1).title).toBe('Two saves didn’t match');
  });

  it('keeps a reset save holding paid items as the backup when the account moved on', async () => {
    useGameStore.setState({ ownerUserId: A, level: 9, totalBattles: 80, gems: 3000, lastSyncedServerGems: 3000 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 10, totalBattles: 90 })); // another device played on
    get().resetProgress();                                      // offline, this device reset
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(readBackup(A).save.gems).toBe(3000);                 // not thrown away as "empty"
  });
});

describe('the calendar\'s own changes', () => {
  // The menu rolls the save over to today on mount (MainMenu: syncSeason in a
  // layout effect, then syncPeriods), before the cloud save's chunk has even
  // loaded, so by the time a decision reads the store a device that has done
  // nothing since its last sync no longer holds the save it synced.
  const openMenu = () => {
    get().syncSeason();
    get().syncPeriods();
  };
  // Noon UTC, not a local time: the season is worked out in UTC and the day
  // rollover in local time, and at noon UTC the two agree on the date in every
  // timezone (a local 20:00 / 09:00 pair broke under Pacific/Kiritimati and LA).
  const day1 = new Date(Date.UTC(2026, 8, 30, 12, 0));   // Wed 30 Sep: the last day of Season 2
  const day2 = new Date(Date.UTC(2026, 9, 1, 12, 0));    // Thu 1 Oct: Season 3, a new day, the same week

  // Yesterday: this device in step with the account at rev 1, a day's
  // challenge counters on it, and the season stamped.
  const syncedYesterday = async (over = {}) => {
    vi.setSystemTime(day1);
    useGameStore.setState({ ownerUserId: A, level: 6, totalBattles: 20, todayWins: 3, todayBattles: 4, ...over });
    openMenu();
    await signIn(A);
    stopCloudSync();
    expect(server.rows.get(A).rev).toBe(1);
    vi.setSystemTime(day2);
  };

  it('a new day here is not a change: a device that is only behind takes the account\'s save, with no conflict', async () => {
    await syncedYesterday();
    // The phone opened today and played on (rev 2).
    server.write(A, { ...server.rows.get(A).save, ...stampedToday(), todayWins: 0, todayBattles: 0, level: 8, totalBattles: 30 });
    openMenu();
    expect(get().todayWins).toBe(0); // the rollover did write to this device's save
    toasts.length = 0;
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(get().level).toBe(8);
    expect(readBackup(A)).toBeNull();
    expect(toasts.map((t) => t.title)).toEqual(['Save loaded from your account']);
  });

  it('…nor, on a progress tie, does its old save go over the account\'s', async () => {
    await syncedYesterday({ gems: 210, lastSyncedServerGems: 500 });
    // The phone spent its gems on three Premium packs and took a new name:
    // no progress either way, so a "both moved" tie would keep this device's.
    server.write(A, { ...server.rows.get(A).save, ...stampedToday(), todayWins: 0, todayBattles: 0, gems: 0, premiumPacks: 3, playerName: 'Renamed Bear' });
    openMenu();
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect([get().gems, get().premiumPacks, get().playerName]).toEqual([0, 3, 'Renamed Bear']);
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS * 2);
    expect(server.puts().slice(1)).toHaveLength(0); // nothing sent over it
    expect(server.rows.get(A).save.premiumPacks).toBe(3);
  });

  it('a new season here, with the tiers it owed delivered, is not a change either', async () => {
    // Season 2's pass, Premium, 1,500 XP in and nothing claimed: its end
    // delivers cards, coins, gems, packs and a border on whichever device
    // opens first.
    await syncedYesterday({ seasonKey: 'season-2', seasonXP: 1500, hasBattlePassPremium: true });
    expect(get().seasonKey).toBe('season-2');
    server.write(A, { ...server.rows.get(A).save, ...stampedToday(), level: 9, totalBattles: 40, seasonXP: 0, hasBattlePassPremium: false });
    const gemsBefore = get().gems;
    openMenu();
    expect(get().seasonKey).toBe('season-3');
    expect(get().gems).toBeGreaterThan(gemsBefore); // delivered here
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(get().level).toBe(9);
    expect(readBackup(A)).toBeNull();
  });

  it('a change of the player\'s own on top of the new day is still one: both moved', async () => {
    await syncedYesterday();
    server.write(A, { ...server.rows.get(A).save, ...stampedToday(), level: 12, totalBattles: 120 });
    openMenu();
    const rolled = get().coins;
    get().addCoins(500); // the daily reward, claimed before the account answered
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(readBackup(A).save.coins).toBe(rolled + 500);
    expect(toasts.at(-1).title).toBe('Two saves didn’t match');
  });

  it('brings an account save from an earlier day up to today when it takes it, and sends that back', async () => {
    vi.setSystemTime(day1);
    const yesterday = played({ ...stampedToday(), todayWins: 9, todayBattles: 20, claimedChallenges: ['d-yesterday'] });
    vi.setSystemTime(day2);
    server.write(A, yesterday);
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    // Yesterday's nine wins no longer count towards today's challenges.
    expect([get().todayWins, get().todayBattles, get().dailyStatsDate]).toEqual([0, 0, day2.toDateString()]);
    expect(get().claimedChallenges).toEqual([]);
    expect(get().seasonKey).toBe('season-3');
    expect(phase()).toBe('pending');
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(server.puts().map((p) => p.base)).toEqual([1]);
    expect(server.rows.get(A).save.todayWins).toBe(0);
    expect(phase()).toBe('saved');
  });

  it('a day rolled over by Challenges alone, while the game sat open, is not a change either', async () => {
    await syncedYesterday();
    await signIn(A); // the game is open from yesterday: in step at rev 1
    server.write(A, { ...server.rows.get(A).save, ...stampedToday(), todayWins: 0, todayBattles: 0, level: 8 });
    toasts.length = 0;
    // This morning, Challenges opens first (it rolls only the day) and then
    // the tab is left and come back to: its rollover is sent, refused (the
    // phone wrote rev 2), and decided again.
    get().syncPeriods();
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(get().level).toBe(8);
    expect(readBackup(A)).toBeNull();
    expect(toasts.map((t) => t.title)).toEqual(['Save loaded from your account']);
  });

  // The sign-in pays for what this save had done before it counted. The phone
  // played on before that payment had gone up: nobody played here.
  it('achievements backdated here are not a change either', async () => {
    await syncedYesterday({ totalWins: 12 });
    server.write(A, { ...server.rows.get(A).save, ...stampedToday(), todayWins: 0, todayBattles: 0, level: 8, totalBattles: 30 });
    openMenu();
    const before = get().coins;
    expect(get().settleAchievements({ together: true }).map((a) => a.id)).toEqual(['first_win', 'win_10']);
    expect(get().coins).toBeGreaterThan(before);
    toasts.length = 0;
    const { out } = await signIn(A);
    expect(out).toBe('adopted');
    expect(get().level).toBe(8);
    expect(readBackup(A)).toBeNull();
    expect(toasts.map((t) => t.title)).toEqual(['Save loaded from your account']);
  });

  it('works the rollover out on a scratch copy: the save in play and the stored one are untouched', () => {
    vi.setSystemTime(day2);
    useGameStore.setState({ ownerUserId: A, level: 4, seasonKey: 'season-2', seasonXP: 300, dailyStatsDate: day1.toDateString(), todayWins: 5 });
    const stored = localStorage.getItem(STORAGE_KEY);
    const before = payloadNow();
    const rolled = rollForward(before);
    expect([rolled.seasonKey, rolled.seasonXP, rolled.todayWins]).toEqual(['season-3', 0, 0]);
    expect(rolled.coins).toBeGreaterThan(before.coins); // what Season 2 still owed
    expect(payloadNow()).toEqual(before);
    expect(get().pendingSeasonDeliveries).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(stored);
  });

  it('believes its record of the synced save only while it is that save', async () => {
    await syncedYesterday();
    const key = `terrible-teddies-cloud-synced:${A}`;
    const record = JSON.parse(localStorage.getItem(key));
    expect(record.hash).toBe(get().cloudSyncedHash);
    expect(lastSyncedSave(A, get().cloudSyncedHash)).toEqual(record.save);
    // A record that is not the save under that fingerprint (another tab's,
    // half-written), or a fingerprint it is not for: not believed, so the
    // decision falls back to "both moved" rather than taking a guess.
    localStorage.setItem(key, JSON.stringify({ ...record, save: { ...record.save, coins: 1 } }));
    expect(lastSyncedSave(A, get().cloudSyncedHash)).toBeNull();
    localStorage.setItem(key, JSON.stringify(record));
    expect(lastSyncedSave(A, 'another-save')).toBeNull();
    expect(lastSyncedSave(B, get().cloudSyncedHash)).toBeNull();
  });

  it('brings the backup up to today when the player switches to it', async () => {
    await syncedYesterday({ level: 3, coins: 777 });
    server.write(A, { ...server.rows.get(A).save, ...stampedToday(), level: 12, totalBattles: 120 });
    useGameStore.setState({ coins: 778 }); // moved here too: the next sign-in keeps a backup
    await signIn(A);
    expect(readBackup(A).save.dailyStatsDate).toBe(day1.toDateString());
    switchToBackupSave();
    // Its 778 coins, plus what Season 2 still owed it (tier 1 opens at 0 XP).
    expect(get().coins).toBe(778 + BATTLE_PASS_REWARDS[0].free.amount);
    expect([get().todayWins, get().dailyStatsDate, get().seasonKey]).toEqual([0, day2.toDateString(), 'season-3']);
  });
});

describe('a refused write', () => {
  it('in the middle of a decision, decides again and still settles and tells the player once', async () => {
    const starter = [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42];
    useGameStore.setState({ ownerUserId: A, level: 20, totalBattles: 200 });
    server.write(A, played({ level: 4, totalBattles: 1, ownedCards: starter }));
    // Between this device's read and its write, another device sends rev 2.
    server.afterGet = () => server.write(A, played({ level: 5, totalBattles: 2, ownedCards: starter }));
    const { out, settled } = await signIn(A);
    expect(out).toBe('pushed');
    expect(server.puts().map((p) => p.base)).toEqual([1, 2]);
    expect(server.rows.get(A).save.level).toBe(20);
    expect(readBackup(A).save.level).toBe(5); // the newest of the two it replaced
    expect(settled).toEqual(['pushed']);
    expect(toasts).toHaveLength(1);
  });

  it('re-reads and decides again: the account moved on, this device has more → sent on top, other backed up', async () => {
    useGameStore.setState({ ownerUserId: A, level: 5, totalBattles: 40 });
    await signIn(A);
    server.write(A, played({ level: 2, totalBattles: 2, ownedCards: [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42] }));
    get().recordBattleResult(true);
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    const puts = server.puts();
    expect(puts.map((p) => p.base)).toEqual([0, 1, 2]); // first save, refused at 1, sent at 2
    expect(server.rows.get(A).rev).toBe(3);
    expect(server.rows.get(A).save.totalBattles).toBe(41);
    expect(readBackup(A).save.level).toBe(2);
  });

  it('a refusal over a save this device sent itself is no conflict: no backup, no toast', async () => {
    useGameStore.setState({ ownerUserId: A, level: 5 });
    await signIn(A);
    toasts.length = 0;
    // The tab is hidden with a change: the keepalive lands, its answer is lost.
    get().addCoins(10);
    server.mode = 'lose-answer';
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(server.rows.get(A).rev).toBe(2);
    expect(get().cloudRev).toBe(1);   // this device never heard
    server.mode = 'ok';
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    get().addCoins(5);
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(server.rows.get(A).save.coins).toBe(get().coins);
    expect(readBackup(A)).toBeNull();
    expect(toasts).toHaveLength(0);
  });
});

describe('sending changes', () => {
  it('waits for a few quiet seconds and sends once', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    server.calls = [];
    get().addCoins(1);
    expect(phase()).toBe('pending');
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS - 500);
    get().addCoins(1);
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS - 500);
    expect(server.puts()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(server.puts()).toHaveLength(1);
    expect(server.rows.get(A).save.coins).toBe(get().coins);
    expect(phase()).toBe('saved');
  });

  it('ignores changes to this device\'s own settings', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    server.calls = [];
    get().setSoundEnabled(false);
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS * 2);
    expect(server.calls).toHaveLength(0);
  });

  it('sends at once, as a keepalive, when the tab is hidden', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    get().addCoins(25);
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    const last = server.puts().at(-1);
    expect(last.keepalive).toBe(true);
    expect(last.token).toBe(`token-${A}`);
    expect(server.rows.get(A).save.coins).toBe(get().coins);
    // pagehide right after: already sent, so nothing more goes.
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(2);
  });

  // GameBoard's pagehide listener, which books an abandoned battle as a loss.
  // Registered after the cloud save's, as GameBoard mounts after sign-in.
  let detachBoard = null;
  const abandonOnPageHide = () => {
    const book = () => get().recordBattleResult(false);
    window.addEventListener('pagehide', book);
    detachBoard = () => window.removeEventListener('pagehide', book);
  };
  afterEach(() => {
    detachBoard?.();
    detachBoard = null;
  });

  it('holds the send through a battle until its result, then sends the result', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    get().addCoins(5); // a change waiting when the battle starts
    document.documentElement.dataset.screen = 'battle';
    // Switched away first, closed later: hidden, then pagehide.
    setVisibility('hidden');
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(server.puts()).toHaveLength(1); // only the first save from sign-in
    // GameBoard's pagehide listener books the abandoned battle as a loss.
    get().recordBattleResult(false);
    await vi.advanceTimersByTimeAsync(0);
    const last = server.puts().at(-1);
    expect(last.keepalive).toBe(true);
    expect(server.rows.get(A).save.totalLosses).toBe(1);
    expect(server.rows.get(A).save.coins).toBe(get().coins);
  });

  it('a reload or close of the tab in front, mid-battle, still sends the abandoned battle\'s loss', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    get().addCoins(5);
    document.documentElement.dataset.screen = 'battle';
    abandonOnPageHide();
    // The browser's own order on the way out: pagehide while still visible
    // (GameBoard books the loss in its listener, after ours), then hidden.
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(server.puts()).toHaveLength(2);
    const last = server.puts().at(-1);
    expect(last.keepalive).toBe(true);
    expect(last.save.totalLosses).toBe(1);
    expect(server.rows.get(A).save.coins).toBe(get().coins);
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(2); // sent once, the whole result in it
    expect(server.rows.get(A).save).toMatchObject({ totalLosses: 1, totalBattles: 1, xp: get().xp, coins: get().coins });
  });

  it('…and sends what was waiting, once hidden, when there was no result to book', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    get().addCoins(5);
    document.documentElement.dataset.screen = 'battle'; // a board with no battle joined yet
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(server.puts()).toHaveLength(1); // held for a result that may follow
    setVisibility('hidden'); // after every pagehide listener: nothing more is coming
    await vi.advanceTimersByTimeAsync(0);
    expect(server.puts()).toHaveLength(2);
    expect(server.puts().at(-1).keepalive).toBe(true);
    expect(server.rows.get(A).save.coins).toBe(get().coins);
  });

  it('a plain send still out when the page goes does not keep the keepalive one back', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    get().addCoins(7);
    server.gate = new Promise(() => {}); // unloading cancels it: it never lands
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(phase()).toBe('saving');
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    const last = server.puts().at(-1);
    expect(last.keepalive).toBe(true);
    expect(server.rows.get(A).save.coins).toBe(get().coins);
  });

  it('a page back from the back/forward cache waits its few seconds again', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pageshow'));
    get().addCoins(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(server.puts()).toHaveLength(1);
    expect(phase()).toBe('pending');
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(2);
    expect(server.puts().at(-1).keepalive).toBeUndefined();
  });

  it('retries a failed send, backing off, and says so meanwhile', async () => {
    // No jitter: with it, the second retry (4 s ± 20%) could land inside the
    // 2.5 s this checks it waits past the first (2 s ± 20%), now and then.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    server.mode = 'offline';
    get().addCoins(3);
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(phase()).toBe('offline');
    const failed = server.puts().length;
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 1.25);
    expect(server.puts().length).toBe(failed + 1);   // first retry ~2s
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 1.25);
    expect(server.puts().length).toBe(failed + 1);   // the next waits ~4s
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 2);
    expect(server.puts().length).toBe(failed + 2);
    server.mode = 'ok';
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 5);
    expect(phase()).toBe('saved');
    expect(server.rows.get(A).save.coins).toBe(get().coins);
  });

  it('puts the corrected till back when the server clamps a balance no play could reach', async () => {
    useGameStore.setState({ ownerUserId: A, coins: 100 });
    await signIn(A);
    server.clampSave = (save) => ({ ...save, coins: 100 });
    get().addCoins(5_000_000);
    expect(await saveNow()).toBe('pushed');
    expect(get().coins).toBe(100);
    expect(toasts.some((toast) => toast.title === 'Till corrected')).toBe(true);
    expect(server.rows.get(A).save.coins).toBe(100);
    // Settled: the corrected save is not sent again as a change.
    expect(phase()).toBe('saved');
    server.calls = [];
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS * 2);
    expect(server.puts()).toHaveLength(0);
  });

  it('waits and retries when the server is limiting saves', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    server.mode = 'slow';
    get().addCoins(3);
    expect(await saveNow()).toBe('slow');
    expect(phase()).toBe('slow');
    server.mode = 'ok';
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 2);
    expect(phase()).toBe('saved');
    expect(server.rows.get(A).save.coins).toBe(get().coins);
  });

  it('saveNow sends a waiting change straight away (Sign Out)', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    get().addCoins(9);
    expect(await saveNow()).toBe('pushed');
    expect(server.rows.get(A).save.coins).toBe(get().coins);
  });

  it('does not send a save over the size cap, and says it stays on this device', async () => {
    useGameStore.setState({ ownerUserId: A });
    await signIn(A);
    server.calls = [];
    get().saveDeck('x'.repeat(CLOUD_SAVE_MAX_BYTES), [1]);
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(server.calls).toHaveLength(0);
    expect(phase()).toBe('too-large');
  });
});

// The live rules (20261215200000_server_save_economy.sql), as saveEconomy.js
// mirrors them: the account keeps only the amounts the server's own ledgers
// can explain, and answers every write with that. Its ledgers have never heard
// of a Battle Pass tile, a level reward or an achievement.
describe('an account that keeps only what its ledgers explain', () => {
  const keepLedgers = (ledger = {}) => {
    let wallet = null;
    server.clampSave = (save) => {
      wallet = (wallet ? reconcileEconomy({ accepted: wallet, incoming: save, ledger }) : anchorEconomy(save, ledger)).accepted;
      return overlayServerSave(save, wallet);
    };
  };
  const rewards = () => {
    const { coins, gems, cardPacks, instantOpen, level, xp } = get();
    return { coins, gems, cardPacks, instantOpen, level, xp };
  };
  // A pass tile, a level reward, some XP and a shortcut bought with earned gems.
  const earn = () => {
    expect(get().claimBattlePassTier(4, 'free').ok).toBe(true);
    expect(get().claimLevelReward(3)).toMatchObject({ packs: 1 });
    get().addXP(40);
    get().addCoins(300);
    expect(get().buyConvenience('instant_open')).toMatchObject({ ok: true });
  };
  const start = { ownerUserId: A, level: 6, gems: 120, coins: 400, seasonXP: 600, totalBattles: 20 };

  it('leaves earned rewards on the device that earned them, without a word', async () => {
    useGameStore.setState({ ...start, ...stampedToday() });
    keepLedgers();
    await signIn(A);
    earn();
    const mine = rewards();
    expect(await saveNow()).toBe('pushed');
    expect(server.rows.get(A).save.gems).toBeLessThan(mine.gems + 80); // the account's copy is short of them
    expect(rewards()).toEqual(mine);
    expect(toasts).toEqual([]);
    expect(phase()).toBe('saved');
  });

  it('and still does at the next look at the account, sending nothing', async () => {
    useGameStore.setState({ ...start, ...stampedToday() });
    keepLedgers();
    await signIn(A);
    earn();
    await saveNow();
    const mine = rewards();
    stopCloudSync();
    server.calls = [];
    const { out, settled } = await signIn(A);
    expect([out, settled]).toEqual(['in-sync', ['in-sync']]);
    expect(rewards()).toEqual(mine);
    expect(server.puts()).toHaveLength(0);
    expect(toasts).toEqual([]);
    expect(readBackup(A)).toBeNull();
  });

  it('what the ledgers miss adds up over months without ever being taken for one big jump', async () => {
    useGameStore.setState({ ...start, ...stampedToday() });
    keepLedgers();
    await signIn(A);
    const before = get().coins;
    for (let i = 0; i < 30; i += 1) {
      get().addCoins(20_000);
      await saveNow();
    }
    expect(get().coins).toBe(before + 600_000);
    expect(toasts).toEqual([]);
  });

  it('a send whose answer never came is known for this device\'s own, corrected or not', async () => {
    useGameStore.setState({ ...start, ...stampedToday() });
    keepLedgers();
    await signIn(A);
    earn();
    const mine = rewards();
    server.mode = 'lose-answer';
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(server.rows.get(A).rev).toBe(2);
    expect(get().cloudRev).toBe(1);
    stopCloudSync();
    // The next visit.
    server.mode = 'ok';
    setVisibility('visible');
    const { out } = await signIn(A);
    expect(out).toBe('pushed');
    expect(rewards()).toEqual(mine);
    expect(readBackup(A)).toBeNull();
    expect(toasts).toEqual([]);
  });

  it('grants the account thinks are uncollected are not a second save to load', async () => {
    useGameStore.setState({ ...start, ...stampedToday() });
    await signIn(A);
    // A battle's coins, credited here and spent here; the server's copy of the
    // save adds them on again when it is read.
    server.projectSave = (save) => ({ ...save, coins: save.coins + 45 });
    const coins = get().coins;
    stopCloudSync();
    const { out } = await signIn(A);
    expect(out).toBe('in-sync');
    expect(get().coins).toBe(coins);
    expect(toasts).toEqual([]);
    // With something new to send, it goes on top.
    get().addCoins(7);
    stopCloudSync();
    expect((await signIn(A)).out).toBe('pushed');
    expect(server.rows.get(A).save.coins).toBe(coins + 7);
    expect(toasts).toEqual([]);
  });

  it('come back after someone else has signed in on the same device', async () => {
    useGameStore.setState({ ...start, ...stampedToday() });
    keepLedgers();
    await signIn(A);
    earn();
    await saveNow();
    const mine = rewards();
    const rowA = server.clampSave;
    stopCloudSync();
    server.clampSave = null;
    await signIn(B);
    expect(get().instantOpen).toBe(false);
    stopCloudSync();
    server.clampSave = rowA;
    await signIn(A);
    expect(rewards()).toEqual(mine);
    expect(toasts).toEqual([]);
  });

  it('something earned or spent while a save is out is not undone by its answer', async () => {
    useGameStore.setState({ ...start, ...stampedToday(), coins: 2_000_000 });
    server.clampSave = (save) => ({ ...save, coins: 100, gems: 5 });
    let answer;
    server.gate = new Promise((resolve) => { answer = resolve; });
    const signing = signIn(A);
    await vi.advanceTimersByTimeAsync(0);
    get().addGems(5);
    get().spendCoins(200);
    server.gate = null;
    answer();
    await signing;
    // Judged on the upload that carries it, which is already waiting.
    expect(get().gems).toBe(125);
    expect(phase()).toBe('pending');
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(get().coins).toBeLessThan(1000);
    expect(phase()).toBe('saved');
  });

  it('the gem books stay this device\'s, so a purchase is neither credited twice nor read as a chargeback', async () => {
    useGameStore.setState({ ...start, ...stampedToday(), gems: 510, lastSyncedServerGems: 500 });
    await signIn(A);
    // Spent 80: the device's mark follows. The server's copy keeps the old one.
    useGameStore.setState({ gems: 430, lastSyncedServerGems: 420 });
    server.clampSave = (save) => ({ ...save, lastSyncedServerGems: 500, pendingGemCharges: [], gemDebt: 0 });
    await saveNow();
    expect(get().lastSyncedServerGems).toBe(420);
    get().reconcileServerGems(420, A);
    expect(get().gems).toBe(430);
  });
});

// A shortcut bought with bought gems, while the account's save has moved on.
// The server as it is live (20261222120000_save_allowance.sql): it settles the
// gems and their mark as it hands a save back, and adds what it has sold to
// the save it keeps, though not to one it only reads out.
describe('a shortcut paid for while another device was ahead', () => {
  const PRICE = 80;
  const quote = (s) => s.pendingGemCharges;
  let sold;
  // The store's own press (buyConvenience), less the request it sends: here
  // the tests are the server, and answer it when they like.
  const press = () => useGameStore.setState((s) => ({
    gems: s.gems - PRICE, instantOpen: true, pendingGemCharges: [...quote(s), PRICE],
  }));
  const charge = () => { server.gems -= PRICE; sold = { instantOpen: true }; };
  const receipt = () => get().adoptConvenienceReceipt({ ok: true, charged: PRICE, balance: server.gems, replay: false }, PRICE, A);
  const laptopPlays = (over = {}) => server.write(A, {
    ...server.rows.get(A).save, ...stampedToday(), level: 9, totalBattles: 60, gems: 610, ...over,
  });

  beforeEach(async () => {
    sold = {};
    server.gems = 550;
    server.settled = true;
    server.clampSave = (save) => ({ ...save, ...sold });
    server.projectSave = (save) => {
      const delta = server.gems - save.lastSyncedServerGems;
      const quoted = delta < 0 && quote(save).includes(-delta);
      return {
        ...save,
        gems: quoted ? save.gems : save.gems + delta,
        lastSyncedServerGems: server.gems,
        pendingGemCharges: quoted ? quote(save).filter((n) => n !== -delta) : quote(save),
      };
    };
    useGameStore.setState({
      ownerUserId: A, level: 6, totalBattles: 20, gems: 560, lastSyncedServerGems: 550, ...stampedToday(),
    });
    await signIn(A);
    toasts.length = 0;
  });

  // Whatever the order, what is left is one charge and one shortcut.
  const paidOnce = async () => {
    get().reconcileServerGems(server.gems, A);
    get().addCoins(5);
    await saveNow();
    expect([get().gems, get().lastSyncedServerGems, quote(get()), get().gemDebt]).toEqual([530, 470, [], 0]);
    expect(get().instantOpen).toBe(true);
    expect(server.rows.get(A).save.instantOpen).toBe(true);
    expect(toasts.map((t) => t.title)).not.toContain('Till corrected');
  };

  it('is kept when the receipt came first, as it nearly always does', async () => {
    laptopPlays();
    press();
    charge();
    receipt();
    expect(await saveNow()).toBe('adopted');
    await paidOnce();
  });

  it('is kept when the server charged and its answer was lost', async () => {
    laptopPlays();
    press();
    charge();
    expect(await saveNow()).toBe('adopted');
    await paidOnce();
  });

  it('is kept when the receipt comes after the account\'s save was taken', async () => {
    laptopPlays();
    press();
    charge();
    expect(await saveNow()).toBe('adopted');
    receipt();
    await paidOnce();
  });

  it('is kept when the charge itself lands after the account\'s save was taken', async () => {
    laptopPlays();
    press();
    expect(await saveNow()).toBe('adopted');
    expect(get().gems).toBe(610);              // not charged for yet
    charge();
    receipt();
    await paidOnce();
  });

  it('pressed again before it is back, it costs nothing', async () => {
    laptopPlays();
    press();
    charge();
    receipt();
    await saveNow();
    press();
    get().adoptConvenienceReceipt({ ok: false, reason: 'owned' }, PRICE, A);
    await paidOnce();
  });

  // A press the server never heard of leaves its quote in the save for good.
  // The account's copy counts that spend, so it is not taken off again.
  it('a quote the account\'s save already counts is never charged a second time', async () => {
    press();
    await saveNow();
    let gems = 480;
    expect([get().gems, quote(get())]).toEqual([gems, [PRICE]]);
    for (let trip = 1; trip <= 3; trip += 1) {
      gems += 100;
      laptopPlays({ gems, totalBattles: 60 + trip });
      stopCloudSync();
      expect((await signIn(A, { balance: 550 })).out).toBe('adopted');
      expect([get().gems, quote(get())]).toEqual([gems, [PRICE]]);
    }
  });
});

// Two devices on one account that keeps only what its ledgers explain: each
// has its own localStorage, and the player goes from one to the other.
describe('two devices', () => {
  let shelf;
  let wallet;
  const start = {
    level: 6, xp: 0, gems: 120, coins: 400, seasonXP: 600, totalBattles: 20, tutorialCompleted: true,
    completedAchievements: ['first_win'], // so that win() below is a win like any other
  };

  // The live rules' own shape: it answers with the ledgers' amounts, freezes
  // the gem mark at the first save's, and reads bought gems back into `gems`.
  const liveRules = () => {
    wallet = null;
    server.gems = null;
    server.clampSave = (save) => {
      const ledger = { purchasedGems: server.gems ?? 0, battles: save.totalBattles };
      wallet = (wallet ? reconcileEconomy({ accepted: wallet, incoming: save, ledger }) : anchorEconomy(save, ledger)).accepted;
      return { ...overlayServerSave(save, wallet), lastSyncedServerGems: 0, claimedPlaques: [], cardStars: {} };
    };
    server.projectSave = (save) => ({
      ...save, gems: wallet.gems + wallet.gemBank + Math.max(0, (server.gems ?? 0) - wallet.purchasedGemsMark),
    });
  };
  const putDown = (name) => {
    stopCloudSync();
    shelf[name] = Object.entries({ ...localStorage });
  };
  const pickUp = async (name) => {
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    localStorage.clear();
    for (const [k, v] of shelf[name] ?? []) localStorage.setItem(k, v);
    await useGameStore.persist.rehydrate();
    toasts.length = 0;
    // As App does: the reconcile runs on what the server's books say then.
    bindSaveToUser(A);
    return startCloudSync({
      userId: A, accessToken: 'token-1',
      onSettled: () => { if (server.gems !== null) get().reconcileServerGems(server.gems, A); },
    });
  };
  const win = () => {
    get().addXP(25);
    useGameStore.setState({ totalBattles: get().totalBattles + 1, totalWins: get().totalWins + 1 });
  };
  const titles = () => toasts.map((t) => t.title);

  beforeEach(async () => {
    shelf = {};
    liveRules();
    useGameStore.setState({ ownerUserId: A, ...start, ...stampedToday() });
    await signIn(A);
    putDown('phone');
  });

  it('play on the laptop is picked up by the phone, on top of what only the phone had', async () => {
    await pickUp('phone');
    expect(get().claimBattlePassTier(4, 'free').ok).toBe(true);
    get().addCoins(300);
    useGameStore.setState({ ownedCards: [...get().ownedCards, 66], cardStars: { 1: 2 }, claimedPlaques: ['plaque_10'] });
    expect(get().buyConvenience('instant_open')).toMatchObject({ ok: true });
    await saveNow();
    const phone = get();
    putDown('phone');

    await pickUp('laptop');
    expect(get().instantOpen).toBe(false);     // the account has not got them
    const before = get().coins;
    win();
    win();
    get().spendCoins(150);
    await saveNow();
    const laptop = get();
    putDown('laptop');

    expect(await pickUp('phone')).toBe('adopted');
    expect(titles()).toEqual(['Save loaded from your account']);
    expect(readBackup(A)).toBeNull();
    expect(get().totalBattles).toBe(22);
    expect(get().coins).toBe(phone.coins + laptop.coins - before);
    expect(get().ownedCards).toContain(66);
    expect(get().cardStars).toEqual({ 1: 2 });
    expect(get().claimedPlaques).toEqual(['plaque_10']);
    expect(get().instantOpen).toBe(true);
    expect(get().gems).toBe(phone.gems);
    const life = (save) => progressOf({ ...save, ownedCards: [], totalBattles: 0 });
    expect(life(get()) - life(phone)).toBe(50);
    expect(get().claimedBattlePassRewards).toEqual(laptop.claimedBattlePassRewards);

    // And again, back and forth: nothing is lost, doubled or argued over.
    const held = { coins: get().coins, cards: get().ownedCards.length, gems: get().gems, level: get().level, xp: get().xp };
    putDown('phone');
    for (let i = 0; i < 3; i += 1) {
      for (const device of ['laptop', 'phone']) {
        await pickUp(device);
        expect(titles().filter((t) => t !== 'Save loaded from your account')).toEqual([]);
        putDown(device);
      }
    }
    await pickUp('phone');
    expect({ coins: get().coins, cards: get().ownedCards.length, gems: get().gems, level: get().level, xp: get().xp }).toEqual(held);
  });

  it('a reset on one device holds on the other, which keeps only what a reset keeps', async () => {
    await pickUp('phone');
    get().addCoins(5000);
    get().addGems(30);
    get().addXP(900);
    useGameStore.setState({ unlockedCosmetics: ['gold-border'] });
    await saveNow();
    putDown('phone');

    await pickUp('laptop');
    get().resetProgress();
    get().addXP(700);                         // and played on, past where the phone left off
    await saveNow();
    putDown('laptop');

    expect(await pickUp('phone')).toBe('adopted');
    expect(titles()).toEqual(['Save loaded from your account']);
    const account = server.rows.get(A).save;
    expect(account.coins).toBeLessThan(1500);
    expect([get().coins, get().level, get().xp]).toEqual([account.coins, account.level, account.xp]);
    expect(get().gems).toBe(account.gems + 30);
    expect(get().unlockedCosmetics).toEqual(['gold-border']);
  });

  it('a purchase is credited once, however many devices the account is opened on', async () => {
    server.gems = 500;
    await pickUp('phone');
    expect(get().gems).toBe(620);
    await saveNow();
    putDown('phone');
    for (const device of ['laptop', 'tablet', 'work']) {
      await pickUp(device);
      expect([device, get().gems, get().lastSyncedServerGems]).toEqual([device, 620, 500]);
      putDown(device);
    }
    // Another one lands while the laptop is away.
    server.gems = 550;
    await pickUp('laptop');
    expect(get().gems).toBe(670);
  });

  it('a purchase landing while a new device takes the save is still credited, once', async () => {
    server.gems = 500;
    await pickUp('phone');
    await saveNow();
    putDown('phone');
    const read = server.readGems.bind(server);
    vi.spyOn(server, 'readGems').mockImplementationOnce(() => { server.gems = 660; return read(); });
    expect(await pickUp('laptop')).toBe('offline'); // it could not tell, so it asks again
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 1.25);
    expect([get().gems, get().lastSyncedServerGems]).toEqual([780, 660]);
  });

  // 20261222120000_save_allowance.sql: the answer's gems and its mark agree.
  it('a save whose gems the server has settled is taken as it is, with no further request', async () => {
    server.gems = 420;
    server.settled = true;
    server.clampSave = null;
    server.projectSave = (save) => ({ ...save, gems: 540, lastSyncedServerGems: 420, pendingGemCharges: [40] });
    await pickUp('phone');
    expect(get().gems).toBe(540);
    server.calls.length = 0;
    putDown('phone');

    await pickUp('laptop');
    expect(server.calls.map((c) => c.fn)).toEqual(['get']);
    expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([540, 420, [40]]);
  });

  it('nothing done here while the books were being read is written over', async () => {
    await pickUp('phone');
    putDown('phone');
    await pickUp('laptop');
    win();
    await saveNow();
    putDown('laptop');
    vi.spyOn(server, 'readGems').mockImplementationOnce(() => { get().addCoins(77); return { ok: true, gems: null }; });
    await pickUp('phone');
    expect(titles()).toEqual(['Two saves didn’t match']);
    expect(readBackup(A).save.coins).toBe(477);
  });

  it('a send that never arrived is not mistaken for the other device\'s', async () => {
    await pickUp('phone');
    server.mode = 'offline';
    get().addCoins(90);
    await saveNow();
    putDown('phone');
    server.mode = 'ok';
    await pickUp('laptop');
    get().spendCoins(100);                     // nothing but an amount moves
    await saveNow();
    putDown('laptop');
    await pickUp('phone');
    expect(titles()).toEqual(['Two saves didn’t match']);
    expect(readBackup(A)).not.toBeNull();
  });

  it('a send whose answer was lost is this device\'s own at the retry, and leaves the backup alone', async () => {
    await pickUp('phone');
    localStorage.setItem(`terrible-teddies-backup:${A}`, JSON.stringify({ savedAt: 1, level: 9, cards: 20, save: played({ level: 9 }) }));
    server.mode = 'lose-answer';
    win();
    expect(await saveNow()).toBe('offline');
    server.mode = 'ok';
    win();                                     // and played on before the retry
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 1.25);
    expect(phase()).toBe('saved');
    expect(get().totalBattles).toBe(22);
    expect(cloudPayload(server.rows.get(A).save).totalBattles).toBe(22);
    expect(titles()).toEqual([]);
    expect(readBackup(A).level).toBe(9);
  });

  // A page closed in the middle of a battle: the loss goes as it closes.
  const closeUnheard = async (name) => {
    server.mode = 'lose-answer';
    useGameStore.setState({ totalBattles: get().totalBattles + 1, totalLosses: get().totalLosses + 1 });
    await saveNow();
    server.mode = 'ok';
    putDown(name);
  };
  // The migration is applied: it keeps what a save says, and names the writes.
  const migrate = () => {
    server.clampSave = null;
    server.projectSave = null;
    server.settled = true;
  };

  it('a last send that landed unheard is in the account: nothing to argue over, or to pay again', async () => {
    await pickUp('phone');
    get().addCoins(2000);
    get().addGems(30);
    useGameStore.setState({ ownedCards: [...get().ownedCards, 66] });
    await saveNow();                          // held here: the live rules refuse them
    migrate();
    await closeUnheard('phone');
    const phone = get();

    await pickUp('laptop');
    expect(get().coins).toBe(phone.coins);
    win();
    await saveNow();
    win();
    await saveNow();
    putDown('laptop');

    expect(await pickUp('phone')).toBe('adopted');
    expect(titles()).toEqual(['Save loaded from your account']);
    expect(readBackup(A)).toBeNull();
    expect([get().coins, get().gems]).toEqual([phone.coins, phone.gems]);
    expect(get().totalBattles).toBe(phone.totalBattles + 2);
    expect(get().ownedCards.filter((id) => id === 66)).toHaveLength(1);
  });

  it('and one that did not land is not taken for one that did', async () => {
    migrate();
    await pickUp('phone');
    server.mode = 'offline';
    win();
    await saveNow();
    server.mode = 'ok';
    putDown('phone');
    await pickUp('laptop');
    win();
    win();
    await saveNow();
    putDown('laptop');
    await pickUp('phone');
    expect(titles()).toEqual(['Two saves didn’t match']);
    expect(readBackup(A)).not.toBeNull();
  });

  it('rewards the account lacks come back less what was spent of them since', async () => {
    await pickUp('phone');
    get().addCoins(2000);
    await saveNow();
    get().spendCoins(1600);
    await closeUnheard('phone');
    const held = get().coins;
    await pickUp('laptop');
    const account = get().coins;
    expect(account).toBeLessThan(held);
    win();
    win();
    await saveNow();
    putDown('laptop');
    await pickUp('phone');
    expect(get().coins).toBe(held);
  });

  it('a claim date the account holds from another time zone is not claimed again and again', async () => {
    await pickUp('phone');
    const refuse = server.clampSave;
    server.clampSave = (save) => ({ ...refuse(save), lastLoginDate: 'Fri Jan 01 2100', clamped: true });
    const today = new Date().toDateString();
    useGameStore.setState({ lastLoginDate: today });
    await saveNow();
    expect(get().lastLoginDate).toBe(today);
    expect(titles()).toEqual([]);
    server.calls = [];
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS * 2);
    expect(server.puts()).toHaveLength(0);
  });

  it('the old save a player goes back to after a reset is not taken for a jump', async () => {
    await pickUp('phone');
    useGameStore.setState({ level: 16, coins: 400_000, gems: 5_000 });
    await saveNow(); // from here on it is the save both had
    const big = payloadNow();
    get().resetProgress();
    await saveNow();
    localStorage.setItem(`terrible-teddies-backup:${A}`, JSON.stringify({ savedAt: 1, level: 16, cards: 6, save: big }));
    toasts.length = 0;
    expect(switchToBackupSave()).toBe(true);
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(phase()).toBe('saved');
    expect([get().level, get().coins, get().gems]).toEqual([big.level, big.coins, big.gems]);
    expect(titles()).toEqual([]);
  });
});

describe('two tabs and two accounts', () => {
  it('a second tab does not wipe the parked save the first has just brought back', () => {
    useGameStore.setState({ ownerUserId: B, coins: 7777, totalWins: 40 });
    bindSaveToUser(A);
    const tab1 = { ...get() }; // stays open, on A's save
    bindSaveToUser(B);         // the other tab: B signs in, the parked save is back
    const onDisk = localStorage.getItem(STORAGE_KEY);
    expect(JSON.parse(onDisk).state.coins).toBe(7777);
    // The first tab hears the same sign-in with A's save still in memory.
    useGameStore.setState(tab1, true);
    localStorage.setItem(STORAGE_KEY, onDisk);
    bindSaveToUser(B);
    const { ownerUserId, coins, totalWins } = JSON.parse(localStorage.getItem(STORAGE_KEY)).state;
    expect([ownerUserId, coins, totalWins]).toEqual([B, 7777, 40]);
  });
});

describe('a backend without cloud saves', () => {
  for (const [mode, why] of [['missing', 'the functions are not there (404)'], ['null', 'an answer it does not recognise']]) {
    it(`changes nothing and stops, when ${why}`, async () => {
      server.mode = mode;
      useGameStore.setState({ ownerUserId: A, level: 4, coins: 1234 });
      const before = JSON.stringify(payloadNow());
      const { out, settled } = await signIn(A, { balance: null });
      expect(out).toBe('unavailable');
      expect(settled).toEqual(['unavailable']); // the gem reconcile still runs, as it always did
      expect(phase()).toBe('unavailable');
      expect(JSON.stringify(payloadNow())).toBe(before);
      expect(get().cloudRev).toBe(0);
      server.calls = [];
      get().addCoins(10);
      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(RECHECK_MIN_MS * 2);
      expect(server.calls).toHaveLength(0);
    });
  }

  it('still reconciles gems on every later session change, as it did before cloud saves', async () => {
    server.mode = 'missing';
    useGameStore.setState({ ownerUserId: A });
    let balance = 100;
    const onSettled = () => get().reconcileServerGems(balance, A);
    bindSaveToUser(A);
    await startCloudSync({ userId: A, accessToken: 't1', onSettled });
    expect(get().gems).toBe(110);
    balance = 150; // bought on another device while this tab is open
    // supabase-js hands App a new session (a token refresh, a return to the tab).
    await startCloudSync({ userId: A, accessToken: 't2', onSettled });
    expect(get().gems).toBe(160);
    expect(server.calls.filter((c) => c.fn === 'get')).toHaveLength(1); // and asks the backend nothing
  });

  it('does not reconcile gems before a decision it could not make (offline at sign-in)', async () => {
    server.write(A, played({ gems: 210, lastSyncedServerGems: 500 }));
    server.mode = 'offline';
    const { out, settled } = await signIn(A, { balance: 500 });
    expect(out).toBe('offline');
    expect(settled).toEqual([]);          // a reconcile now would credit all 500 again
    expect(get().gems).toBe(10);
    server.mode = 'ok';
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 1.25);
    expect(settled).toEqual(['adopted']);
    expect(get().gems).toBe(210);
  });
});

describe('two tabs', () => {
  it('re-reads this device\'s save before deciding', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    // The other tab, meanwhile, played on and wrote its save.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      state: { ...useGameStore.getInitialState(), ownerUserId: A, level: 6, totalBattles: 25 },
      version: 3,
    }));
    await signIn(A);
    expect(server.rows.get(A).save.level).toBe(6);
  });
});

describe('another account on this device', () => {
  it('parks the save it replaces, and gives it back when its account returns', async () => {
    useGameStore.setState({ ownerUserId: A, level: 8, coins: 4000 }); // never reached the account
    server.mode = 'offline';
    bindSaveToUser(B);
    expect(get().ownerUserId).toBe(B);
    expect(get().level).toBe(1);   // B does not inherit A's save
    useGameStore.setState({ level: 2 });
    bindSaveToUser(A);
    expect(get().ownerUserId).toBe(A);
    expect(get().level).toBe(8);
    expect(get().coins).toBe(4000);
  });

  it('parks nothing for a save its account already has, and never sends the wiped one over it', async () => {
    useGameStore.setState({ ownerUserId: A, level: 8 });
    await signIn(A);
    stopCloudSync();
    bindSaveToUser(B);
    bindSaveToUser(A);
    expect(get().level).toBe(1); // wiped; the account's copy comes back at sign-in
    // This device once sent the account's save, but the save in the store
    // now did not grow from it: taking it back is right, sending over it
    // would erase the account.
    await signIn(A);
    expect(get().level).toBe(8);
    expect(server.rows.get(A).rev).toBe(1);
    expect(server.puts()).toHaveLength(1);
  });
});

// What only grows is not chosen between: the save that is kept has it from both
// (saveMerge.js, whose tests go through it field by field).
describe('two saves that did not match: what the kept one takes over', () => {
  const starters = [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42];
  const onTheOther = { ownedCards: [...starters, 52, 72, 165], cardStars: { 1: 2 }, unlockedCosmetics: ['Gold Border'], completedAchievements: ['perfect_win'], instantOpen: true };
  const taken = { cardStars: { 1: 2 }, unlockedCosmetics: ['Gold Border'], completedAchievements: ['perfect_win'], instantOpen: true };

  it('this device\'s save is kept: it goes to the account with the other one\'s cards, and its own coins', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 4, totalBattles: 1, coins: 9000, ...onTheOther }));
    useGameStore.setState({ level: 20, totalBattles: 200, coins: 640, ownedCards: [...starters, 99] });
    expect((await signIn(A)).out).toBe('pushed');
    for (const save of [get(), server.rows.get(A).save]) {
      expect(save).toMatchObject({ ...taken, level: 20, coins: 640, ownedCards: [...starters, 99, 52, 72, 165] });
    }
    expect(phase()).toBe('saved');
    expect(readBackup(A).save).toMatchObject({ level: 4, coins: 9000, ownedCards: onTheOther.ownedCards });
    expect(toasts).toHaveLength(1);
    expect(toasts[0].description).toContain('(Level 20, 15 cards), with the other’s cards added.');
  });

  it('the account\'s save is kept: this device\'s cards are added to it, and then to the account', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 12, coins: 4321, ownedCards: [...starters, 99] }));
    useGameStore.setState({ level: 3, coins: 777, ...onTheOther });
    expect((await signIn(A)).out).toBe('adopted');
    expect(get()).toMatchObject({ ...taken, level: 12, coins: 4321, ownedCards: [...starters, 99, 52, 72, 165] });
    expect(readBackup(A).save).toMatchObject({ level: 3, coins: 777 });
    expect(toasts).toHaveLength(1);
    expect(toasts[0].description).toContain('(Level 12, 15 cards), which had more progress, with this device’s cards added.');
    expect(phase()).toBe('pending');
    await vi.advanceTimersByTimeAsync(PUSH_DEBOUNCE_MS);
    expect(server.rows.get(A).save).toMatchObject({ ...taken, coins: 4321, ownedCards: [...starters, 99, 52, 72, 165] });
    // The other device, untouched since, simply takes it.
    stopCloudSync();
    expect((await signIn(A)).out).toBe('in-sync');
    expect(toasts).toHaveLength(1);
  });

  it('says nothing of cards when the kept save had them all', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 12 }));
    useGameStore.setState({ level: 3 });
    await signIn(A);
    expect(toasts.at(-1).description).toBe('Loaded your account’s save (Level 12, 17 cards), which had more progress. This device’s is in Settings if you want it back.');
  });

  // economy_take_upload (20261222120000_save_allowance.sql) takes twenty cards a
  // day beyond the pack receipts, and the rest on the days after.
  it('more cards than the account takes in a day stay on this device, and nothing is said', async () => {
    const many = Array.from({ length: 30 }, (_, i) => 100 + i);
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 4, totalBattles: 1, ownedCards: [...starters, ...many] }));
    useGameStore.setState({ level: 20, totalBattles: 200 });
    server.clampSave = (save) => ({ ...save, ownedCards: save.ownedCards.slice(0, starters.length + 20) });
    expect((await signIn(A)).out).toBe('pushed');
    expect(server.rows.get(A).save.ownedCards).toHaveLength(31);
    expect(get().ownedCards).toHaveLength(41);
    expect(toasts.map((t) => t.title)).toEqual(['Two saves didn’t match']);
    // Nor once the account's copy has been played on by another device.
    stopCloudSync();
    server.write(A, { ...server.rows.get(A).save, totalBattles: 201 });
    server.clampSave = null;
    expect((await signIn(A)).out).toBe('adopted');
    expect(get()).toMatchObject({ totalBattles: 201 });
    expect(get().ownedCards).toHaveLength(41);
  });

  // The season can turn under a tab nobody has brought back to the menu, so
  // either save may still be stamped with the last one.
  it('a save from last season is brought up to today first: the new season\'s Premium Pass is not left behind', async () => {
    const season = getCurrentSeason().key;
    const lastSeason = getSeason(getCurrentSeason().number - 1).key;
    useGameStore.setState({ ownerUserId: A, level: 2, seasonKey: lastSeason });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 4, totalBattles: 1, hasBattlePassPremium: true, seasonXP: 40 }));
    useGameStore.setState({ level: 20, totalBattles: 200, seasonKey: lastSeason, hasBattlePassPremium: false });
    expect((await signIn(A)).out).toBe('pushed');
    for (const save of [get(), server.rows.get(A).save]) {
      expect(save).toMatchObject({ level: 20, seasonKey: season, hasBattlePassPremium: true });
    }
  });

  it('nor are the cards last season still owed the other save', async () => {
    const owedCard = BATTLE_PASS_REWARDS.find((row) => row.premium?.type === 'card');
    const id = owedCard.premium.cardId;
    const lastSeason = { seasonKey: getSeason(getCurrentSeason().number - 1).key, seasonXP: owedCard.xpRequired, hasBattlePassPremium: true };
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 4, totalBattles: 1, ...lastSeason }));
    useGameStore.setState({ level: 20, totalBattles: 200, coins: 640 });
    expect((await signIn(A)).out).toBe('pushed');
    expect(get()).toMatchObject({ seasonKey: getCurrentSeason().key, hasBattlePassPremium: false, coins: 640 });
    expect(get().ownedCards).toContain(id);

    // And the other way round.
    stopCloudSync();
    useGameStore.setState(useGameStore.getInitialState(), true);
    localStorage.clear();
    server.reset();
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 12, coins: 4321 }));
    useGameStore.setState({ level: 3, ...lastSeason });
    expect((await signIn(A)).out).toBe('adopted');
    expect(get()).toMatchObject({ level: 12, coins: 4321, hasBattlePassPremium: false });
    expect(get().ownedCards).toContain(id);
  });

  it('a save reset since keeps what it kept, and takes nothing over', async () => {
    useGameStore.setState({ ownerUserId: A, level: 9, totalBattles: 80 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 10, totalBattles: 90, ownedCards: [...starters, 99] }));
    get().resetProgress();
    get().addCards([150]);
    await signIn(A);
    expect(get().ownedCards).toEqual([...starters, 99]);
    expect(readBackup(A).save.ownedCards).toContain(150);
  });
});

describe('the backup', () => {
  const starters = [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42];
  // Another device's save meets this one's, which has more: it is put aside.
  const meet = async (over) => {
    stopCloudSync();
    server.write(A, played({ level: 2, totalBattles: 1, ownedCards: starters, ...over }));
    get().addCoins(1);
    vi.setSystemTime(Date.now() + 60_000);
    return signIn(A);
  };
  const ahead = async () => {
    useGameStore.setState({ ownerUserId: A, level: 20, totalBattles: 500 });
    await signIn(A);
  };

  it('keeps the last three, newest first, and lists them with their time', async () => {
    await ahead();
    for (const coins of [101, 102, 103]) await meet({ coins });
    expect(BACKUPS_KEPT).toBe(3);
    expect(readBackups(A).map((b) => b.save.coins)).toEqual([103, 102, 101]);
    const listed = useCloudSave.getState().backups;
    expect(listed).toMatchObject([{ level: 2, cards: 11 }, { level: 2, cards: 11 }, { level: 2, cards: 11 }]);
    expect(listed.map((b) => b.savedAt)).toEqual(readBackups(A).map((b) => b.savedAt));
    expect(new Set(listed.map((b) => b.id)).size).toBe(3);
  });

  it('a fourth pushes out the oldest, whose cards the save in play has: nothing is said', async () => {
    await ahead();
    for (const coins of [101, 102, 103, 104]) await meet({ coins, ownedCards: [...starters, coins] });
    expect(readBackups(A).map((b) => b.save.coins)).toEqual([104, 103, 102]);
    expect(get().ownedCards).toContain(101);
    expect(new Set(toasts.map((t) => t.title))).toEqual(new Set(['Two saves didn’t match']));
  });

  it('keeps one that holds cards the save in play lacks, and drops the oldest that does not', async () => {
    await ahead();
    await meet({ coins: 101 });
    // From before a reset, so its cards were not taken over.
    await meet({ coins: 102, ownedCards: [...starters, 150], resetCount: 1 });
    await meet({ coins: 103 });
    await meet({ coins: 104 });
    expect(readBackups(A).map((b) => b.save.coins)).toEqual([104, 103, 102]);
    await meet({ coins: 105 });
    expect(readBackups(A).map((b) => b.save.coins)).toEqual([105, 104, 102]);
    expect(toasts.every((t) => t.title === 'Two saves didn’t match')).toBe(true);
  });

  it('says so when one with cards the save in play lacks has to go', async () => {
    await ahead();
    for (const n of [1, 2, 3]) await meet({ level: n, ownedCards: [...starters, 150 + n], resetCount: 1 });
    toasts.length = 0;
    await meet({ level: 4, ownedCards: [...starters, 154], resetCount: 1 });
    expect(readBackups(A).map((b) => b.level)).toEqual([4, 3, 2]);
    // After the news that there is another save, not before it.
    expect(toasts.map((t) => t.title)).toEqual(['Two saves didn’t match', 'Oldest other save dropped']);
    const [, notice] = toasts;
    expect(notice).toMatchObject({ queue: true });
    expect(notice.description).toMatch(/^This device keeps 3\. The one that went was Level 1, 12 cards, kept .+\.$/);
  });

  it('the same save put aside twice is one backup', async () => {
    await ahead();
    stopCloudSync();
    server.write(A, played({ level: 2, totalBattles: 1, ownedCards: starters }));
    get().addCoins(1);
    server.afterGet = () => { server.mode = 'offline'; }; // read, and then the send does not go
    await signIn(A);
    expect(readBackups(A)).toHaveLength(1);
    server.mode = 'ok';
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS * 4);
    expect(server.rows.get(A).save.level).toBe(20);
    expect(readBackups(A)).toHaveLength(1);
  });

  it('reads the single backup of the version before this one, and keeps it as the older of two', async () => {
    localStorage.setItem(backupKey(A), JSON.stringify({ savedAt: 5, level: 9, cards: 17, save: played({ level: 9 }) }));
    await ahead();
    expect(useCloudSave.getState().backups).toMatchObject([{ savedAt: 5, level: 9, cards: 17 }]);
    await meet({ coins: 101 });
    expect(readBackups(A).map((b) => b.level)).toEqual([2, 9]);
    // And a tab still on that version finds the newest where it looks.
    expect(JSON.parse(localStorage.getItem(backupKey(A)))).toMatchObject({ level: 2, cards: 11, save: { coins: 101 } });
  });

  it('switches to the one asked for, and puts the save in play in its place', async () => {
    await ahead();
    for (const coins of [101, 102, 103]) await meet({ coins });
    const wanted = useCloudSave.getState().backups[2];
    expect(switchToBackupSave(wanted.id)).toBe(true);
    expect(get()).toMatchObject({ level: 2, coins: 101 });
    expect(readBackups(A).map((b) => b.level)).toEqual([20, 2, 2]);
    expect(readBackups(A).slice(1).map((b) => b.save.coins)).toEqual([103, 102]);
    expect(switchToBackupSave(wanted.id)).toBe(false);
  });

  it('switching swaps the two saves, sends the switched-to one, and reconciles against its mark', async () => {
    useGameStore.setState({ ownerUserId: A, level: 2 });
    await signIn(A);
    stopCloudSync();
    server.write(A, played({ level: 12 }));
    useGameStore.setState({ level: 3, coins: 777 });
    const { settled } = await signIn(A);
    expect(get().level).toBe(12);

    expect(switchToBackupSave()).toBe(true);
    expect(get().level).toBe(3);
    expect(get().coins).toBe(777);
    expect(readBackup(A).save.level).toBe(12); // the other way round now
    expect(settled.at(-1)).toBe('switched');
    await vi.advanceTimersByTimeAsync(0);
    expect(server.rows.get(A).save.level).toBe(3);
  });

  it('there is nothing to switch to without one', () => {
    useGameStore.setState({ ownerUserId: A });
    expect(switchToBackupSave()).toBe(false);
  });
});
