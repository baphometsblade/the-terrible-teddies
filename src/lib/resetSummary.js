import { keptThroughReset, FRESH_START } from '@/stores/gameStore';
import { convenienceById } from '@/lib/convenience';
import { getCurrentSeason } from '@/utils/season';
import { tutorialDue } from '@/lib/firstNight';
import { closedChapters } from '@/lib/storyCampaign';
import { nailedUp } from '@/lib/plaques';

const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * What "Reset All Progress" will delete and what it keeps, in the player's
 * own numbers, for Settings' confirmation. The kept half is read from
 * keptThroughReset, the object resetProgress applies, so the two cannot
 * disagree. Each deleted line says what it goes back to, where that is
 * not nothing.
 *
 * `onAccount`: the cloud save is keeping this save on the account (any phase
 * but off, unavailable and too-large). resetProgress keeps the cloud save's
 * bookkeeping so that the reset reaches the account as an ordinary change,
 * and a device that has not played since takes it from there; the
 * confirmation used to say only "can't be undone", which a player starting
 * over on one phone did not read as the account too. It claims no more than
 * is certain: a device that has played since keeps its own save.
 *
 * @returns {{ deletes: {label: string, after?: string}[], keeps: string[], note: string, account: string|null }}
 */
export function describeReset(state, now = new Date(), { onAccount = false } = {}) {
  const kept = keptThroughReset(state, now);

  // Only what the reset changes: "500 coins, back to 500" says nothing.
  const deletes = [];
  if (state.level > 1) deletes.push({ label: `Level ${state.level.toLocaleString()}`, after: 'back to Level 1' });
  const starters = new Set(FRESH_START.cardIds);
  const cardsChange = state.ownedCards.length !== starters.size || state.ownedCards.some((id) => !starters.has(id));
  if (cardsChange) {
    deletes.push({ label: count(state.ownedCards.length, 'card'), after: `back to the ${FRESH_START.cardIds.length} starters` });
  }
  // Each star was bought with coins.
  const stars = Object.values(state.cardStars ?? {}).reduce((sum, n) => sum + n, 0);
  if (stars) deletes.push({ label: count(stars, 'card star') });
  if (state.savedDecks.length) deletes.push({ label: count(state.savedDecks.length, 'saved deck') });
  if (state.coins !== FRESH_START.coins) {
    deletes.push({ label: count(state.coins, 'coin'), after: `back to ${FRESH_START.coins.toLocaleString()}` });
  }
  if (state.cardPacks !== FRESH_START.cardPacks) {
    deletes.push({ label: count(state.cardPacks, 'card pack'), after: `back to ${FRESH_START.cardPacks}` });
  }
  if (state.seasonXP > 0) deletes.push({ label: `${state.seasonXP.toLocaleString()} Battle Pass XP` });
  const chapters = closedChapters(state).length;
  if (chapters) deletes.push({ label: count(chapters, 'story chapter'), after: 'back to the first' });
  const plaques = nailedUp(state.claimedPlaques, state.nailedPlaques).length;
  if (plaques) deletes.push({ label: count(plaques, 'plaque') });
  // The fresh save owes the tutorial (tutorialDue: not finished, no fight
  // sat), so App opens it straight after the reset. Said here, so it does
  // not arrive unannounced: for a player who finished it, and for one who
  // never did but has fought (a guest's practice hands, or Battle tapped
  // first), whom the menu no longer offers it to by itself.
  if (state.tutorialCompleted) deletes.push({ label: 'Tutorial completed', after: 'shown again' });
  else if (!tutorialDue(state)) deletes.push({ label: 'Tutorial', after: 'shown after the reset' });
  deletes.push({ label: 'Stats, the Slate, achievements, login streak and challenge progress' });
  // The fresh save brings its defaults for these too (resetProgress spreads
  // the whole initial state), so the list says so rather than leave a player
  // who switched Animations off to find them back on.
  deletes.push({ label: 'Your name, sound, music, haptics, display and difficulty settings', after: 'back to defaults' });

  // Gems owed after a reversed payment survive the reset, and it does not
  // top the balance up to the starting amount against them.
  const keeps = [
    kept.gemDebt > 0
      ? `${count(kept.gemDebt, 'gem')} owed after a reversed payment`
      : state.gems >= FRESH_START.gems
        ? count(kept.gems, 'gem')
        : `${count(kept.gems, 'gem')}, the starting amount`,
  ];
  if (kept.hasBattlePassPremium) keeps.push(`Premium Pass for ${getCurrentSeason(now).name}`);
  const packs = [
    kept.premiumPacks > 0 && `${kept.premiumPacks.toLocaleString()} Premium`,
    kept.legendaryPacks > 0 && `${kept.legendaryPacks.toLocaleString()} Legendary`,
  ].filter(Boolean);
  if (packs.length) {
    const total = kept.premiumPacks + kept.legendaryPacks;
    keeps.push(`${packs.join(' and ')} ${total === 1 ? 'pack' : 'packs'}, unopened`);
  }
  if (kept.coinDoublerExpiresAt) {
    const hours = Math.max(1, Math.ceil((kept.coinDoublerExpiresAt - now.getTime()) / 3_600_000));
    keeps.push(`Coin Doubler, ${hours}h left`);
  }
  if (kept.unlockedCosmetics.length) keeps.push(count(kept.unlockedCosmetics.length, 'cosmetic'));
  const shortcuts = [
    kept.instantOpen && convenienceById('instant_open').name,
    kept.decksUnlocked && convenienceById('deck_slots').name,
    kept.storageUnlocked && convenienceById('storage').name,
  ].filter(Boolean);
  if (shortcuts.length) keeps.push(shortcuts.join(', '));
  // Past the whole shelf, one more slot is nothing to name.
  if (kept.bonusDeckSlot && !kept.decksUnlocked) keeps.push('Extra saved-deck slot');

  return {
    deletes,
    keeps,
    note: "Rewards you've already claimed (Battle Pass tiers, and today's and this week's challenges) stay claimed.",
    account: onAccount ? 'This resets the save on your account too, not just on this device.' : null,
  };
}
