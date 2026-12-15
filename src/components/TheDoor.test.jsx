import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'framer-motion';
import { CONTENT_NOTICE } from '@/lib/contentNotice';
import { OPENING_MS } from '@/lib/door';
import TheDoor, { DOOR_COPY } from './TheDoor';
import DoorDeclined from './DoorDeclined';

// The door's scene, rendered. The gate that decides who sees it is
// DoorGate.test.jsx, the pure rules are door.test.js, and what a real browser
// makes of the layout is e2e/door.spec.js; this is what each control does.

const YEAR = new Date().getFullYear();
const pad = (n) => String(n).padStart(2, '0');
const iso = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const shifted = (years, days = 0) => {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setFullYear(date.getFullYear() - years);
  date.setDate(date.getDate() + days);
  return iso(date);
};
const ADULT = shifted(30);
const MINOR = shifted(12);
const TURNS_TODAY = shifted(18);
const still17 = () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return iso(new Date(tomorrow.getFullYear() - 18, tomorrow.getMonth(), tomorrow.getDate()));
};

let mounted = [];
const render = (props = {}, { reduced = null } = {}) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const calls = { pass: vi.fn(), decline: vi.fn(), opened: vi.fn() };
  const door = createElement(TheDoor, {
    state: 'ask', onPass: calls.pass, onDecline: calls.decline, onOpened: calls.opened, ...props,
  });
  act(() => root.render(reduced === null ? door : createElement(MotionConfig, { reducedMotion: reduced }, door)));
  mounted.push({ host, root });
  return { host, calls };
};

const armed = () => act(() => { vi.advanceTimersByTime(450); });
const setSelect = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('change', { bubbles: true }));
});
const part = (host, which) => host.querySelector(`#door-dob-${which}`);
// Chooses a date, given as YYYY-MM-DD, on the three selects. An empty string
// leaves them all unchosen.
const type = (input, value) => {
  const host = input.closest('form') ?? input;
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(value ?? '');
  if (!m) return;
  setSelect(part(host, 'year'), String(Number(m[1])));
  setSelect(part(host, 'month'), String(Number(m[2])));
  setSelect(part(host, 'day'), String(Number(m[3])));
};
const click = (el) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
const submit = (host) => click(host.querySelector('button[type="submit"]'));
const field = (host) => host.querySelector('#door-dob-day');
const alertText = (host) => host.querySelector('#door-error').textContent;
const buttons = (host) => [...host.querySelectorAll('button')].filter((b) => getComputedStyle(b).visibility !== 'hidden' && !b.closest('[aria-hidden="true"]'));
const heldEnter = (el) => {
  const e = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
  act(() => { el.dispatchEvent(e); });
  return e.defaultPrevented;
};

beforeEach(() => {
  vi.useFakeTimers();
  document.title = 'Terrible Teddies - Card Battle Game';
  document.documentElement.removeAttribute('data-motion');
  document.body.insertAdjacentHTML('afterbegin', '<div id="initial-loader"></div>');
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  for (const { host, root } of mounted) {
    act(() => root.unmount());
    host.remove();
  }
  mounted = [];
  document.getElementById('initial-loader')?.remove();
  document.documentElement.removeAttribute('data-motion');
  vi.useRealTimers();
});

