import { beforeEach, describe, it, expect } from 'vitest';
import { describeReset } from './resetSummary';
import { useGameStore, FRESH_START } from '@/stores/gameStore';
import { getCurrentSeason, getSeason } from '@/utils/season';
import { tutorialDue } from '@/lib/firstNight';
import { convenienceById } from '@/lib/convenience';

const get = () => useGameStore.getState();
const NOW = new Date('2026-11-02T12:00:00Z'); // Season 3

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
});

describe('the reset confirmation', () => {
  // It said only "This will delete ALL progress". It now names what goes and
  // what stays, in the player's own numbers.
  it('names a buyer\'s gems, Premium Pass, packs and doubler as kept, with the real numbers', () => {
    useGameStore.setState({
      gems: 3010, seasonKey: getCurrentSeason(NOW).key, hasBattlePassPremium: true,
      premiumPacks: 2, legendaryPacks: 1, coinDoublerExpiresAt: NOW.getTime() + 5 * 3_600_000 - 1,
      unlockedCosmetics: ['Golden Stitch Border'],
    });
    const { keeps } = describeReset(get(), NOW);
    expect(keeps).toEqual([
      '3,010 gems',
      `Premium Pass for ${getCurrentSeason(NOW).name}`,
      '2 Premium and 1 Legendary packs, unopened',
      'Coin Doubler, 5h left',
      '1 cosmetic',
    ]);
  });

  // Sold as permanent, and the server will not sell one twice.
  it('names the shortcuts bought with gems, which a reset leaves alone', () => {
    useGameStore.setState({ instantOpen: true, storageUnlocked: true });
    expect(describeReset(get(), NOW).keeps).toContain('Instant open, Binder space');
    useGameStore.setState({ instantOpen: false, storageUnlocked: false, bonusDeckSlot: true });
    expect(describeReset(get(), NOW).keeps).toContain('Extra saved-deck slot');
  });

  // resetProgress keeps the cloud save's bookkeeping (cloudRev and the synced
  // fingerprint) precisely so that the reset reaches the account as an
  // ordinary change, and cloudSave.test.js pins that it is sent. So while the
  // account keeps this save, the confirmation has to say the account resets
  // too; it said only "can't be undone".
  it('says the account resets too while the cloud save is on, and only then', () => {
    useGameStore.setState({ level: 6, cloudRev: 4, cloudSyncedHash: 'synced', cloudSyncedAt: 1 });
    const line = describeReset(get(), NOW, { onAccount: true }).account;
    expect(line).toBe('This resets the save on your account too, not just on this device.');
    expect(describeReset(get(), NOW, { onAccount: false }).account).toBeNull();
    expect(describeReset(get(), NOW).account).toBeNull();
    // What makes the line true: the reset goes out from the rev this device
    // was in step with, as a change, not as a save never synced.
    get().resetProgress();
    expect([get().cloudRev, get().cloudSyncedHash, get().level]).toEqual([4, 'synced', 1]);
  });

  // keptThroughReset carries gems owed after a reversed payment and gives no
  // starting gems against them, so "0 gems, the starting amount" was false.
  it('names gems owed as kept, not a starting balance it does not give', () => {
    useGameStore.setState({ gems: 0, gemDebt: 540 });
    expect(describeReset(get(), NOW).keeps[0]).toBe('540 gems owed after a reversed payment');
    useGameStore.getState().resetProgress();
    expect([get().gems, get().gemDebt]).toEqual([0, 540]);
  });

  it('names what goes, and what each thing goes back to', () => {
    useGameStore.setState({
      level: 7, coins: 2345, ownedCards: Array.from({ length: 48 }, (_, i) => i + 1),
      savedDecks: [{}, {}, {}], cardPacks: 4, seasonXP: 3250,
    });
    const labels = describeReset(get(), NOW).deletes.map((d) => [d.label, d.after]);
    expect(labels).toEqual([
      ['Level 7', 'back to Level 1'],
      ['48 cards', `back to the ${FRESH_START.cardIds.length} starters`],
      ['3 saved decks', undefined],
      ['2,345 coins', `back to ${FRESH_START.coins}`],
      ['4 card packs', `back to ${FRESH_START.cardPacks}`],
      ['3,250 Battle Pass XP', undefined],
      ['Stats, the Slate, achievements, login streak and challenge progress', undefined],
      ['Your name, sound, music, haptics, display and difficulty settings', 'back to defaults'],
    ]);
  });

  // All four go, and none of them was on the list.
  it('names the story, the plaques, the card stars and the Slate, which go too', () => {
    useGameStore.setState({
      cardStars: { 1: 3, 2: 1 }, claimedChapters: ['story_first_round'], shutChapters: ['story_first_round', 'story_missing_belt'],
      claimedPlaques: [], nailedPlaques: ['plaque_10'], fightLog: [{ t: 1, w: 1, m: 'house' }],
    });
    const { deletes } = describeReset(get(), NOW);
    expect(deletes).toContainEqual({ label: '4 card stars' });
    expect(deletes).toContainEqual({ label: '2 story chapters', after: 'back to the first' });
    expect(deletes).toContainEqual({ label: '1 plaque' });
    expect(deletes.some((d) => d.label.includes('the Slate'))).toBe(true);
    get().resetProgress();
    const { cardStars, claimedChapters, shutChapters, claimedPlaques, nailedPlaques, fightLog } = get();
    expect({ cardStars, claimedChapters, shutChapters, claimedPlaques, nailedPlaques, fightLog })
      .toEqual({ cardStars: {}, claimedChapters: [], shutChapters: [], claimedPlaques: [], nailedPlaques: [], fightLog: [] });
  });

  // resetProgress brings tutorialCompleted back to false, and App reopens
  // the tutorial after the reset; the confirmation did not say so.
  it('says the tutorial is shown again, when it has been completed', () => {
    useGameStore.setState({ tutorialCompleted: true });
    expect(describeReset(get(), NOW).deletes).toContainEqual({ label: 'Tutorial completed', after: 'shown again' });
    useGameStore.getState().resetProgress();
    expect(get().tutorialCompleted).toBe(false);
  });

  // A player who never finished the tutorial but has fought is not offered
  // it by the menu (tutorialDue); the reset takes the fights back to 0, so
  // App opens it after the reset, and the confirmation says so.
  it('says the tutorial is shown after the reset to a player who fought without finishing it', () => {
    useGameStore.setState({ tutorialCompleted: false, totalBattles: 2 });
    expect(tutorialDue(get())).toBe(false);
    expect(describeReset(get(), NOW).deletes).toContainEqual({ label: 'Tutorial', after: 'shown after the reset' });
    useGameStore.getState().resetProgress();
    expect(tutorialDue(get())).toBe(true);
  });

  it('lists only what the reset changes', () => {
    // A fresh save: nothing of its own to lose but the stats and settings.
    expect(describeReset(get(), NOW).deletes.map((d) => d.label)).toEqual([
      'Stats, the Slate, achievements, login streak and challenge progress',
      'Your name, sound, music, haptics, display and difficulty settings',
    ]);
  });

  it('does not promise a pass from a season that is over', () => {
    useGameStore.setState({ seasonKey: getSeason(1).key, hasBattlePassPremium: true });
    expect(describeReset(get(), NOW).keeps.join(' ')).not.toMatch(/Premium Pass/);
  });

  it('says a balance under the starting amount is topped up, not kept', () => {
    useGameStore.setState({ gems: 3 });
    expect(describeReset(get(), NOW).keeps[0]).toBe(`${FRESH_START.gems} gems, the starting amount`);
  });

  // Instant open, Extra deck slots and Binder space are flags a reset used to
  // clear, selling a player what the account already held. They stay, so the
  // confirmation says so, by the names the Shop sells them under.
  describe('the Shortcuts it keeps', () => {
    const name = (id) => convenienceById(id).name;
    // The line is the held names, joined, in the Shop's order, so it is found
    // by what it holds rather than by a label.
    const shortcutLine = () => describeReset(get(), NOW).keeps.find((line) => (
      ['instant_open', 'deck_slots', 'storage'].some((id) => line.includes(name(id)))
    ));

    it('names none while the save holds none', () => {
      expect(shortcutLine()).toBeUndefined();
      expect(describeReset(get(), NOW).keeps).toEqual([`${FRESH_START.gems} gems`]);
    });

    it('names what is held, and only that, by the Shop\'s own names in the Shop\'s order', () => {
      useGameStore.setState({ storageUnlocked: true });
      expect(shortcutLine()).toBe(name('storage'));
      useGameStore.setState({ instantOpen: true });
      expect(shortcutLine()).toBe(`${name('instant_open')}, ${name('storage')}`);
      useGameStore.setState({ decksUnlocked: true });
      expect(shortcutLine()).toBe(`${name('instant_open')}, ${name('deck_slots')}, ${name('storage')}`);
    });

    // What the line promises is what resetProgress does.
    it('is true: everything it names is still held after the reset', () => {
      useGameStore.setState({ instantOpen: true, storageUnlocked: true });
      expect(shortcutLine()).toBe('Instant open, Binder space');
      get().resetProgress();
      expect([get().instantOpen, get().decksUnlocked, get().storageUnlocked]).toEqual([true, false, true]);
      expect(shortcutLine()).toBe('Instant open, Binder space');
    });

    // A first purchase of gems adds one saved-deck slot. Said alone only while
    // Extra deck slots does not already say the shelf is full.
    it('names the bonus deck slot alone, and not beside Extra deck slots', () => {
      useGameStore.setState({ bonusDeckSlot: true, firstConvenience: true });
      expect(describeReset(get(), NOW).keeps).toContain('Extra saved-deck slot');
      useGameStore.setState({ decksUnlocked: true });
      expect(describeReset(get(), NOW).keeps).not.toContain('Extra saved-deck slot');
      expect(shortcutLine()).toBe(name('deck_slots'));
    });

    it('stays plain, and every kept line is its own (the list keys on its text)', () => {
      useGameStore.setState({
        instantOpen: true, decksUnlocked: true, storageUnlocked: true, bonusDeckSlot: true, firstConvenience: true,
      });
      const { keeps } = describeReset(get(), NOW);
      expect(new Set(keeps).size).toBe(keeps.length);
      for (const line of keeps) expect(line).not.toMatch(/!/);
    });
  });
});
