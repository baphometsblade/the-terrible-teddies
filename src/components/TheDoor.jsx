import { useContext, useEffect, useRef, useState } from 'react';
import { MotionConfig, MotionConfigContext, useReducedMotionConfig } from 'framer-motion';
import { CircleAlert } from 'lucide-react';
import { CONTENT_NOTICE } from '@/lib/contentNotice';
import { checkDateOfBirth, openingMs, FIRST_YEAR } from '@/lib/door';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat, useArmedAfterOpen } from '@/lib/keyRepeat';
import { focusWhenReady } from '@/lib/screenFocus';
import { DECLINED_COPY, DOOR_ROOM as ROOM, useHandedOffLoader } from './DoorDeclined';
import NeonSign from './NeonSign';
import { AUTH_ACTION } from './AuthField';

// Every word the door says, in one place, so the lines can be rewritten
// without touching the layout or the logic. TheDoor.test.jsx holds each one
// to the slot it fills (a 320px phone is the narrowest), and pins the
// declined line, which is the answer a minor gets and stays plain.
//
//   title / declinedTitle   the tab's title while the door is up
//   sign                    the amber neon over the door (a decoration: the
//                           heading says the same in words)
//   heading                 the h1, the one word the bouncer says
//   intro / notice          under it; the notice is the shared content line
//   label / placeholder     the date-of-birth field
//   smallPrint              the plain fact about the date, tied to the field
//   error                   a date the check refuses (true of each refusal)
//   submit                  the form's one button
//   terms / privacy         the plain pages, linked under the form
//   declined                what a player under 18 is told, and all they are
export const DOOR_COPY = {
  title: 'ID, please · Terrible Teddies',
  declinedTitle: DECLINED_COPY.title,
  sign: 'THE SEAMY SIDE',
  heading: 'ID.',
  intro: 'Grown-ups only. Chuck is already inside.',
  notice: `Contains ${CONTENT_NOTICE}.`,
  label: 'Date of birth',
  day: 'Day',
  month: 'Month',
  year: 'Year',
  smallPrint: "Only used to check you're 18 or over. The date is never saved or sent.",
  error: 'Enter a real date, 1900 on.',
  submit: 'Check my age',
  terms: 'Terms',
  privacy: 'Privacy',
  declined: DECLINED_COPY.text,
};