// Every line is held to the slot it fills, so the final copy can be dropped
// in without a layout pass. The widths are for a 320px phone at the sizes the
// door sets them in (the door's inner width there is 256px).
describe('DOOR_COPY', () => {
  const BUDGET = {
    title: 40,
    declinedTitle: 40,
    sign: 14, // the neon over the door (SIGN_MAX): one line at 20px
    heading: 8, // the h1, at 36px
    intro: 48, // two lines at 16px
    notice: null, // the shared content line, checked below
    label: 20, // small caps, one line
    day: 8,
    month: 8,
    year: 8,
    smallPrint: 80, // two lines at 12px
    error: 32, // one line at 13px beside its icon, in the widest fallback font
    submit: 14,
    terms: 12,
    privacy: 12,
    declined: 110, // four lines at 20px
  };

  it('has a budget for every line, and no line without one', () => {
    expect(Object.keys(DOOR_COPY).sort()).toEqual(Object.keys(BUDGET).sort());
  });

  it.each(Object.entries(BUDGET).filter(([, max]) => max !== null))('%s fits in %i characters', (key, max) => {
    const line = DOOR_COPY[key];
    expect(line.length, line).toBeGreaterThan(0);
    expect(line.length, line).toBeLessThanOrEqual(max);
    expect(line, 'no stray whitespace').toBe(line.trim());
  });

  // One content line for the whole game (src/lib/contentNotice.js): the door
  // says what the sign-in screen and the tutorial say, from the same string.
  it('says what the game contains in the shared words, and no others', () => {
    expect(DOOR_COPY.notice).toBe(`Contains ${CONTENT_NOTICE}.`);
  });

  // What a player under 18 is told is plain, accurate and the same for
  // everyone (lead-decisions.md section 4): pinned word for word.
  it('tells a player under 18 exactly this, and no joke', () => {
    expect(DOOR_COPY.declined).toBe('Sorry, this room is 18+. Terrible Teddies is for players 18 and over. Thanks for being honest.');
  });

  // A courtesy gate in the fiction, not age verification: it takes the
  // player's word, and nothing it says may claim more.
  // The one line serves every refusal, so it must be true of each: a date
  // that is not a date, or out of range, is refused too.
  it('words the error so that it is true of every date it is shown for', () => {
    expect(DOOR_COPY.error).toBe('Enter a real date, 1900 on.');
  });

  it('does not claim to verify anyone', () => {
    expect(Object.values(DOOR_COPY).join(' ')).not.toMatch(/verif|complian|certif|legal|official|checked by|guarantee/i);
  });

  it('asks for the date in the neutral words, and says what becomes of it', () => {
    expect(DOOR_COPY.label).toBe('Date of birth');
    expect([DOOR_COPY.day, DOOR_COPY.month, DOOR_COPY.year]).toEqual(['Day', 'Month', 'Year']);
    expect(DOOR_COPY.smallPrint).toBe("Only used to check you're 18 or over. The date is never saved or sent.");
    expect(DOOR_COPY.terms).toBe('Terms');
    expect(DOOR_COPY.privacy).toBe('Privacy');
  });
});

