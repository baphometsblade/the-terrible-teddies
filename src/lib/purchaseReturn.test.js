import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// pendingPollDelay lives beside the pending-purchase helpers, which reach for the client.
vi.mock('../integrations/supabase/supabase', () => ({ supabase: {} }));

const {
  purchaseReturn, PAYMENT_NOTICE, confirmedNotice, createPaymentWatch,
} = await import('./purchaseReturn');
const { pendingPollDelay } = await import('../utils/pendingPurchase');
const { PAYMENT_PROCESSOR_LABEL } = await import('./paymentProvider');

const UID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HOUR = 60 * 60 * 1000;

describe('purchaseReturn: what the address says about a return from a checkout', () => {
  it.each([
    // Stripe names its payment.
    ['?purchase=success&session_id=cs_test_a1', { kind: 'stripe', sessionId: 'cs_test_a1' }],
    ['purchase=success&session_id=cs_test_a1', { kind: 'stripe', sessionId: 'cs_test_a1' }],
    ['?session_id=cs_test_a1&purchase=success', { kind: 'stripe', sessionId: 'cs_test_a1' }],
    // CCBill's Approval URL is one fixed address: a success that names none.
    ['?purchase=success', { kind: 'paid' }],
    ['?purchase=success&session_id=', { kind: 'paid' }],
    ['?purchase=success&session_id=%20', { kind: 'paid' }],
    // Whatever else the processor appends, it is still that return.
    ['?purchase=success&subscriptionId=0123456789&clientAccnum=900000', { kind: 'paid' }],
    ['?purchase=cancelled', { kind: 'cancelled' }],
    ['?purchase=cancelled&session_id=cs_test_a1', { kind: 'cancelled' }],
    // Not a return.
    ['?purchase=SUCCESS', null],
    ['?purchase=refunded', null],
    ['?session_id=cs_test_a1', null],
    ['?action=battle', null],
    ['?social=room', null],
    ['?', null],
    ['', null],
  ])('reads %j as %j', (search, expected) => {
    expect(purchaseReturn(search)).toEqual(expected);
  });

  it('reads anything that is not a query string as no return', () => {
    for (const search of [undefined, null, 42, {}, ['purchase=success']]) {
      expect(purchaseReturn(search)).toBeNull();
    }
  });
});

