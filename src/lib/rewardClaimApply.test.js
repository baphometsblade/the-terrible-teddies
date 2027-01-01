import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACHIEVEMENTS, normalizeSave, useGameStore } from '@/stores/gameStore';

const settleAchievementsOnServer = vi.fn();
const claimLevelBonusOnServer = vi.fn();

vi.mock('@/lib/rewardClaimClient', () => ({
  settleAchievementsOnServer: (...args) => settleAchievementsOnServer(...args),
  claimLevelBonusOnServer: (...args) => claimLevelBonusOnServer(...args),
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
  get().resetProgress();
  useGameStore.setState(useGameStore.getInitialState(), true);
});

describe('a server reward whose first answer never arrived', () => {
  it('credits an achievement replay the save has not taken yet', () => {
    useGameStore.setState({ coins: 40, completedAchievements: [], appliedRewardKeys: [] });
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
    await vi.waitFor(() => expect(settleAchievementsOnServer).toHaveBeenCalledTimes(1));
    expect(get().coins).toBe(10);
    expect(get().completedAchievements).not.toContain('first_win');

    get().settleAchievements();
    await vi.waitFor(() => expect(get().completedAchievements).toContain('first_win'));
    expect(get().coins).toBe(10 + firstWin.reward);
  });

  it('credits a level bonus replay the save has not taken yet', () => {
    useGameStore.setState({ coins: 15, level: 2, levelBonusThrough: 1 });
    get().applyLevelBonusReceipt({ ok: true, replay: true, coins: 0, level: 2 });
    expect(get().coins).toBe(15 + 200);
    expect(get().levelBonusThrough).toBe(2);
    get().applyLevelBonusReceipt({ ok: true, replay: true, coins: 0, level: 2 });
    expect(get().coins).toBe(15 + 200);
  });

  it('does not repay levels an older save already paid locally', () => {
    const repaired = normalizeSave({ level: 4, coins: 80 });
    expect(repaired.levelBonusThrough).toBe(4);
    useGameStore.setState({ coins: 80, level: 4, levelBonusThrough: 4 });
    get().applyLevelBonusReceipt({ ok: true, replay: true, coins: 0, level: 4, grandfathered: true });
    expect(get().coins).toBe(80);
  });
});
