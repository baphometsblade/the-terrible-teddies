import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACHIEVEMENTS, normalizeSave, useGameStore } from '@/stores/gameStore';
import { rewardAlreadyOnSave, rewardReplayDue, throwSitCoins } from './rewardReplay';

const settleAchievementsOnServer = vi.fn();
const claimLevelBonusOnServer = vi.fn();
const recoverRewardClaims = vi.fn();
const grandfatherRewardClaims = vi.fn();
const claimNightlyOnServer = vi.fn();

vi.mock('@/lib/rewardClaimClient', () => ({
  settleAchievementsOnServer: (...args) => settleAchievementsOnServer(...args),
  claimLevelBonusOnServer: (...args) => claimLevelBonusOnServer(...args),
  recoverRewardClaims: (...args) => recoverRewardClaims(...args),
  grandfatherRewardClaims: (...args) => grandfatherRewardClaims(...args),
  claimNightlyOnServer: (...args) => claimNightlyOnServer(...args),
  serverPaid: (receipt) => Boolean(receipt && receipt.ok === true),
  serverUnavailable: (receipt) => Boolean(receipt && receipt.unavailable === true),
}));

vi.mock('@/lib/saveBinding', () => ({
  rehydrateSave: () => {},
}));

const UID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const get = () => useGameStore.getState();
const firstWin = ACHIEVEMENTS.find((row) => row.id === 'first_win');

const signIn = () => {
  localStorage.setItem('sb-test-auth-token', JSON.stringify({ access_token: 'token' }));
  useGameStore.setState({ ownerUserId: UID });
};

beforeEach(() => {
  localStorage.clear();
  settleAchievementsOnServer.mockReset();
  claimLevelBonusOnServer.mockReset();
  recoverRewardClaims.mockReset();
  grandfatherRewardClaims.mockReset();
  claimNightlyOnServer.mockReset();
  get().resetProgress();
  useGameStore.setState(useGameStore.getInitialState(), true);
});

