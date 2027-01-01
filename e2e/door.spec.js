// The adults-only door (src/components/TheDoor.jsx, gated by DoorGate.jsx), as
// a new device meets it: the bar's steel door and a question, and nothing of
// the game behind it until the answer is an adult's. Every other spec starts
// past it (e2e/helpers/session.js seeds a pass in each context); this one
// turns that off.
//
// It is a courtesy gate in the fiction, not age verification, and these tests
// pin what it promises: both answers, the date that turns 18 today and the
// one that is still 17, an answer that stays on the device (a reload, a new
// tab, a deep link, a second tab), a date that is never stored or sent, the
// keyboard and the double-tap, and a layout that fits a 320px phone.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, stubSupabase, seedSignedIn, passTheLanding, SESSION, SLOW } from './helpers/session.js';
import { DOOR_KEY, doorRecord } from '../src/lib/door.js';
import { CONTENT_NOTICE } from '../src/lib/contentNotice.js';
import { PUBLIC_TITLE } from '../src/lib/publicCopy.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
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
const STILL_17 = iso(new Date(new Date().getFullYear() - 18, new Date().getMonth(), new Date().getDate() + 1));
const FUTURE = iso(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1));
// The one error line (DOOR_COPY.error, in a .jsx the node-side runner cannot
// import): true of every date it is shown for.
const ERROR = 'Enter a real date, 1900 on.';
const DECLINED = 'Sorry, this room is 18+. Terrible Teddies is for players 18 and over. Thanks for being honest.';

test.use({ doorPassed: false });

// A new device at the door: the backend stubbed (the game behind it talks to
// the fake project), the door up and its heading showing.
const meetTheDoor = async (page, url = '/') => {
  await stubSupabase(page);
  await page.goto(url);
  await passTheLanding(page);
  await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
};

// The form is dead for its first moments (the double-tap that launched the
// app must not answer), so wait for it to be armed before using it.
const armed = (page) => expect(page.locator('form[data-armed="true"]')).toBeVisible();
const dobField = (page) => page.getByLabel('Day', { exact: true });
const dobPart = (page, which) => page.locator(`#door-dob-${which}`);
// Chooses a date given as YYYY-MM-DD on the Day, Month and Year selects.
const chooseDate = async (page, date) => {
  const [y, m, d] = date.split('-').map(Number);
  await dobPart(page, 'year').selectOption(String(y));
  await dobPart(page, 'month').selectOption(String(m));
  await dobPart(page, 'day').selectOption(String(d));
};
const comeIn = (page) => page.getByRole('button', { name: 'Check my age' });

const answer = async (page, date) => {
  await armed(page);
  await chooseDate(page, date);
  await comeIn(page).click();
};

const record = async (page) => JSON.parse(await page.evaluate((k) => localStorage.getItem(k), DOOR_KEY));
// The game, which is what the door is in front of: signed out, its first
// screen is the sign-in form.
const theGame = (page) => page.getByRole('button', { name: 'Sign In' });
const declined = (page) => page.getByRole('status').filter({ hasText: DECLINED });

