import React from 'react';
import { RotateCw, WifiOff } from 'lucide-react';
import analytics from '../utils/analytics';
import { useDialog } from '@/hooks/useDialog';
import { RARITY_METAL } from '@/lib/rarity';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat, useArmedAfterOpen } from '@/lib/keyRepeat';
import { SCRIM_PAD } from '@/lib/safeArea';

// What a screen that did not open shows in its place: over the menu, or over
// the backdrop of the screen that was on its way. A dialog like the rest
// (useDialog): the focus comes in, so a screen reader announces it, Tab stays
// in, and Escape and the system's Back dismiss it and hand the focus back.
//
// `reload` is lazyRetry's word that trying again cannot bring the screen: the
// file is gone since a deploy, or this browser remembers the failure. The one
// way on is then a reload, and it is never taken without a press: the notice
// can stand over a payment being checked, or a battle's result.
const LoadFailure = ({ reload, onRetry, onReload, onDismiss }) => {
  const cardRef = useDialog(onDismiss);
  // Try again can fail at once and put this notice, now with Reload, back
  // under the same finger or the same held Enter.
  const { armed, whenArmed } = useArmedAfterOpen();
  const Icon = reload ? RotateCw : WifiOff;
  return (
    // Scrolls, with the card centred by my-auto rather than items-center:
    // a centred flex item taller than its box overflows at both ends.
    <div
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center ${SCRIM_PAD} overflow-y-auto`}
      onClick={onDismiss}
    >
      <div
        ref={cardRef}
        className="relative my-auto w-full max-w-sm overflow-hidden rounded-2xl dialog-panel px-6 pt-7 pb-6 text-center outline-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-300 [[data-motion=off]_&]:animate-none"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={ignoreKeyRepeat}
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
            <Icon className="h-7 w-7 text-plush-200" strokeWidth={1.9} />
          </div>
        </div>
        <h2 className="relative font-display text-2xl font-extrabold leading-tight text-plush-100 mb-2">Couldn&apos;t open that</h2>
        <p id="dialog-load-failure-detail" className="relative text-plush-200 text-sm leading-relaxed mb-6">
          {reload
            ? 'That screen needs a fresh copy of the game. Reload to get it; your progress is saved. Probably Chuck.'
            : 'That screen failed to load — usually a network hiccup. Your game is fine; give it another try. Probably Chuck.'}
        </p>
        <div className={`relative space-y-3 ${armed ? '' : 'pointer-events-none'}`}>
          <button
            type="button"
            onClick={whenArmed(reload ? onReload : onRetry)}
            className={`btn-brass w-full h-11 rounded-xl font-display text-base font-bold ${FOCUS_OUTLINE}`}
          >
            {reload ? 'Reload' : 'Try again'}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className={`btn-glass w-full h-11 rounded-xl font-display text-base font-bold ${FOCUS_OUTLINE}`}
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  );
};

// Scoped error boundary for the lazy-loaded screens and dialogs.
//
// Without it, a failed dynamic import — a flaky network opening the Shop, or a
// stale chunk hash still referenced by an open tab after a deploy — throws past
// Suspense (which only catches the *pending* promise, not a *rejected* one) up
// to the app-level ErrorBoundary, which wraps EVERYTHING. The entire UI, menu
// and in-progress game included, is then replaced by the full crash screen over
// a dialog the user merely tried to open, with no way back but a reload.
//
// This keeps the failure scoped: a small notice that tries again, reloads if
// only that can help, or closes the dialog (`onDismiss`), so the rest of the
// app stays usable. `onReload` runs just before a reload, for a screen with
// something to leave for the next page load. `fallback` is shown instead of
// the notice, by a part of a screen with something plainer to put in its place.
class DialogErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, reload: false };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, reload: error?.reload === true };
  }

  componentDidCatch(error, info) {
    console.error('Dialog failed to load:', error, info);
    // Not fatal: the app survives, so flag it as non-fatal telemetry (unlike
    // the app-level boundary, which reports true).
    analytics.trackError(error, 'dialog-lazy-chunk', false);
    // The next render of that screen asks for its file again, whichever way
    // the player leaves the notice.
    error?.renew?.();
  }

  retry = () => this.setState({ hasError: false });

  reload = () => {
    this.props.onReload?.();
    window.location.reload();
  };

  // A failure caught by the very render that opened the screen is an old one:
  // a file takes at least a moment to be refused, so this one was refused
  // after the player had given up waiting for it. They have asked again since.
  componentDidMount() {
    if (this.state.hasError) this.retry();
  }

  componentDidUpdate(prevProps) {
    // Dismissing the notice closes the dialog, which changes resetKey; clearing
    // the error here means the next open attempt re-mounts the chunk instead of
    // being stuck showing the failure forever.
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) this.retry();
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    if (this.props.fallback) return this.props.fallback;
    return (
      <LoadFailure
        reload={this.state.reload}
        onRetry={this.retry}
        onReload={this.reload}
        onDismiss={this.props.onDismiss}
      />
    );
  }
}

export default DialogErrorBoundary;
