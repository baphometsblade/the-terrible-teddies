// The way in, after the age door: the cast in words, the live season from
// the server, and hands with Chuck before an account exists. On a new device
// the hand is the brass button. The hand writes the local save. Leaving it
// asks for the sign-up that keeps the tab, which then leads the screen, with
// another hand beside it.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, seedSignedIn, stubSupabase, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';
import { NAUGHTY_LIST_SEASON } from '../src/data/naughtyList.js';
import { PRACTICE, practiceResult } from '../src/lib/practice.js';
import { PUBLIC_TITLE } from '../src/lib/publicCopy.js';
import { SCREEN_TITLES } from '../src/lib/pageTitle.js';
import { floorClock } from '../src/lib/seasonFloorCopy.js';
import { COACH_AWAY, COACH_KEY, COACH_LINES } from '../src/lib/coach.js';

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

const axe = async (page, only) => {
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  const results = await (only ? builder.include(only) : builder).analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
};

// Everything the coach would be in the way of, read off the page: any card, any
// other control, the log, its own words. An empty list is a coach that covers
// nothing. The ring lies over the thing it points at on purpose, so that one is
// asked the other way about: does a finger on it still meet it?
const coachClashes = (page) => page.evaluate(() => {
  const bar = document.querySelector('[data-coach]');
  if (!bar) return ['there is no coach'];
  const b = bar.getBoundingClientRect();
  const out = [];
  if (b.left < -0.5 || b.top < -0.5 || b.right > window.innerWidth + 0.5 || b.bottom > window.innerHeight + 0.5) out.push('it runs off the screen');
  // The aside is seen whole or not at all: dropped on the narrowest phone, and
  // clipped away where the instruction needs both lines.
  const room = bar.querySelector('.coach-words').getBoundingClientRect();
  for (const words of bar.querySelectorAll('[data-coach-say], [data-coach-aside]')) {
    const r = words.getBoundingClientRect();
    const gone = 'coachAside' in words.dataset && (!r.height || r.top >= room.bottom - 0.5);
    if (!gone && (r.top < b.top - 0.5 || r.bottom > Math.min(b.bottom, room.bottom) + 0.5)) out.push(`its words are cut off: ${words.textContent}`);
  }
  const others = document.querySelectorAll('button, [data-hand-id], [data-card-id], [data-turn-plaque], h1, [data-status-chip]');
  for (const el of others) {
    if (bar.contains(el) || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || el.closest('.sr-only')) continue;
    const r = el.getBoundingClientRect();
    const w = Math.min(b.right, r.right) - Math.max(b.left, r.left);
    const h = Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top);
    if (r.width > 1 && w > 0.5 && h > 0.5) out.push(`it covers ${el.getAttribute('aria-label') || el.dataset.handId || el.textContent.trim().slice(0, 40)}`);
  }
  // The room it takes comes off the table, whose last row must still end above
  // the controls.
  const boxes = (selector) => [...document.querySelectorAll(selector)].map((el) => el.getBoundingClientRect()).filter((r) => r.height);
  const controls = boxes('[aria-label="Battle actions"] button');
  if (boxes('[data-card-id]').some((r) => controls.some((c) => (
    r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top + 1
  )))) out.push('it has pushed the bears onto the controls');
  const target = document.querySelector('[data-coach-target]');
  if (target) {
    const r = target.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + Math.min(14, r.width / 2), r.top + r.height / 2);
    if (!hit || !target.contains(hit)) out.push(`its ring points at something a finger cannot reach: ${target.getAttribute('aria-label') || target.textContent.trim().slice(0, 40)}`);
  }
  return out;
});

