import fs from 'node:fs';
import path from 'node:path';

// game-chrome.jsx is the chrome every lazy dialog shares. Nothing on the boot
// path needed it until TeddyCard (drawn by the main menu) struck its cost on
// BrassCoin, and that one import put the whole module in the entry chunk for
// every visitor. The coin is now a leaf module (coin.jsx) that game-chrome
// re-exports. This walks static imports — dynamic import() is the lazy
// boundary and is not followed — and fails if game-chrome is reachable.
//
// The age gate's entry stops at main.jsx's dynamic import of App. The game
// chunk is walked from App.jsx, which is where the menu and the coin live.
const SRC = path.resolve(__dirname, '../..');
const EXTENSIONS = ['', '.js', '.jsx', '/index.js', '/index.jsx'];

const resolveImport = (from, spec) => {
  let base;
  if (spec.startsWith('@/')) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null; // a package
  for (const ext of EXTENSIONS) {
    const file = base + ext;
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  return null;
};

// `import x from '…'`, `import '…'` and `export … from '…'`, not `import(…)`.
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm;

const graphFrom = (start) => {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file) || !/\.jsx?$/.test(file)) return;
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const [, spec] of source.matchAll(STATIC_IMPORT)) {
      const target = resolveImport(file, spec);
      if (target) walk(target);
    }
  };
  walk(path.join(SRC, start));
  return seen;
};

describe('the boot path', () => {
  const rel = (f) => path.relative(SRC, f);
  const door = graphFrom('main.jsx');
  const game = graphFrom('App.jsx');

  it('paints the door without the game, the store, or the card catalog', () => {
    const files = [...door].map(rel);
    expect(files).toContain(path.join('components', 'DoorGate.jsx'));
    expect(files).toContain(path.join('components', 'BootScreen.jsx'));
    expect(files).not.toContain('App.jsx');
    expect(files).not.toContain(path.join('stores', 'gameStore.js'));
    expect(files).not.toContain(path.join('components', 'MainMenu.jsx'));
    expect(files).not.toContain(path.join('lib', 'productEvents.js'));
    expect(files).not.toContain(path.join('utils', 'supabaseClient.js'));
    expect(files).not.toContain(path.join('integrations', 'supabase', 'auth.jsx'));
    expect(files).not.toContain(path.join('components', 'GameShell.jsx'));
  });

  it('finds the menu and the coin once the game chunk is the root', () => {
    const files = [...game].map(rel);
    expect(files).toContain(path.join('components', 'MainMenu.jsx'));
    expect(files).toContain(path.join('components', 'TeddyCard.jsx'));
    expect(files).toContain(path.join('components', 'ui', 'coin.jsx'));
  });

  it('does not pull the Sentry SDK into the age-gate entry', () => {
    // sentry.js is the gate (no DSN, no import). The SDK and the scrubber
    // ride the dynamic import and must stay out of this graph.
    const files = [...door].map(rel);
    expect(files).toContain(path.join('lib', 'sentry.js'));
    expect(files).not.toContain(path.join('lib', 'sentryClient.js'));
    expect(files).not.toContain(path.join('lib', 'sentryScrub.js'));
  });

  it('does not pull the PostHog SDK or its scrubber into the age-gate entry', () => {
    // analytics.js is the gate (no key or no consent, no import). The SDK
    // and the scrubber its before_send runs ride the dynamic import.
    const files = [...door].map(rel);
    expect(files).toContain(path.join('utils', 'analytics.js'));
    expect(files).not.toContain(path.join('lib', 'posthogClient.js'));
    expect(files).not.toContain(path.join('lib', 'posthogScrub.js'));
  });

  it('does not reach game-chrome.jsx from the door or the game chunk', () => {
    const chrome = path.join('components', 'ui', 'game-chrome.jsx');
    expect([...door].map(rel)).not.toContain(chrome);
    expect([...game].map(rel)).not.toContain(chrome);
  });

  // Every bear's move, its rules and its joke: the cards on the menu print none of
  // it, so whoever draws a move hands TeddyCard and MoveMark the words.
  it('leaves the book of moves to the lazy screens', () => {
    const files = [...door, ...game].map(rel);
    for (const file of ['data/bearMoves.js', 'lib/moves.js', 'lib/moveStats.js', 'lib/moveWords.js']) {
      expect(fs.existsSync(path.join(SRC, file)), file).toBe(true);
      expect(files).not.toContain(path.normalize(file));
    }
  });
});
