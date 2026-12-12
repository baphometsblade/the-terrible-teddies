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
    expect(source).toMatch(/applyServerGems\(uid, /);
    expect(source).toMatch(/applyPartyDoor\(uid, /);
  });
});