// Plays by doing what the coach says and nothing else, until `done(seen)`.
// `onLine` is called the first time each line is up. Every press has to be
// taken: a rule that refused one would answer with a toast, which the coach
// promises never to earn.
const obeyTheCoach = async (page, { done, onLine, touch = false }) => {
  const seen = new Set();
  const now = () => page.evaluate(() => {
    const at = document.querySelector('[data-coach-target]');
    return {
      id: document.querySelector('[data-coach]')?.dataset.coach ?? null,
      say: document.querySelector('[data-coach-say]')?.textContent ?? '',
      at: at && (at.dataset.handId || at.dataset.cardId || at.dataset.coachId || 'face'),
      over: Boolean(document.querySelector('[role="dialog"]')),
    };
  });
  const wants = (state) => state.over || state.at !== null;
  for (let i = 0; i < 80 && !done(seen); i += 1) {
    await expect.poll(async () => wants(await now()), { ...SLOW, message: 'the coach went quiet with a move to make' }).toBe(true);
    const before = await now();
    if (before.over) break;
    if (!seen.has(before.id)) {
      seen.add(before.id);
      await settle(page);
      await onLine?.(before.id);
    }
    const target = page.locator('[data-coach-target]');
    // The strip of an overlapped hand card that shows is its left edge.
    const at = { ...(before.at && await target.getAttribute('data-hand-id') ? { position: { x: 14, y: 40 } } : {}), ...SLOW };
    if (touch) await target.tap(at); else await target.click(at);
    await expect.poll(async () => {
      const after = await now();
      return after.over || after.say !== before.say || after.at !== before.at;
    }, { ...SLOW, message: `nothing came of "${before.say}"` }).toBe(true);
    await expect(page.locator('.toast-viewport > li'), `"${before.say}" was refused`).toHaveCount(0);
  }
  return seen;
};

const sitDown = async (page) => {
  await page.getByRole('button', { name: PRACTICE.offer }).or(page.getByRole('button', { name: PRACTICE.again })).click(SLOW);
  // Off the hand: a mouse left where that button was lifts whichever card is
  // dealt under it.
  await page.mouse.move(1, 1);
  await expect(page.getByRole('heading', { name: 'Practice battle against Chuck' })).toBeVisible(SLOW);
};