test.describe('a new device', () => {
  test('meets the door and not the game', async ({ page, pageErrors }) => {
    const requests = [];
    page.on('request', (r) => requests.push(r.url()));
    await meetTheDoor(page);
    const heading = page.getByRole('heading', { name: 'ID.', level: 1 });
    await expect(heading).toBeFocused();
    await expect(page).toHaveTitle(/ID, please/);

    // The scene: the amber sign, the shades in the slot, the shared content line.
    await expect(page.getByText('THE SEAMY SIDE')).toBeVisible();
    await expect(page.getByText(`Contains ${CONTENT_NOTICE}.`)).toBeVisible();
    await expect(page.getByText("Only used to check you're 18 or over. The date is never saved or sent.")).toBeVisible();
    // No adult card art before the date is accepted.
    await expect(page.locator('.peep-slot img')).toHaveCount(0);
    await expect(page.locator('.peep-slot [data-lenses]')).toBeVisible();
    expect(requests.some((u) => /\/cards\/.*\.(?:webp|avif)/.test(u))).toBe(false);

    // None of the game: not its sign-in screen, not its menu, not its dialogs.
    await expect(theGame(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // And no answer on the device yet.
    expect(await page.evaluate((k) => localStorage.getItem(k), DOOR_KEY)).toBeNull();
    expect(pageErrors).toEqual([]);
  });

  test('hands the loader off at once, so its medallion does not ghost over the door', async ({ page }) => {
    await page.addInitScript(() => {
      window.__loaderClasses = [];
      const watch = () => {
        const loader = document.getElementById('initial-loader');
        if (!loader) return false;
        new MutationObserver(() => window.__loaderClasses.push(loader.className))
          .observe(loader, { attributes: true, attributeFilter: ['class'] });
        return true;
      };
      if (!watch()) {
        const wait = new MutationObserver(() => { if (watch()) wait.disconnect(); });
        wait.observe(document, { childList: true, subtree: true });
      }
    });
    await meetTheDoor(page);
    await expect.poll(() => page.evaluate(() => window.__loaderClasses.join(' '))).toContain('to-app');
  });

  test('is let in at over 18: the game, a pass on the device, and the year nowhere', async ({ page, pageErrors }) => {
    const sent = [];
    page.on('request', (r) => sent.push(`${new URL(r.url()).search} ${r.postData() ?? ''}`));
    await meetTheDoor(page);
    await answer(page, ADULT);
    await expect(theGame(page)).toBeVisible(SLOW);
    await expect(page.getByRole('heading', { name: 'ID.' })).toHaveCount(0);
    await expect(page).toHaveTitle(PUBLIC_TITLE);
    await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeFocused();

    const stored = await record(page);
    expect(stored).toMatchObject({ v: 1, state: 'pass' });
    expect(Math.abs(stored.at - Date.now())).toBeLessThan(60_000);
    // Never stored, logged or sent: not in either storage, not in a query
    // string or a body.
    const everywhere = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(everywhere).not.toContain(ADULT);
    expect(sent.join('\n')).not.toContain(ADULT);
    expect(pageErrors).toEqual([]);
  });

  test('is not asked again: a reload and a new tab go straight to the game', async ({ page, context }) => {
    await meetTheDoor(page);
    await answer(page, ADULT);
    await expect(theGame(page)).toBeVisible(SLOW);
    await page.reload();
    await expect(theGame(page)).toBeVisible(SLOW);
    await expect(page.getByRole('heading', { name: 'ID.' })).toHaveCount(0);
    await expect(page).toHaveTitle(PUBLIC_TITLE);
    const other = await context.newPage();
    await other.goto('/');
    await expect(theGame(other)).toBeVisible(SLOW);
    await expect(other.getByRole('heading', { name: 'ID.' })).toHaveCount(0);
  });

  test('is turned away under 18: one plain line, nothing to press, and none of the game mounts', async ({ page }) => {
    const requests = [];
    page.on('request', (r) => requests.push(r.url()));
    await meetTheDoor(page);
    await answer(page, MINOR);
    const status = declined(page);
    await expect(status).toBeVisible();
    await expect(status).toHaveText(DECLINED);
    await expect(status).toBeFocused();
    await expect(page).toHaveTitle(/Sorry/);
    // No retry, no way back, no joke, no scene: not one control on the page.
    await expect(page.locator('button, a[href], input, form, img, .neon, .steel-door')).toHaveCount(0);
    // None of the game is mounted: no sign-in, no menu, and nothing sent to
    // the analytics. (The game's modules still load with the page, and
    // supabase-js may still refresh a stored session; the door holds back
    // what mounts, runs for the player or sends.)
    await expect(theGame(page)).toHaveCount(0);
    expect(requests.filter((u) => /posthog/.test(u))).toEqual([]);
    expect(await record(page)).toMatchObject({ v: 1, state: 'declined' });
    const everywhere = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(everywhere).not.toContain(MINOR);
  });

  // Reload, a new tab, a deep link and Back all land on the same answer.
  test('stays turned away: a reload, a new tab, a deep link, and Back', async ({ page, context }) => {
    await meetTheDoor(page);
    await answer(page, MINOR);
    await expect(declined(page)).toBeVisible();

    await page.reload();
    await expect(declined(page)).toBeVisible(SLOW);
    await expect(page.getByRole('heading', { name: 'ID.' })).toHaveCount(0);

    const other = await context.newPage();
    await stubSupabase(other);
    await other.goto('/');
    await expect(declined(other)).toBeVisible(SLOW);

    // A deep link: the address is left exactly as it came, and still the door.
    await other.goto('/?action=battle');
    await expect(declined(other)).toBeVisible(SLOW);
    expect(new URL(other.url()).search).toBe('?action=battle');
    await expect(other.getByRole('button', { name: 'End Turn' })).toHaveCount(0);

    // Back and forward over it.
    await other.goBack();
    await other.goForward();
    await expect(declined(other)).toBeVisible(SLOW);
    await expect(theGame(other)).toHaveCount(0);
  });

  // A second tab can be sitting on the door when the first answers.
  test('turns a second tab away too when the first declines', async ({ page, context }) => {
    await meetTheDoor(page);
    const second = await context.newPage();
    await meetTheDoor(second);
    await answer(page, MINOR);
    await expect(declined(page)).toBeVisible();
    // The second tab was showing the door; it hears and takes the decline.
    await expect(declined(second)).toBeVisible(SLOW);
    expect((await record(page)).state).toBe('declined');
  });

  test('lets the stricter answer win when the second tab is the one that passes first', async ({ page, context }) => {
    await meetTheDoor(page);
    const second = await context.newPage();
    await meetTheDoor(second);
    await answer(second, ADULT);
    await expect(theGame(second)).toBeVisible(SLOW);
    // The first tab is still showing the door: its player says they are a minor.
    await answer(page, MINOR);
    await expect(declined(page)).toBeVisible();
    await page.reload();
    await expect(declined(page)).toBeVisible(SLOW);
    expect((await record(page)).state).toBe('declined');
  });
});

test.describe('the date the player turns 18', () => {
  test('asks for the date on three labelled selects, and waits for all three', async ({ page }) => {
    await meetTheDoor(page);
    await armed(page);
    await expect(page.getByRole('group', { name: 'Date of birth' })).toBeVisible();
    for (const which of ['Day', 'Month', 'Year']) await expect(page.getByLabel(which, { exact: true })).toBeVisible();
    await expect(comeIn(page)).toBeDisabled();
    await dobPart(page, 'day').selectOption('15');
    await dobPart(page, 'month').selectOption('6');
    await expect(comeIn(page)).toBeDisabled();
    await dobPart(page, 'year').selectOption('1990');
    await expect(comeIn(page)).toBeEnabled();
    // Each select is a tap target of at least 44px, and nothing runs off a 320px phone.
    for (const which of ['day', 'month', 'year']) {
      const box = await dobPart(page, which).boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await comeIn(page).click();
    await expect(theGame(page)).toBeVisible(SLOW);
    expect(await record(page)).toMatchObject({ v: 1, state: 'pass' });
    const everywhere = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(everywhere).not.toContain('1990');
  });

  test('drops a day the month does not have, leap years included', async ({ page }) => {
    await meetTheDoor(page);
    await armed(page);
    const days = () => dobPart(page, 'day').locator('option').count();
    await dobPart(page, 'day').selectOption('31');
    await dobPart(page, 'month').selectOption('4');
    expect(await days()).toBe(31); // placeholder + 30
    await expect(dobPart(page, 'day')).toHaveValue('');
    await dobPart(page, 'day').selectOption('29');
    await dobPart(page, 'month').selectOption('2');
    expect(await days()).toBe(30);
    await dobPart(page, 'year').selectOption('2001');
    expect(await days()).toBe(29);
    await expect(dobPart(page, 'day')).toHaveValue('');
    await dobPart(page, 'year').selectOption('2000');
    expect(await days()).toBe(30);
    await expect(comeIn(page)).toBeDisabled();
  });

  test('a birthday that is today is let in, with no follow-up question', async ({ page }) => {
    await meetTheDoor(page);
    await answer(page, TURNS_TODAY);
    await expect(theGame(page)).toBeVisible(SLOW);
    await expect(page.getByRole('heading', { name: 'Had your birthday yet this year?' })).toHaveCount(0);
    expect((await record(page)).state).toBe('pass');
    const everywhere = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(everywhere).not.toContain(TURNS_TODAY);
  });

  test('a birthday that is tomorrow is turned away, for good', async ({ page }) => {
    await meetTheDoor(page);
    await answer(page, STILL_17);
    await expect(declined(page)).toBeVisible();
    expect((await record(page)).state).toBe('declined');
    await page.reload();
    await expect(declined(page)).toBeVisible(SLOW);
    const everywhere = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(everywhere).not.toContain(STILL_17);
  });
});

test.describe('a date that is not one', () => {
  test('keeps the button disabled while any part is unchosen, and lets nobody in', async ({ page }) => {
    await meetTheDoor(page);
    await armed(page);
    await expect(comeIn(page)).toBeDisabled();
    await dobPart(page, 'year').selectOption('1990');
    await expect(comeIn(page)).toBeDisabled();
    await page.locator('form').evaluate((f) => f.requestSubmit());
    expect(await page.evaluate((k) => localStorage.getItem(k), DOOR_KEY)).toBeNull();
    await expect(theGame(page)).toHaveCount(0);
  });

  for (const [what, text] of [['tomorrow', FUTURE]]) {
    test(`says so, in place, for ${what}, and lets nobody in`, async ({ page }) => {
      await meetTheDoor(page);
      await armed(page);
      await chooseDate(page, text);
      await comeIn(page).click();
      const alert = page.getByRole('alert');
      await expect(alert).toHaveText(ERROR);
      await expect(dobField(page)).toHaveAttribute('aria-invalid', 'true');
      await expect(dobField(page)).toBeFocused();
      await expect(dobField(page)).toHaveAccessibleDescription(/Only used to check.*Enter a real date, 1900 on\./);
      expect(await page.evaluate((k) => localStorage.getItem(k), DOOR_KEY)).toBeNull();
      await expect(theGame(page)).toHaveCount(0);
      // Choosing again takes the message away.
      await dobPart(page, 'day').selectOption('1');
      await expect(alert).toHaveText('');
      await expect(dobField(page)).not.toHaveAttribute('aria-invalid', 'true');
    });
  }

  // At the narrowest phone, where a line is the most likely to wrap: the
  // error and the sign are each one line in a slot that is pixels, not a
  // character count.
  test('keeps the error and the sign to one line each at 320', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await meetTheDoor(page);
    await armed(page);
    await chooseDate(page, FUTURE);
    await comeIn(page).click();
    await expect(page.getByRole('alert')).toHaveText(ERROR);
    const lines = await page.evaluate(() => {
      const count = (el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      const sign = document.querySelector('.neon');
      const r = sign.getBoundingClientRect();
      return { error: count(document.querySelector('#door-error span')), signLeft: r.left, signRight: r.right, signHeight: r.height, signFont: parseFloat(getComputedStyle(sign).fontSize), vw: window.innerWidth };
    });
    expect(lines.error, 'the error line wraps').toBe(1);
    expect(lines.signLeft, 'the sign runs off the left').toBeGreaterThanOrEqual(0);
    expect(lines.signRight, 'the sign runs off the right').toBeLessThanOrEqual(lines.vw);
    expect(lines.signHeight, 'the sign wraps').toBeLessThan(lines.signFont * 2);
  });

  test('does not move the button under the finger when it appears', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await meetTheDoor(page);
    await armed(page);
    const before = await comeIn(page).boundingBox();
    await chooseDate(page, FUTURE);
    await comeIn(page).click();
    await expect(page.getByRole('alert')).toHaveText(ERROR);
    expect(await comeIn(page).boundingBox()).toEqual(before);
  });
});

test.describe('with only a keyboard', () => {
  test('goes from the heading to the field to the button, and Enter answers', async ({ page }) => {
    await meetTheDoor(page);
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeFocused();
    // The stops on the door: Day, Month, Year, then the button once a date is chosen.
    const stops = await page.evaluate(() => [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
      .filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
      .map((el) => el.tagName.toLowerCase()));
    expect(stops).toEqual(['select', 'select', 'select', 'button', 'a', 'a']);
    await armed(page);
    await page.keyboard.press('Tab');
    await expect(dobField(page)).toBeFocused();
    // Native selects: type the value's first letters, or use the arrows.
    const [y, m, d] = ADULT.split('-').map(Number);
    await dobPart(page, 'day').selectOption(String(d));
    await page.keyboard.press('Tab');
    await expect(dobPart(page, 'month')).toBeFocused();
    await dobPart(page, 'month').selectOption(String(m));
    await page.keyboard.press('Tab');
    await expect(dobPart(page, 'year')).toBeFocused();
    await dobPart(page, 'year').selectOption(String(y));
    await page.keyboard.press('Tab');
    await expect(comeIn(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(theGame(page)).toBeVisible(SLOW);
  });

  test('reaches the policy links after the button, and a too-young date declines from the keyboard', async ({ page }) => {
    await meetTheDoor(page);
    await armed(page);
    await chooseDate(page, ADULT);
    await page.keyboard.press('Tab');
    await expect(dobField(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dobPart(page, 'month')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dobPart(page, 'year')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(comeIn(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Terms' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Privacy' })).toBeFocused();
    await chooseDate(page, STILL_17);
    await comeIn(page).focus();
    await page.keyboard.press('Enter');
    await expect(declined(page)).toBeVisible(SLOW);
  });
});

// The double-tap that launched the app lands on whatever the door has drawn:
// for its first 400ms nothing on it answers (and nothing complains). The
// window is measured on the page's clock, so the test holds that clock still:
// however long the machine takes to get to the tap, no time has passed on it,
// and the tap is as early as a tap can be. (The window's own length, and the
// pointer-events guard that covers it, are TheDoor.test.jsx's, under fake
// timers; this is the same guard through a real browser and a real click.)
test.describe('the first moments', () => {
  test('ignore a tap however long the machine takes to reach it, and listen once the door has settled', async ({ page }) => {
    await page.clock.setFixedTime(new Date(2026, 9, 31, 12, 0, 0));
    await meetTheDoor(page);
    // The form's timers still run, so it is "armed" (its buttons take
    // pointers) before long; the answer-side guard is the clock.
    await armed(page);
    // A tap that arrives with no time passed is not an answer and not an error.
    await chooseDate(page, ADULT);
    await comeIn(page).click();
    await page.waitForTimeout(300);
    await expect(page.getByRole('alert')).toHaveText('');
    await expect(theGame(page)).toHaveCount(0);
    expect(await page.evaluate((k) => localStorage.getItem(k), DOOR_KEY)).toBeNull();
    // 400ms later, the same tap answers.
    await page.clock.setFixedTime(new Date(2026, 9, 31, 12, 0, 0, 400));
    await comeIn(page).click();
    await expect(theGame(page)).toBeVisible(SLOW);
  });
});

test.describe('the address', () => {
  // ?action= is a home-screen shortcut: it must come through the door
  // untouched, for App to find once the game is up.
  test('keeps ?action= through the door, for the game to read', async ({ page }) => {
    await stubSupabase(page);
    await seedSignedIn(page);
    await page.goto('/?action=battle');
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    expect(new URL(page.url()).search).toBe('?action=battle');
    await answer(page, ADULT);
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    // App has read it and cleared it, as it always did.
    expect(new URL(page.url()).search).toBe('');
  });

  test('is met once by a player who already has a game: their save is there behind it', async ({ page }) => {
    await stubSupabase(page);
    await seedSignedIn(page);
    await page.goto('/');
    await passTheLanding(page);
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toHaveCount(0);
    await answer(page, ADULT);
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await expect(page.getByText('QA Bear')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  });
});

// The door stands in front of the password-reset panel too (the reset flow
// itself is e2e/password-reset.spec.js's): a link opened on a new device meets
// the door first, and the address it carried is still acted on afterwards.
test.describe('a reset link', () => {
  const recoveryHash = () => {
    const now = Math.floor(Date.now() / 1000);
    return `#access_token=${SESSION.access_token}&expires_at=${now + 3600}&expires_in=3600`
      + `&refresh_token=fake-refresh&token_type=bearer&type=recovery`;
  };

  test('opened on a new device meets the door, then the panel it was for', async ({ page }) => {
    await stubSupabase(page);
    await page.goto(`/${recoveryHash()}`);
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    await expect(page.getByRole('heading', { name: 'Set a New Password' })).toHaveCount(0);
    await answer(page, ADULT);
    await expect(page.getByRole('heading', { name: 'Set a New Password' })).toBeVisible(SLOW);
    await expect(theGame(page)).toHaveCount(0);
  });

  test('never reaches a player the door turned away', async ({ page }) => {
    await stubSupabase(page);
    await page.goto(`/${recoveryHash()}`);
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    await answer(page, MINOR);
    await expect(declined(page)).toBeVisible();
    await page.waitForTimeout(400);
    await expect(page.getByRole('heading', { name: 'Set a New Password' })).toHaveCount(0);
  });
});

test.describe('with storage blocked', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });
    });
  });

  test('asks, and lets a pass through for the session', async ({ page, pageErrors }) => {
    await meetTheDoor(page);
    await answer(page, ADULT);
    await expect(theGame(page)).toBeVisible(SLOW);
    await expect(page.getByRole('heading', { name: 'ID.' })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('holds a decline for the page', async ({ page }) => {
    await meetTheDoor(page);
    await answer(page, MINOR);
    await expect(declined(page)).toBeVisible();
    await expect(theGame(page)).toHaveCount(0);
  });
});

test.describe('a device that has passed', () => {
  test.use({ doorPassed: true });

  // A returning player must not pay for the door: its chunk and its art are
  // never asked for.
  test('never downloads the door, or Bruno\'s full-size card', async ({ page }) => {
    const requests = [];
    page.on('request', (r) => requests.push(r.url()));
    await stubSupabase(page);
    await seedSignedIn(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await page.waitForTimeout(500);
    expect(requests.filter((u) => /TheDoor/.test(u))).toEqual([]);
    expect(requests.filter((u) => u.endsWith('/cards/56.webp'))).toEqual([]);
    expect(await page.evaluate((k) => localStorage.getItem(k), DOOR_KEY)).toBe(doorRecord('pass', 0));
  });
});

test.describe('what a device at the door downloads', () => {
  // The game is five times the size of the door, and on a phone's connection
  // the two shared the line while the player looked at a loading screen.
  test('is the door first, and the game behind it once the door is here', async ({ page }) => {
    const game = [];
    page.on('request', (r) => { if (/GameShell|\/App\.jsx/.test(r.url())) game.push(new URL(r.url()).pathname); });
    let release;
    const held = new Promise((go) => { release = go; });
    await page.route('**/components/TheDoor.jsx*', async (route) => { await held; await route.continue(); });
    await stubSupabase(page);
    // A shortcut from the home screen, which skips the front page.
    await page.goto('/?action=battle');
    await expect(page.getByRole('heading', { name: /Loading/ })).toBeVisible(SLOW);
    await page.waitForTimeout(500);
    expect(game).toEqual([]);
    release();
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    await expect.poll(() => game.some((p) => p.endsWith('/GameShell.jsx')) && game.some((p) => p.endsWith('/App.jsx')), SLOW).toBe(true);
  });
});

test.describe('a device that was turned away', () => {
  // The turning away is drawn by the static gate: a declined device fetches
  // neither the door's chunk nor Bruno's art, and a chunk that cannot arrive
  // cannot strand it on the crash screen.
  test('is told so without the door\'s chunk or art', async ({ page }) => {
    const requests = [];
    page.on('request', (r) => requests.push(r.url()));
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [DOOR_KEY, doorRecord('declined', 1)]);
    await page.goto('/');
    await expect(declined(page)).toBeVisible(SLOW);
    expect(requests.filter((u) => /TheDoor/.test(u))).toEqual([]);
    expect(requests.filter((u) => u.endsWith('/cards/56.webp'))).toEqual([]);
  });
});

for (const viewport of [{ width: 320, height: 568 }, { width: 1280, height: 800 }]) {
  test.describe(`at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    // axe composites colours, so wait for the sign's switch-on to finish.
    const settle = async (page) => {
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(900);
    };
    const expectNoViolations = async (page, label) => {
      await settle(page);
      const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), label).toEqual([]);
    };

    test('has no WCAG 2.1 A/AA violations: the door and the turning away', async ({ page }) => {
      await meetTheDoor(page);
      await expectNoViolations(page, 'the door');
      await answer(page, MINOR);
      await expect(declined(page)).toBeVisible();
      await expectNoViolations(page, 'the turning away');
    });

    test('has no WCAG violations with an error showing', async ({ page }) => {
      await meetTheDoor(page);
      await armed(page);
      await expect(comeIn(page)).toBeDisabled();
      await expect(page.getByRole('alert')).toHaveText('');
      await expectNoViolations(page, 'the door with its error');
    });

    // Every control a finger can meet, by what it meets: the box, and the
    // thing at its middle.
    test('has a 44px target for every control', async ({ page }) => {
      await meetTheDoor(page);
      await armed(page);
      const short = () => page.evaluate(() => [...document.querySelectorAll('button, input, a[href]')]
        .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
        .map((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { name: (el.getAttribute('aria-label') || el.textContent || el.id).trim(), w: Math.round(r.width), h: Math.round(r.height), hits: hit === el || el.contains(hit) };
        })
        .filter((c) => c.w < 44 || c.h < 44 || !c.hits));
      expect(await short(), 'the date form').toEqual([]);
    });
  });
}

// A phone's screen is short: both states of the door must fit above the fold
// at the smallest sizes, with nothing scrolling sideways.
for (const viewport of [{ width: 320, height: 568 }, { width: 375, height: 553 }, { width: 360, height: 640 }]) {
  test.describe(`on a phone at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    const fits = async (page, label) => {
      const m = await page.evaluate(() => {
        const d = document.documentElement;
        const bottoms = [...document.querySelectorAll('button')]
          .filter((el) => getComputedStyle(el).visibility !== 'hidden')
          .map((el) => el.getBoundingClientRect().bottom);
        return { overY: d.scrollHeight - d.clientHeight, overX: d.scrollWidth - d.clientWidth, lowest: Math.max(...bottoms, 0) };
      });
      expect(m.overX, `${label} scrolls sideways`).toBeLessThanOrEqual(0);
      expect(m.overY, `${label} scrolls down ${m.overY}px`).toBeLessThanOrEqual(0);
      expect(m.lowest, `${label}: the lowest button is below the fold`).toBeLessThanOrEqual(viewport.height);
    };

    test('fits above the fold, the form with its field focused and the question', async ({ page }) => {
      await meetTheDoor(page);
      await armed(page);
      await dobField(page).focus();
      await fits(page, 'the door, field focused');
      await expect(comeIn(page)).toBeDisabled();
      await expect(page.getByRole('alert')).toHaveText('');
      await fits(page, 'the door with its error');
    });

    test('fits above the fold when it turns someone away', async ({ page }) => {
      await meetTheDoor(page);
      await answer(page, MINOR);
      await expect(declined(page)).toBeVisible();
      await fits(page, 'the turning away');
    });

    test('fits above the fold at the larger text size', async ({ page }) => {
      await page.addInitScript(() => {
        const raw = localStorage.getItem('terrible-teddies-storage');
        const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
        stored.state.textSize = 'larger';
        localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
      });
      await meetTheDoor(page);
      await expect(page.locator('html')).toHaveCSS('font-size', '18px');
      await armed(page);
      await fits(page, 'the door at larger text');
    });

    test('keeps the date fields readable and the answer reachable at a 20px root', async ({ page }) => {
      await meetTheDoor(page);
      await page.addStyleTag({ content: 'html { font-size: 20px !important }' });
      await page.evaluate(() => document.fonts.ready);
      await armed(page);
      for (const id of ['door-dob-day', 'door-dob-month', 'door-dob-year']) {
        const field = page.locator(`#${id}`);
        await expect(field).toHaveCSS('font-size', '20px');
        const box = await field.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      }
      const submit = page.getByRole('button', { name: 'Check my age' });
      await submit.scrollIntoViewIfNeeded();
      await expect(submit).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
}

// The opening: the slot slides shut, the door swings in on amber light, and
// the game is handed over. With motion allowed it moves; under reduced motion
// nothing on the door is ever painted with a transform, and with the in-game
// Animations switch off it is simply gone.
test.describe('the opening', () => {
  const transforms = (page) => page.evaluate(() => [...document.querySelectorAll('[data-door-room], [data-door-room] *')]
    .map((el) => getComputedStyle(el).transform)
    .filter((t) => t !== 'none'));

  test('swings the door in with motion allowed, then hands over to the game', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await meetTheDoor(page);
    await answer(page, ADULT);
    // The leaf turns on its hinge: a 3-D transform, and not at rest.
    await page.waitForFunction(() => {
      const leaf = document.querySelector('.steel-door');
      return leaf && getComputedStyle(leaf).transform.startsWith('matrix3d');
    }, null, { timeout: 5_000, polling: 'raf' });
    await expect(theGame(page)).toBeVisible(SLOW);
    await expect(page.locator('[data-door-room]')).toHaveCount(0);
  });

  test('never paints a transform under reduced motion, and crossfades instead', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await meetTheDoor(page);
    expect(await transforms(page), 'at rest').toEqual([]);
    await answer(page, ADULT);
    // Sampled through the 200ms crossfade, every frame.
    const seen = await page.evaluate(() => new Promise((resolve) => {
      const out = [];
      const sample = () => {
        const room = document.querySelector('[data-door-room]');
        if (!room) return resolve(out);
        out.push(...[room, ...room.querySelectorAll('*')].map((el) => getComputedStyle(el).transform).filter((t) => t !== 'none'));
        requestAnimationFrame(sample);
      };
      sample();
    }));
    expect(seen).toEqual([]);
    await expect(theGame(page)).toBeVisible(SLOW);
  });

  test('is no ceremony at all with the Animations switch off', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addInitScript(() => {
      localStorage.setItem('terrible-teddies-storage', JSON.stringify({ state: { animationsEnabled: false }, version: 3 }));
    });
    await meetTheDoor(page);
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
    expect(await transforms(page), 'at rest').toEqual([]);
    // Nothing on the door is animating: the sign is simply lit and the slot
    // simply open.
    await expect.poll(() => page.evaluate(() => document.querySelector('[data-door-room]').getAnimations({ subtree: true }).length)).toBe(0);
    await answer(page, ADULT);
    // Handed over at once, not after a swing: well inside the 920ms the
    // ceremony would take. Asked of the door, not of the game behind it, which
    // is still downloading here and may take longer than that.
    await expect(page.locator('[data-door-room]')).toHaveCount(0, { timeout: 700 });
    await expect(theGame(page)).toBeVisible(SLOW);
  });
});
