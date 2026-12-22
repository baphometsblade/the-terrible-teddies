// The way in, after the age door: the cast in words, the live season from
// the server, and hands with Chuck before an account exists. On a new device
// the hand is the brass button. The hand writes the local save. Leaving it
// asks for the sign-up that keeps the tab, which then leads the screen, with
// another hand beside it.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, stubSupabase, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';
import { NAUGHTY_LIST_SEASON } from '../src/data/naughtyList.js';
import { PRACTICE, practiceResult } from '../src/lib/practice.js';
import { PUBLIC_TITLE } from '../src/lib/publicCopy.js';
import { SCREEN_TITLES } from '../src/lib/pageTitle.js';
import { floorClock } from '../src/lib/seasonFloorCopy.js';

const SERVER_NOW = '2026-12-03T00:00:00.000Z';
const ACTIVE = {
  server_now: SERVER_NOW,
  seasons: [{ ...NAUGHTY_LIST_SEASON, status: 'active' }],
};
const VIEWPORTS = [
  { width: 1280, height: 800, name: 'desktop' },
  { width: 390, height: 844, name: 'phone' },
  { width: 320, height: 568, name: 'narrow' },
];

const settle = async (page) => {
  await page.waitForFunction(
    () => document.getAnimations().every((animation) => animation.playState !== 'running'),
    null,
    { timeout: 5_000 },
  ).catch(() => {});
  await page.waitForTimeout(400);
};

const axe = async (page) => {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
};

test.beforeEach(async ({ page }) => {
  await stubSupabase(page);
  await page.route('**/rest/v1/rpc/open_card_pack**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(ACTIVE),
  }));
});