// The date form. Three native selects, Day, Month and Year, replace the old
// free-text field: a typed date had to be written exactly YYYY-MM-DD, and a
// day-first date (15/06/1990, how Australia writes it) was refused as "not a
// real date". A chosen date has one meaning on every keyboard and every
// phone, and the phone opens its own picker wheel.
//
// The date lives in this component's state for as long as it takes to decide,
// and is dropped the moment it is decided: never stored, logged, or sent
// anywhere (the form is never submitted to the page, and no select has a
// name for a browser to remember it under). The button waits, disabled,
// until all three are chosen.
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
// Days in a month. February has 29 until a common year is chosen.
const daysIn = (month, year) => {
  if (!month) return 31;
  if (month === 2) return !year || isLeap(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
};
const pad = (n) => String(n).padStart(2, '0');

const SELECT =
  'block w-full h-12 min-w-0 appearance-none rounded-xl pl-1 pr-3.5 min-[360px]:pl-2 min-[360px]:pr-5 text-left font-display text-base font-extrabold tabular-nums text-plush-100 ' +
  'bg-night-950/70 border border-white/10 hover:border-white/20 focus-visible:border-brass-300/60 transition-colors ' +
  'aria-[invalid=true]:border-red-400/70 [color-scheme:dark] ' +
  'bg-[url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2712%27 height=%278%27 viewBox=%270 0 12 8%27%3E%3Cpath d=%27M1 1l5 5 5-5%27 fill=%27none%27 stroke=%27%23fbbf24%27 stroke-width=%272%27 stroke-linecap=%27round%27/%3E%3C/svg%3E")] bg-[length:10px_7px] bg-[right_4px_center] min-[360px]:bg-[length:12px_8px] min-[360px]:bg-[right_6px_center] bg-no-repeat ' +
  FOCUS_OUTLINE;
const SELECT_LABEL = 'block mb-1 text-center text-[11px] font-semibold uppercase tracking-[0.08em] text-plush-200';

const DobForm = ({ onVerdict }) => {
  const dayRef = useRef(null);
  const [day, setDay] = useState('');
  const [month, setMonth] = useState('');
  const [year, setYear] = useState('');
  const [invalid, setInvalid] = useState(false);
  const { armed, whenArmed } = useArmedAfterOpen();
  const thisYear = new Date().getFullYear();
  const years = [];
  for (let y = thisYear; y >= FIRST_YEAR; y--) years.push(y);
  const maxDay = daysIn(Number(month), Number(year));
  const complete = day !== '' && month !== '' && year !== '';
  const dob = complete ? `${year}-${pad(month)}-${pad(day)}` : '';

  // A day the new month or year does not have (31 February, 29 February in a
  // common year) is dropped, so the player picks a day that exists.
  const keepDay = (m, y) => {
    if (day !== '' && Number(day) > daysIn(Number(m), Number(y))) setDay('');
  };

  const answered = useRef(false);
  const submit = whenArmed(() => {
    if (answered.current || !complete) return;
    const verdict = checkDateOfBirth(dob);
    if (verdict === 'invalid') {
      setInvalid(true);
      dayRef.current?.focus();
      return;
    }
    answered.current = true;
    setDay('');
    setMonth('');
    setYear('');
    onVerdict(verdict);
  });

  const part = (id, label, value, onChange, options, ref) => (
    <div className="min-w-0">
      <label htmlFor={id} className={SELECT_LABEL}>{label}</label>
      <select
        id={id}
        ref={ref}
        value={value}
        onChange={(e) => { onChange(e.target.value); setInvalid(false); }}
        onKeyDown={ignoreKeyRepeat}
        aria-invalid={invalid || undefined}
        aria-describedby="door-print door-error"
        className={SELECT}
      >
        <option value="">{label}</option>
        {options}
      </select>
    </div>
  );

  return (
    <form
      noValidate
      className="mt-3 [@media(max-height:620px)]:mt-1"
      data-armed={armed ? 'true' : 'false'}
      onSubmit={(e) => { e.preventDefault(); submit(); }}
    >
      <div role="group" aria-labelledby="door-dob-label">
        <span id="door-dob-label" className="block label-caps text-plush-200 mb-2 [@media(max-height:620px)]:mb-1">{DOOR_COPY.label}</span>
        <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.05fr)_minmax(0,1.2fr)] gap-1.5">
          {part('door-dob-day', DOOR_COPY.day, day, setDay,
            Array.from({ length: maxDay }, (_, i) => <option key={i + 1} value={String(i + 1)}>{i + 1}</option>), dayRef)}
          {part('door-dob-month', DOOR_COPY.month, month, (v) => { setMonth(v); keepDay(v, year); },
            MONTHS_SHORT.map((name, i) => <option key={name} value={String(i + 1)}>{MONTHS_SHORT[i]}</option>))}
          {part('door-dob-year', DOOR_COPY.year, year, (v) => { setYear(v); keepDay(month, v); },
            years.map((y) => <option key={y} value={String(y)}>{y}</option>))}
        </div>
      </div>
      <p id="door-print" className="mt-2 [@media(max-height:620px)]:mt-1 text-xs leading-snug text-plush-200">{DOOR_COPY.smallPrint}</p>
      {/* Always in the page, so the line is there to be filled and a screen
          reader announces it as it is, and always as tall as one line, so
          the button never moves under a finger when it appears. */}
      <p id="door-error" role="alert" className="mt-2 mb-1 flex min-h-[1.25rem] items-start gap-1.5 text-[13px] font-medium leading-5 text-red-200 [@media(max-height:620px)]:mt-1 [@media(max-height:620px)]:mb-0">
        {invalid && <CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-300" strokeWidth={2.4} />}
        {invalid ? <span>{DOOR_COPY.error}</span> : null}
      </p>
      <button
        type="submit"
        disabled={!complete}
        onKeyDown={ignoreKeyRepeat}
        className={`btn-glass ${AUTH_ACTION} ${armed ? '' : 'pointer-events-none'} disabled:opacity-50 disabled:cursor-not-allowed`}
      >
        {DOOR_COPY.submit}
      </button>
      <nav className="mt-2 grid grid-cols-2 gap-2 [@media(max-height:620px)]:mt-1" aria-label="Policies">
        <a href="/terms" className={`btn-glass ${AUTH_ACTION}`}>{DOOR_COPY.terms}</a>
        <a href="/privacy" className={`btn-glass ${AUTH_ACTION}`}>{DOOR_COPY.privacy}</a>
      </nav>
    </form>
  );
};

