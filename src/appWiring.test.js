import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');

// What App.jsx is wired to, read from its source: there is no harness here
// that renders the whole app, and these regress silently (a credit that lands
// in the wrong tab, a lazy chunk dragged onto the boot path).

describe('the server\'s balances reach the save through applyServerBalances', () => {
  const source = read('./App.jsx');

  // A reply can land in a tab that went to the background while the request
  // was out; a plain reconcile there writes that tab's older snapshot over
  // the save the tab in front has made since (src/lib/applyServerBalances.js).
  it('never calls the store\'s reconcile actions directly', () => {
    expect(source).not.toMatch(/\breconcileServerGems\b/);
    expect(source).not.toMatch(/\breconcilePartyDoor\b/);
  });

  it('applies the gem balance and the party door purse through it', () => {
    expect(source).toMatch(/from '\.\/lib\/applyServerBalances'/);
    // The gems read with the save's mark taken first, so a reply the save has
    // moved past is dropped rather than read as a refund or a purchase.
    expect(source).toMatch(/fetchAndApplyServerGems\(uid\)/);
    expect(source).toMatch(/applyPartyDoor\(uid, /);
  });
});

// Invariant (d), "gems are reconciled only from onSettled, after a decision":
// the reconcile is the one place App credits gems, and it runs from two.
describe('the gems are reconciled only after the cloud save has decided', () => {
  const source = read('./App.jsx');

  it('runs the reconcile from onSettled, and from the cloud save failing to load, and nowhere else', () => {
    expect(source.match(/\breconcile\(\)/g)).toHaveLength(2);
    expect(source).toMatch(/onSettled: \(\) => \{ reconcile\(\); ready\(\); \}/);
    expect(source).toMatch(/if \(current\) \{ reconcile\(\); ready\(\); \}/);
  });
});

// A return from a checkout that names no payment (CCBill's one fixed Approval
// URL, src/lib/purchaseReturn.js) has no purchase screen to open: App watches
// the account's gems for it instead.
describe('a return from a checkout that names no payment is watched for', () => {
  const source = read('./App.jsx');

  it('takes the check schedule from the pending-purchase helpers, not from the purchase screen', () => {
    // The screen is a lazy chunk; a static import of its schedule would put the
    // whole screen in the entry (the helpers are on the boot path already).
    expect(source).toMatch(/import \{ pendingPollDelay \} from '\.\/utils\/pendingPurchase'/);
    expect(source).not.toMatch(/^import[^;]*from '\.\/components\/PurchaseSuccess'/m);
    expect(read('./components/PurchaseSuccess.jsx')).toMatch(/export \{ pendingPollDelay \}/);
  });

  it('gives only the return that names no payment a watch, decided from the address as the page loaded it', () => {
    expect(source).toMatch(/purchaseReturn\(window\.location\.search\)\?\.kind !== 'paid'/);
    expect(source).toMatch(/createPaymentWatch\(\{/);
    // ...and before the effect that cleans the address, which reads it itself.
    expect(source.indexOf('createPaymentWatch({')).toBeLessThan(source.indexOf('const back = purchaseReturn('));
  });

  it('starts the watch inside the sign-in\'s reconcile, once the decision has settled, and nowhere else', () => {
    expect(source.match(/paymentWatch\??\.observe\(/g)).toHaveLength(1);
    const reconcile = /const reconcile = \(\) => \{([\s\S]*?)\n {4}\};/.exec(source)?.[1] ?? '';
    expect(reconcile).toMatch(/fetchAndApplyServerGems\(uid\)\s*\.then\(\(credit\) => paymentWatch\?\.observe\(uid, credit\)\)/);
  });

  it('tells the watch to run a check it put off when the tab is shown', () => {
    expect(source).toMatch(/paymentWatch\.resume\(\)/);
    expect(source).toMatch(/document\.visibilityState === 'visible'/);
  });

  it('cleans the address of every kind of return, the one that names no payment included', () => {
    const effect = /const back = purchaseReturn\(window\.location\.search\);([\s\S]*?)\}, \[toast\]\);/.exec(source)?.[1] ?? '';
    expect(effect).toMatch(/back\.kind === 'stripe'/);
    expect(effect).toMatch(/back\.kind === 'cancelled'/);
    // After the branches rather than inside them, so a bare success is cleaned too.
    expect(effect).toMatch(/\}\n {4}\/\/ Clean URL without triggering a reload\n {4}window\.history\.replaceState\(\{\}, '', window\.location\.pathname\);/);
  });
});

// A page that outlives a deploy asks for chunks that are gone, and only a
// reload brings them back (src/lib/chunkRecovery.js).
describe('a page older than the deploy reloads itself where that is safe', () => {
  const main = read('./main.jsx');

  it('listens for a chunk that will not load before the first lazy import is asked for', () => {
    expect(main).toMatch(/import \{ watchForStaleChunks \} from '\.\/lib\/chunkRecovery'/);
    expect(main).toMatch(/^watchForStaleChunks\(\)$/m);
    // App is a lazy import asked for by the render, so before it.
    expect(main.indexOf('\nwatchForStaleChunks()')).toBeLessThan(main.indexOf('root.render('));
  });

  it('does not tell a player a failed screen can be tried again, which a rejected lazy import cannot', () => {
    for (const rel of ['./App.jsx', './components/DialogErrorBoundary.jsx']) {
      const text = read(rel);
      expect(text, rel).not.toMatch(/tries the chunk afresh|re-attempts the chunk|refetches the chunk/);
    }
  });
});
