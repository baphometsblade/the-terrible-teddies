import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AnimatePresence } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The ladder's server calls. Its own behaviour has its own tests
// (SocialHouse.test.jsx); here it is the real dialog so that what the hook
// hands it is judged by the tab it opens on and the card it asks for.
const standing = vi.hoisted(() => ({
  ok: true, username: 'QA Bear', rating: 1100, peak_rating: 1100, tier: 'Barfly',
  wins: 4, losses: 1, week_wins: 2, week_losses: 1, week_delta: 20, day_room: 60,
  code: 'abcdef1234', label: 'Saved deck', open_match: null,
}));
vi.mock('@/lib/social/client', () => ({
  loadSocial: vi.fn(() => Promise.resolve(standing)),
  loadWeekly: vi.fn(() => Promise.resolve({ rows: [] })),
  loadFriendsBoard: vi.fn(() => Promise.resolve({ rows: [] })),
  loadFriendGhosts: vi.fn(() => Promise.resolve({ rows: [] })),
  loadCard: vi.fn(() => Promise.resolve({ card: { username: 'DreadBear' } })),
  reasonText: vi.fn(() => 'unavailable'),
  slipUrl: vi.fn(() => ''),
}));
vi.mock('@/lib/replay/client', () => ({ openReplay: vi.fn(), replayForMatch: vi.fn() }));
vi.mock('@/components/SocialRoom', () => ({ default: () => null }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));

import DialogErrorBoundary from '@/components/DialogErrorBoundary';
import SocialHouse from '@/components/SocialHouse';
import { loadCard, loadSocial } from '@/lib/social/client';
import { useSocialDialog } from './useSocialDialog';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const DARE = 'bbbbbbbbbb';
const RECEIPT = {
  ok: true, won: true, delta: 12, tier: 'Barfly', rating: 1112, rival_name: 'DreadBear', match_id: 'm1',
};

let host;
let root;
// The hook as App holds it, and the dialog under App's error boundary and
// AnimatePresence, in the StrictMode main.jsx renders it in. `chunkFails` is
// a ladder whose code did not arrive, which is what lazy() throws.
let social;
let chunkFails;
const Ladder = (props) => {
  if (chunkFails) throw new Error('Failed to fetch dynamically imported module');
  return <SocialHouse {...props} />;
};
const Shell = ({ uid = 'ada' }) => {
  social = useSocialDialog(uid);
  return (
    <DialogErrorBoundary resetKey={String(social.showSocial)} onDismiss={social.closeSocial}>
      <AnimatePresence>
        {social.showSocial && (
          <Ladder
            key="house-ladder"
            onClose={social.closeSocial}
            onStartBrawl={() => {}}
            initialCode={social.duelCode}
            initialTab={social.socialTab}
            receipt={social.socialReceipt}
            onReceiptShown={social.noteReceiptShown}
          />
        )}
      </AnimatePresence>
    </DialogErrorBoundary>
  );
};

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  }
};
const boot = async (address) => {
  window.history.replaceState({}, '', address);
  await act(async () => root.render(<StrictMode><Shell /></StrictMode>));
  await flush();
};
const run = async (work) => {
  await act(async () => { work(); });
  await flush();
};
const dialog = () => host.querySelector('[role="dialog"]');
const tab = () => host.querySelector('[aria-label="Ladder sections"] [aria-selected="true"]')?.getAttribute('aria-label');
const theirCode = () => host.querySelector('#challenge-code')?.value;
const status = () => host.querySelector('[role="status"]')?.textContent;
const signInAs = (uid) => run(() => root.render(<StrictMode><Shell uid={uid} /></StrictMode>));
const pressClose = () => run(() => host.querySelector('[aria-label="Close the ladder"]').click());
const pressTab = (name) => run(() => host.querySelector(`[role="tab"][aria-label="${name}"]`).click());

const realGetContext = HTMLCanvasElement.prototype.getContext;
beforeEach(() => {
  // jsdom draws nothing, and says so loudly. The card's picture is not the point here.
  HTMLCanvasElement.prototype.getContext = () => null;
  vi.mocked(loadCard).mockClear();
  chunkFails = false;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  HTMLCanvasElement.prototype.getContext = realGetContext;
  window.history.replaceState({}, '', '/');
});