test('a fresh device can sit one hand, then is asked to keep the tab', async ({ page, pageErrors }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize(VIEWPORTS[0]);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
  await expect(page).toHaveTitle(PUBLIC_TITLE);
  await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeFocused();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.reload();
    const signIn = page.getByRole('button', { name: 'Sign In' });
    await expect(signIn).toBeVisible(SLOW);
    const tease = page.locator('[data-season-tease="active"]');
    await expect(tease).toBeVisible(SLOW);
    await expect(tease).toContainText('The Naughty List');
    await expect(tease).toContainText(floorClock('34d 14h'));
    await expect(tease).not.toContainText('odds');
    const cast = page.getByText('Mama Mauls · The Godfluffer · Duke of Dumpsterfire');
    // Desktop draws the fan instead. A 320x568 screen keeps the names for
    // assistive tech and spends the pixels on Sign In.
    if (viewport.width >= 1024 || viewport.height <= 640) await expect(cast).toBeAttached();
    else await expect(cast).toBeVisible();
    const offer = page.getByRole('button', { name: PRACTICE.offer });
    await expect(offer).toBeVisible();
    await expect(page.getByText(PRACTICE.offerNote)).toBeVisible();
    // A new device: the hand is the one brass button, and Sign In is glass
    // (still first, still the form's submit).
    await expect(offer).toHaveClass(/\bbtn-brass\b/);
    await expect(signIn).toHaveClass(/\bbtn-glass\b/);
    await expect(signIn).toHaveAttribute('type', 'submit');
    await expect(page.getByRole('button', { name: 'Sign Up' })).toHaveClass(/\bbtn-glass\b/);
    await settle(page);

    const signInBox = await signIn.boundingBox();
    expect(signInBox.y, `Sign In starts above the screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
    expect(signInBox.y + signInBox.height, `Sign In is below the fold at ${viewport.width}`).toBeLessThanOrEqual(viewport.height);
    const offerBox = await offer.boundingBox();
    expect(offerBox.height).toBeGreaterThanOrEqual(44);
    expect(offerBox.width).toBeGreaterThanOrEqual(44);
    // At 320x568 the buttons stack, and the hand sits under Sign Up, past
    // the fold; Sign In is the one held above it there.
    if (viewport.name !== 'narrow') {
      expect(offerBox.y, `the hand starts above the screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
      expect(offerBox.y + offerBox.height, `the hand is below the fold at ${viewport.width}`).toBeLessThanOrEqual(viewport.height);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `sideways scroll at ${viewport.width}`).toBeLessThanOrEqual(1);
    await axe(page);
    await page.screenshot({ path: artifactPath(testInfo, 'practice-hand', `signin-${viewport.name}.png`), fullPage: true });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: PRACTICE.offer }).click();
  await expect(page.getByRole('heading', { name: 'Practice battle against Chuck' })).toBeVisible(SLOW);
  await expect(page.locator('[data-practice]')).toHaveText(PRACTICE.chip);
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await expect(page).toHaveTitle(SCREEN_TITLES.game);
  // The opening hand is kept before the coach speaks. A click that removes
  // its own button makes Playwright retry until the test clock runs out, so
  // dispatch the click and then wait for the tip.
  const keep = page.getByRole('button', { name: 'Keep hand' });
  if (await keep.isVisible().catch(() => false)) await keep.dispatchEvent('click');
  await expect(page.locator('[data-first-fight]')).toBeVisible();
  await settle(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible();
    await settle(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `the table runs off at ${viewport.width}`).toBeLessThanOrEqual(1);
    const covered = await page.evaluate(() => {
      const tip = document.querySelector('[data-first-fight]');
      if (!tip) return -1;
      const tipBox = tip.getBoundingClientRect();
      const cards = [...document.querySelectorAll('[data-hand-id]')];
      const hits = cards.filter((card) => {
        const r = card.getBoundingClientRect();
        const overlapX = Math.min(tipBox.right, r.right) - Math.max(tipBox.left, r.left);
        const overlapY = Math.min(tipBox.bottom, r.bottom) - Math.max(tipBox.top, r.top);
        if (overlapX > 0.5 && overlapY > 0.5) return true;
        const points = [
          [r.left + r.width / 2, r.top + Math.min(8, r.height / 2)],
          [r.left + r.width / 2, r.top + r.height / 2],
        ];
        return points.some(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          return hit && (hit === tip || tip.contains(hit));
        });
      });
      return hits.length;
    });
    expect(covered, `the coach covers cards at ${viewport.width}x${viewport.height}`).toBe(0);
    await axe(page);
    await page.screenshot({ path: artifactPath(testInfo, 'practice-hand', `table-${viewport.name}.png`) });
    if (viewport.name === 'phone') await page.screenshot({ path: artifactPath(testInfo, 'practice-hand', 'coach-phone.png') });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Concede' }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
  const result = page.getByRole('dialog', { name: 'Defeat' });
  await expect(result).toBeVisible(SLOW);
  await expect(result.getByRole('button', { name: PRACTICE.keep })).toBeVisible();
  // A new save holds one pack, and the line names it.
  await expect(result.getByText(practiceResult(1))).toBeVisible();
  await expect(result.getByRole('button', { name: 'Visit Shop' })).toHaveCount(0);
  await settle(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const keep = result.getByRole('button', { name: PRACTICE.keep });
    await expect(keep).toBeVisible();
    await keep.scrollIntoViewIfNeeded();
    await settle(page);
    const keepBox = await keep.boundingBox();
    expect(keepBox.y, `the sign-up is above the screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
    expect(keepBox.y + keepBox.height, `the sign-up is below the fold at ${viewport.width}`).toBeLessThanOrEqual(viewport.height);
    await axe(page);
    await page.screenshot({ path: artifactPath(testInfo, 'practice-hand', `result-${viewport.name}.png`) });
  }

  await result.getByRole('button', { name: PRACTICE.keep }).click();
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
  await expect(page.getByText(PRACTICE.kept)).toBeVisible();
  // A hand was played here: the sign-up that keeps it leads, the focus is in
  // the field it needs first, and another hand is still on offer.
  const again = page.getByRole('button', { name: PRACTICE.again });
  await expect(again).toBeVisible();
  await expect(again).toHaveClass(/\bbtn-glass\b/);
  await expect(page.getByRole('button', { name: 'Sign Up' })).toHaveClass(/\bbtn-brass\b/);
  await expect(page.getByRole('button', { name: 'Sign In' })).toHaveClass(/\bbtn-glass\b/);
  // Enter follows the brass: Sign Up is the form's submit here.
  await expect(page.getByRole('button', { name: 'Sign Up' })).toHaveAttribute('type', 'submit');
  await expect(page.getByRole('button', { name: 'Sign In' })).toHaveAttribute('type', 'button');
  await expect(page.getByLabel('Email')).toBeFocused();
  // The empty field says where the hand went, for a screen reader landing in it.
  await expect(page.getByLabel('Email')).toHaveAccessibleDescription(PRACTICE.kept);
  await expect(page.getByRole('button', { name: PRACTICE.offer })).toHaveCount(0);
  await axe(page);

  // Another hand is another hand: dealt, conceded, and back to the form.
  await again.click();
  await expect(page.getByRole('heading', { name: 'Practice battle against Chuck' })).toBeVisible(SLOW);
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Concede' }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
  const second = page.getByRole('dialog', { name: 'Defeat' });
  await expect(second).toBeVisible(SLOW);
  await second.getByRole('button', { name: PRACTICE.keep }).click();
  await expect(page.getByRole('button', { name: PRACTICE.again })).toBeVisible(SLOW);
  await expect(page.getByLabel('Email')).toBeFocused();

  expect(pageErrors, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`).toEqual([]);
});

