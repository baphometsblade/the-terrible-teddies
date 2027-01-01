import { Suspense, useEffect, useRef, useState } from 'react';
import { Mail, LockKeyhole, LogIn, UserPlus, LoaderCircle } from 'lucide-react';
import { supabase } from '../utils/supabaseClient';
import { RARITY_METAL } from '@/lib/rarity';
import { FOCUS_RING } from '@/lib/focus';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useAuthIntent } from '@/integrations/supabase/auth';
import { PASSWORD_MIN_LENGTH } from '@/lib/authLanding';
import { ALL_CARDS, useGameStore } from '../stores/gameStore';
import { CONTENT_NOTICE } from '@/lib/contentNotice';
import { PRACTICE, practiceGate, practiceLead } from '@/lib/practice';
import { SIGN_UP_ELSEWHERE, SIGN_UP_SENT } from '@/lib/signUpCopy';
import { arrivalVia } from '@/lib/arrival';
import { focusWhenReady } from '@/lib/screenFocus';
import { lazyRetry } from '@/lib/lazyRetry';
import { prefetchChunk } from '@/lib/prefetchChunk';
import { endsWithin } from '@/lib/rewardTicket';
import CardFan from './CardFan';
import SeasonLine from './SeasonLine';
import DialogErrorBoundary from './DialogErrorBoundary';
import { AuthAlert, AuthField, AUTH_ACTION, AUTH_WAIT_MS, busyLook, CheckEmailPanel } from './AuthField';

// The reset form is a chunk of its own: this screen is on everyone's first
// paint, and few visitors ever open it. Fetched as the pointer or the focus
// reaches "Forgot password?", so it is usually there before the tap.
const loadForgotPassword = () => import('./ForgotPassword');
const ForgotPassword = lazyRetry(loadForgotPassword);
// A prefetch that fails says nothing: the tap's own load reports it.
const prefetchForgotPassword = () => { loadForgotPassword().catch(() => {}); };

// The key art beside the form from lg up: three of the set's best-dressed,
// fanned as the main menu fans a player's own (the legendary in the centre).
// Resolved by name, so ids and the shipped art stay canonical.
const KEY_ART = ['Mama Mauls', 'The Godfluffer', 'Duke of Dumpsterfire']
  .map((name) => ALL_CARDS.find((c) => c.name === name))
  .filter(Boolean);

// The fields, the two actions and their busy look are shared with the reset
// form and the set-new-password panel (AuthField.jsx), which says why each
// is drawn the way it is.

// What a failed sign-in or sign-up says. The server's own words for a refusal
// ("Invalid login credentials"), bar an address that has an account, which
// names the way on. supabase-js reports both a request that got no answer
// (status 0) and a server that fell over (500 and up) as an
// AuthRetryableFetchError rather than throwing: the first is the reset form's
// words instead of "Failed to fetch", and the second is not the player's
// connection. An AuthUnknownError is an answer that was not the server's (a
// gateway's own page), and its message is the JSON parser's.
const OFFLINE = "Couldn't reach the server. Check your connection and try again.";
const SERVER_DOWN = "The server isn't answering properly. Try again in a minute.";
const TAKEN = 'That email already has an account. Sign in, or reset the password.';
const BAD_LOGIN = 'That email and password do not match. Check them, or reset the password.';
const BAD_EMAIL = 'That does not look like an email address.';
const TOO_LONG = 'No answer yet. Check your connection and try again.';
const TAKEN_CODES = new Set(['user_already_exists', 'email_exists']);
const requestErrorText = (error) => {
  if (TAKEN_CODES.has(error?.code)) return TAKEN;
  if (error?.code === 'invalid_credentials' || error?.message === 'Invalid login credentials') return BAD_LOGIN;
  if (error?.code === 'email_address_invalid') return BAD_EMAIL;
  if (error?.status >= 500 || error?.name === 'AuthUnknownError') return SERVER_DOWN;
  return error?.name === 'AuthRetryableFetchError' || !error?.message ? OFFLINE : error.message;
};
// Which field a failure is about, and so where the focus goes after it: the
// address for a refusal of the address itself (taken already, or not one
// the server accepts), the password for anything else, as sign-in always
// did. The button that was pressed was disabled while the request ran, so
// the focus had fallen to the page; left there, a keyboard player had to
// tab back from the top to try again.
const ADDRESS_CODES = new Set(['user_already_exists', 'email_exists', 'email_address_invalid', 'email_address_not_authorized']);
const failure = (error) => ({
  text: requestErrorText(error),
  field: ADDRESS_CODES.has(error?.code) ? 'email' : 'password',
});

