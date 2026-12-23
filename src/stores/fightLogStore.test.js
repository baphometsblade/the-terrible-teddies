import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_CARDS, keptThroughReset, normalizeSave, SAVE_FIELDS, scratchGameStore, useGameStore } from './gameStore';
import { deckKey, FIGHT_LOG_MAX, fightRow } from '@/lib/fightLog';
import { CLOUD_FIELDS, cloudPayload, saveHash } from '@/lib/saveBinding';
import { CLOUD_SAVE_MAX_BYTES, progressOf, rollForward } from '@/lib/cloudSave';
import { overlayServerSave, settleTill, stripClientAuthority } from '@/lib/saveEconomy';

// The store's half of the fight log: the three actions that write a row, and
// what a repair, a reset and the cloud save do with it. The board's half (one
// row for every way a fight ends) is GameBoard.slate.test.jsx.

vi.mock('@/components/ui/use-toast', () => ({ toast: () => {} }));
vi.mock('@/utils/supabaseClient', () => ({}));

const get = () => useGameStore.getState();
const barry = ALL_CARDS.find((card) => card.name === 'Bar-Fight Barry');

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
});

describe('what writes a row', () => {
  it('recordBattleResult, with the final health and the bear by its card', () => {
    get().recordBattleResult(true, 30, 0, 12, 9, 18, {
      mode: 'nightly', difficulty: 'hard', rule: 'standard', turns: 9, bear: barry.name, deck: [3, 1, 2],
    });
    expect(get().fightLog).toEqual([{
      t: expect.any(Number), w: 1, m: 'nightly', d: 'hard', n: 9, h: 12, b: barry.id, k: deckKey([1, 2, 3]),
    }]);
    expect(Math.abs(get().fightLog[0].t - Date.now() / 1000)).toBeLessThan(5);
  });

  it('recordBattleResult with nothing more to go on, and with a bear nobody has heard of', () => {
    get().recordBattleResult(false);
    get().recordBattleResult(true, 1, 0, 20, 1, 0, { mode: 'house', bear: 'Nobody At All' });
    expect(get().fightLog).toEqual([{ t: expect.any(Number), w: 0, h: 0 }, { t: expect.any(Number), w: 1, m: 'house', h: 20 }]);
  });

  it('the health a fight was given up at, over the none it was settled with', () => {
    get().recordBattleResult(false, 0, 0, 0, 2, 0, { mode: 'house', health: 18, quit: true });
    expect(get().fightLog[0]).toMatchObject({ w: 0, h: 18, q: 1 });
  });

  it('noteFight, which touches the log and nothing else', () => {
    const before = get();
    get().noteFight(true, { mode: 'ladder', turns: 6, health: 4, bear: barry.name, deck: [1] });
    const { fightLog, ...after } = get();
    const { fightLog: none, ...was } = before;
    expect(none).toEqual([]);
    expect(after).toEqual(was);
    expect(fightLog).toEqual([{ t: expect.any(Number), w: 1, m: 'ladder', n: 6, h: 4, b: barry.id, k: deckKey([1]) }]);
  });

  it('recordLiveBrawl, on the deck it was told of and never on a guess', () => {
    get().recordLiveBrawl({ won: false, damage: 4, cards: 3, finalHP: 11, turns: 7, quit: true, deck: [4, 5] });
    get().recordLiveBrawl({ won: true, finalHP: 9 });
    expect(get().fightLog).toEqual([
      { t: expect.any(Number), w: 0, m: 'pub', n: 7, h: 11, k: deckKey([4, 5]), q: 1 },
      { t: expect.any(Number), w: 1, m: 'pub', h: 9 },
    ]);
  });

  it('no two cards share a name, so a bear is filed under its own card', () => {
    const names = ALL_CARDS.map((card) => card.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('keeps the newest thirty', () => {
    for (let i = 0; i < FIGHT_LOG_MAX + 3; i += 1) get().recordBattleResult(i % 2 === 0, 0, 0, i % 30);
    expect(get().fightLog).toHaveLength(FIGHT_LOG_MAX);
    expect(get().totalBattles).toBe(FIGHT_LOG_MAX + 3);
  });
});

describe('what the save does with it', () => {
  it('is empty on a save from before it, and repaired on one that is damaged', () => {
    const { fightLog, ...old } = useGameStore.getInitialState();
    expect(fightLog).toEqual([]);
    expect(normalizeSave(old).fightLog).toEqual([]);
    expect(normalizeSave({ ...old, fightLog: 'gone' }).fightLog).toEqual([]);
    expect(normalizeSave({ ...old, fightLog: [{ t: 5, w: 1, m: 'moon' }, null, 7] }).fightLog).toEqual([{ t: 5, w: 1 }]);
  });

  it('is wiped by a reset, which keeps only what was paid for', () => {
    get().recordBattleResult(true, 0, 0, 12, 3, 0, { mode: 'house' });
    expect(keptThroughReset(get())).not.toHaveProperty('fightLog');
    get().resetProgress();
    expect(get().fightLog).toEqual([]);
  });

  it('goes to the account and comes back the same save', () => {
    expect(SAVE_FIELDS).toContain('fightLog');
    expect(CLOUD_FIELDS).toContain('fightLog');
    get().recordBattleResult(false, 0, 0, 0, 3, 0, { mode: 'house', difficulty: 'easy', turns: 6, health: 9, quit: true, bear: barry.name, deck: [1] });
    const sent = cloudPayload(get());
    expect(sent.fightLog).toHaveLength(1);
    const back = normalizeSave(JSON.parse(JSON.stringify(sent)));
    expect(saveHash(cloudPayload(back))).toBe(saveHash(sent));
    // Nothing that corrects a save's amounts reads it, or lets go of it.
    const held = { ...sent, coins: sent.coins - 5 };
    expect(settleTill(sent, held).fightLog).toEqual(sent.fightLog);
    expect(overlayServerSave(sent, { coins: 1 }).fightLog).toEqual(sent.fightLog);
    expect(stripClientAuthority(sent).fightLog).toEqual(sent.fightLog);
    // Nor is it progress: a fight is already counted by its XP and its battle.
    expect(progressOf(sent)).toBe(progressOf({ ...sent, fightLog: [] }));
  });

  it('is not a change on a save that was last synced before there was one', () => {
    const { fightLog, ...before } = rollForward(cloudPayload(useGameStore.getInitialState()));
    expect(fightLog).toEqual([]);
    // What rule 4 compares: the old record brought up to today, and the save
    // the new client is holding.
    const now = cloudPayload(scratchGameStore({ ...useGameStore.getInitialState(), ...before }).getState());
    expect(saveHash(rollForward(before))).toBe(saveHash(now));
  });

  it('leaves the fullest save there can be well inside what the client will send', () => {
    const everything = {
      ...useGameStore.getInitialState(),
      ownedCards: ALL_CARDS.map((card) => card.id),
      cardStars: Object.fromEntries(ALL_CARDS.map((card) => [card.id, 3])),
      savedDecks: Array.from({ length: 30 }, (_, i) => ({ name: `A deck with a long name ${i}`, cards: ALL_CARDS.slice(i, i + 40).map((card) => card.id) })),
      fightLog: Array.from({ length: FIGHT_LOG_MAX }, (_, i) => fightRow(false, {
        at: Date.now() + i * 1000, mode: 'practice', difficulty: 'normal', rule: 'twoDrink', turns: 99, health: 30, bear: 'lo-last-pour', deck: [i], quit: true,
      })),
    };
    expect(JSON.stringify(cloudPayload(everything)).length).toBeLessThan(CLOUD_SAVE_MAX_BYTES / 2);
  });
});