test('a device that already belongs to an account is not offered a practice hand', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('terrible-teddies-storage', JSON.stringify({
      state: { ownerUserId: '11111111-1111-4111-8111-111111111111' },
      version: 3,
    }));
  });
  await page.goto('/');
  const signIn = page.getByRole('button', { name: 'Sign In' });
  await expect(signIn).toBeVisible(SLOW);
  await expect(page.getByRole('button', { name: PRACTICE.offer })).toHaveCount(0);
  await expect(page.getByText(PRACTICE.kept)).toHaveCount(0);
  // A returning player sees the screen as it was: Sign In is the brass
  // button and the form's submit.
  await expect(signIn).toHaveClass(/\bbtn-brass\b/);
  await expect(signIn).toHaveAttribute('type', 'submit');
  await expect(page.getByRole('button', { name: 'Sign Up' })).toHaveClass(/\bbtn-glass\b/);
});

// The cookie bar is fixed to the bottom edge, and a new device meets it on
// this very screen (every other spec starts with the choice made). The page
// scrolls the hand and Sign Up clear of it, at every size index.css's rule
// was measured at.
test.describe('with the cookie bar up', () => {
  test.use({ consentGranted: false });

  for (const viewport of VIEWPORTS) {
    test(`the hand and Sign Up scroll clear of the bar at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/');
      await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
      const bar = page.locator('#consent-note');
      await expect(bar).toBeVisible(SLOW);
      await expect(page.locator('html')).toHaveAttribute('data-consent', 'open');
      await settle(page);
      // A button still under the bar has to be reachable: the page scrolls,
      // and the frame's padding lets that scroll lift it clear (below).
      // The frame ends where the bar starts and scrolls inside itself, so a
      // button whose box runs past the frame is clipped, not under the bar.
      const frame = page.locator('.auth-frame');
      const reach = await frame.evaluate((f) => ({ bottom: Math.round(f.getBoundingClientRect().bottom), barTop: Math.round(document.getElementById('consent-note').closest('div.fixed').getBoundingClientRect().top) }));
      expect(reach.bottom, 'the frame runs under the bar').toBeLessThanOrEqual(reach.barTop + 1);
      await frame.evaluate((f) => f.scrollTo(0, f.scrollHeight));
      await settle(page);
      const hits = await page.evaluate((names) => names.map((name) => {
        const button = [...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === name);
        if (!button) return `${name}: missing`;
        const r = button.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit && (hit === button || button.contains(hit)) ? `${name}: clear` : `${name}: covered by ${hit?.outerHTML.slice(0, 80) ?? 'nothing'}`;
      }), [PRACTICE.offer, 'Sign Up']);
      expect(hits).toEqual([`${PRACTICE.offer}: clear`, 'Sign Up: clear']);
      await axe(page);
    });
  }
});

// On a short phone the card is taller than the room above the bar. The
// frame now ends where the bar starts and scrolls inside itself, so no
// input or button is painted under the bar, on the first view or after.
test.describe('with the cookie bar up on a short phone', () => {
  test.use({ consentGranted: false });
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 664 }, { width: 390, height: 844 }]) {
    test(`no sign-in control is painted under the bar at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto('/');
      await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
      await expect(page.locator('html')).toHaveAttribute('data-consent', 'open');
      await settle(page);
      const frame = page.locator('.auth-frame');
      const check = async () => page.evaluate(() => {
        const bar = document.getElementById('consent-note')?.closest('div.fixed');
        const barTop = bar.getBoundingClientRect().top;
        const f = document.querySelector('.auth-frame');
        const fr = f.getBoundingClientRect();
        const bad = [];
        for (const el of f.querySelectorAll('input, button, a[href], select')) {
          const r = el.getBoundingClientRect();
          if (!r.height) continue;
          // Visible part of the control, clipped by the scrolling frame.
          const top = Math.max(r.top, fr.top);
          const bottom = Math.min(r.bottom, fr.bottom);
          if (bottom - top > 0.5 && bottom > barTop + 1) bad.push((el.innerText || el.getAttribute('placeholder') || el.tagName).trim());
        }
        return { bad, frameBottom: Math.round(fr.bottom), barTop: Math.round(barTop), docScroll: document.documentElement.scrollHeight - window.innerHeight };
      });
      const first = await check();
      expect(first.frameBottom, 'the frame runs under the bar').toBeLessThanOrEqual(first.barTop + 1);
      expect(first.bad, 'controls painted under the cookie bar').toEqual([]);
      // The frame's bottom edge does not cut a control in half on the first
      // view: every control is wholly inside the frame or wholly below it.
      const sliced = await page.evaluate(() => {
        const f = document.querySelector('.auth-frame');
        const edge = f.getBoundingClientRect().bottom;
        return [...f.querySelectorAll('input, button, a[href], select')].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.height && r.top < edge - 1 && r.bottom > edge + 1;
        }).map((el) => (el.innerText || el.getAttribute('placeholder') || el.tagName).trim());
      });
      expect(sliced, 'controls cut in half by the frame edge').toEqual([]);
      // Scrolled to the end, the last controls are reachable above the bar.
      await frame.evaluate((f) => f.scrollTo(0, f.scrollHeight));
      await settle(page);
      const end = await check();
      expect(end.bad).toEqual([]);
      const practice = page.getByRole('button', { name: PRACTICE.offer });
      const pb = await practice.boundingBox();
      expect(pb.y + pb.height).toBeLessThanOrEqual(end.barTop + 1);
      // The bar still works: Allow closes it and the frame gets its room back.
      await page.getByRole('button', { name: 'Allow', exact: true }).click();
      await expect(page.locator('html')).not.toHaveAttribute('data-consent', 'open');
    });
  }
});