const concede = async (page) => {
  await page.getByRole('button', { name: 'Concede' }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
  await expect(page.getByRole('dialog', { name: 'Defeat' })).toBeVisible(SLOW);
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
    // assistive tech and spends the pixels on the form.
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
    // The hand leads on a new device. Both fit a laptop and an ordinary phone;
    // at 320x568 the form under it runs past the fold.
    expect(signInBox.y, `Sign In starts above the screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
    if (viewport.name !== 'narrow') {
      expect(signInBox.y + signInBox.height, `Sign In is below the fold at ${viewport.width}`).toBeLessThanOrEqual(viewport.height);
    }
    const offerBox = await offer.boundingBox();
    expect(offerBox.height).toBeGreaterThanOrEqual(44);
    expect(offerBox.width).toBeGreaterThanOrEqual(44);
    expect(offerBox.y, `the hand starts above the screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
    expect(offerBox.y + offerBox.height, `the hand is below the fold at ${viewport.width}`).toBeLessThanOrEqual(viewport.height);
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
  // A click that removes its own button makes Playwright retry until the test
  // clock runs out, so dispatch the click and then look for the coach.
  const keep = page.getByRole('button', { name: 'Keep hand' });
  if (await keep.isVisible().catch(() => false)) await keep.dispatchEvent('click');
  await expect(page.locator('[data-coach]')).toBeVisible();
  await page.mouse.move(1, 1);
  await settle(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible();
    await settle(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `the table runs off at ${viewport.width}`).toBeLessThanOrEqual(1);
    expect(await coachClashes(page), `the coach is in the way at ${viewport.width}x${viewport.height}`).toEqual([]);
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
  await expect(page.getByLabel('Email')).toHaveAccessibleDescription(new RegExp(`${PRACTICE.kept} Enter signs you up\\.`));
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

// The coach of a player's first two fights (src/lib/coach.js decides,
// GameBoard/Coach.jsx draws).
test.describe('the coach', () => {
  test.use({ keepHand: false });

  // The same fight, taken a line at a time by doing as it says: from the
  // opening hand to the first bear sent at another. What is checked is every
  // line on the way, on the board it is really about.
  const lessons = (seen) => ['play', 'pick'].every((id) => seen.has(id))
    && ['victim', 'bouncer', 'blind', 'face'].some((id) => seen.has(id));
  const PHONES = [[320, 568], [360, 640], [360, 800], [390, 844]].map(([width, height]) => ({ width, height }));

  test.describe('on a phone', () => {
    test.use({ hasTouch: true, isMobile: true });
    // And the smallest phone with Settings' biggest text.
    for (const { text = 'default', ...viewport } of [...PHONES, { ...PHONES[0], text: 'larger' }]) {
      test(`can be obeyed with a thumb, and is never in the way, at ${viewport.width}x${viewport.height}${text === 'larger' ? ' in larger text' : ''}`, async ({ page, pageErrors }, testInfo) => {
        test.setTimeout(240_000);
        await page.setViewportSize(viewport);
        await page.goto('/');
        await sitDown(page);
        await page.evaluate((t) => { document.documentElement.dataset.text = t; }, text);
        const seen = await obeyTheCoach(page, {
          touch: true,
          done: lessons,
          onLine: async (id) => {
            expect(await coachClashes(page), `"${id}" at ${viewport.width}x${viewport.height}`).toEqual([]);
            const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            expect(wide, `sideways scroll on "${id}"`).toBeLessThanOrEqual(1);
            // A full hand scrolls, and the card just drawn is the last one in it.
            await expect.poll(() => page.evaluate(() => {
              const r = document.querySelector('[data-coach-target]')?.getBoundingClientRect();
              return !r || (r.left >= -1 && r.right <= window.innerWidth + 1);
            }), { message: `"${id}" rings something cut off by the edge of the screen` }).toBe(true);
            // Lifted, a card wears "Tap again to play" across its top edge,
            // where the ring runs: the words go over the ring.
            if (id === 'again') {
              const [ring, words] = await page.locator('[data-coach-target]').evaluate((card) => [
                getComputedStyle(card, '::before').zIndex,
                getComputedStyle([...card.querySelectorAll('span')].find((el) => el.textContent === 'Tap again to play')).zIndex,
              ].map(Number));
              expect(words, 'the ring is drawn through the label').toBeGreaterThan(ring);
            }
            await page.screenshot({ path: artifactPath(testInfo, 'coach', `${viewport.width}x${viewport.height}-${text}-${id}.png`) });
          },
        });
        expect(lessons(seen), `only got as far as: ${[...seen].join(', ')}`).toBe(true);
        // A first tap raises a card and a second plays it, and the coach says so.
        expect(seen.has('again')).toBe(true);
        expect(pageErrors).toEqual([]);
      });
    }
  });

  for (const viewport of [{ width: 768, height: 1024 }, { width: 1366, height: 768 }]) {
    test(`can be obeyed with a mouse, and is never in the way, at ${viewport.width}x${viewport.height}`, async ({ page, pageErrors }, testInfo) => {
      test.setTimeout(240_000);
      await page.setViewportSize(viewport);
      await page.goto('/');
      await sitDown(page);
      const seen = await obeyTheCoach(page, {
        done: lessons,
        onLine: async (id) => {
          expect(await coachClashes(page), `"${id}" at ${viewport.width}x${viewport.height}`).toEqual([]);
          // The bar alone: a fight has bubbles fading in and out behind it, and
          // the whole board has its own turn with axe in the test above.
          if (id === 'play' || id === 'victim') await axe(page, '[data-coach]');
          await page.screenshot({ path: artifactPath(testInfo, 'coach', `${viewport.width}-${id}.png`) });
        },
      });
      expect(lessons(seen), `only got as far as: ${[...seen].join(', ')}`).toBe(true);
      expect(pageErrors).toEqual([]);
    });
  }

  // Every name a line can be about, not just the longest: which one wraps worst
  // depends on where it breaks. And at each of Settings' text sizes.
  test('has room for every line at every size', async ({ page }) => {
    test.setTimeout(120_000);
    test.skip(!!process.env.E2E_PREVIEW, 'imports the coach from /src');
    await page.setViewportSize(PHONES[0]);
    await page.goto('/');
    await sitDown(page);
    await expect(page.locator('[data-coach]')).toBeVisible(SLOW);
    const sizes = [...PHONES, { width: 768, height: 1024 }, { width: 1024, height: 600 }, { width: 1366, height: 768 }];
    for (const [viewport, text] of sizes.flatMap((size) => ['default', 'large', 'larger'].map((t) => [size, t]))) {
      await page.setViewportSize(viewport);
      await page.evaluate((t) => { document.documentElement.dataset.text = t; }, text);
      await settle(page);
      // Measured on a copy standing where the bar stands, so React's own text
      // is left alone.
      const cut = await page.evaluate(async (ids) => {
        const { coachLine, coachName } = await import('/src/lib/coach.js');
        const { ALL_CARDS } = await import('/src/stores/gameStore.js');
        const { OPPONENT_GOONS } = await import('/src/data/opponentRoster.js');
        const { BEAR_MOVES } = await import('/src/data/bearMoves.js');
        // The lines about a bear; the rest can be about any card.
        const bears = ['keep', 'pick', 'victim', 'bouncer', 'blind', 'lastWin', 'lastWall', 'sat', 'sore'];
        const namesFor = (id) => [...new Set([...ALL_CARDS, ...OPPONENT_GOONS]
          .filter((card) => (id === 'cancelQuick' ? card.ability === 'rush' : !bears.includes(id) || card.type === 'action'))
          .map(coachName))].map((n) => ({ n }));
        // A press is named with the bear whose move it is.
        const presses = ALL_CARDS.filter((card) => BEAR_MOVES[card.id]?.cost)
          .map((card) => ({ n: coachName(card), m: BEAR_MOVES[card.id].name }));
        const bar = document.querySelector('[data-coach]');
        const copy = bar.cloneNode(true);
        bar.after(copy);
        const was = bar.style.display;
        bar.style.display = 'none';
        const bad = [];
        const say = copy.querySelector('[data-coach-say]');
        const aside = copy.querySelector('[data-coach-aside]');
        const check = (id, beat, { n, m }) => {
          const line = coachLine({ id, beat, words: { n, t: n, m, c: 10, e: 10, h: 5, k: 10 } });
          say.textContent = line.say;
          // His name goes in front of what he shouts, and counts.
          if (aside && line.aside) aside.textContent = `${line.aside.voice === 'chuck' ? 'Chuck: ' : ''}${line.aside.text}`;
          const box = copy.getBoundingClientRect();
          const room = copy.querySelector('.coach-words').getBoundingClientRect();
          const words = say.getBoundingClientRect();
          if (words.top < box.top - 0.5 || words.bottom > Math.min(box.bottom, room.bottom) + 0.5) bad.push(`${Math.round(words.height)}px of words in ${Math.round(room.height)}px: ${line.say}`);
          // The aside: whole, or clipped away whole.
          const joke = aside?.getBoundingClientRect();
          if (!joke?.height) return;
          if (joke.top < room.bottom - 0.5 && joke.bottom > Math.min(box.bottom, room.bottom) + 0.5) bad.push(`${id}: the aside is cut in half`);
          if (aside.scrollWidth > aside.clientWidth + 1) bad.push(`${id}: the aside is cut short`);
        };
        for (const id of ids) {
          (['move', 'press'].includes(id) ? presses : namesFor(id)).forEach((who, beat) => check(id, beat, who));
        }
        copy.remove();
        bar.style.display = was;
        return [...new Set(bad)];
      }, Object.keys(COACH_LINES));
      expect(cut, `at ${viewport.width}x${viewport.height}, ${text} text`).toEqual([]);
    }
  });

  test('goes for good on one press, and leaves the keyboard on the turn', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await sitDown(page);
    const coach = page.locator('[data-coach]');
    await expect(coach).toBeVisible(SLOW);
    await page.getByRole('button', { name: 'Keep hand' }).dispatchEvent('click');
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    const away = page.getByRole('button', { name: 'Send the coach home for good' });
    const box = await away.boundingBox();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await away.focus();
    await page.keyboard.press('Enter');
    await expect(coach).toHaveCount(0);
    await expect(page.locator('[data-coach-target]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeFocused();
    await expect(page.locator('.toast-viewport').getByText(COACH_AWAY.title)).toBeVisible();
    await concede(page);

    // Another fight, on another load of the page: still gone.
    await page.reload();
    await sitDown(page);
    await page.getByRole('button', { name: 'Keep hand' }).dispatchEvent('click', undefined, SLOW);
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    await expect(coach).toHaveCount(0);
    expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).off, COACH_KEY)).toBe(true);
  });

  test('is there for two fights and not for the third', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    for (const there of [true, true, false]) {
      await sitDown(page);
      await page.getByRole('button', { name: 'Keep hand' }).dispatchEvent('click', undefined, SLOW);
      await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
      await expect(page.locator('[data-coach]')).toHaveCount(there ? 1 : 0);
      await concede(page);
      await page.getByRole('button', { name: PRACTICE.keep }).click();
      await expect(page.getByRole('button', { name: PRACTICE.again })).toBeVisible(SLOW);
    }
  });

  test('is who "Skip the lecture" sits a new player down with', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await seedSignedIn(page);
    await page.goto('/');
    await page.getByRole('button', { name: /how to play/i }).first().click(SLOW);
    const dialog = page.getByRole('dialog', { name: 'How to play' });
    await dialog.getByRole('button', { name: /^Skip the lecture/ }).click(SLOW);
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-coach]')).toBeVisible(SLOW);
    await expect(page.getByRole('button', { name: 'Keep hand' })).toBeVisible(SLOW);
  });
});

