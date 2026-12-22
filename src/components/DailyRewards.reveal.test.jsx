import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
// The card reveal's file, which never arrives here.
vi.mock('./CardPackOpening', () => { throw new TypeError('Failed to fetch dynamically imported module'); });

import DailyRewards from './DailyRewards';
import DialogErrorBoundary from './DialogErrorBoundary';
import { resetHistoryGuard } from '@/lib/historyGuard';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const get = () => useGameStore.getState();
const swallow = (e) => e.preventDefault();
let host;
let root;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.addEventListener('error', swallow);
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  // Day 2, which draws a card, dealt at once with Animations off.
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  useGameStore.setState({
    lastLoginDate: yesterday.toDateString(), consecutiveLogins: 1, animationsEnabled: false,
    ownedCards: ALL_CARDS.slice(0, 10).map((c) => c.id),
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener('error', swallow);
  resetHistoryGuard();
  vi.unstubAllGlobals();
});

describe('a card day whose reveal does not arrive', () => {
  // The claim is saved before the cards are dealt. App's boundary used to take
  // the whole panel down, and it opened again on "You already got yours.",
  // with the card nowhere named.
  it('keeps the panel, and puts the card on the table without the turn', async () => {
    const before = get().ownedCards;
    await act(async () => root.render(
      <DialogErrorBoundary resetKey="daily" onDismiss={() => {}}><DailyRewards onClose={() => {}} /></DialogErrorBoundary>,
    ));
    const claim = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Claim');
    await act(async () => claim.click());
    for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });

    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(host.querySelector('[role="dialog"]').textContent).toContain('Day 2 claimed');
    const [drawn] = get().ownedCards.filter((id) => !before.includes(id));
    const card = ALL_CARDS.find((c) => c.id === drawn);
    const slot = host.querySelector(`[data-granted-card="${card.id}"]`);
    expect(slot.textContent).toContain(card.name);
    expect(slot.textContent).toContain(card.rarity);
  });
});