test.describe('the guest opening hand', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    keepHand: false,
  });

  test('does not open a card on its own, and a long-press still reads one', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: PRACTICE.offer }).click();
    await expect(page.locator('[data-mulligan]')).toBeVisible(SLOW);
    await expect(page.locator('[data-card-preview]')).toHaveCount(0);
    const card = page.locator('[data-hand-id]').nth(2);
    await card.hover();
    await page.waitForTimeout(500);
    await expect(page.locator('[data-card-preview]')).toHaveCount(0);
    const box = await card.boundingBox();
    const at = {
      pointerType: 'touch', isPrimary: true, pointerId: 3,
      clientX: box.x + 16, clientY: box.y + box.height * 0.65,
    };
    await card.dispatchEvent('pointerdown', at);
    const open = page.locator('[data-card-preview]');
    await expect(open).toBeVisible();
    const covered = await page.evaluate(() => {
      const overlaps = (a, b) => a.left < b.right - 2 && b.left < a.right - 2 && a.top < b.bottom - 2 && b.top < a.bottom - 2;
      const rect = (el) => el.getBoundingClientRect();
      const plaque = document.querySelector('[data-turn-plaque]');
      const face = document.querySelector('[data-card-preview] > [aria-hidden="true"]');
      return overlaps(rect(face), rect(plaque));
    });
    expect(covered, 'the preview covers the turn plaque').toBe(false);
    await page.getByRole('button', { name: 'Close card preview' }).click();
    await expect(open).toHaveCount(0);
    await expect(page.locator('[data-mulligan]')).toBeVisible();
  });
});

// What Supabase answers a sign-up when it must confirm the address first:
// the new user, and no session (as in password-reset.spec.js). Returns the
// list of the sign-up requests it answered.
const confirmFirst = async (page, email) => {
  const signups = [];
  await page.route('**/auth/v1/signup**', (route) => {
    signups.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        id: '22222222-2222-4222-8222-222222222222', aud: 'authenticated', role: '', email,
        confirmation_sent_at: new Date().toISOString(), app_metadata: { provider: 'email' }, user_metadata: {},
        identities: [], created_at: new Date().toISOString(),
      },
    });
  });
  return signups;
};