describe('the door, asking', () => {
  it('draws the scene: an h1, the sign, the shades in the slot, and one labelled field', () => {
    const { host } = render();
    expect(host.querySelector('main[data-screen-root="door"] h1').textContent).toBe('ID.');
    // The h1 is a landing point the focus goes to, never a tab stop.
    expect(host.querySelector('h1').getAttribute('tabindex')).toBe('-1');
    // The sign is decoration; the heading says it in words.
    const sign = host.querySelector('.neon');
    expect(sign.textContent).toBe(DOOR_COPY.sign);
    expect(sign.getAttribute('data-tone')).toBe('amber');
    expect(sign.closest('[aria-hidden="true"]')).not.toBeNull();
    // Shades, drawn. No card art: the adult pictures stay unloaded.
    expect(host.querySelector('.peep-slot img')).toBeNull();
    expect(host.querySelector('.peep-slot [data-lenses]')).not.toBeNull();
    expect(host.querySelector('a[href="/terms"]').textContent).toBe('Terms');
    expect(host.querySelector('a[href="/privacy"]').textContent).toBe('Privacy');
    expect(host.textContent).toContain(DOOR_COPY.notice);
    expect(host.textContent).toContain(DOOR_COPY.intro);
  });

  it('labels each date select, describes it, and does not name it for the browser', () => {
    const { host } = render();
    expect(host.querySelector('#door-dob-label').textContent).toBe('Date of birth');
    expect(host.querySelector('[role="group"]').getAttribute('aria-labelledby')).toBe('door-dob-label');
    for (const [which, label] of [['day', 'Day'], ['month', 'Month'], ['year', 'Year']]) {
      const select = part(host, which);
      expect(select.tagName).toBe('SELECT');
      expect(host.querySelector(`label[for="door-dob-${which}"]`).textContent).toBe(label);
      expect(select.getAttribute('aria-describedby').split(' ')).toEqual(['door-print', 'door-error']);
      expect(select.hasAttribute('name')).toBe(false);
      expect(select.value).toBe('');
    }
    expect(host.querySelector('#door-print').textContent).toBe(DOOR_COPY.smallPrint);
    expect(host.querySelector('#door-error').getAttribute('role')).toBe('alert');
  });

  it('offers days 1 to 31, the twelve months, and years from this year back to 1900, newest first', () => {
    const { host } = render();
    const values = (which) => [...part(host, which).options].map((o) => o.value);
    expect(values('day')).toEqual(['', ...Array.from({ length: 31 }, (_, i) => String(i + 1))]);
    expect(values('month')).toEqual(['', ...Array.from({ length: 12 }, (_, i) => String(i + 1))]);
    const years = values('year');
    expect(years[0]).toBe('');
    expect(years[1]).toBe(String(YEAR));
    expect(years[years.length - 1]).toBe('1900');
    expect(years).toHaveLength(YEAR - 1900 + 2);
  });

  it('keeps the button disabled until day, month and year are all chosen', () => {
    const { host, calls } = render();
    armed();
    const button = host.querySelector('button[type="submit"]');
    expect(button.disabled).toBe(true);
    setSelect(part(host, 'day'), '15');
    setSelect(part(host, 'month'), '6');
    expect(button.disabled).toBe(true);
    submit(host);
    expect(calls.pass).not.toHaveBeenCalled();
    setSelect(part(host, 'year'), '1990');
    expect(button.disabled).toBe(false);
    submit(host);
    expect(calls.pass).toHaveBeenCalledTimes(1);
  });

  it('drops a day the month does not have, and handles leap years', () => {
    const { host } = render();
    const days = () => [...part(host, 'day').options].map((o) => o.value).length - 1;
    setSelect(part(host, 'day'), '31');
    setSelect(part(host, 'month'), '4');
    expect(days()).toBe(30);
    expect(part(host, 'day').value).toBe('');
    setSelect(part(host, 'day'), '29');
    setSelect(part(host, 'month'), '2');
    expect(days()).toBe(29);
    expect(part(host, 'day').value).toBe('29');
    setSelect(part(host, 'year'), '2001');
    expect(days()).toBe(28);
    expect(part(host, 'day').value).toBe('');
    setSelect(part(host, 'year'), '2000');
    expect(days()).toBe(29);
    // Choosing the year first works the same way.
    setSelect(part(host, 'day'), '29');
    setSelect(part(host, 'year'), '1900');
    expect(part(host, 'day').value).toBe('');
  });

  it('has one button, and it is glass: no brass anywhere on the door', () => {
    const { host } = render();
    expect(buttons(host)).toHaveLength(1);
    expect(buttons(host)[0].textContent).toBe(DOOR_COPY.submit);
    expect(buttons(host)[0].type).toBe('submit');
    expect(host.querySelector('.btn-glass')).not.toBeNull();
    expect(host.innerHTML).not.toContain('btn-brass');
    expect(host.innerHTML).not.toMatch(/text-brass-gradient|trim-brass/);
  });

  it('takes the focus to its heading, and sets its own title', () => {
    const { host } = render();
    act(() => { vi.advanceTimersByTime(50); });
    expect(document.activeElement).toBe(host.querySelector('h1'));
    expect(document.title).toBe(DOOR_COPY.title);
  });

  it('gives the previous title back when the door leaves', () => {
    const previous = 'Terrible Teddies — 18+ Card Battler';
    document.title = previous;
    render();
    expect(document.title).toBe(DOOR_COPY.title);
    const { host, root } = mounted[0];
    act(() => root.unmount());
    host.remove();
    mounted.shift();
    expect(document.title).toBe(previous);
  });

  // index.html's loader fades out over whatever React draws first; the door
  // is not the loader's layout, so it hands the loader off as App does.
  it('hands the loader off at once', () => {
    render();
    expect(document.getElementById('initial-loader').classList.contains('to-app')).toBe(true);
  });

  describe('a date that is not one', () => {
    it('says so, in place, for a date later this year', () => {
      const { host, calls } = render();
      armed();
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      setSelect(part(host, 'year'), String(tomorrow.getFullYear()));
      setSelect(part(host, 'month'), String(tomorrow.getMonth() + 1));
      setSelect(part(host, 'day'), String(tomorrow.getDate()));
      submit(host);
      expect(alertText(host)).toBe(DOOR_COPY.error);
      expect(field(host).getAttribute('aria-invalid')).toBe('true');
      expect(document.activeElement).toBe(field(host));
      expect(calls.pass).not.toHaveBeenCalled();
      expect(calls.decline).not.toHaveBeenCalled();
    });
  });

  describe('an adult', () => {
    it('is let in, once', () => {
      const { host, calls } = render();
      armed();
      type(field(host), ADULT);
      submit(host);
      expect(calls.pass).toHaveBeenCalledTimes(1);
      expect(calls.decline).not.toHaveBeenCalled();
    });

    it('is let in by the form submitting, whichever way it is submitted', () => {
      const { host, calls } = render();
      armed();
      type(field(host), ADULT);
      act(() => { host.querySelector('form').requestSubmit(); });
      expect(calls.pass).toHaveBeenCalledTimes(1);
    });
  });

  describe('a minor', () => {
    it('is turned away, once, and nothing lets them in', () => {
      const { host, calls } = render();
      armed();
      type(field(host), MINOR);
      submit(host);
      expect(calls.decline).toHaveBeenCalledTimes(1);
      expect(calls.pass).not.toHaveBeenCalled();
    });
  });

  describe('the date', () => {
    // Typed, compared, dropped. Nothing is stored, logged or sent.
    it('is not stored, logged or sent, whichever way the answer goes', () => {
      const secret = shifted(31);
      const dates = [secret, MINOR, still17(), TURNS_TODAY];
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const logged = ['log', 'info', 'warn', 'error', 'debug'].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
      const beacon = vi.fn();
      Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
      for (const date of dates) {
        const { host } = render();
        armed();
        type(field(host), date);
        submit(host);
        expect(field(host).value).toBe('');
      }
      const everything = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      for (const date of dates) expect(everything).not.toContain(date);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(beacon).not.toHaveBeenCalled();
      for (const spy of logged) {
        for (const args of spy.mock.calls) expect(JSON.stringify(args)).not.toContain(secret);
      }
      vi.unstubAllGlobals();
      delete navigator.sendBeacon;
    });

    it('is never submitted to the page', () => {
      const { host } = render();
      armed();
      type(field(host), ADULT);
      const e = new Event('submit', { bubbles: true, cancelable: true });
      act(() => { host.querySelector('form').dispatchEvent(e); });
      expect(e.defaultPrevented).toBe(true);
    });

    it('lets in a birthday that is today and turns away one that is tomorrow', () => {
      let { host, calls } = render();
      armed();
      type(field(host), TURNS_TODAY);
      submit(host);
      expect(calls.pass).toHaveBeenCalledTimes(1);
      expect(calls.decline).not.toHaveBeenCalled();
      ({ host, calls } = render());
      armed();
      type(field(host), still17());
      submit(host);
      expect(calls.decline).toHaveBeenCalledTimes(1);
      expect(calls.pass).not.toHaveBeenCalled();
      expect(host.querySelector('h2')).toBeNull();
    });
  });

  // The double-tap that launched the app lands on whatever the door has
  // drawn by then; for the first moments nothing on it answers.
  describe('in its first moments', () => {
    it('does not answer, and does not complain, to a tap that arrives at once', () => {
      const { host, calls } = render();
      type(field(host), ADULT);
      submit(host);
      expect(calls.pass).not.toHaveBeenCalled();
      expect(alertText(host)).toBe('');
      expect(host.querySelector('button[type="submit"]').className).toContain('pointer-events-none');
      expect(host.querySelector('form').getAttribute('data-armed')).toBe('false');
      armed();
      expect(host.querySelector('form').getAttribute('data-armed')).toBe('true');
      submit(host);
      expect(calls.pass).toHaveBeenCalledTimes(1);
    });

    it('does not take Enter in the field for an answer either', () => {
      const { host, calls } = render();
      type(field(host), ADULT);
      act(() => { host.querySelector('form').requestSubmit(); });
      expect(calls.pass).not.toHaveBeenCalled();
    });
  });

  // Chrome clicks a focused button on every auto-repeat of a held Enter.
  it('does not take a held Enter for an answer, on the button or in the field', () => {
    const { host } = render();
    expect(heldEnter(host.querySelector('button[type="submit"]'))).toBe(true);
    expect(heldEnter(field(host))).toBe(true);
  });
});

