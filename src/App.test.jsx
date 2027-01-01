import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// App's own wiring around a screen whose file does not arrive: what a fight,
// a link and the tutorial are left as. Each screen here is a stand-in that
// says what App handed it; the boundary, the notice and lazyRetry are real.
//
// `down` files are refused, a `held` one waits for net.release(), and
// net.newPage() forgets what has loaded, as a new page load does.
const net = vi.hoisted(() => ({
  down: new Set(), held: null, release: null, session: null, screens: [], newPage: () => net.screens.forEach((ask) => ask()),
}));

vi.mock('./lib/lazyRetry', async (original) => {
  const { lazyRetry } = await original();
  return {
    lazyRetry: (load) => {
      const file = /(\w+)(?:\.jsx)?["']/.exec(String(load))[1];
      let Screen;
      net.screens.push(() => {
        Screen = lazyRetry(() => {
          if (net.down.has(file)) return Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
          return net.held === file ? new Promise((resolve) => { net.release = () => resolve(load()); }) : load();
        });
      });
      return (props) => createElement(Screen, props);
    },
  };
});

vi.mock('./hooks/useSupabaseAuth', () => ({ useSupabaseAuth: () => ({ session: net.session, loading: false }) }));
vi.mock('./utils/supabaseClient', () => ({
  isSupabaseConfigured: true, fetchServerGemBalance: async () => null, ensurePlayerProfile: async () => {},
}));
vi.mock('./lib/cloudSave', () => ({
  startCloudSync: ({ onSettled }) => onSettled(), stopCloudSync: () => {}, whenFirstDecision: async () => 'kept',
}));
vi.mock('./hooks/usePartyDoor', () => ({ refreshPartyDoor: async () => null }));
vi.mock('./lib/social/presence.js', () => ({ watchPresence: () => () => {} }));
vi.mock('./lib/push/runtime.js', () => ({ startPushRuntime: () => () => {} }));
vi.mock('./lib/productEvents', () => ({ installProductObservers: () => {}, trackProduct: () => {} }));
vi.mock('./lib/audioBoot', () => ({ scheduleAudioRuntime: () => {} }));
vi.mock('./components/StarterOffer', () => ({ StarterOffer: () => null }));

vi.mock('./components/MainMenu', () => ({
  default: (on) => (
    <>
      <button type="button" onClick={on.onStartGame}>Battle</button>
      <button type="button" onClick={on.onLeaderboard}>Leaderboard</button>
      <button type="button" onClick={on.onNightly}>The Nightly</button>
      <button type="button" onClick={on.onTutorial}>How to play</button>
    </>
  ),
}));
vi.mock('./components/GameBoard/GameBoard', () => ({
  default: ({ brawl, daily }) => (
    <>
      <p data-board="">{`${brawl?.rivalName ?? 'Chuck'}${daily ? ' on the Nightly' : ''}`}</p>
      {brawl && <button type="button" onClick={brawl.onOver}>Over already</button>}
    </>
  ),
}));
vi.mock('./components/Leaderboard', () => ({
  default: ({ onOpenLadder }) => <button type="button" onClick={onOpenLadder}>The ladder</button>,
}));
vi.mock('./components/SocialHouse', () => ({
  default: ({ initialCode, initialTab, onStartBrawl, receipt }) => (
    <div data-ladder={initialCode || initialTab || 'card'} data-receipt={receipt?.reason}>
      <button type="button" onClick={() => onStartBrawl({ matchId: 'm1', rivalName: 'DreadBear', cards: [] })}>Take this code</button>
    </div>
  ),
}));
vi.mock('./components/DailyFight', () => ({
  default: ({ onStart }) => <button type="button" data-nightly="" onClick={onStart}>Take the fight</button>,
}));
vi.mock('./components/Tutorial', () => ({
  default: ({ onClose, onStartGame }) => (
    <div data-tutorial="">
      <button type="button" onClick={onClose}>Close tutorial</button>
      <button type="button" onClick={onStartGame}>Sit down</button>
    </div>
  ),
}));

import App from './App';
import { HINT_AFTER_MS } from './components/BootScreen';
import { resetHistoryGuard } from './lib/historyGuard';
import { DOUBLE_PRESS_MS } from './lib/keyRepeat';
import { useGameStore } from './stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const DARE = 'bbbbbbbbbb';
// Past the notice's first moment, when its buttons do not answer yet.
const ARMED_MS = DOUBLE_PRESS_MS + 100;
const sessionOf = (id) => ({ access_token: 't', user: { id } });
const swallow = (e) => e.preventDefault();

let host;
let root;

const wait = async (ms) => {
  for (let gone = 0; gone < ms; gone += 50) await act(async () => { await vi.advanceTimersByTimeAsync(50); });
};
const boot = async (address = '/', save = {}) => {
  window.history.replaceState({}, '', address);
  net.session = sessionOf('player-a');
  useGameStore.setState({
    ownerUserId: 'player-a', cloudSyncedHash: 'synced', tutorialCompleted: true,
    lastLoginDate: new Date().toDateString(), ...save,
  });
  await act(async () => root.render(<App />));
  await wait(ARMED_MS);
};
const button = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent === name);
const tap = async (name) => {
  await act(async () => button(name).click());
  await wait(ARMED_MS);
};
const back = async () => {
  await act(async () => window.history.back());
  await wait(100);
};
// Reload at the notice, and the page load it asks for, with the file there again.
const reload = async () => {
  await tap('Reload');
  await act(async () => root.unmount());
  resetHistoryGuard();
  net.down.clear();
  net.newPage();
  root = createRoot(host);
  await boot(window.location.pathname + window.location.search);
};
const notice = () => host.querySelector('[role="alertdialog"]');
const board = () => host.querySelector('[data-board]')?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
  net.down.clear();
  net.held = null;
  net.newPage();
  // The site answers, so a file that does not come wants a reload.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.addEventListener('error', swallow);
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.removeEventListener('error', swallow);
  resetHistoryGuard();
  MotionGlobalConfig.skipAnimations = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