// Signing up while the server wants the address confirmed: the wait for the
// email is a hand's length, and the panel offers one. The player has an
// account by then, so nothing on the way back asks them to sign up again:
// the panel that says to confirm and sign in is there when the hand ends.
test('the check-email panel offers a hand while the confirmation is on its way, and is there after it', async ({ page, pageErrors }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await confirmFirst(page, 'new@example.com');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
  await page.getByLabel('Email').fill('new@example.com');
  await page.getByLabel('Password', { exact: true }).fill('honeypot-9');
  await page.getByRole('button', { name: 'Sign Up' }).click();
  const sent = page.getByRole('heading', { name: 'Check your email' });
  await expect(sent).toBeVisible(SLOW);

  const wait = page.getByRole('button', { name: PRACTICE.wait });
  await expect(wait).toBeVisible();
  await expect(wait).toHaveClass(/\bbtn-glass\b/);
  await expect(wait).toHaveAccessibleDescription(PRACTICE.pending);
  await expect(page.getByRole('button', { name: 'Back to sign in' })).toHaveClass(/\bbtn-brass\b/);
  const box = await wait.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
  await settle(page);
  await axe(page);

  await wait.click();
  await expect(page.getByRole('heading', { name: 'Practice battle against Chuck' })).toBeVisible(SLOW);
  await expect(page.locator('[data-practice]')).toHaveText(PRACTICE.chip);
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Concede' }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();

  // The result asks for the confirmation and the sign-in, not a sign-up.
  const result = page.getByRole('dialog', { name: 'Defeat' });
  await expect(result).toBeVisible(SLOW);
  await expect(result.getByText(practiceResult(1, { pending: true }))).toBeVisible();
  const keep = result.getByRole('button', { name: PRACTICE.keepPending });
  await expect(keep).toBeFocused();
  await expect(keep).toHaveClass(/\bbtn-brass\b/);
  await expect(result.getByRole('button', { name: PRACTICE.keep })).toHaveCount(0);
  await expect(result).not.toContainText(/sign up/i);
  await settle(page);
  await axe(page);

  // Back on the screen the hand was played from: the panel, its address and
  // its "Open it, then sign in", with the heading focused.
  await keep.click();
  await expect(sent).toBeVisible(SLOW);
  await expect(sent).toBeFocused();
  await expect(page.getByText('new@example.com', { exact: true })).toBeVisible();
  await expect(page.getByText(PRACTICE.pending)).toBeVisible();
  await expect(page.getByText(PRACTICE.kept)).toHaveCount(0);
  await expect(page.getByRole('button', { name: PRACTICE.wait })).toBeVisible();
  await settle(page);
  await axe(page);

  // And past it, the form leads with Sign In (the form's submit), on the
  // address the sign-up used, and does not ask for a second sign-up.
  await page.getByRole('button', { name: 'Back to sign in' }).click();
  const signIn = page.getByRole('button', { name: 'Sign In' });
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveClass(/\bbtn-brass\b/);
  await expect(signIn).toHaveAttribute('type', 'submit');
  await expect(signIn).toHaveAccessibleDescription(PRACTICE.pending);
  await expect(page.getByRole('button', { name: 'Sign Up' })).toHaveClass(/\bbtn-glass\b/);
  await expect(page.getByLabel('Email')).toHaveValue('new@example.com');
  await expect(page.getByText(PRACTICE.kept)).toHaveCount(0);
  await expect(page.getByRole('button', { name: PRACTICE.wait })).toHaveClass(/\bbtn-glass\b/);
  await settle(page);
  await axe(page);

  expect(pageErrors, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`).toEqual([]);
});

// On a device a hand was played on, Sign Up is the brass button, and the
// focus comes back in Email to fill it. Enter (or Go on a phone keyboard)
// from there signs up, as the screen says; it used to sign in, and a guest
// with no account was told their password was wrong.
test('on a device a hand was played on, Enter signs up', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('terrible-teddies-storage', JSON.stringify({ state: { totalBattles: 1 }, version: 3 }));
  });
  const signups = await confirmFirst(page, 'guest@example.com');
  const signIns = [];
  await page.route('**/auth/v1/token**', (route) => {
    signIns.push(route.request().url());
    return route.fulfill({ status: 400, json: { error: 'invalid_grant', error_description: 'Invalid login credentials' } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByText(PRACTICE.kept)).toBeVisible(SLOW);
  const signUp = page.getByRole('button', { name: 'Sign Up' });
  await expect(signUp).toHaveClass(/\bbtn-brass\b/);
  await expect(signUp).toHaveAttribute('type', 'submit');

  await page.getByLabel('Email').fill('guest@example.com');
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('honeypot-9');
  await password.press('Enter');
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible(SLOW);
  expect(signups.map((s) => s.email)).toEqual(['guest@example.com']);
  expect(signIns).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