// Whether a sign-up's answer is an account this sign-up made: what the
// signup event counts. With confirmations off the answer is a session, and
// is counted as it always was. While the server wants addresses confirmed
// there is no session, and three answers: a new address gets the account
// just made; an address whose account was never confirmed gets that account
// again, with a fresh link; an address with a confirmed account gets a
// stand-in with no identities. The first two differ only in the account's
// age, read off the server's own stamps, never this device's clock. A new
// account's link is stamped (confirmation_sent_at) milliseconds after the
// account (created_at). A repeat's account is at least a minute old, since
// the server sends an address another link no sooner than that (Supabase's
// default interval; a sign-up inside it is refused). Ten seconds is far
// past the one and well short of the other. An answer missing either stamp,
// or with one that does not read as a time, cannot tell the two apart, and
// is not counted rather than count one player twice.
const JUST_MADE_MS = 10_000;
const stamp = (value) => (typeof value === 'string' ? Date.parse(value) : NaN);
const madeAccount = (data) => {
  if (data?.session) return true;
  const user = data?.user;
  if (!Array.isArray(user?.identities) || user.identities.length === 0) return false;
  return Math.abs(stamp(user.confirmation_sent_at) - stamp(user.created_at)) < JUST_MADE_MS;
};

const Auth = ({ onPractice, practiceReturns = 0, pendingSignUp = null, onSignUpPending }) => {
  // The address a sign-up is waiting on a confirmation for. App holds it
  // (pendingSignUp), because a practice hand unmounts this screen; held here
  // only when no one passes it in.
  const [ownPending, setOwnPending] = useState(null);
  const pendingAddress = onSignUpPending ? pendingSignUp : ownPending;
  const setPendingAddress = onSignUpPending || setOwnPending;
  const pending = Boolean(pendingAddress);
  // Back from a hand, the form starts on the address the sign-up used.
  const [email, setEmail] = useState(() => pendingAddress || '');
  const [password, setPassword] = useState('');
  const [loadingAction, setLoadingAction] = useState(null); // 'signin' | 'signup' | null
  // What sign-in or sign-up came back with ({ text, field }), said beside the
  // password until the player types again. These were toasts, gone in five
  // seconds: a player who looked away from a failed sign-in saw an unchanged
  // form.
  const [formError, setFormError] = useState(null);
  // Once a sign-up is waiting on a confirmation, the form gives way to
  // "Check your email" (the reset form's panel), which stays until the
  // player goes back; it was a toast too, and once it had gone the screen
  // gave no sign the account was made or what to do next. It is up again on
  // the way back from a hand played while waiting: that hand unmounted this
  // screen, and the panel's "Open it, then sign in" is still the next step.
  const [showSent, setShowSent] = useState(() => pending);
  const signedUpAs = showSent ? pendingAddress : null;
  // 'signin' (sign in or sign up) or 'forgot' (ask for a reset link). An
  // expired reset link's "Send a new link" opens it on 'forgot'.
  const [authIntent, clearAuthIntent] = useAuthIntent();
  const [mode, setMode] = useState(() => (authIntent === 'forgot' ? 'forgot' : 'signin'));
  useEffect(() => { if (authIntent) clearAuthIntent(); }, [authIntent, clearAuthIntent]);
  // Back from the reset form, focus returns to the control that opened it.
  // Back from the sign-up panel it goes to the password, its text selected:
  // the next step is signing in to that address (Enter, as Sign In leads
  // then), whether the link is on its way or the address already had an
  // account. On Sign Up, Enter only asked for the same sign-up again.
  const forgotRef = useRef(null);
  const emailRef = useRef(null);
  const passwordRef = useRef(null);
  const returning = useRef(null); // the ref to focus on the way back
  useEffect(() => {
    if (mode === 'signin' && !signedUpAs && returning.current) {
      const to = returning.current;
      returning.current = null;
      to.current?.focus();
      to.current?.select?.();
    }
  }, [mode, signedUpAs]);
  // The door (or the practice board) took the focus with it. The heading is
  // where a screen reader starts, as it is on every other screen. A return
  // from a practice hand focuses the form instead.
  useEffect(() => {
    if (practiceReturns) return undefined;
    return focusWhenReady('[data-screen-root="auth"] h1');
  }, [practiceReturns]);
  // Back from a practice hand, the focus goes to the Email field: the sign-up
  // that keeps the hand needs it filled first. Focused on Sign Up, the next
  // press only asked the browser to point at the empty fields. (With a
  // sign-up waiting on its email, the "Check your email" panel is up instead
  // and focuses its own heading; there is no field to focus.)
  useEffect(() => {
    if (!practiceReturns) return;
    emailRef.current?.focus();
  }, [practiceReturns]);
  const gate = useGameStore((s) => practiceGate(s));
  // Which button is brass: the hand on a new device, the sign-up once a hand
  // was played here, Sign In on a device that belongs to an account or while
  // a sign-up waits on its confirmation (whose next step is signing in).
  const lead = practiceLead(gate, Boolean(onPractice), pending);
  // The form's submit, so what Enter does: whichever of Sign In and Sign Up
  // is brass, and Sign In when the hand is. A guest who fills in the fields
  // after a hand and presses Enter (or Go on a phone) signs up, as the brass
  // button and the note say, instead of being told their password is wrong
  // for an account that does not exist yet.
  const submits = lead === 'signup' ? 'signup' : 'signin';
  const canPractice = gate !== 'hidden' && Boolean(onPractice);
  // The line under the buttons, by what this device is waiting on: a
  // sign-up's confirmation, a first hand, or the sign-up that keeps one.
  const note = gate === 'hidden' ? null : pending ? 'pending' : gate;
  // Back from a hand into an empty Email field, a screen reader hears where
  // the hand went with it, as Sign Up's description says.
  const keptReturn = practiceReturns > 0 && note === 'kept';
  // The practice fight's chunk is the board. Fetch it once this screen is
  // up and the browser is idle, so the tap is not the thing that begins the
  // download, and so the download does not compete with the form becoming
  // usable. Fetch, never import(): a failed warm-up import is remembered
  // on Safari and would make the later tap fail after the network recovered.
  useEffect(() => {
    if (!canPractice) return undefined;
    let dead = false;
    const run = () => {
      if (dead) return;
      try {
        prefetchChunk(import.meta.resolve('./GameBoard/GameBoard'));
      } catch {
        /* Safari 15 has no resolve. The production build writes the hashed
           address in its place; a miss here just leaves the tap to fetch. */
      }
    };
    let cancel = () => {};
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 1500 });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = setTimeout(run, 400);
      cancel = () => clearTimeout(id);
    }
    return () => {
      dead = true;
      cancel();
    };
  }, [canPractice]);

  // Typing again clears what the last attempt said.
  const changeField = (setter) => (e) => {
    setter(e.target.value);
    setFormError(null);
  };
  // Say what went wrong, and put the focus in the field it is about, its
  // text selected so it can be typed again at once. A frame later, because
  // the field is focused after the buttons are enabled again. The focus only
  // scrolls the field into view, so the line that says why is brought in too.
  const fail = (outcome) => {
    setFormError(outcome);
    const ref = outcome.field === 'email' ? emailRef : passwordRef;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.select();
      document.getElementById('auth-error')?.scrollIntoView?.({ block: 'nearest' });
    });
  };
  // One request to the auth server: `ask` starts it, `taken` is told of an
  // answer with no error. A server that never answers used to hold both
  // buttons for good; after AUTH_WAIT_MS the form is given back. An answer
  // that arrives after that still counts when it is good news and nothing has
  // been asked since. (A session signs the player in by itself.)
  const attempt = useRef(0);
  const request = async (action, ask, taken = () => {}) => {
    const mine = attempt.current + 1;
    attempt.current = mine;
    setLoadingAction(action);
    setFormError(null);
    const asked = Promise.resolve().then(ask).then(
      ({ data, error }) => ({ data, error: error ? failure(error) : null }),
      () => ({ error: failure(null) }),
    );
    const inTime = await endsWithin(asked, AUTH_WAIT_MS);
    if (!inTime) {
      setLoadingAction(null);
      fail({ text: TOO_LONG, field: 'password' });
    }
    const { data, error } = await asked;
    if (inTime) setLoadingAction(null);
    else if (error || attempt.current !== mine) return;
    if (error) {
      fail(error);
      return;
    }
    setFormError(null);
    taken(data);
  };
  const describedBy = (field, own) => [own, formError?.field === field && 'auth-error'].filter(Boolean).join(' ') || undefined;
  // Only where there is room beside the form: the fan and the form side by
  // side need about 800px. On a phone the form already runs most of the
  // screen's height, and art above it would push Sign In below the fold.
  // The names are text instead, including for a screen reader: the fan is
  // decorative and was silent. Not rendered at all where it does not show,
  // so its images are not fetched.
  const wide = useMediaQuery('(min-width: 1024px)');
  const cast = KEY_ART.map((card) => card.name).join(' · ');

  // Only one of Sign In and Sign Up is the form's submit button (`submits`).
  // For the other the browser's own checks (required, at least 6 characters)
  // never ran, and an empty form just ignored the click. Ask for them: the
  // browser points at the field. On the form's own submit they have run, and
  // the event's target is the form, which has no form of its own.
  const checked = (e) => {
    const form = e.currentTarget.form;
    return !form || form.reportValidity();
  };

  const handleSignUp = (e) => {
    e.preventDefault();
    if (!checked(e)) return;
    if (!email || !password) return;
    import('@/lib/productEvents').then((mod) => mod.trackProduct('signup_start', { after_practice: gate === 'kept', via: arrivalVia() })).catch(() => {});
    request('signup', () => supabase.auth.signUp({ email, password }), (data) => {
      if (madeAccount(data)) {
        // An account this sign-up made, counted (with consent) with whether
        // a hand was played here first: practice-first's conversion. Lazy
        // import, as App's is, to keep productEvents off the boot path. Not
        // for an address that already had an account, confirmed or not:
        // this sign-up made nothing.
        const afterPractice = gate === 'kept';
        import('@/lib/productEvents').then((mod) => mod.trackProduct('signup', { after_practice: afterPractice, via: arrivalVia() })).catch(() => {});
      }
      if (!data?.session) {
        // The server wants the address confirmed first. (With confirmation
        // off it signs the player straight in, and the auth listener takes
        // them on to the game; there is nothing to say here.)
        setPendingAddress(email.trim());
        setShowSent(true);
      }
    });
  };

  const handleSignIn = (e) => {
    e.preventDefault();
    if (!checked(e)) return;
    if (!email || !password) return;
    request('signin', () => supabase.auth.signInWithPassword({ email, password }));
  };

  // The hand. On a new device it comes before the form: it is the brass
  // button and needs no account, and under the form it was behind the cookie
  // bar on every phone. Anywhere else it is one more thing to do, below.
  const hand = canPractice && (
    <button
      type="button"
      onClick={onPractice}
      disabled={!!loadingAction}
      aria-describedby={note === 'offer' ? 'practice-note' : undefined}
      className={`${lead === 'practice' ? 'btn-brass' : 'btn-glass mt-3'} ${AUTH_ACTION} ${busyLook(loadingAction, 'practice')}`}
    >
      {pending ? PRACTICE.wait : gate === 'offer' ? PRACTICE.offer : PRACTICE.again}
    </button>
  );
  const handFirst = lead === 'practice';

  return (
    <div className="auth-frame relative flex min-h-screen flex-col items-center justify-center overflow-x-hidden bar-backdrop px-4 pt-[calc(1rem+var(--top-room))] pb-[calc(1rem+env(safe-area-inset-bottom))] [@media(min-height:720px)]:pt-[calc(2.5rem+var(--top-room))] [@media(min-height:720px)]:pb-10 sm:[@media(min-height:720px)]:pt-[calc(3.5rem+var(--top-room))] sm:[@media(min-height:720px)]:pb-14">
      <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />

      {/* main, so the title block below is a plain header inside it rather
          than a lone banner landmark with the form outside every landmark.
          From lg it is two columns: the card fan, spanning both rows, beside
          the title over the form. */}
      <main data-screen-root="auth" className="relative w-full max-w-md lg:max-w-none lg:w-auto lg:grid lg:grid-cols-[270px_28rem] lg:items-center lg:gap-x-20">
        {wide && (
          <CardFan
            cards={KEY_ART}
            className="row-span-2 w-[270px] h-[236px]"
            cardClassName="scale-[1.5]"
            artLoading="eager"
          />
        )}
        {/* Title card: the brass medallion the boot screen turns around, so
            loading and signing in read as the same place. Where the fan is
            beside it on a laptop's height it goes, or Sign In is below the
            fold. */}
        <header className="mb-3 flex flex-col items-center text-center [@media(min-height:720px)]:mb-8">
          <div className="relative mb-3 hidden h-16 w-16 place-items-center [@media(min-height:640px)]:grid [@media(min-height:720px)]:mb-5 [@media(min-height:720px)]:h-24 [@media(min-height:720px)]:w-24 lg:[@media(max-height:899px)]:!hidden" aria-hidden="true">
            <div className="absolute -inset-10 rounded-full bg-[radial-gradient(closest-side,rgba(251,191,36,0.18),transparent)]" />
            <div
              className="relative h-14 w-14 rounded-full p-[3px] shadow-[0_14px_30px_-12px_rgba(0,0,0,0.9)] [@media(min-height:720px)]:h-20 [@media(min-height:720px)]:w-20"
              style={{ background: RARITY_METAL.legendary }}
            >
              <div className="grid h-full w-full place-items-center rounded-full bg-night-900 text-[2.5rem]">🧸</div>
            </div>
          </div>
          {/* text-5xl wraps below 375px, and a gradient clipped to text then
              stretches over both lines: one word pale, the other dark. */}
          <h1 tabIndex={-1} className="font-display font-extrabold text-[min(2.5rem,11.4vw)] min-[375px]:text-[min(3rem,12.4vw)] sm:text-6xl leading-none tracking-tight whitespace-nowrap text-brass-gradient focus:outline-none">
            Terrible Teddies
          </h1>
          <p className="mt-2 font-display text-base font-semibold leading-snug text-plush-200 [@media(min-height:720px)]:mt-3 [@media(min-height:720px)]:text-lg">
            Stuffed animals. Unstuffed grudges.
          </p>
          {/* The content rating, set like the one on a box: a stamped badge
              and the small print beside it. Here, before the form, so it is
              read (and on a short screen, seen) before anyone signs up. */}
          <p className="mt-2 max-w-sm text-xs leading-relaxed text-plush-300 [@media(min-height:720px)]:mt-4">
            <span className="inline-block rounded-[5px] border border-brass-300/50 px-1.5 py-px font-display text-[11px] font-extrabold leading-[1.1rem] text-brass-200 align-[1px]">18+</span>
            {' '}— contains {CONTENT_NOTICE}.
          </p>
        </header>

        <div className="relative dialog-panel overflow-hidden rounded-2xl px-5 py-4 [@media(min-height:720px)]:py-6 sm:px-8 sm:[@media(min-height:720px)]:py-8">
          {/* Lamplight over the counter. */}
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-32 pointer-events-none bg-[radial-gradient(ellipse_60%_100%_at_50%_0%,rgba(251,191,36,0.1),transparent_70%)]" />

          {mode === 'forgot' ? (
            <DialogErrorBoundary resetKey={mode} onDismiss={() => setMode('signin')}>
              <Suspense fallback={<p role="status" className="relative py-16 text-center label-caps text-plush-300">Loading</p>}>
                <ForgotPassword
                  email={email}
                  onEmailChange={setEmail}
                  onBack={() => { returning.current = forgotRef; setMode('signin'); }}
                />
              </Suspense>
            </DialogErrorBoundary>
          ) : signedUpAs ? (
            <CheckEmailPanel
              // Back to the form, on the same address; the sign-up is still
              // waiting (App keeps the address), so the form leads with Sign
              // In, and the focus is in the password.
              onBack={() => { returning.current = passwordRef; setShowSent(false); }}
              // A hand while the confirmation is on its way. The board
              // writes the same unowned save the confirmed account adopts
              // when it signs in. The panel is up again when the hand ends,
              // and nothing on the way asks this player to sign up again.
              footer={canPractice ? (
                <>
                  <button type="button" onClick={onPractice} aria-describedby="practice-pending" className={`btn-glass mt-3 ${AUTH_ACTION}`}>
                    {PRACTICE.wait}
                  </button>
                  <p id="practice-pending" className="mt-3 text-center text-xs leading-relaxed text-plush-200">{PRACTICE.pending}</p>
                </>
              ) : null}
            >
              {/* The same words whatever the server answered, so that no
                  one can learn here which addresses are registered: the
                  answers differ (madeAccount), the panel does not. */}
              {SIGN_UP_SENT.lead} <strong className="font-semibold text-white [overflow-wrap:anywhere]">{signedUpAs}</strong>{' '}
              {SIGN_UP_SENT.sent} {SIGN_UP_SENT.taken}
              {' '}{SIGN_UP_ELSEWHERE}
            </CheckEmailPanel>
          ) : (
          <form onSubmit={submits === 'signup' ? handleSignUp : handleSignIn} className="relative">
            {handFirst && (
              <>
                {hand}
                <p id="practice-note" className="mt-3 text-balance text-center text-xs leading-relaxed text-plush-300">{PRACTICE.offerNote}</p>
                <p className="my-4 flex items-center gap-3 label-caps text-plush-300 before:h-px before:flex-1 before:bg-white/10 after:h-px after:flex-1 after:bg-white/10">
                  {PRACTICE.or}
                </p>
              </>
            )}
            <AuthField
              id="auth-email"
              label="Email"
              icon={Mail}
              type="email"
              autoComplete="username"
              placeholder="you@example.com"
              inputRef={emailRef}
              aria-describedby={describedBy('email', keptReturn ? 'practice-kept' : undefined)}
              value={email}
              onChange={changeField(setEmail)}
              required
            />

            <AuthField
              id="auth-password"
              label="Password"
              icon={LockKeyhole}
              inputRef={passwordRef}
              className=""
              type="password"
              autoComplete={submits === 'signup' ? 'new-password' : 'current-password'}
              aria-describedby={describedBy('password', 'auth-password-rule')}
              value={password}
              onChange={changeField(setPassword)}
              minLength={PASSWORD_MIN_LENGTH}
              required
            />
            {/* The rule under the field rather than as its placeholder, which
                vanished at the first keystroke, and tied to it, so a screen
                reader hears it with the field. "Forgot password?" shares its
                line, so the form is no taller for it. A plain text button,
                so FOCUS_RING; it keeps the typed email for the reset form. */}
            {/* Each on one line; below about 330px the two no longer fit
                side by side, and the link wraps under the rule, still at
                the right edge (ml-auto). What went wrong is said in the
                rule's place, where the player is looking and above every
                fold, so the buttons hardly move when it comes. */}
            <div className="mt-2 mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              {formError && <AuthAlert id="auth-error" className="min-w-0 flex-1 basis-40">{formError.text}</AuthAlert>}
              <p id="auth-password-rule" className={formError ? 'sr-only' : 'whitespace-nowrap text-xs text-plush-300'}>At least {PASSWORD_MIN_LENGTH} characters</p>
              <button
                ref={forgotRef}
                type="button"
                onPointerEnter={prefetchForgotPassword}
                onFocus={prefetchForgotPassword}
                onClick={() => { setFormError(null); setMode('forgot'); }}
                className={`relative ml-auto inline-flex min-h-11 min-w-11 items-center justify-center px-2 whitespace-nowrap rounded-md text-xs font-semibold text-brass-200 underline underline-offset-4 decoration-brass-300/50 hover:text-white ${FOCUS_RING}`}
              >
                Forgot password?
              </button>
            </div>

            {/* Side by side from 360px; stacked below that, where two
                buttons would leave "Signing in…" no room. One brass button,
                on whichever leads (practiceLead). Sign In used to be it
                everywhere, as most visitors were taken to be returning; now
                only where the save belongs to an account, or where a sign-up
                is waiting on its email. On a device whose save nobody owns
                and nobody has played, the visitor is new, and the hand
                leads; once a hand has been played here, the Sign Up that
                keeps it. No button moves. The form's submit (Enter) is the
                brass one of the two, Sign In when the hand is brass
                (`submits`): Enter running Sign In under a brass Sign Up
                told a guest with no account that their password was wrong.
                A glass button's icon is brass; on brass it takes the
                button's ink. */}
            <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-3">
              <button
                type={submits === 'signin' ? 'submit' : 'button'}
                onClick={submits === 'signin' ? undefined : handleSignIn}
                disabled={!!loadingAction}
                aria-describedby={note === 'pending' ? 'practice-pending' : undefined}
                className={`${lead === 'signin' ? 'btn-brass' : 'btn-glass'} ${AUTH_ACTION} ${busyLook(loadingAction, 'signin')}`}
              >
                {loadingAction === 'signin'
                  ? <LoaderCircle aria-hidden="true" className={`h-[18px] w-[18px] motion-safe:animate-spin ${lead === 'signin' ? '' : 'text-brass-300'}`} strokeWidth={2.4} />
                  : <LogIn aria-hidden="true" className={`h-[18px] w-[18px] ${lead === 'signin' ? '' : 'text-brass-300'}`} strokeWidth={2.4} />}
                {loadingAction === 'signin' ? 'Signing in…' : 'Sign In'}
              </button>
              <button
                type={submits === 'signup' ? 'submit' : 'button'}
                onClick={submits === 'signup' ? undefined : handleSignUp}
                disabled={!!loadingAction}
                aria-describedby={note === 'kept' ? 'practice-kept' : undefined}
                className={`${lead === 'signup' ? 'btn-brass' : 'btn-glass'} ${AUTH_ACTION} ${busyLook(loadingAction, 'signup')}`}
              >
                {loadingAction === 'signup'
                  ? <LoaderCircle aria-hidden="true" className={`h-[18px] w-[18px] motion-safe:animate-spin ${lead === 'signup' ? '' : 'text-brass-300'}`} strokeWidth={2.4} />
                  : <UserPlus aria-hidden="true" className={`h-[18px] w-[18px] ${lead === 'signup' ? '' : 'text-brass-300'}`} strokeWidth={2.4} />}
                {loadingAction === 'signup' ? 'Creating…' : 'Sign Up'}
              </button>
            </div>
            {/* Another hand once one was played here: Play Again deals as
                many as a guest wants, so a return from one is not the end of
                them. While a sign-up waits on its email, the hand is the one
                the panel offered. */}
            {!handFirst && hand}
            {note === 'kept' && (
              <p id="practice-kept" className="mt-3 text-center text-xs leading-relaxed text-plush-200">{PRACTICE.kept} Enter signs you up.</p>
            )}
            {note === 'pending' && (
              <p id="practice-pending" className="mt-3 text-center text-xs leading-relaxed text-plush-200">{PRACTICE.pending}</p>
            )}
            {cast && (
              <p className="mt-3 max-w-sm text-center text-xs leading-snug text-plush-300 lg:sr-only [@media(max-height:640px)]:sr-only">{cast}</p>
            )}
            <SeasonLine />
          </form>
          )}
          {/* Where progress is kept, worded to be true before sign-in can
              know which: the account keeps it once the server has cloud
              saves (src/lib/cloudSave.js), and Settings says which it is.
              With the sign-in form only — the reset form has its own copy. */}
          {mode !== 'forgot' && (
            <p className="relative mt-5 text-center text-xs leading-relaxed text-plush-300">
              Your progress saves on this device, and to your account too when the server supports it. Settings shows which.
            </p>
          )}
        </div>
      </main>
    </div>
  );
};

export default Auth;