describe('a visit that arrived by a dare link', () => {
  it('opens on Brawls with the challenger, also when the session opens it a second time', async () => {
    await boot(`/?duel=${DARE}`);
    expect(tab()).toBe('Brawls');
    expect(theirCode()).toBe(DARE);
    expect(loadCard).toHaveBeenCalledWith(DARE);

    const asked = loadCard.mock.calls.length;
    await run(() => social.openSocial({ code: DARE }));
    expect(tab()).toBe('Brawls');
    expect(loadCard).toHaveBeenCalledTimes(asked);
  });

  it('opens on the card, with nobody in the code field, once it has been closed', async () => {
    await boot(`/?duel=${DARE}`);
    await pressClose();
    expect(dialog()).toBeNull();

    const asked = loadCard.mock.calls.length;
    await run(() => social.openSocial());
    expect(tab()).toBe('Your card');
    expect(loadCard).toHaveBeenCalledTimes(asked);
    await pressTab('Brawls');
    expect(theirCode()).toBe('');
  });

  it('leaves as it stood: no other tab and no new card on the way out', async () => {
    await boot(`/?duel=${DARE}`);
    const asked = loadCard.mock.calls.length;
    const seen = new Set();
    const watch = new MutationObserver(() => seen.add(dialog() ? tab() : 'gone'));
    watch.observe(host, { subtree: true, childList: true, attributes: true });
    await pressClose();
    watch.disconnect();
    expect([...seen].filter((shown) => shown !== 'Brawls')).toEqual(['gone']);
    expect(loadCard).toHaveBeenCalledTimes(asked);
  });
});

describe('an opening on the room', () => {
  it('is for that opening only', async () => {
    await boot('/');
    expect(dialog()).toBeNull();
    await run(() => social.openSocial({ tab: 'room' }));
    expect(tab()).toBe('The room');
    await pressClose();
    await run(() => social.openSocial());
    expect(tab()).toBe('Your card');
  });

  // An address can name a dare and the room at once (?duel=CODE&social=room):
  // the challenger being read stays.
  it('does not take the challenger off a ladder already open on a dare', async () => {
    await boot(`/?duel=${DARE}`);
    const asked = loadCard.mock.calls.length;
    await run(() => social.openSocial({ tab: 'room' }));
    expect(tab()).toBe('Brawls');
    expect(theirCode()).toBe(DARE);
    expect(social.duelCode).toBe(DARE);
    expect(loadCard).toHaveBeenCalledTimes(asked);
  });
});

describe("a brawl's receipt", () => {
  it('is read on the opening after the brawl, on the card, and not on the next', async () => {
    await boot(`/?duel=${DARE}`);
    // Taking the dare closes the ladder; the result comes in while it is shut.
    await run(() => social.closeSocial());
    await run(() => social.setSocialReceipt(RECEIPT));
    await run(() => social.openSocial());
    expect(tab()).toBe('Your card');
    expect(status()).toContain('+12 on the ladder. Now Barfly, 1112.');

    await pressClose();
    await run(() => social.openSocial());
    expect(tab()).toBe('Your card');
    expect(status()).toBe('');
  });

  it('that lands after the ladder was closed waits for the next opening', async () => {
    await boot('/');
    await run(() => social.openSocial());
    await pressClose();
    await run(() => social.setSocialReceipt(RECEIPT));
    await run(() => social.openSocial());
    expect(status()).toContain('+12 on the ladder.');
  });

  // The boundary's OK closes every dialog, the ladder among them, though it
  // never got as far as the receipt.
  it('is kept for the next opening when the ladder failed to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await boot('/');
    await run(() => social.setSocialReceipt(RECEIPT));
    chunkFails = true;
    await run(() => social.openSocial());
    expect(dialog()).toBeNull();
    chunkFails = false;
    await run(() => host.querySelector('[role="alertdialog"] button').click());
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();

    await run(() => social.openSocial());
    expect(status()).toContain('+12 on the ladder. Now Barfly, 1112.');
    await pressClose();
    await run(() => social.openSocial());
    expect(status()).toBe('');
  });

  it('is kept when the ladder was closed before it had finished counting', async () => {
    let answer;
    vi.mocked(loadSocial).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }))
      .mockReturnValueOnce(new Promise(() => {}));
    await boot('/');
    await run(() => social.setSocialReceipt(RECEIPT));
    await run(() => social.openSocial());
    expect(status()).toBe('Counting who went home.');
    await pressClose();
    await act(async () => answer(standing));

    await run(() => social.openSocial());
    expect(status()).toContain('+12 on the ladder.');
  });

  it('is kept when it lands on a ladder that has shown another, and only the read one goes', async () => {
    await boot('/');
    await run(() => social.setSocialReceipt(RECEIPT));
    await run(() => social.openSocial());
    expect(status()).toContain('+12 on the ladder.');
    await run(() => { social.closeSocial(); social.setSocialReceipt({ ...RECEIPT, delta: 7, match_id: 'm2' }); });
    await run(() => social.openSocial());
    expect(status()).toContain('+7 on the ladder.');
  });

  it('is not read out to the next account', async () => {
    await boot('/');
    await run(() => social.setSocialReceipt(RECEIPT));
    await signInAs(null);
    await signInAs('bo');
    await run(() => social.openSocial());
    expect(status()).toBe('');
  });
});
