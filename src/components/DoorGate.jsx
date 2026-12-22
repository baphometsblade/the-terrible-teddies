import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { contentMode, createDoor, DOOR_KEY } from '@/lib/door';
import { startPostHogAfterBoot } from '@/utils/analytics';
import { initializeSentry } from '@/lib/sentry';
import { lazyRetry } from '@/lib/lazyRetry';
// Static, as App imports it: BootScreen covers the door's chunk, and a chunk
// for the thing that covers a round-trip would be a round-trip.
import BootScreen from './BootScreen';
import DoorDeclined from './DoorDeclined';

// The door in front of the game (main.jsx mounts it between the motion
// setting and the Supabase provider). It gates everything: the game, the
// sign-in screen and the password-reset landing alike, so a device that has
// not been let in sees nothing but the door, and one that was turned away
// sees nothing but the reason.
//
//   'ask'       no answer on this device yet: the door is drawn
//   'opening'   a pass is in and the door is swinging; the game is not yet
//   'pass'      the game, exactly as it was before the door existed
//   'declined'  under 18: the plain screen, for good, on this device
//
// The scene is a lazy chunk, so a returning player's first paint carries
// only the few hundred bytes of src/lib/door.js and this file, and never
// downloads the door.
//
// It has no DialogErrorBoundary round it, on purpose. App's lazy screens do:
// a chunk that fails to arrive becomes a notice that can be dismissed and the
// game goes on. Here that dismissal would be a way in without answering, so a
// door that cannot load is left to the app-wide error screen, which has no
// way past it.
//
// Nothing of the game mounts until the pass is in: no Daily Rewards, no
// tutorial, no sign-in screen and no analytics (below). The game shell
// (the account client, the store, the menu) is its own chunk. It is not on
// the public landing: that screen does not need it, and downloading it
// there delayed first paint. It starts when the door is on screen, or
// immediately when this device has already passed, so a returning player
// fetches it as the entry evaluates rather than after a click. Evaluating
// it is what notes a recovery link: auth.jsx reads the address at module
// load, before supabase-js consumes the tokens, and writes the resume
// marker, so a reload at the door still offers the set-password panel
// (e2e/password-reset.spec.js). The query string is never touched, so
// ?action= is still in the address for App to find once the game is up.
const loadDoor = () => import('./TheDoor');
const TheDoor = lazyRetry(loadDoor, { patient: true });

// One door for the page: it holds the answer a blocked localStorage cannot.
const door = createDoor();

// The account client and the game. Not a static import: that put supabase-js
// on the landing's critical path. A stored pass starts the download as this
// module evaluates. The ask effect starts it once the door is up. Tests do
// not follow it.
const loadGameShell = () => import('./GameShell');
// The game itself is a further chunk behind the shell, which asks for it only
// once it has rendered. Asked for here as well, at the same moment, the two
// arrive side by side and the game is already parsed when the door opens, as
// it was when the door asked for the game alone; left to the shell, the
// answer at the door waited on a second round trip (e2e/door.spec.js, "no
// ceremony at all", holds the hand-over to 700 ms).
const loadGame = () => import('../App.jsx');
const warmTheGame = () => {
  loadGameShell().catch(() => {});
  loadGame().catch(() => {});
};
if (import.meta.env.MODE !== 'test' && door.read() === 'pass') {
  warmTheGame();
}

// Starts the chunk and the art on their way together, instead of the art
// waiting for the scene to render before it is asked for. Only for a device
// that is going to see the door; a failure here says nothing, because the
// render's own import reports it.
// The chunk only. Card art stays out until a pass: the ask screen is SFW,
// and a cropped bear portrait is still a card from the adult set.
const warmTheDoor = () => {
  loadDoor().catch(() => {});
};

const DoorGate = ({ children }) => {
  // Analytics are asked for, and crash reporting started, once the door has let
  // the player in, and not before: a player turned away never loads either SDK
  // or sends a thing. analytics.js queues what is raised before it starts, in
  // memory, and sends nothing until then; asked for, not started: the download
  // waits until the page is past its boot, so it does not compete with the
  // game's own (startPostHogAfterBoot). sentry.js does not even queue:
  // initializeSentry is what lets a device in there, and until it has run
  // captureSentry drops every error, the crash screen's included (it sits
  // outside this gate, so a crash on a device that was turned away, or has not
  // answered, would otherwise report itself). A returning player is a pass from
  // the first render, so theirs are asked for before the first commit: a crash
  // while the game first renders brings the waiting analytics start forward and
  // is reported (a start in an effect would never run for it). A first-ever
  // pass starts them in the effect below. Once: opening and then pass are both
  // "in".
  const analyticsStarted = useRef(false);
  const [state, setState] = useState(() => {
    const answer = door.read();
    if (answer === 'pass' && !analyticsStarted.current) {
      analyticsStarted.current = true;
      startPostHogAfterBoot();
      initializeSentry();
    }
    return answer;
  });
  useEffect(() => {
    if ((state === 'opening' || state === 'pass') && !analyticsStarted.current) {
      analyticsStarted.current = true;
      startPostHogAfterBoot();
      initializeSentry();
    }
  }, [state]);

  useEffect(() => {
    if (state !== 'ask') return;
    // The door is up, so the player is busy with it. Start the game chunk
    // now, and it is usually parsed before the swing finishes. A fresh
    // landing does not reach this: the door is not mounted until they ask
    // to come in, so the first paint does not share its connection.
    warmTheDoor();
    if (import.meta.env.MODE !== 'test') warmTheGame();
  }, [state]);

  // Two tabs can both be showing the door. When one declines, the other must
  // not go on asking: it takes the decline too. (A pass in another tab does
  // not move this one; the player answers here, and a pass never overwrites
  // a decline either way, see createDoor.)
  useEffect(() => {
    if (state !== 'ask') return undefined;
    const onStorage = (e) => {
      if (e.key !== null && e.key !== DOOR_KEY) return;
      if (door.read() === 'declined') setState('declined');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [state]);

  const onPass = useCallback(() => setState(door.pass() === 'pass' ? 'opening' : 'declined'), []);
  const onDecline = useCallback(() => setState(door.decline()), []);
  const onOpened = useCallback(() => setState('pass'), []);

  // Set before children render. A pass is the only state that may show the
  // adult catalog; everything else, including the swing, stays SFW.
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.content = contentMode(state);
  }

  if (state === 'pass') return children;
  // Drawn here, not by the door's chunk: a turned-away device fetches nothing.
  if (state === 'declined') return <DoorDeclined />;
  return (
    <Suspense fallback={<BootScreen />}>
      <TheDoor state={state} onPass={onPass} onDecline={onDecline} onOpened={onOpened} />
    </Suspense>
  );
};

export default DoorGate;
