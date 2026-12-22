import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { StarterOffer } from './StarterOffer';
import { Toaster } from '@/components/ui/toaster';
import { resetToasts } from '@/components/ui/use-toast';
import { useGameStore } from '@/stores/gameStore';
import { playerFacingError } from '@/lib/network';

// The Starter Gem Pack offer on the menu, with the real toast list beside it:
// what a buyer is told when the checkout does not start is what they can read
// on the page, not just what the component asked the toaster to say. The
// checkout call is the only stand-in (the Shop's own payments test makes the
// same one), so no request leaves the test.
const run = vi.hoisted(() => ({ checkout: null, calls: [], toasts: [] }));

vi.mock('@/hooks/useSupabaseAuth', () => ({
  useSupabaseAuth: () => ({
    session: { user: { id: '11111111-1111-4111-8111-111111111111' }, access_token: 'tok' },
    loading: false,
  }),
}));

vi.mock('@/utils/stripe', () => ({
  redirectToCheckout: (bundleId, endpoint) => {
    run.calls.push({ bundleId, endpoint });
    return run.checkout();
  },
}));

// The real toast module, with each call written down on the way through.
vi.mock('@/components/ui/use-toast', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    useToast: () => {
      const hook = real.useToast();
      return {
        ...hook,
        toast: (entry) => {
          run.toasts.push(entry);
          return hook.toast(entry);
        },
      };
    },
  };
});

const BUY = 'Buy starter pack · $4.99';
const BUSY = 'Opening checkout…';
const SERVER_503 = "Couldn't start checkout. You haven't been charged — please try again.";
const TOO_SLOW = "Checkout is taking too long to start. You haven't been charged — please try again.";

let host;
let root;

const open = (provider = 'ccbill') => {
  vi.stubEnv('VITE_PAYMENT_PROVIDER', provider);
  useGameStore.setState({ totalWins: 1, starterOfferDismissed: false });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement('div', null, createElement(StarterOffer), createElement(Toaster))));
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  resetToasts();
  vi.unstubAllEnvs();
  useGameStore.setState({ totalWins: 0, starterOfferDismissed: false });
  run.checkout = null;
  run.calls.length = 0;
  run.toasts.length = 0;
});

const buyButton = () => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === BUY || b.textContent.trim() === BUSY);

// A press, then the microtasks the checkout's answer rides on. No timers: a
// rejected promise settles in a handful of ticks.
const press = async (el) => {
  await act(async () => {
    el.click();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
};

const rejectWith = (error) => {
  run.checkout = () => Promise.reject(error);
};

const failure = (message, extra = {}) => Object.assign(new Error(message), extra);

describe('the Starter Gem Pack offer when checkout does not start', () => {
  it.each([
    ['ccbill', 'ccbill-checkout'],
    ['stripe', 'create-checkout-session'],
  ])('tells the buyer what the server said, and gives the button back (%s)', async (provider, endpoint) => {
    open(provider);
    rejectWith(failure(SERVER_503, { status: 503, code: null }));

    await press(buyButton());

    expect(run.calls).toEqual([{ bundleId: 'starter_bundle', endpoint }]);
    expect(run.toasts).toEqual([
      { title: 'Checkout Failed', description: SERVER_503, variant: 'destructive' },
    ]);
    // On the page, where the buyer reads it: the title and the server's own
    // answer to "was I charged?".
    expect(document.body.textContent).toContain('Checkout Failed');
    expect(document.body.textContent).toContain("You haven't been charged");
    // The offer stays, and the button is ready for another try.
    const again = buyButton();
    expect(again.textContent.trim()).toBe(BUY);
    expect(again.disabled).toBe(false);
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(useGameStore.getState().starterOfferDismissed).toBe(false);
  });

  it("says so when the checkout never answered in time, in the page's own words", async () => {
    open();
    rejectWith(failure(TOO_SLOW));

    await press(buyButton());

    expect(run.toasts).toHaveLength(1);
    expect(run.toasts[0].description).toBe(TOO_SLOW);
    expect(document.body.textContent).toContain("You haven't been charged");
  });

  it('puts a dead connection in the one plain line every shop uses', async () => {
    open();
    const dead = new TypeError('Failed to fetch');
    rejectWith(dead);

    await press(buyButton());

    expect(run.toasts).toEqual([
      { title: 'Checkout Failed', description: playerFacingError(dead, 'Please try again.'), variant: 'destructive' },
    ]);
    expect(run.toasts[0].description).not.toBe('Failed to fetch');
    expect(document.body.textContent).toContain('Nothing was changed');
  });

  it('falls back to a plain line when the failure carries no words', async () => {
    open();
    rejectWith({});

    await press(buyButton());

    expect(run.toasts).toEqual([
      { title: 'Checkout Failed', description: 'Please try again.', variant: 'destructive' },
    ]);
    expect(document.body.textContent).toContain('Please try again.');
    expect(buyButton().textContent.trim()).toBe(BUY);
  });

  it('shows the busy button while checkout opens, takes one tap, and speaks once when it fails', async () => {
    open();
    let fail;
    run.checkout = () => new Promise((_, reject) => { fail = reject; });

    await press(buyButton());
    const waiting = buyButton();
    expect(waiting.textContent.trim()).toBe(BUSY);
    expect(waiting.disabled).toBe(true);
    await press(waiting);
    expect(run.calls).toHaveLength(1);
    expect(run.toasts).toEqual([]);

    await act(async () => {
      fail(failure(SERVER_503, { status: 503 }));
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });

    expect(run.toasts).toHaveLength(1);
    expect(buyButton().textContent.trim()).toBe(BUY);
    expect(buyButton().disabled).toBe(false);
  });

  it('can be tried again after a failure, and a second failure says it again', async () => {
    open();
    rejectWith(failure(SERVER_503, { status: 503 }));

    await press(buyButton());
    await press(buyButton());

    expect(run.calls).toHaveLength(2);
    expect(run.toasts).toHaveLength(2);
    expect(run.toasts.every((t) => t.description === SERVER_503)).toBe(true);
  });
});

describe('the Starter Gem Pack offer when the account already has its one', () => {
  it('sends the offer away without a word, and does not come back', async () => {
    open();
    rejectWith(failure("You've already bought the Starter Gem Pack. It's one per account.", {
      status: 409,
      code: 'already_purchased',
    }));

    await press(buyButton());

    expect(run.toasts).toEqual([]);
    expect(document.body.textContent).not.toContain('Checkout Failed');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(useGameStore.getState().starterOfferDismissed).toBe(true);
  });
});

describe('the Starter Gem Pack offer, otherwise', () => {
  it('is not there while the till is shut, and nothing can call checkout', async () => {
    open('none');

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(buyButton()).toBeUndefined();
    expect(run.calls).toEqual([]);
    expect(run.toasts).toEqual([]);
  });

  it('is not there before a first win', async () => {
    open();
    await act(async () => { useGameStore.setState({ totalWins: 0 }); });

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(run.calls).toEqual([]);
  });

  it('closes on Not now with nothing said', async () => {
    open();

    await press([...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Not now'));

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(useGameStore.getState().starterOfferDismissed).toBe(true);
    expect(run.toasts).toEqual([]);
  });
});