// Drawn by the static gate (DoorGate.jsx), not the door's chunk, so a turned-away
// device fetches nothing: rendered here on its own.
const renderDeclined = () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(createElement(DoorDeclined)));
  mounted.push({ host, root });
  return { host };
};

describe('the door, turning someone away', () => {
  it('is plain: one status line, the words, and nothing to press', () => {
    const { host } = renderDeclined();
    const status = host.querySelector('[role="status"]');
    expect(status.textContent).toBe(DOOR_COPY.declined);
    // No retry, no way back, no joke, no scene.
    expect(host.querySelectorAll('button, a, input, form, img, .neon, .steel-door')).toHaveLength(0);
    expect(host.textContent).toBe(DOOR_COPY.declined);
  });

  it('takes the focus and sets its own title', () => {
    const { host } = renderDeclined();
    act(() => { vi.advanceTimersByTime(50); });
    expect(document.activeElement).toBe(host.querySelector('[role="status"]'));
    expect(document.title).toBe(DOOR_COPY.declinedTitle);
  });

  it('is in the page the way the scene is, for the shell\'s sake, and hands the loader off too', () => {
    const { host } = renderDeclined();
    expect(host.querySelector('main[data-screen-root="door"]')).not.toBeNull();
    expect(document.getElementById('initial-loader').classList.contains('to-app')).toBe(true);
  });
});