// The address CCBill is told to send a buyer back to is typed into its FlexForm
// from the docs, so the docs are the claim and App's reading of the address is
// the reality. A bare Approval URL once matched nothing here.
describe('the addresses the docs tell CCBill to return to', () => {
  const doc = readFileSync(resolve(process.cwd(), 'docs/payments-ccbill.md'), 'utf8');
  const addressFor = (label) => {
    const line = doc.split('\n').find((l) => new RegExp(`${label} URL`, 'i').test(l) && /https?:\/\//.test(l));
    expect(line, `docs/payments-ccbill.md no longer gives an ${label} URL; restore the line, or update this guard with it`).toBeTruthy();
    return new URL(/https?:\/\/[^\s`'")>]+/.exec(line)[0]);
  };

  it('the Approval URL comes back as a payment that names no id, which App watches for', () => {
    const url = addressFor('Approval');
    expect(url.pathname).toBe('/');
    expect(purchaseReturn(url.search)).toEqual({ kind: 'paid' });
  });

  it('the Denial URL comes back as a cancelled checkout', () => {
    const url = addressFor('Denial');
    expect(url.pathname).toBe('/');
    expect(purchaseReturn(url.search)).toEqual({ kind: 'cancelled' });
  });
});

describe('what the game says about a payment it cannot name', () => {
  const notices = {
    checking: PAYMENT_NOTICE.checking,
    stalled: PAYMENT_NOTICE.stalled,
    confirmed: confirmedNotice(1500, null),
  };

  it('is the House voice and plain: no exclamation marks, no "received", no promised time, no contact to send the buyer to', () => {
    for (const [name, notice] of Object.entries(notices)) {
      for (const text of [notice.title, notice.description]) {
        expect(text, name).not.toMatch(/!/);
        expect(text, name).not.toMatch(/received|within a (minute|few)|contact (us|support)|e-?mail us/i);
      }
    }
  });

  // The room a toast has over a dialog on a phone: a one-line title and two
  // lines of description (tillWatch holds its own announcement to 24 and 48).
  it('fits a toast: a title of one line, a description of two', () => {
    for (const notice of [PAYMENT_NOTICE.checking, PAYMENT_NOTICE.stalled]) {
      expect(notice.title.length).toBeLessThanOrEqual(24);
      expect(notice.description.length).toBeLessThanOrEqual(48);
    }
    expect(confirmedNotice(1500, null).title.length).toBeLessThanOrEqual(24);
  });

  it('names who has to confirm it', () => {
    expect(PAYMENT_NOTICE.checking.description).toContain(PAYMENT_PROCESSOR_LABEL.ccbill);
    expect(PAYMENT_NOTICE.stalled.title).toContain(PAYMENT_PROCESSOR_LABEL.ccbill);
  });

  it('confirms with the number, and with the gems owed said when some paid them', () => {
    expect(confirmedNotice(500, null)).toEqual({
      title: 'Payment confirmed',
      description: '500 gems from your purchase are on your account.',
    });
    expect(confirmedNotice(1500, 'All of them paid what was owed after a reversed payment.').description)
      .toBe('1,500 gems from your purchase are on your account. All of them paid what was owed after a reversed payment.');
  });

  // The confirmation is the one settlePendingPurchase gives for a payment it
  // can name; the two are one sentence to the player.
  it('confirms in the words settlePendingPurchase uses', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/hooks/settlePendingPurchase.js'), 'utf8');
    expect(source).toContain(`title: '${confirmedNotice(1, null).title}'`);
    expect(source).toContain('gems from your purchase are on your account.');
  });
});

describe('createPaymentWatch: the account\'s gems, for a payment the address does not name', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // `answers` are what each check finds, in order; once they run out, nothing.
  const harness = ({ answers = [], inView = true } = {}) => {
    const state = { account: UID, inView };
    const said = [];
    const check = vi.fn(async () => (answers.length ? answers.shift() : null));
    const watch = createPaymentWatch({
      check,
      say: (notice) => said.push(notice),
      delayAfter: pendingPollDelay,
      account: () => state.account,
      inView: () => state.inView,
    });
    return { watch, check, said, state };
  };
  const nothing = { credited: 0, owed: null };
  const gems = (credited, owed = null) => ({ credited, owed });
  const advance = (ms) => vi.advanceTimersByTimeAsync(ms);
  const schedule = () => {
    const delays = [];
    for (let n = 0; pendingPollDelay(n) !== null; n += 1) delays.push(pendingPollDelay(n));
    return delays;
  };

  it('does nothing until a reconcile has reported: no read, no word', async () => {
    const { check, said } = harness();
    await advance(HOUR);
    expect(check).not.toHaveBeenCalled();
    expect(said).toEqual([]);
  });

  it('says the payment landed when the first reconcile credited it, once, and never checks', async () => {
    const { watch, check, said } = harness();
    watch.observe(UID, gems(500));

    expect(said).toEqual([confirmedNotice(500, null)]);
    await advance(HOUR);
    expect(check).not.toHaveBeenCalled();
    expect(said).toHaveLength(1);
  });

  it('with no gems yet says it is checking once, checks on the purchase screen\'s schedule, then says it has stopped', async () => {
    const { watch, check, said } = harness();
    watch.observe(UID, null);
    expect(said).toEqual([PAYMENT_NOTICE.checking]);

    const delays = schedule();
    expect(delays.length).toBeGreaterThan(20); // about ten minutes of checks, not the six that stopped at 24 s
    for (const [i, delay] of delays.entries()) {
      await advance(delay - 1);
      expect(check, `before check ${i + 1}`).toHaveBeenCalledTimes(i);
      await advance(1);
      expect(check, `at check ${i + 1}`).toHaveBeenCalledTimes(i + 1);
    }
    expect(said).toEqual([PAYMENT_NOTICE.checking, PAYMENT_NOTICE.stalled]);
    // Then it really has stopped.
    await advance(HOUR);
    expect(check).toHaveBeenCalledTimes(delays.length);
    expect(said).toHaveLength(2);
  });

  it('says how many gems landed, with the gems owed said, when a check finds them, then stops', async () => {
    const owed = '490 of them paid what was owed after a reversed payment, and 10 went to your balance.';
    const { watch, check, said } = harness({ answers: [null, nothing, gems(500, owed)] });
    watch.observe(UID, nothing);

    await advance(4_000 * 3);
    expect(check).toHaveBeenCalledTimes(3);
    expect(check).toHaveBeenCalledWith(UID);
    expect(said).toEqual([PAYMENT_NOTICE.checking, confirmedNotice(500, owed)]);
    await advance(HOUR);
    expect(check).toHaveBeenCalledTimes(3);
    expect(said).toHaveLength(2);
  });

  it('counts a check that found no balance, or failed, and goes on', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { watch, check, said } = harness({ answers: [gems(500)] });
    check.mockResolvedValueOnce(null);
    check.mockRejectedValueOnce(new Error('network down'));
    watch.observe(UID, null);

    await advance(4_000 * 3);
    expect(check).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledWith('Payment check failed:', expect.any(Error));
    expect(said).toEqual([PAYMENT_NOTICE.checking, confirmedNotice(500, null)]);
  });

  it('ends in "still waiting" even when no check ever answers', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { watch, check, said } = harness();
    check.mockRejectedValue(new Error('network down'));
    watch.observe(UID, null);

    await advance(HOUR);
    expect(check).toHaveBeenCalledTimes(schedule().length);
    expect(error).toHaveBeenCalled();
    expect(said).toEqual([PAYMENT_NOTICE.checking, PAYMENT_NOTICE.stalled]);
  });

  it('announces a credit a later reconcile makes, and stops checking', async () => {
    const { watch, check, said } = harness();
    watch.observe(UID, null);
    await advance(4_000);
    expect(check).toHaveBeenCalledTimes(1);

    watch.observe(UID, gems(500));
    expect(said).toEqual([PAYMENT_NOTICE.checking, confirmedNotice(500, null)]);
    await advance(HOUR);
    expect(check).toHaveBeenCalledTimes(1);
    expect(said).toHaveLength(2);
  });

  it('leaves a later reconcile that credits nothing to the checks already running', async () => {
    const { watch, check, said } = harness();
    watch.observe(UID, null);
    watch.observe(UID, nothing);
    expect(said).toEqual([PAYMENT_NOTICE.checking]);

    await advance(4_000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('says nothing more once it has said the payment landed', async () => {
    const { watch, said } = harness();
    watch.observe(UID, gems(500));
    watch.observe(UID, gems(300));
    watch.observe(UID, null);
    expect(said).toEqual([confirmedNotice(500, null)]);
  });

  it('is for one account: another signing in ends it, without a word', async () => {
    const { watch, check, said, state } = harness({ answers: [gems(500)] });
    watch.observe(UID, null);
    state.account = OTHER;

    await advance(HOUR);
    expect(check).not.toHaveBeenCalled();
    expect(said).toEqual([PAYMENT_NOTICE.checking]);
  });

  it('is ended by a reconcile for a different account, without a word', async () => {
    const { watch, check, said } = harness({ answers: [gems(500)] });
    watch.observe(UID, null);
    watch.observe(OTHER, gems(500));

    await advance(HOUR);
    expect(check).not.toHaveBeenCalled();
    expect(said).toEqual([PAYMENT_NOTICE.checking]);
  });

  it('is ended by signing out, without a word', async () => {
    const { watch, check, said, state } = harness();
    watch.observe(UID, null);
    state.account = null;

    await advance(HOUR);
    expect(check).not.toHaveBeenCalled();
    expect(said).toEqual([PAYMENT_NOTICE.checking]);
  });

  it('drops the answer of a check that was out when the account changed', async () => {
    const { watch, check, said, state } = harness();
    let release;
    check.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    watch.observe(UID, null);
    await advance(4_000);
    expect(check).toHaveBeenCalledTimes(1);

    state.account = OTHER;
    release(gems(500));
    await advance(HOUR);
    expect(said).toEqual([PAYMENT_NOTICE.checking]);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('ignores a reconcile that names no account', async () => {
    const { watch, check, said } = harness();
    watch.observe(undefined, gems(500));
    watch.observe(null, null);

    await advance(HOUR);
    expect(check).not.toHaveBeenCalled();
    expect(said).toEqual([]);
  });

  it('puts a check off in a hidden tab, and runs it at once when the tab is shown', async () => {
    const { watch, check, said, state } = harness({ answers: [null, gems(500)] });
    watch.observe(UID, null);
    state.inView = false;

    await advance(HOUR);
    expect(check).not.toHaveBeenCalled();
    expect(said).toEqual([PAYMENT_NOTICE.checking]);

    state.inView = true;
    await watch.resume();
    expect(check).toHaveBeenCalledTimes(1);
    // It goes on from there, on the schedule, and lands the gems.
    await advance(4_000);
    expect(check).toHaveBeenCalledTimes(2);
    expect(said).toEqual([PAYMENT_NOTICE.checking, confirmedNotice(500, null)]);
  });

  it('has nothing to run when the tab is shown and no check was put off', async () => {
    const { watch, check } = harness();
    expect(watch.resume()).toBeUndefined();
    watch.observe(UID, null);
    expect(watch.resume()).toBeUndefined();
    expect(check).not.toHaveBeenCalled();
    // And a check that is merely waiting its turn is not run early.
    await advance(3_999);
    expect(check).not.toHaveBeenCalled();
  });
});
