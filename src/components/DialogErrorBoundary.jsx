import React from 'react';
import { WifiOff } from 'lucide-react';
import analytics from '../utils/analytics';
import { RARITY_METAL } from '@/lib/rarity';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { SCRIM_PAD } from '@/lib/safeArea';

// Whether `error` is a browser's report that a dynamic import would not load:
// Chromium's "Failed to fetch dynamically imported module", Firefox's "error
// loading dynamically imported module", Safari's "Importing a module script
// failed", Vite's "Unable to preload CSS for …" and the webpack-style "Loading
// chunk N failed". Whatever the cause, the page that has it cannot recover
// without a reload (see below), so the notice offers one.
export const isChunkLoadError = (error) => /dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (CSS )?chunk \S+ failed/i
  .test(String(error?.message ?? error ?? ''));

// Scoped error boundary for the lazy-loaded dialog chunks.
//
// Without it, a failed dynamic import — a flaky network opening the Shop, or a
// stale chunk hash still referenced by an open tab after a deploy — throws past
// Suspense (which only catches the *pending* promise, not a *rejected* one) up
// to the app-level ErrorBoundary, which wraps EVERYTHING. The entire UI, menu
// and in-progress game included, is then replaced by the full crash screen over
// a dialog the user merely tried to open, with no way back but a reload.
//
// This keeps the failure scoped: show a small dismissible notice and let the
// parent close the dialog, so the rest of the app stays usable. It resets when
// the open-dialog set changes, which clears the notice and mounts the dialog's
// children again, but that does not fetch a chunk that failed: React.lazy keeps
// a rejected import for the life of the page, and Vite's preload helper never
// asks twice for a stylesheet it has already tried, so the dialog fails again
// at once, with no request. Only a reload brings the chunk back, so a notice
// for a chunk that would not load carries a Reload button beside OK (the page
// that has it is nearly always older than the last deploy, whose files are
// gone; src/lib/chunkRecovery.js does the same without being asked, where that
// is safe).
class DialogErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, chunkFailed: false };
    // Move focus onto the notice's only control the moment it appears. It is
    // an alertdialog, and screen readers announce one when focus enters it —
    // rendered without focus, this one could appear silently, leaving a
    // keyboard player on whatever button opened the screen that failed.
    // A stable callback ref (not an inline arrow) so it fires on mount only,
    // rather than re-grabbing focus on every re-render. It also owns the two
    // document listeners below, which live exactly as long as the button.
    this.focusOnMount = (el) => {
      if (el) {
        this.okButton = el;
        el.focus();
        document.addEventListener('keydown', this.onKeyDown);
        document.addEventListener('focusin', this.onFocusIn);
      } else {
        this.okButton = null;
        document.removeEventListener('keydown', this.onKeyDown);
        document.removeEventListener('focusin', this.onFocusIn);
      }
    };
    // aria-modal promises the screen behind is out of reach, but nothing made
    // it so: Shift+Tab from OK landed on the menu under the scrim, invisible
    // and still operable. So Tab and Shift+Tab stay on the notice's own
    // controls, OK and, when there is one, Reload, and come in on OK from
    // wherever focus was. On the document rather than the card (as useDialog
    // does), because focus can be outside the card while it shows.
    this.onKeyDown = (e) => {
      if (e.key === 'Escape') {
        this.props.onDismiss?.();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const controls = [this.okButton, this.reloadButton].filter(Boolean);
        const at = controls.indexOf(document.activeElement);
        const next = at < 0 ? 0 : (at + (e.shiftKey ? controls.length - 1 : 1)) % controls.length;
        controls[next]?.focus();
      }
    };
    this.setReloadButton = (el) => { this.reloadButton = el; };
    this.reload = () => {
      if (this.props.onReload) this.props.onReload();
      else window.location.reload();
    };
    // Focus can also be moved behind the scrim without a key: a dialog open in
    // this boundary is unmounted by the failure, and useDialog's cleanup hands
    // focus back to whatever opened it. That cleanup is a passive effect, so
    // it runs after the ref above has focused OK and would win. Anything that
    // focuses outside the card while the notice shows is sent back to OK.
    this.onFocusIn = (e) => {
      const card = this.okButton?.closest('[role="alertdialog"]');
      if (card && !card.contains(e.target)) this.okButton.focus();
    };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, chunkFailed: isChunkLoadError(error) };
  }

  componentDidCatch(error, info) {
    console.error('Dialog failed to load:', error, info);
    // Not fatal: the app survives, so flag it as non-fatal telemetry (unlike
    // the app-level boundary, which reports true).
    analytics.trackError(error, 'dialog-lazy-chunk', false);
  }

  componentDidUpdate(prevProps) {
    // Dismissing the notice closes the dialog, which changes resetKey; clearing
    // the error here means the next open mounts the dialog's children instead
    // of being stuck showing the notice forever. A chunk that did not load
    // fails again at once (see above), and the notice comes back with its
    // Reload button.
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, chunkFailed: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        // Scrolls, with the card centred by my-auto rather than items-center:
        // a centred flex item taller than its box overflows at both ends.
        <div
          className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center ${SCRIM_PAD} overflow-y-auto`}
          onClick={this.props.onDismiss}
        >
          <div
            className="relative my-auto w-full max-w-sm overflow-hidden rounded-2xl dialog-panel px-6 pt-7 pb-6 text-center outline-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-300 [[data-motion=off]_&]:animate-none"
            onClick={(e) => e.stopPropagation()}
            // A click on the card's text focuses the card rather than <body>,
            // so focus stays inside the notice. Never a Tab stop.
            tabIndex={-1}
            role="alertdialog"
            aria-modal="true"
            aria-label="That screen failed to load"
            aria-describedby="dialog-load-failure-detail"
          >
            {/* A cold wash for the medallion: something went wrong, but
                nothing is lost. */}
            <div aria-hidden="true" className="absolute inset-x-0 top-0 h-40 pointer-events-none bg-[radial-gradient(ellipse_60%_80%_at_50%_0%,rgba(129,140,248,0.16),transparent_70%)]" />
            <div
              className="relative mx-auto mb-4 h-16 w-16 rounded-full p-[3px] shadow-[0_10px_24px_-10px_rgba(0,0,0,0.9)]"
              style={{ background: RARITY_METAL.common }}
              aria-hidden="true"
            >
              <div className="grid h-full w-full place-items-center rounded-full bg-night-900">
                <WifiOff className="h-7 w-7 text-plush-200" strokeWidth={1.9} />
              </div>
            </div>
            <h2 className="relative font-display text-2xl font-extrabold leading-tight text-plush-100 mb-2">Couldn&apos;t open that</h2>
            <p id="dialog-load-failure-detail" className="relative text-plush-200 text-sm leading-relaxed mb-6">
              {this.state.chunkFailed
                ? 'That screen failed to load: the connection may have dropped, or a newer version of the game may be out. Reload to try again; your game is saved.'
                : 'That screen failed to load — usually a network hiccup. Your game is fine; give it another try. Probably Chuck.'}
            </p>
            <button
              type="button"
              ref={this.focusOnMount}
              onClick={this.props.onDismiss}
              className={`btn-brass relative w-full h-11 rounded-xl font-display text-base font-bold ${FOCUS_OUTLINE}`}
            >
              OK
            </button>
            {/* After OK, so OK stays the first stop and the one focus lands
                on. Glass, not brass: OK is still the one primary action. */}
            {this.state.chunkFailed && (
              <button
                type="button"
                ref={this.setReloadButton}
                onClick={this.reload}
                className={`btn-glass relative mt-3 w-full h-11 rounded-xl font-display text-base font-bold ${FOCUS_OUTLINE}`}
              >
                Reload game
              </button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default DialogErrorBoundary;