describe('the door, opening', () => {
  const opening = (config) => render({ state: 'opening' }, config);
  const waitedFor = (ms) => act(() => { vi.advanceTimersByTime(ms); });

  it('hands over to the game when the swing is done', () => {
    const { host, calls } = opening();
    expect(host.querySelector('[data-door-room]').getAttribute('data-phase')).toBe('opening');
    waitedFor(OPENING_MS.full - 1);
    expect(calls.opened).not.toHaveBeenCalled();
    waitedFor(100);
    expect(calls.opened).toHaveBeenCalledTimes(1);
    waitedFor(5000);
    expect(calls.opened).toHaveBeenCalledTimes(1);
  });

  it('crossfades for 200ms under reduced motion', () => {
    const { calls } = opening({ reduced: 'always' });
    waitedFor(OPENING_MS.reduced - 1);
    expect(calls.opened).not.toHaveBeenCalled();
    waitedFor(100);
    expect(calls.opened).toHaveBeenCalledTimes(1);
  });

  // The in-game Animations switch is no ceremony at all.
  it('does not wait at all with the Animations switch off', () => {
    document.documentElement.dataset.motion = 'off';
    const { calls } = opening({ reduced: 'always' });
    waitedFor(1);
    expect(calls.opened).toHaveBeenCalledTimes(1);
  });

  // The door is leaving: nothing on it is read, reached or answered.
  it('is out of reach while it swings', () => {
    const { host } = opening();
    const stage = host.querySelector('[data-door-stage]');
    expect(stage.inert).toBe(true);
    expect(stage.getAttribute('aria-hidden')).toBe('true');
  });

  it('does not hand over if the door goes first', () => {
    const { calls } = opening();
    act(() => { mounted.pop().root.unmount(); });
    waitedFor(5000);
    expect(calls.opened).not.toHaveBeenCalled();
  });
});