describe('a server reward whose first answer never arrived', () => {
  it('credits an achievement replay the save has not taken yet', () => {
    useGameStore.setState({ coins: 40, totalWins: 1, completedAchievements: [], appliedRewardKeys: [] });
    get().applyServerReward({
      ok: true, replay: true, key: 'ach:first_win', coins: firstWin.reward,
    });
    expect(get().coins).toBe(40 + firstWin.reward);
    expect(get().completedAchievements).toContain('first_win');
    get().applyServerReward({
      ok: true, replay: true, key: 'ach:first_win', coins: firstWin.reward,
    });
    expect(get().coins).toBe(40 + firstWin.reward);
  });

  it('does not pay an achievement the save already holds, even after the key list rolls', () => {
    useGameStore.setState({
      coins: 40,
      completedAchievements: ['first_win'],
      appliedRewardKeys: [],
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'ach:first_win', coins: firstWin.reward,
    });
    expect(get().coins).toBe(40);
  });

  it('does not put a wiped achievement back on a reset save', () => {
    useGameStore.setState({ coins: 10, totalWins: 0, completedAchievements: [], appliedRewardKeys: [] });
    get().applyServerReward({
      ok: true, replay: true, key: 'ach:first_win', coins: firstWin.reward,
    });
    expect(get().coins).toBe(10);
    expect(get().completedAchievements).not.toContain('first_win');
  });

  it('takes a lost achievement settle on the next successful answer', async () => {
    signIn();
    useGameStore.setState({ coins: 10, totalWins: 1, completedAchievements: [] });
    settleAchievementsOnServer
      .mockResolvedValueOnce({ failed: true })
      .mockResolvedValueOnce({
        ok: true,
        paid: [{
          ok: true, replay: true, id: 'first_win', key: 'ach:first_win', coins: firstWin.reward,
        }],
      });

    get().settleAchievements();
    await vi.waitFor(() => expect(settleAchievementsOnServer).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(get().completedAchievements).toContain('first_win'));
    expect(get().coins).toBe(10 + firstWin.reward);
  });

  it('credits a level bonus replay the save has not taken yet', () => {
    useGameStore.setState({ coins: 15, level: 2, levelBonusThrough: 1 });
    get().applyLevelBonusReceipt({ ok: true, replay: true, coins: 200, from: 1, level: 2 });
    expect(get().coins).toBe(215);
    expect(get().levelBonusThrough).toBe(2);
    get().applyLevelBonusReceipt({ ok: true, replay: true, coins: 200, from: 1, level: 2 });
    expect(get().coins).toBe(215);
  });

  it('does not infer a replay bonus from an older server that names no level', () => {
    useGameStore.setState({ coins: 15, level: 2, levelBonusThrough: 1 });
    get().applyLevelBonusReceipt({ ok: true, replay: true, coins: 0 });
    expect(get().coins).toBe(15);
    expect(get().levelBonusThrough).toBe(1);
  });

  it('does not repay levels an older save already paid locally', () => {
    const repaired = normalizeSave({ level: 4, coins: 80 });
    expect(repaired.levelBonusThrough).toBe(4);
    useGameStore.setState({ coins: 80, level: 4, levelBonusThrough: 4 });
    get().applyLevelBonusReceipt({ ok: true, replay: true, coins: 0, level: 4, grandfathered: true });
    expect(get().coins).toBe(80);
  });

  it('applies a recovered challenge, pass, set, plaque, story, crawl and catch-up once', () => {
    const day = new Date().toISOString().slice(0, 10);
    useGameStore.setState({
      coins: 0, gems: 0, cardPacks: 0, appliedRewardKeys: [],
      claimedChallenges: [], claimedSets: [], claimedStarSets: [],
      claimedChapters: [], shutChapters: [], claimedPlaques: [], nailedPlaques: [],
      claimedLevelRewards: [], claimedBattlePassRewards: { free: [], premium: [] },
      crawlClaimedWeek: null, catchUpWeek: null,
    });
    const rows = [
      { ok: true, replay: false, key: `ch:${day}:d1`, coins: 60 },
      { ok: true, replay: false, key: 'bp:1:free:1', coins: 100 },
      { ok: true, replay: false, key: 'set:common', coins: 250 },
      { ok: true, replay: false, key: 'star:common', coins: 300, packs: 1 },
      { ok: true, replay: false, key: 'plaque:plaque_10', coins: 200 },
      { ok: true, replay: false, key: 'story:story_first_round', coins: 150 },
      { ok: true, replay: false, key: `crawl:${day}`, coins: 250, packs: 1 },
      { ok: true, replay: false, key: `catch:${day}`, coins: 150, packs: 1 },
      { ok: true, replay: false, key: `night:3:${day}`, packs: 1 },
    ];
    for (const row of rows) get().applyServerReward(row);
    expect(get().coins).toBe(60 + 100 + 250 + 300 + 200 + 150 + 250 + 150);
    expect(get().cardPacks).toBe(4);
    const coins = get().coins;
    const packs = get().cardPacks;
    for (const row of rows) get().applyServerReward({ ...row, replay: true });
    expect(get().coins).toBe(coins);
    expect(get().cardPacks).toBe(packs);
    expect(get().claimedChallenges).toContain('d1');
    expect(get().claimedSets).toContain('common');
  });

  it('lands a challenge whose answer was lost and recovered the next day', () => {
    useGameStore.setState({
      coins: 10, claimedChallenges: [], appliedRewardKeys: [],
      rewardKeysRecorded: true, rewardClaimsFrom: null,
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'ch:2026-12-31:d1', coins: 60, claimed_at: '2026-12-31T12:00:00.000Z',
    });
    expect(get().coins).toBe(70);
    expect(get().appliedRewardKeys).toContain('ch:2026-12-31:d1');
    get().applyServerReward({
      ok: true, replay: true, key: 'ch:2026-12-31:d1', coins: 60, claimed_at: '2026-12-31T12:00:00.000Z',
    });
    expect(get().coins).toBe(70);
  });

  it('does not repay a past challenge on a save that never recorded claim keys', () => {
    useGameStore.setState({
      coins: 10, claimedChallenges: [], appliedRewardKeys: [],
      rewardKeysRecorded: false, rewardClaimsFrom: null,
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'ch:2026-12-31:d1', coins: 60, claimed_at: '2026-12-31T12:00:00.000Z',
    });
    expect(get().coins).toBe(10);
    expect(normalizeSave({ coins: 10, level: 2 }).rewardKeysRecorded).toBe(false);
    expect(normalizeSave({ coins: 10, appliedRewardKeys: [] }).rewardKeysRecorded).toBe(true);
    expect(normalizeSave({ appliedRewardKeys: [], rewardKeysRecorded: false }).rewardKeysRecorded).toBe(false);
    expect(useGameStore.getInitialState().rewardKeysRecorded).toBe(false);
  });

  it('does not restore a claim paid before the reset', () => {
    useGameStore.setState({
      coins: 10, claimedChallenges: [], appliedRewardKeys: [],
      rewardClaimsFrom: '2027-01-01T00:00:00.000Z',
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'ch:2026-12-31:d1', coins: 60, claimed_at: '2026-12-31T12:00:00.000Z',
    });
    expect(get().coins).toBe(10);
  });

  it('keeps the level-bonus cursor through a reset so the old bonus is not paid again', () => {
    useGameStore.setState({ coins: 40, level: 4, levelBonusThrough: 4 });
    get().resetProgress();
    expect(get().level).toBe(1);
    expect(get().levelBonusThrough).toBe(4);
    expect(get().rewardClaimsFrom).toEqual(expect.any(String));
    useGameStore.setState({ coins: 10, level: 2, ownerUserId: null });
    get().addXP(100000);
    expect(get().levelBonusThrough).toBeGreaterThanOrEqual(4);
    const coins = get().coins;
    get().applyLevelBonusReceipt({ ok: true, replay: true, coins: 900, from: 1, level: 4 });
    expect(get().coins).toBe(coins);
    expect(normalizeSave({ level: 1, levelBonusThrough: 4, coins: 10 }).levelBonusThrough).toBe(4);
  });

  it('pays a wiped achievement again once the reset save has earned it', () => {
    useGameStore.setState({
      coins: 10, totalWins: 1, completedAchievements: [], appliedRewardKeys: [],
      rewardClaimsFrom: '2027-01-01T00:00:00.000Z', rewardKeysRecorded: true,
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'ach:first_win', coins: firstWin.reward,
      claimed_at: '2026-12-31T12:00:00.000Z',
    });
    expect(get().coins).toBe(10 + firstWin.reward);
    expect(get().completedAchievements).toContain('first_win');
  });

  it('does not let a later crawl hide an earlier lost crawl', async () => {
    const { weekKeyOf } = await import('@/lib/questReroll');
    const held = weekKeyOf(new Date());
    useGameStore.setState({
      coins: 10, cardPacks: 0, crawlClaimedWeek: held, appliedRewardKeys: [],
      rewardKeysRecorded: true, rewardClaimsFrom: null,
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'crawl:2026-12-21', coins: 250, packs: 1,
    });
    expect(get().coins).toBe(260);
    expect(get().cardPacks).toBe(1);
    expect(get().crawlClaimedWeek).toBe(held);
  });

  it('pays last season\'s pass without claiming this season\'s tier', () => {
    useGameStore.setState({
      coins: 10, claimedBattlePassRewards: { free: [], premium: [] },
      appliedRewardKeys: [], rewardKeysRecorded: true,
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'bp:season-1:free:1', coins: 100,
    });
    expect(get().coins).toBe(110);
    expect(get().claimedBattlePassRewards.free).not.toContain(1);
    get().applyServerReward({
      ok: true, replay: true, key: 'bp:season-1:free:1', coins: 100,
    });
    expect(get().coins).toBe(110);
  });

  it('does not mark today\'s challenge claimed when yesterday\'s receipt lands', () => {
    const today = new Date().toISOString().slice(0, 10);
    useGameStore.setState({
      coins: 10, claimedChallenges: [], appliedRewardKeys: [],
      rewardKeysRecorded: true, rewardClaimsFrom: null,
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'ch:2026-12-31:d1', coins: 60,
    });
    expect(get().coins).toBe(70);
    expect(get().claimedChallenges).not.toContain('d1');
    get().applyServerReward({
      ok: true, replay: false, key: `ch:${today}:d1`, coins: 60,
    });
    expect(get().claimedChallenges).toContain('d1');
  });

  it('does not repay a period claim older than the recovery window', () => {
    useGameStore.setState({
      coins: 10, claimedChallenges: [], appliedRewardKeys: [],
      rewardKeysRecorded: true,
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'ch:2020-01-06:d1', coins: 60,
    });
    expect(get().coins).toBe(10);
  });

  it('does not repay a past challenge whose key is still recorded', () => {
    useGameStore.setState({
      coins: 10, claimedChallenges: [], appliedRewardKeys: ['ch:2026-12-31:d1'],
      rewardKeysRecorded: true,
    });
    get().applyServerReward({
      ok: true, replay: true, key: 'ch:2026-12-31:d1', coins: 60,
    });
    expect(get().coins).toBe(10);
  });

  it('does not restore a set or an old crawl after a reset', () => {
    useGameStore.setState({
      coins: 10, claimedSets: [], crawlClaimedWeek: null, catchUpWeek: null,
      ownedCards: [], appliedRewardKeys: [], resetCount: 1, level: 1,
      rewardClaimsFrom: '2027-01-01T00:00:00.000Z',
    });
    get().applyServerReward({ ok: true, replay: true, key: 'set:common', coins: 250 });
    get().applyServerReward({
      ok: true, replay: true, key: 'crawl:2020-01-06', coins: 250, packs: 1,
      claimed_at: '2020-01-06T00:00:00.000Z',
    });
    expect(get().coins).toBe(10);
    expect(get().claimedSets).not.toContain('common');
  });

  it('recovers paid claims on sign-in and ignores a later replay', async () => {
    signIn();
    grandfatherRewardClaims.mockResolvedValue({ ok: true });
    recoverRewardClaims.mockResolvedValue({
      ok: true,
      keys: true,
      paid: [{ ok: true, replay: true, key: 'ach:first_win', coins: firstWin.reward }],
    });
    settleAchievementsOnServer.mockResolvedValue({ ok: true, paid: [] });
    claimLevelBonusOnServer.mockResolvedValue({ ok: true, replay: true, coins: 0, level: 1 });
    claimNightlyOnServer.mockResolvedValue({ ok: false, reason: 'short' });
    useGameStore.setState({ coins: 10, totalWins: 1, completedAchievements: [], appliedRewardKeys: [] });
    await get().recoverServerRewards();
    expect(get().coins).toBe(10 + firstWin.reward);
    expect(get().completedAchievements).toContain('first_win');
    await get().recoverServerRewards();
    expect(get().coins).toBe(10 + firstWin.reward);
  });
});

describe('replay helpers', () => {
  it('treats a recorded key as already taken', () => {
    expect(rewardAlreadyOnSave({ appliedRewardKeys: ['set:common'] }, 'set:common')).toBe(true);
    expect(rewardReplayDue(
      { appliedRewardKeys: [], claimedSets: ['common'] },
      { ok: true, replay: true, key: 'set:common' },
      ACHIEVEMENTS,
      [],
    )).toBe(false);
  });

  it('reads sit coins from a replay that hid them from an older client', () => {
    expect(throwSitCoins({ coins: 0, sit_coins: 40, replay: true })).toBe(40);
    expect(throwSitCoins({ coins: 40, replay: false })).toBe(40);
    expect(throwSitCoins({ coins: 0, replay: true })).toBe(0);
  });
});
