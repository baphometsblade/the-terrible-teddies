import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { readConsent, writeConsent } from '@/lib/consent';
import { authFitHeight } from '@/lib/authFit';
import { flagEnabled, loadFeatureFlags } from '@/lib/featureFlags';
import { dropQueuedAnalytics, initializePostHog } from '@/utils/analytics';
import analytics from '@/utils/analytics';

// productEvents watches the game store. A static import here would put that
// store, and the card catalog, on the age-gate path. The vitals reporter
// starts after the choice, which is after the door.
const startVitals = () => {
  import('@/lib/productEvents').then((mod) => {
    mod.armWebVitals();
    mod.flushFunnelMarks();
  }).catch(() => {});
};

const BUTTON = `inline-flex h-11 items-center justify-center rounded-xl px-4 font-display text-base font-bold ${FOCUS_OUTLINE}`;

// Shown once the door has let the device in, until the device chooses.
// Not a modal: the game stays usable, and a battle hides the bar so it
// cannot sit on the cards. Analytics stay off until "Allow".
const ConsentNotice = () => {
  const [choice, setChoice] = useState(() => readConsent());
  const [bannerOn, setBannerOn] = useState(() => flagEnabled('consent_banner', true));
  const [inBattle, setInBattle] = useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.screen === 'battle',
  );

  useEffect(() => {
    let live = true;
    loadFeatureFlags().then(() => {
      if (live) setBannerOn(flagEnabled('consent_banner', true));
    });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const read = () => setInBattle(document.documentElement.dataset.screen === 'battle');
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-screen'] });
    return () => observer.disconnect();
  }, []);

  const visible = choice === 'unknown' && bannerOn && !inBattle;
  const barRef = useRef(null);

  // The sign-in frame ends where the bar starts and scrolls inside itself.
  // That edge can fall through a button (Forgot password at 320x568, Sign In
  // at 390x664, Play a hand first at 390x844), which then looks cut in half.
  // When it does, the frame gives up the sliver under the gap above that
  // button, so the first view ends on a whole control. The rest is one
  // scroll away, and the bar is never over anything.
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!visible || !el) return undefined;
    let frame = null;
    const fit = () => {
      const f = document.querySelector('.auth-frame');
      if (f !== frame) {
        frame?.style.removeProperty('--auth-fit');
        frame = f;
      }
      if (!f) return;
      f.style.removeProperty('--auth-fit');
      const top = f.scrollTop;
      f.scrollTop = 0;
      const fr = f.getBoundingClientRect();
      const edge = fr.bottom - (parseFloat(getComputedStyle(f).borderBottomWidth) || 0);
      const rects = [...f.querySelectorAll('input, button, select, textarea, a[href]')]
        .filter((c) => c.getClientRects().length)
        .map((c) => c.getBoundingClientRect());
      const h = authFitHeight(fr.top, edge, rects);
      f.scrollTop = top;
      if (h != null) f.style.setProperty('--auth-fit', `${h}px`);
    };
    fit();
    const fonts = document.fonts?.ready;
    fonts?.then(fit).catch(() => {});
    window.addEventListener('resize', fit);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    ro?.observe(el);
    const mo = new MutationObserver(fit);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      window.removeEventListener('resize', fit);
      ro?.disconnect();
      mo.disconnect();
      frame?.style.removeProperty('--auth-fit');
    };
  }, [visible]);

  // The sign-in card pads itself by this, so its buttons sit above the bar
  // instead of under it. Measured, because the note wraps differently at
  // 320 and at 1280.
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!visible || !el) return undefined;
    const write = () => {
      document.documentElement.style.setProperty('--consent-bar', `${Math.ceil(el.getBoundingClientRect().height)}px`);
    };
    write();
    if (typeof ResizeObserver === 'undefined') return () => document.documentElement.style.removeProperty('--consent-bar');
    const ro = new ResizeObserver(write);
    ro.observe(el);
    return () => {
      ro.disconnect();
      document.documentElement.style.removeProperty('--consent-bar');
    };
  }, [visible]);

  useEffect(() => {
    if (visible) document.documentElement.dataset.consent = 'open';
    else delete document.documentElement.dataset.consent;
    return () => { delete document.documentElement.dataset.consent; };
  }, [visible]);

  // A returning player who already allowed analytics: start them as the door
  // used to, now that the choice is on record.
  useEffect(() => {
    if (choice !== 'granted') return;
    initializePostHog();
    startVitals();
  }, [choice]);

  if (!visible) return null;

  const choose = (next) => {
    writeConsent(next);
    setChoice(next);
    if (next === 'granted') {
      initializePostHog();
      startVitals();
    } else {
      dropQueuedAnalytics();
      analytics.reset();
      import('@/lib/productEvents').then((mod) => mod.dropPendingProduct()).catch(() => {});
    }
  };

  return (
    <div ref={barRef} className="fixed inset-x-0 bottom-0 z-40 border-t border-white/15 bg-night-950 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3 sm:flex-row sm:items-center">
        <p id="consent-note" className="text-sm leading-snug text-plush-100">
          This game keeps its save on this device. If you allow it, we also count which parts of the bar get used — a match, the shop, a pack — with no name and no email. Refusing changes nothing you can play.
        </p>
        <div className="flex shrink-0 gap-2" role="group" aria-labelledby="consent-note">
          {/* Glass, both: the one brass button is the screen's own, and a
              yes is not worth more here than a no. */}
          <button type="button" className={`btn-glass ${BUTTON}`} onClick={() => choose('granted')}>
            Allow
          </button>
          <button type="button" className={`btn-glass ${BUTTON}`} onClick={() => choose('denied')}>
            Refuse
          </button>
        </div>
      </div>
    </div>
  );
};

export default ConsentNotice;