// A ranked brawl turned down at the notice used to wait in App's state: the
// next tap on Battle dealt it, and leaving it was a loss on the ladder.
describe('a fight whose board did not arrive', () => {
  const takeTheDare = async () => {
    await boot(`/?duel=${DARE}`);
    await tap('Take this code');
  };

  it('is given up at Not now: Battle is then a fight with Chuck', async () => {
    net.down.add('GameBoard');
    await takeTheDare();
    await tap('Not now');
    expect(notice()).toBeNull();
    net.down.clear();
    await tap('Battle');
    expect(board()).toBe('Chuck');
  });

  it('is the same fight on Try again', async () => {
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    net.down.add('GameBoard');
    await takeTheDare();
    net.down.clear();
    await tap('Try again');
    expect(board()).toBe('DreadBear');
  });

  // Back while the board is still on its way leaves without the notice.
  it.each([
    ['Battle', ['Battle'], 'Chuck'],
    ['the Nightly', ['The Nightly', 'Take the fight'], 'Chuck on the Nightly'],
    ['the tutorial', ['How to play', 'Sit down'], 'Chuck'],
  ])('is given up at Back, and %s starts its own', async (_, taps, dealt) => {
    net.held = 'GameBoard';
    await takeTheDare();
    await back();
    expect(board()).toBeUndefined();
    await act(async () => net.release());
    for (const name of taps) await tap(name);
    expect(board()).toBe(dealt);
  });
});

// "Finish it" on a brawl whose result was still waiting to be sent. The deal
// sends it first, so the brawl is on the books by the time it is asked for.
describe('a brawl that is over before it is dealt', () => {
  it('goes back to the ladder, which says so', async () => {
    await boot(`/?duel=${DARE}`);
    await tap('Take this code');
    await tap('Over already');
    expect(board()).toBeUndefined();
    expect(host.querySelector('[data-ladder]')?.dataset.receipt).toBe('closed');
  });
});

// One device, two players. The first signs out from under a fight (or their
// session ends), and the next one signs in to the menu, not to that fight: a
// brawl was dealt to them as the first player's, on the first one's ladder.
describe('the next player to sign in', () => {
  const session = async (next) => {
    net.session = next;
    await act(async () => root.render(<App />));
    await wait(ARMED_MS);
  };
  it.each([
    ['a brawl', ['Leaderboard', 'The ladder', 'Take this code'], 'DreadBear'],
    ['the Nightly', ['The Nightly', 'Take the fight'], 'Chuck on the Nightly'],
  ])('is not sat down to %s of the last one\'s', async (_, taps, dealt) => {
    await boot('/');
    for (const name of taps) await tap(name);
    expect(board()).toBe(dealt);
    await session(null);
    await session(sessionOf('player-b'));
    await act(async () => useGameStore.setState({ cloudSyncedHash: 'synced', tutorialCompleted: true }));
    await wait(ARMED_MS);
    expect(board()).toBeUndefined();
    await tap('Battle');
    expect(board()).toBe('Chuck');
  });
});

