import { useEffect, useState } from 'react';
import { CONTENT_NOTICE } from '@/lib/contentNotice';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { LANDING, PUBLIC_TITLE } from '@/lib/publicCopy';
import { SCREEN_PAD } from '@/lib/safeArea';
import { focusWhenReady } from '@/lib/screenFocus';
import { warmTheDoor } from './DoorGate';

// Flag only: analytics cannot run until the door and the cookie choice.
const markLandingEnter = () => {
  try {
    const choice = JSON.parse(localStorage.getItem('terrible-teddies-consent') || 'null');
    if (!(choice?.v === 1 && choice.analytics === false)) localStorage.setItem('terrible-teddies-funnel-landing', '1');
  } catch { /* blocked storage */ }
};

const LINK = `inline-flex min-h-11 items-center underline underline-offset-4 decoration-brass-300/70 hover:decoration-brass-300 ${FOCUS_OUTLINE}`;

const loadTour = () => import('./landing/LandingTour');

// The page a device sees before it has answered the door, and the page a
// crawler sees. No card art: those pictures are the adult set.
//
// This file is in the entry chunk, so it holds only what sells the first
// second: the name, the line, the button, an empty table. The fight on the
// table and everything under it (./landing/LandingTour) come after the first
// paint, into room kept for them, so nothing on screen moves when they land.
// If they never come the page is still whole: a table nobody has sat down at,
// and the way in.
const PublicLanding = ({ onEnter }) => {
  // undefined: on its way. null: not coming.
  const [tour, setTour] = useState();

  useEffect(() => {
    document.title = PUBLIC_TITLE;
    document.documentElement.dataset.content = 'sfw';
    document.getElementById('initial-loader')?.classList.add('to-app');
    let live = true;
    loadTour()
      .catch(() => new Promise((again) => { setTimeout(again, 3000); }).then(loadTour))
      .catch(() => null)
      .then((it) => { if (live) setTour(it); });
    const stopFocus = focusWhenReady('[data-screen-root="landing"] h1');
    return () => { live = false; stopFocus(); };
  }, []);

  // The button opens the door and nothing else, so the door's chunk comes once
  // this page is whole and the browser has nothing better to do. The game
  // behind the door does not: it is several times the size, and whoever turns
  // round here never needs it. Where the tour never came neither would this,
  // and some browsers keep a failed import for as long as the page is open:
  // there the press asks, by when the connection may be back.
  useEffect(() => {
    if (!tour) return undefined;
    // Safari has no requestIdleCallback; there a short pause stands in for it.
    if (!window.requestIdleCallback) {
      const id = setTimeout(warmTheDoor, 400);
      return () => clearTimeout(id);
    }
    const id = window.requestIdleCallback(warmTheDoor);
    return () => window.cancelIdleCallback(id);
  }, [tour]);

  return (
    <div className={`relative min-h-screen supports-[height:100dvh]:min-h-dvh overflow-x-clip bar-backdrop text-plush-100 ${SCREEN_PAD}`}>
      <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />
      <main data-screen-root="landing" className="relative z-10 mx-auto w-full max-w-6xl">
        <div className="grid items-center gap-5 sm:gap-7 lg:min-h-[82vh] lg:grid-cols-[1fr_1.05fr] lg:gap-14">
          <div className="text-center lg:text-left">
            <p className="label-caps text-brass-300">{LANDING.eyebrow}</p>
            {/* Sized by the screen alone on a phone. It never wraps, so a rem
                minimum pushed it, and the button with it, off a 320px screen
                once the type was set larger. */}
            <h1 tabIndex={-1} className="mt-1 whitespace-nowrap font-display text-[min(12.4vw,4.25rem)] font-extrabold leading-[1.1] text-brass-gradient focus:outline-none lg:text-[clamp(3.75rem,5.6vw,5rem)]">
              {LANDING.title}
            </h1>
            <p className="mx-auto mt-1 max-w-[26ch] text-balance font-display text-xl font-semibold leading-snug text-plush-100 sm:text-2xl lg:mx-0 lg:mt-3 lg:text-3xl">{LANDING.hook}</p>
            <button
              type="button"
              onPointerDown={warmTheDoor}
              onFocus={warmTheDoor}
              onClick={() => { markLandingEnter(); onEnter(); }}
              className={`btn-brass mt-4 inline-flex h-14 w-full max-w-md items-center justify-center rounded-xl px-3 font-display text-base font-bold min-[360px]:text-lg lg:mt-8 ${FOCUS_OUTLINE}`}
            >
              {LANDING.enter}
            </button>
            <p className="mt-3 text-xs font-semibold text-plush-200 sm:text-sm">{LANDING.facts}</p>
          </div>
          <div className="mx-auto w-full max-w-xl">
            <div className="table-rail relative">
              <div className="felt-table felt-print relative aspect-[100/104] rounded-[15px]">
                {tour && <tour.TableScene />}
              </div>
            </div>
            <p className="mt-3 h-4 text-center text-xs text-plush-200">{tour?.FIGHT.caption}</p>
          </div>
        </div>

        <div className={tour === undefined ? 'min-h-screen' : undefined}>
          {tour && <tour.HouseTour onEnter={onEnter} />}
        </div>

        <footer className="mx-auto mt-14 max-w-2xl border-t border-white/10 pt-5 text-center text-sm leading-relaxed text-plush-200">
          <p>Adults only. Contains {CONTENT_NOTICE}.</p>
          <p className="mt-2">{LANDING.detail}</p>
          <nav className="mt-2 flex flex-wrap justify-center gap-x-6" aria-label="Policies">
            <a className={LINK} href="/terms">Terms of use</a>
            <a className={LINK} href="/privacy">Privacy</a>
          </nav>
        </footer>
      </main>
    </div>
  );
};

export default PublicLanding;
