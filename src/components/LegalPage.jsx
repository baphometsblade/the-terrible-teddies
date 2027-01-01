import { useEffect } from 'react';
import { SCREEN_PAD } from '@/lib/safeArea';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { legalCanonical, pointCanonicalAt } from '@/lib/legalRoutes';
import { pointLegalShare } from '@/lib/legalShare';
import { paymentProvider, PAYMENT_PROCESSOR_LABEL } from '@/lib/paymentProvider';
import { sentryEnabled, SENTRY_TRACES_SAMPLE_RATE } from '@/lib/sentry';

// Plain pages. The funny lives in the bar, never in the rules a player is
// asked to read before they are let in. Adults only, said as a fact.
const LINK = `underline underline-offset-4 decoration-brass-300/70 hover:decoration-brass-300 ${FOCUS_OUTLINE}`;

const COPY = {
  terms: {
    title: 'Terms of use · Terrible Teddies',
    heading: 'Terms of use',
    lede: 'Terrible Teddies is an adults-only game. You must be 18 or older to play.',
    description: 'Terms of use for Terrible Teddies, an 18+ card battler. Adults only. The date at the door is checked on this device and thrown away.',
  },
  privacy: {
    title: 'Privacy · Terrible Teddies',
    heading: 'Privacy',
    lede: 'Terrible Teddies is for adults 18 and over. The date you type at the door is not kept.',
    description: 'Privacy for Terrible Teddies, an 18+ card battler. The date of birth is not kept. Analytics start only after the age door and a yes.',
  },
};

// The processor is named from the build's own provider, the way the shop names
// it, so these pages cannot name a company the till does not use. Null while
// the till is shut (the gem shop's "opening soon").
const processorLabel = () => PAYMENT_PROCESSOR_LABEL[paymentProvider()] ?? null;

const Terms = () => {
  const processor = processorLabel();
  return (
    <>
      <p>
        Terrible Teddies is a card battler for adults. It contains profanity, crude sexual
        humor, cartoon violence and jokes about drinking. Every character is a grown-up.
        If you are under 18, do not play.
      </p>
      <p>
        The door asks for your date of birth and lets you in only if that date makes you
        18 or older today. You are telling us yourself. We do not check an identity
        document. The date is compared on this device and then thrown away. What this
        device remembers is only that you were let in, or that you were not.
      </p>
      <p>
        Cards, coins and gems are part of the game.{' '}
        {processor
          ? `Gems are bought with real money through ${processor}.`
          : 'Card payments are not open yet. Once the gem shop opens, gems are bought with real money.'}{' '}
        If a payment is fully refunded or charged back, the gems from that
        payment are taken back, including from gems you receive later if you already
        spent them. The shop on the Buy Gems tab says the same thing.
      </p>
      <p>
        Play fair with the other people in the bar. Do not abuse the service, and do not
        try to take payments or accounts that are not yours. We can refuse a session
        that breaks these terms.
      </p>
    </>
  );
};

// What the crash reporter sends, and what Refuse does and does not cover.
// Shown only on a build that really reports (sentryEnabled: a production build
// with a DSN), and worded from sentry.js's own numbers, so the page cannot say
// more or less than the code does. sentry.test.js and the two real-SDK tests
// next to it pin each sentence's claim.
const CrashReports = () => (
  <>
    <p>
      If the game crashes or hits an error, a crash report can be sent to Sentry, the
      error-monitoring service this game uses. It holds the error message, where in the
      code it happened, the page address, and a short trail of what the page was doing
      just before: what was tapped, the requests it made and its console messages. In
      the page address and in the address of each request, anything after a ? or # is
      removed. No name, email or account id is attached, and email addresses and sign-in
      keys are taken out of the text before it leaves your device. Like any server your
      browser talks to, Sentry also sees your IP address and browser type.
    </p>
    <p>
      Crash reports start only after the age gate has let you in, and a device that was
      turned away sends none. They are not analytics, so refusing analytics does not
      turn them off. If you have allowed analytics, Sentry also gets a count of your
      visits, and speed measurements (how long the page and its requests took) on about
      one visit in {Math.round(1 / SENTRY_TRACES_SAMPLE_RATE)}. Refusing, or not having
      chosen yet, turns both off.
    </p>
  </>
);

const Privacy = () => {
  const processor = processorLabel();
  return (
    <>
      <p>
        Terrible Teddies is adults-only. The age gate asks for a date of birth so it can
        refuse anyone under 18. That date is used for the check and is not saved, not
        logged and not sent to us. This device stores only the answer: let in, or turned
        away, plus the time the answer was given.
      </p>
      <p>
        The game itself is saved on this device. If you create an account, your email
        and a copy of that save are stored with the account so you can pick the game up
        on another device. You do not have to create an account to play.
      </p>
      <p>
        {processor
          ? `If you buy gems, the payment is handled by ${processor}.`
          : 'Card payments are not open yet. When they open, the payment is handled by a card processor.'}{' '}
        We learn that the payment succeeded and which bundle it was. We do not see your
        full card number.
      </p>
      <p>
        Product analytics start only after the age gate has let you in and you have
        allowed them. A device that was turned away does not load them. Refusing the
        notice means they never start. They count how the game is played and do not
        include your name or email. You can change the choice later in Settings.
      </p>
      {sentryEnabled() && <CrashReports />}
      <p>
        From Settings you can download your account&apos;s data as one file, to keep for
        yourself, or delete the account. The file includes your email, profile, saved
        game, gems and payments. Deleting removes the profile, the cloud save and the
        activity counted for the staff desk. Payment records stay, with the account taken
        off them, because the payment itself is still a record.
      </p>
    </>
  );
};

const LegalPage = ({ kind }) => {
  const page = COPY[kind] ?? COPY.terms;
  useEffect(() => {
    document.title = page.title;
    document.documentElement.dataset.content = 'sfw';
    document.getElementById('initial-loader')?.classList.add('to-app');
  }, [page.title]);

  // Each legal page is its own page to a search engine, not a copy of /.
  useEffect(() => {
    const current = document.querySelector('link[rel="canonical"]')?.getAttribute('href');
    const undoCanonical = pointCanonicalAt(legalCanonical(COPY[kind] ? kind : 'terms', current));
    const undoShare = pointLegalShare({ title: page.title, description: page.description });
    return () => {
      undoShare();
      undoCanonical();
    };
  }, [kind, page.title, page.description]);

  return (
    <div className={`relative min-h-screen supports-[height:100dvh]:min-h-dvh bar-backdrop text-plush-100 ${SCREEN_PAD}`}>
      <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />
      <main data-screen-root="legal" className="relative z-10 mx-auto w-full max-w-xl py-10">
        <p className="label-caps text-brass-300">Adults only · 18+</p>
        <h1 className="mt-2 font-display text-4xl font-extrabold text-white">{page.heading}</h1>
        <p className="mt-4 text-base font-semibold leading-snug text-plush-100">{page.lede}</p>
        <div className="panel-glass mt-6 space-y-4 p-5 text-sm leading-relaxed text-plush-100">
          {kind === 'privacy' ? <Privacy /> : <Terms />}
        </div>
        <nav className="mt-6 flex flex-wrap gap-x-5 gap-y-3 text-sm" aria-label="Policies">
          <a className={LINK} href="/terms">Terms of use</a>
          <a className={LINK} href="/privacy">Privacy</a>
          <a className={LINK} href="/">Back to the door</a>
        </nav>
      </main>
    </div>
  );
};

export default LegalPage;
