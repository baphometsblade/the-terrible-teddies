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

// The sweep writes coins and a ledger, so it is a write the first decision has
// not seen (cloud-save invariant (b)): before it, a device that is only behind
// would look like one that moved on.
describe('the achievements a player had already earned', () => {
  const source = read('./App.jsx');

  it('are settled inside the sign-in\'s reconcile, for the account it ran for, and nowhere else', () => {
    expect(source.match(/\bsettlePastAchievements\(/g)).toHaveLength(1);
    const reconcile = /const reconcile = \(\) => \{([\s\S]*?)\n {4}\};/.exec(source)?.[1] ?? '';
    expect(reconcile).toMatch(/settlePastAchievements\(uid\)/);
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
    // The campaign tags a share carried stay (settledAddress); the rest goes.
    expect(effect).toMatch(/\}\n {4}\/\/ Clean URL without triggering a reload[^\n]*\n(?: {4}\/\/[^\n]*\n)* {4}window\.history\.replaceState\(\{\}, '', settledAddress\(window\.location\)\);/);
  });
});

// A notification tapped while the game is open: the worker focuses the window
// and posts it where the notification pointed (public/sw.js); the page opens
// the room itself (src/lib/notificationTap.js decides what it may open).
describe('a notification tapped in an open game opens the room without leaving the page', () => {
  const source = read('./App.jsx');
  const effect = /const onMessage = \(event\) => \{([\s\S]*?)return \(\) => navigator\.serviceWorker\.removeEventListener\('message', onMessage\);\n {2}\}, \[([^\]]*)\]\);/.exec(source);

  it('listens to the service worker once signed in, and stops when it is not', () => {
    expect(effect, 'the message effect').not.toBeNull();
    expect(source).toMatch(/if \(!signedIn \|\| !\('serviceWorker' in navigator\)\) return undefined;\n {4}const onMessage/);
    expect(source).toMatch(/navigator\.serviceWorker\.addEventListener\('message', onMessage\)/);
    expect(effect[2]).toBe('signedIn, openSocialRoom');
  });

  it('asks tapOpensRoom with this page\'s origin and screen, and opens the room the launch address opens', () => {
    expect(source).toMatch(/import \{ tapOpensRoom \} from '\.\/lib\/notificationTap'/);
    expect(effect[1]).toMatch(/origin: window\.location\.origin/);
    expect(effect[1]).toMatch(/screen: document\.documentElement\.dataset\.screen/);
    expect(effect[1]).toMatch(/inMatch: pubRef\.current\?\.inMatch\(\)/);
    expect(effect[1]).toMatch(/if \(tapOpensRoom\(event\.data, page\)\) openSocialRoom\(\);/);
    // One way into the room, whether the player arrives by address or by tap.
    expect(source).toMatch(/if \(social === 'room'\) openSocial\(\{ tab: 'room' \}\);/);
    expect(source).toMatch(/const openSocialRoom = useCallback\(\(\) => openSocial\(\{ tab: 'room' \}\), \[openSocial\]\);/);
  });

  // A navigation reloads the page, and a reload in the middle of a battle
  // books a loss: neither side of the message may take the window anywhere.
  it('never navigates a window, from the worker or from the page', () => {
    // The code, not its comments: sw.js says why it does not navigate.
    const code = (rel) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
    // The offline page is a document of its own with no game in it, and it
    // reloads itself (src/swOffline.test.js). Everything round it is held.
    const OFFLINE = /^var OFFLINE = '(?:.*\n)+?.*<\/html>';$/m;
    expect(code('../public/sw.js')).toMatch(OFFLINE);
    for (const rel of ['./App.jsx', './lib/notificationTap.js', '../public/sw.js']) {
      expect(code(rel).replace(OFFLINE, ''), rel).not.toMatch(/\.navigate\(|location\.(reload|assign|replace)\(|location\.href\s*=/);
    }
  });
});

// A Pub Brawl lives in PubBrawl's own state, so any other screen ends it.
describe('a ladder fight never walks out on a Pub Brawl in play', () => {
  const source = read('./App.jsx');

  it('asks in the pub first, before anything of the fight is set up', () => {
    const start = /const startBrawl = useCallback\(\(spec\) => \{([\s\S]*?)\n {2}\}, \[/.exec(source)?.[1] ?? '';
    const asks = start.indexOf('if (pub?.inMatch()) {\n      pub.requestLeave();\n      return;');
    expect(asks).toBeGreaterThan(-1);
    expect(asks).toBeLessThan(start.indexOf('dealBrawl(spec)'));
    expect(start).not.toMatch(/setBrawl\(|navigateTo\(/);
    // And nothing else deals one.
    expect(source.match(/dealBrawl\(/g)).toHaveLength(2);
  });

  // Left holding a stool, a rival sat down to nobody and the clock took the match.
  it('gives a stool in the queue up first, and deals nothing until it has', () => {
    const start = /const startBrawl = useCallback\(\(spec\) => \{([\s\S]*?)\n {2}\}, \[/.exec(source)?.[1] ?? '';
    expect(start).toMatch(/if \(pub\?\.seated\(\)\) \{\n {6}pub\.standUp\(\)\.then\(\(up\) => \{ if \(up && pubRef\.current\) dealBrawl\(spec\); \}\);\n {6}return;/);
  });

  it('shuts a ladder that was open over the queue when somebody sits down', () => {
    expect(source).toMatch(/<PubBrawl\n[\s\S]*?onMatch=\{closeSocial\}\n/);
  });
});

// Announcements wait their turn, and one could outlast its account's visit:
// the next player on the device was told of the last one's achievements.
describe('announcements go with the account they were about', () => {
  const source = read('./App.jsx');
  const effect = source.slice(source.indexOf('if (!session) {'), source.indexOf('bindSaveToUser(uid)'));

  it('drops them at a sign-out, and when another account takes the session over', () => {
    expect(effect).toMatch(/if \(announcedTo\.current\) clearAnnouncements\(\);\n {6}announcedTo\.current = null;\n {6}return undefined;/);
    expect(effect).toMatch(/if \(announcedTo\.current && announcedTo\.current !== uid\) clearAnnouncements\(\);\n {4}announcedTo\.current = uid;/);
  });
});