// The door itself, and the room it stands in: the amber sign, the steel
// door, Bruno's shades in the slot and one question. `phase` is 'ask' or
// 'opening' (a pass is in: the slot slides shut, the door swings in on
// amber light, and the game is handed over when it has, see src/lib/door.js's
// openingMs and the rules after the layer in index.css).
const Scene = ({ phase, onVerdict, onOpened }) => {
  const stageRef = useRef(null);
  const reduced = useReducedMotionConfig();
  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;

  // While the gate is up the tab says so. On the way out, put back whatever
  // the page had — the game chunk is often already loaded by then, and it
  // must not inherit this title (see src/lib/pageTitle.js).
  useEffect(() => {
    const previous = document.title;
    document.title = DOOR_COPY.title;
    return () => { document.title = previous; };
  }, []);
  // The h1 takes the focus, as a screen's heading does (screenFocus.js), so
  // a screen reader starts at "ID." and the keyboard at the form below it.
  useEffect(() => focusWhenReady('[data-screen-root="door"] h1'), []);
  useHandedOffLoader();

  // Once a pass is in, wait out the opening (as long as the player's motion
  // settings leave it) and hand over to the game. Nothing in the room is
  // answerable meanwhile.
  useEffect(() => {
    if (phase !== 'opening') return undefined;
    if (stageRef.current) stageRef.current.inert = true;
    const ms = openingMs({ motionOff: document.documentElement.dataset.motion === 'off', reduced: !!reduced });
    const timer = setTimeout(() => onOpenedRef.current?.(), ms === 0 ? 0 : ms + 40);
    return () => clearTimeout(timer);
  }, [phase, reduced]);

  return (
    <div data-door-room data-phase={phase} className={ROOM}>
      <div className="fixed inset-0 grain pointer-events-none" aria-hidden="true" />
      <main
        ref={stageRef}
        data-screen-root="door"
        data-door-stage
        aria-hidden={phase === 'opening' ? 'true' : undefined}
        className="relative z-10 w-full max-w-sm flex flex-col items-center"
      >
        <NeonSign text={DOOR_COPY.sign} tone="amber" className="mb-2 text-xl min-[375px]:text-2xl [@media(max-height:620px)]:mb-0.5" />
        <div className="relative w-full [perspective:1200px]">
          {/* The light behind the door, which only shows once it swings: a
              doorway-shaped glow, fading up (index.css). */}
          <div
            data-spill
            aria-hidden="true"
            className="absolute inset-0 rounded-t-[2rem] rounded-b-xl opacity-0 bg-[linear-gradient(180deg,rgba(255,178,63,0.5),rgba(255,178,63,0.2))] shadow-[0_0_90px_24px_rgba(255,178,63,0.4)]"
          />
          <div className="steel-door w-full rounded-t-[2rem] rounded-b-xl px-5 pb-4 pt-5 [@media(max-height:620px)]:pb-3 [@media(max-height:620px)]:pt-3">
            {/* Shades in the slot, drawn, not a card. The adult catalog's
                pictures stay unloaded until the gate has let someone in. */}
            <div className="peep-slot mx-auto w-full [@media(max-height:620px)]:w-[70%]">
              <span data-lenses aria-hidden="true" className="absolute inset-0 flex items-center justify-center gap-5">
                <span className="h-7 w-12 rounded-full bg-night-950 border border-brass-300/50 shadow-[inset_0_0_0_3px_rgba(0,0,0,0.65)]" />
                <span className="h-7 w-12 rounded-full bg-night-950 border border-brass-300/50 shadow-[inset_0_0_0_3px_rgba(0,0,0,0.65)]" />
              </span>
              <span data-rim aria-hidden="true" />
              <span data-shutter aria-hidden="true" />
            </div>
            <h1 tabIndex={-1} className="mt-4 text-center font-display text-[min(2.25rem,12vw)] font-extrabold leading-none text-white [@media(max-height:620px)]:mt-1.5">
              {DOOR_COPY.heading}
            </h1>
            <p className="mt-2 text-center font-display text-base min-[400px]:text-lg font-semibold leading-snug text-balance text-plush-100 [@media(max-height:620px)]:mt-1">{DOOR_COPY.intro}</p>
            <p className="mt-2 text-center text-xs leading-relaxed text-balance text-plush-200 [@media(max-height:620px)]:mt-1">{DOOR_COPY.notice}</p>
            <DobForm onVerdict={onVerdict} />
          </div>
        </div>
      </main>
    </div>
  );
};

/**
 * The door (src/components/DoorGate.jsx mounts it, as a lazy chunk, in front
 * of everything): `state` is the gate's, 'ask' or 'opening' (a pass is in).
 * A date of birth answers it ('in' passes, 'under' declines) through onPass /
 * onDecline, and onOpened says the door is open and the game may be mounted.
 * The turning away is not here: the gate draws it itself (DoorDeclined.jsx).
 */
// The game's MotionConfig lives in the App chunk, which this screen does not
// wait for. The context default is "never", which would ignore the OS
// preference, so the door supplies "user" only in that case. A parent that
// already chose (the game, or a test) is left as it is.
const DoorMotion = ({ children }) => {
  const parent = useContext(MotionConfigContext);
  if (parent && parent.reducedMotion !== 'never') return children;
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
};

const TheDoor = ({ state, onPass, onDecline, onOpened }) => (
  <DoorMotion>
    <Scene
      phase={state === 'opening' ? 'opening' : 'ask'}
      onVerdict={(verdict) => {
        // Only an explicit answer moves the door. Anything else (a stale
        // 'invalid' reaching here) is nothing, never a decline: a decline is
        // for good on this device.
        if (verdict === 'in') onPass();
        else if (verdict === 'under') onDecline();
      }}
      onOpened={onOpened}
    />
  </DoorMotion>
);

export default TheDoor;
