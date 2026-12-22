import { PAYMENT_PROCESSOR_LABEL } from './paymentProvider';

// Coming back from a checkout, and what the game says when the address does
// not say which payment it was.
//
// Stripe's success_url carries the Checkout session id, and that id is what
// the purchase screen (PurchaseSuccess) looks the payment up by. CCBill's
// Approval URL is one fixed address set on the FlexForm
// (docs/payments-ccbill.md), so the buyer comes back to a bare
// `/?purchase=success`: the payment is keyed by CCBill's own transaction id,
// which only the webhook ever sees. That return matched nothing in App: no
// screen, no toast, the address left as it was, and a buyer who had just paid
// landed on a menu that said nothing about it.
//
// There is no payment to look up, so the screen cannot be the answer. What the
// server does for every payment, whichever processor took it, is credit the
// account's gems, and the game already reads that balance (reconcileServerGems).
// The watcher below keeps reading it, on the purchase screen's own schedule
// (pendingPollDelay), until the gems turn up or the checks run out.

/**
 * What the address says about a return from a checkout.
 *
 *   { kind: 'stripe', sessionId }  a success that names its payment
 *   { kind: 'paid' }               a success that names none (CCBill's)
 *   { kind: 'cancelled' }          the buyer backed out, or the card was declined
 *   null                           not a return
 *
 * Pure, and read from `window.location.search` before any effect strips it.
 *
 * @param {string} search the address's query string, with or without the "?"
 */
export function purchaseReturn(search) {
  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  const purchase = params.get('purchase');
  if (purchase === 'cancelled') return { kind: 'cancelled' };
  if (purchase !== 'success') return null;
  const sessionId = params.get('session_id');
  return sessionId && sessionId.trim() ? { kind: 'stripe', sessionId } : { kind: 'paid' };
}

// What the game says about a payment it cannot name: announcements (App says
// them with `queue: true`, so they wait behind whatever a launch already has
// to say), in the House voice and plain, because it is about money. The
// processor is named, being the one that has to confirm it. Nothing here says
// the payment has arrived, promises when it will, or sends the buyer anywhere.
// A title is one line and a description two (the room a toast has over a
// dialog on a phone, as tillWatch's TILL_OPEN_TOAST holds to), so each says
// the one true thing and stops.
const CCBILL = PAYMENT_PROCESSOR_LABEL.ccbill;
export const PAYMENT_NOTICE = Object.freeze({
  // The first check found nothing yet: the buyer is back before the processor
  // has told the server. Said once, and only then, because a payment that has
  // already landed is answered by the confirmation alone.
  checking: Object.freeze({
    title: 'Checking your payment',
    description: `The gems arrive when ${CCBILL} confirms it.`,
  }),
  // The checks have run their course. The gems are still credited when the
  // confirmation comes: the game reads the balance at every launch.
  stalled: Object.freeze({
    title: `Still waiting on ${CCBILL}`,
    description: 'The gems arrive on their own once it confirms.',
  }),
});

/**
 * The announcement for a payment that landed, worded as settlePendingPurchase
 * words it for a payment it can name: `credited` gems, and when some of them
 * paid gems owed after a reversed payment the sentence saying so (owedLine).
 * Not clamped: a payment's words are never cut short.
 */
export const confirmedNotice = (credited, owed) => ({
  title: 'Payment confirmed',
  description: `${credited.toLocaleString()} gems from your purchase are on your account.${owed ? ` ${owed}` : ''}`,
});

/**
 * Watches the account's gems for a payment the game cannot name.
 *
 * It does nothing until `observe` is first called, and App calls that from the
 * reconcile that follows the cloud save's decision, never beside it: the gems
 * are credited only against the save that will be played (see App's sign-in
 * effect), and a read taken against the wiped save of a device new to the
 * account would credit every gem the account ever bought. Everything after
 * that rides on the first reconcile's own answer:
 *
 *   - it credited gems: the payment had already landed. Say so, and stop.
 *   - it did not: say `checking` once and check again on the schedule, saying
 *     `stalled` when the schedule ends. A reconcile that runs meanwhile (a
 *     second decision, a token refresh) reports to `observe` as well, so a
 *     credit it makes is announced, not missed.
 *
 * A check goes through `check(uid)`: read the balance, credit it, answer
 * `{ credited, owed }`, or null when the balance could not be read. A check
 * that finds nothing, fails or throws counts as a check, so a backend that
 * never answers still ends in `stalled`.
 *
 * The watch is for one account. A different one signing in, or none, ends it
 * without a word: what was owed to the buyer is not the next player's to hear.
 * A check does not run in a hidden tab (its reply would land in the
 * background, and its announcement with nobody there): it waits, and
 * `resume()`, which App calls when the tab is shown, runs it at once.
 *
 * @param {object} deps
 * @param {(uid: string) => Promise<{ credited: number, owed: string | null } | null>} deps.check
 * @param {(notice: { title: string, description: string }) => void} deps.say
 * @param {(n: number) => number | null} deps.delayAfter ms to wait before check
 *   `n` (0-based), or null once checking should stop (pendingPollDelay)
 * @param {() => string | null | undefined} deps.account the signed-in account now
 * @param {() => boolean} [deps.inView]
 * @param {typeof setTimeout} [deps.setTimer]
 * @param {typeof clearTimeout} [deps.clearTimer]
 */
export function createPaymentWatch({
  check, say, delayAfter, account, inView = () => true, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let phase = 'armed'; // armed -> watching -> done
  let uid = null;
  let checks = 0;
  let timer = null;
  let parked = false;

  const finish = () => {
    phase = 'done';
    clearTimer(timer);
    timer = null;
    parked = false;
  };

  const landed = (credit) => {
    if (!(credit?.credited > 0)) return false;
    say(confirmedNotice(credit.credited, credit.owed));
    finish();
    return true;
  };

  const schedule = () => {
    const wait = delayAfter(checks);
    if (wait === null) {
      say(PAYMENT_NOTICE.stalled);
      finish();
      return;
    }
    timer = setTimer(run, wait);
  };

  async function run() {
    timer = null;
    if (phase !== 'watching') return;
    if (account() !== uid) {
      finish();
      return;
    }
    if (!inView()) {
      parked = true;
      return;
    }
    let credit = null;
    try {
      credit = await check(uid);
    } catch (err) {
      console.error('Payment check failed:', err);
    }
    // The watch may have ended, or the account changed, while the check was
    // out: its answer is for a player who is no longer here.
    if (phase !== 'watching') return;
    if (account() !== uid) {
      finish();
      return;
    }
    checks += 1;
    if (!landed(credit)) schedule();
  }

  return {
    /**
     * A reconcile of `forUid`'s gems has finished. `credit` is what it
     * answered: `{ credited, owed }`, or null when it could not read them.
     */
    observe(forUid, credit) {
      if (phase === 'done' || !forUid) return;
      if (phase === 'armed') uid = forUid;
      else if (forUid !== uid) {
        finish();
        return;
      }
      if (landed(credit) || phase !== 'armed') return;
      phase = 'watching';
      say(PAYMENT_NOTICE.checking);
      schedule();
    },
    /** The tab is shown again: run the check that was put off, if one was. */
    resume() {
      if (!parked) return undefined;
      parked = false;
      return run();
    },
  };
}