// An achievement, a season delivery: said once the fight is over, not across
// the middle of it. Raised here through the module the game raises them with.
test.describe('news that comes in during a fight', () => {
  test.skip(!!process.env.E2E_PREVIEW, 'imports the toast module from /src');
  const NEWS = ['First of two', 'Second of two'];
  const raise = (page) => page.evaluate(async (titles) => {
    const { toast } = await import('/src/components/ui/use-toast.js');
    for (const title of titles) toast({ title, description: 'Said when the fight is over.', queue: true });
  }, NEWS);
  const toasts = (page) => page.locator('.toast-viewport > li');

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedSignedIn(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Battle', exact: true }).click(SLOW);
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    await raise(page);
    // Longer than the wait for a first announcement, and than the hold a
    // cleared toast leaves behind it.
    await page.waitForTimeout(2_500);
    await expect(toasts(page)).toHaveCount(0);
  });

  test('waits for the result, both of it, one at a time', async ({ page }) => {
    await concede(page);
    await expect(toasts(page).filter({ hasText: NEWS[0] })).toBeVisible(SLOW);
    await expect(toasts(page)).toHaveCount(1);
    await expect(toasts(page).filter({ hasText: NEWS[1] })).toBeVisible(SLOW);
    await expect(toasts(page)).toHaveCount(1);
  });

  test('waits for a player who walks out by the menu', async ({ page }) => {
    await page.getByRole('button', { name: '← Menu' }).click();
    const leave = page.getByRole('dialog', { name: 'Leave this battle?' });
    await expect(leave).toBeVisible();
    await expect(toasts(page)).toHaveCount(0);
    await leave.getByRole('button', { name: 'Concede — counts as a loss' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await expect(toasts(page).filter({ hasText: NEWS[0] })).toBeVisible(SLOW);
    await expect(toasts(page).filter({ hasText: NEWS[1] })).toBeVisible(SLOW);
  });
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
      // The hand is at the top of the card and Sign Up at its foot, and a
      // short phone cannot show both at once.
      const hits = [];
      for (const [name, end] of [[PRACTICE.offer, 'top'], ['Sign Up', 'bottom']]) {
        await frame.evaluate((f, to) => f.scrollTo(0, to === 'top' ? 0 : f.scrollHeight), end);
        await settle(page);
        hits.push(await page.evaluate((label) => {
          const button = [...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === label);
          if (!button) return `${label}: missing`;
          const r = button.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit && (hit === button || button.contains(hit)) ? `${label}: clear` : `${label}: covered by ${hit?.outerHTML.slice(0, 80) ?? 'nothing'}`;
        }, name));
      }
      expect(hits).toEqual([`${PRACTICE.offer}: clear`, 'Sign Up: clear']);
      await axe(page);
    });
  }
});