// A connection that stalls refuses nothing, so no notice comes: there was a
// spinner, and on a screen (whose loader covers its "← Menu") only the
// system's Back to leave it by.
describe('a screen still on its way', () => {
  const loader = () => host.querySelector('.dialog-scrim[role="status"]');

  it.each([
    ['the board', 'GameBoard', 'Battle', () => board()],
    ['a dialog', 'Leaderboard', 'Leaderboard', () => button('The ladder')],
  ])('can be given up on once it is slow: %s', async (_, file, name, isOpen) => {
    net.held = file;
    await boot('/');
    await tap(name);
    expect(loader()).not.toBeNull();
    expect(button('Not now')).toBeUndefined();
    await wait(HINT_AFTER_MS);
    await tap('Not now');
    expect(loader()).toBeNull();
    expect(button('Battle')).toBeTruthy();
    // The file lands after all, and what it brings stays shut until asked for.
    await act(async () => net.release());
    await wait(ARMED_MS);
    expect(isOpen()).toBeFalsy();
    await tap(name);
    expect(isOpen()).toBeTruthy();
  });

  // Walking away from it would lose the payment's trail.
  it('offers no way past a payment being checked', async () => {
    net.held = 'PurchaseSuccess';
    await boot('/?purchase=success&session_id=cs_test_1');
    await wait(HINT_AFTER_MS * 2);
    expect(loader()).not.toBeNull();
    expect(button('Not now')).toBeUndefined();
  });
});

// App takes a link's words off the address as it acts on them, so the reload
// the notice offers landed on the bare menu with the dare gone.
describe('a link whose screen needs a reload', () => {
  const ladder = () => host.querySelector('[data-ladder]')?.dataset.ladder;

  it.each([
    ['a dare', `/?duel=${DARE}&utm_source=share`, 'SocialHouse', () => ladder() === DARE],
    ['the room', '/?social=room', 'SocialHouse', () => ladder() === 'room'],
    ['the Nightly', '/?utm_source=share&nightly', 'DailyFight', () => button('Take the fight')],
  ])('opens %s after it', async (_, link, file, isOpen) => {
    net.down.add(file);
    await boot(link);
    expect(window.location.search).not.toMatch(/duel|social|nightly/);
    await reload();
    expect(notice()).toBeNull();
    expect(isOpen()).toBeTruthy();
    // And the address is clean again, its campaign tag kept.
    expect(window.location.search).toBe(link.includes('utm_') ? '?utm_source=share' : '');
  });

  it.each([
    ['a dare', `/?duel=${DARE}`, 'Take this code', () => ladder() === DARE],
    ['the Nightly', '/?nightly', 'Take the fight', () => button('Take the fight')],
  ])('goes back to %s when it was the board that did not arrive', async (_, link, take, isOpen) => {
    net.down.add('GameBoard');
    await boot(link);
    await tap(take);
    await reload();
    expect(isOpen()).toBeTruthy();
  });

  it('leaves the address alone for a screen that was not opened by one', async () => {
    net.down.add('Leaderboard');
    await boot('/');
    await tap('Leaderboard');
    await tap('Reload');
    expect(window.location.search).toBe('');
  });

  // Turned down is turned down: the address must not bring it back.
  it('is forgotten at Not now', async () => {
    net.down.add('SocialHouse');
    await boot(`/?duel=${DARE}`);
    await tap('Not now');
    expect(window.location.search).toBe('');
    net.down.add('Leaderboard');
    await tap('Leaderboard');
    await tap('Reload');
    expect(window.location.search).toBe('');
  });
});

// Whoever owes the tutorial owes it on every bare menu, so its failure notice
// came back about a second after each "Not now".
describe('the tutorial opening by itself', () => {
  const NEW_PLAYER = { tutorialCompleted: false, totalBattles: 0 };
  const tutorial = () => host.querySelector('[data-tutorial]');
  const signIn = async (id) => {
    net.session = sessionOf(id);
    await act(async () => root.render(<App />));
    await act(async () => useGameStore.setState({ cloudSyncedHash: 'synced', lastLoginDate: new Date().toDateString() }));
    await wait(1500);
  };

  it('is once: turned down at the notice, it waits for the help button', async () => {
    net.down.add('Tutorial');
    await boot('/', NEW_PLAYER);
    await wait(1500);
    expect(notice()).not.toBeNull();
    await tap('Not now');
    await wait(3000);
    expect(notice()).toBeNull();
    // A new session object, as every return to the tab brings, is no new ask.
    await signIn('player-a');
    expect(notice()).toBeNull();

    net.down.clear();
    await tap('How to play');
    expect(tutorial()).not.toBeNull();
  });

  it('is once for each account', async () => {
    net.down.add('Tutorial');
    await boot('/', NEW_PLAYER);
    await wait(1500);
    await tap('Not now');
    net.down.clear();
    await signIn('player-b');
    expect(tutorial()).not.toBeNull();
  });

  // Settings says of a reset "Tutorial completed — shown again".
  it('is owed again after a reset', async () => {
    await boot('/', NEW_PLAYER);
    await wait(1500);
    await tap('Close tutorial');
    await wait(3000);
    expect(tutorial()).toBeNull();
    await act(async () => useGameStore.getState().resetProgress());
    await act(async () => useGameStore.setState({ lastLoginDate: new Date().toDateString() }));
    await wait(1500);
    expect(tutorial()).not.toBeNull();
  });
});
