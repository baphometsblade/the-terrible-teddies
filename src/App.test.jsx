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
vi.mock('./components/BarMusic', () => ({ default: () => null }));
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
  default: ({ brawl, daily }) => <p data-board="">{`${brawl?.rivalName ?? 'Chuck'}${daily ? ' on the Nightly' : ''}`}</p>,
}));
vi.mock('./components/Leaderboard', () => ({
  default: ({ onOpenLadder }) => <button type="button" onClick={onOpenLadder}>The ladder</button>,
}));
vi.mock('./components/SocialHouse', () => ({
  default: ({ initialCode, initialTab, onStartBrawl }) => (
    <div data-ladder={initialCode || initialTab || 'card'}>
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
import { resetHistoryGuard } from './lib/historyGuard';
import { DOUBLE_PRESS_MS } from './lib/keyRepeat';
import { useGameStore } from './stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const DARE = 'bbbbbbbbbb';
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
  await wait(200);
};
const button = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent === name);
const tap = async (name) => {
  await act(async () => button(name).click());
  await wait(DOUBLE_PRESS_MS + 100);
};
const back = async () => {
  await act(async () => window.history.back());
  await wait(100);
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