// The hand is the one brass button on a new device, and it needs no account.
// Under the form it was behind the cookie bar on every phone, whose own brass
// "Allow" was then the first thing the screen asked for.
test.describe('the first thing a new device is offered', () => {
  test.use({ consentGranted: false });
  for (const viewport of [{ width: 390, height: 844 }, { width: 390, height: 664 }, { width: 375, height: 553 }, { width: 360, height: 640 }, { width: 320, height: 568 }, { width: 1280, height: 720 }]) {
    test(`is the hand, in view beside the cookie question at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto('/');
      const hand = page.getByRole('button', { name: PRACTICE.offer });
      await expect(hand).toBeVisible(SLOW);
      await expect(page.locator('html')).toHaveAttribute('data-consent', 'open');
      await settle(page);
      await expect(hand).toBeInViewport({ ratio: 1 });
      expect(await hand.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }), 'something lies over the hand').toBe(true);
      await expect(page.locator('.btn-brass:visible')).toHaveText([PRACTICE.offer]);
      await axe(page);
    });
  }
});

test('the sign-in name stays on a 320px phone at a 20px root', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
  await page.addStyleTag({ content: 'html { font-size: 20px !important }' });
  await page.evaluate(() => document.fonts.ready);
  const edge = await page.locator('h1').evaluate((h1) => {
    const range = document.createRange();
    range.selectNodeContents(h1);
    return range.getBoundingClientRect().right;
  });
  expect(edge).toBeLessThanOrEqual(320);
});

test('a played bear stays clear of the turn controls at 320x568 and larger text', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await page.addInitScript(() => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    stored.state.currentDeck = [4, 4, 4, 4, 4, 4];
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await page.reload();
  await sitDown(page);
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.evaluate(() => { document.documentElement.dataset.text = 'larger'; });
  // Bar-Fight Barry costs 1. Turn 1 may open with less than that, so the
  // fight goes on until a bear can sit down.
  for (let turn = 0; turn < 4 && !(await page.locator('[data-field="player"]').count()); turn += 1) {
    const barry = page.getByRole('button', { name: 'Play Bar-Fight Barry' }).first();
    if (await barry.count()) {
      await barry.focus();
      await page.keyboard.press('Enter');
    }
    if (await page.locator('[data-field="player"]').count()) break;
    await page.getByRole('button', { name: 'End Turn' }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  }
  await expect(page.locator('[data-field="player"]')).toHaveCount(1, SLOW);
  await expect.poll(async () => page.evaluate(() => {
    const bears = [...document.querySelectorAll('[data-field="player"]')].map((el) => el.getBoundingClientRect().bottom);
    const controls = [...document.querySelectorAll('[aria-label="Battle actions"] button')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.height)
      .map((r) => r.top);
    return Math.min(...controls) - Math.max(...bears);
  }), { message: 'a bear on the table meets the turn controls' }).toBeGreaterThanOrEqual(8);
});

// A wrong password said so at the foot of the card, below the screen on every
// phone and on a laptop: the button flickered and no reason appeared.
test.describe('a sign-in that is refused', () => {
  for (const viewport of [{ width: 390, height: 664 }, { width: 375, height: 553 }, { width: 360, height: 640 }, { width: 320, height: 568 }, { width: 1280, height: 720 }]) {
    for (const played of [false, true]) {
      test(`says why in view at ${viewport.width}x${viewport.height}, ${played ? 'after a hand' : 'on a new device'}`, async ({ page }) => {
        if (played) {
          await page.addInitScript(() => {
            localStorage.setItem('terrible-teddies-storage', JSON.stringify({ state: { totalBattles: 1 }, version: 3 }));
          });
        }
        await page.route('**/auth/v1/token**', (route) => route.fulfill({ status: 400, json: { code: 'invalid_credentials', error_code: 'invalid_credentials', msg: 'Invalid login credentials' } }));
        await page.setViewportSize(viewport);
        await page.goto('/');
        await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
        await page.getByLabel('Email').fill('qa@example.com');
        await page.getByLabel('Password', { exact: true }).fill('honeypot-9');
        const signIn = page.getByRole('button', { name: 'Sign In' });
        await signIn.scrollIntoViewIfNeeded();
        await signIn.click();
        const why = page.getByRole('alert');
        await expect(why).toHaveText('That email and password do not match. Check them, or reset the password.', SLOW);
        await expect(why).toBeInViewport({ ratio: 1 });
        await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
      });
    }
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
    // The card may need the middle of the table; the turn plaque then steps
    // aside, and is back once the card is put down.
    const plaque = page.locator('[data-turn-plaque]');
    const covered = await page.evaluate(() => {
      const overlaps = (a, b) => a.left < b.right - 2 && b.left < a.right - 2 && a.top < b.bottom - 2 && b.top < a.bottom - 2;
      const rect = (el) => el.getBoundingClientRect();
      const sign = document.querySelector('[data-turn-plaque]');
      const face = document.querySelector('[data-card-preview] > [aria-hidden="true"]');
      return getComputedStyle(sign).visibility !== 'hidden' && overlaps(rect(face), rect(sign));
    });
    expect(covered, 'the turn plaque stands on the card being read').toBe(false);
    await page.getByRole('button', { name: 'Close card preview' }).click();
    await expect(open).toHaveCount(0);
    await expect(plaque).toBeVisible();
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
