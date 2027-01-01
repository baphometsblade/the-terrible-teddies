// Two browsers, one mocked bar (helpers/pubRoom.js), which runs the real engine
// in this process. CI has no local Supabase; the edge-function tests cover
// admission, and this drives the screens a pair of players actually touch.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, stubSupabase, seedSignedIn, SLOW } from './helpers/session.js';
import { A, B, bootPub, CODE, enterPub, HOUSE_DECK, regular, room } from './helpers/pubRoom.js';
import { artifactPath } from './helpers/artifacts.js';
import { replay, stateHash } from '../src/lib/combat/engine.js';
import { moveOn } from '../src/lib/moveStats.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const OTHER_DECK = [11, 16, 20, 24, 30, 31, 40, 41, 50, 51];
const SAVE = {
  ownedCards: [...HOUSE_DECK, ...OTHER_DECK],
  currentDeck: HOUSE_DECK,
  savedDecks: [{ name: 'Rough night', cards: OTHER_DECK }],
};
const OVER = /drank them under the table|You are under it/;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const stage = (page, name) => expect(page.locator(`[data-pub-stage="${name}"]`)).toBeAttached(SLOW);

/** Both hands kept, so the first seat's first turn is on the table. */
const dealt = (options) => {
  const bar = room(options);
  bar.open();
  for (const id of [A, B]) bar.move(id, { type: 'mulligan', toss: [] });
  return bar;
};

/** Play the match on, both sides, until the first seat has something to swing. */
const untilSwing = (bar) => {
  for (let turn = 0; turn < 12; turn += 1) {
    const view = bar.view(A);
    if (view.turn === view.you && view.legal.attackers.length && view.opponent.field.length) return view;
    const id = view.turn === view.you ? A : B;
    for (let next = bar.view(id); next.legal.play.length; next = bar.view(id)) {
      bar.move(id, { type: 'play', instanceId: next.legal.play[0] });
    }
    bar.move(id, { type: 'end' });
  }
  throw new Error('nobody could swing in twelve turns');
};

const seat = async (browser, bar, { id = A, viewport, boot = {}, ...options } = {}) => {
  const context = await regular(browser, { ...(viewport ? { viewport } : {}), ...options });
  const page = await context.newPage();
  await bootPub(page, id, bar, { save: SAVE, ...boot });
  return page;
};

test('two players finish a pub brawl', async ({ browser }) => {
  test.setTimeout(150_000);
  const bar = room();
  const ada = await seat(browser, bar);
  const bea = await seat(browser, bar, { id: B });

  await enterPub(ada);
  await enterPub(bea);
  await button(ada, 'Take a stool').click();
  await expect(ada.getByRole('heading', { name: 'Looking for a similar problem' })).toBeVisible(SLOW);
  await button(bea, 'Take a stool').click();

  // Who sat down, for a moment, and then the opening hand. Two go back, one by
  // one, and the button says so before it does it.
  await expect(ada.locator('[data-pub-mulligan]')).toBeVisible(SLOW);
  const hand = ada.getByRole('button', { name: /^Throw back / });
  await expect(hand).toHaveCount(5);
  await hand.nth(0).click();
  await hand.nth(3).click();
  await expect(hand.nth(3)).toHaveAttribute('aria-pressed', 'true');
  await hand.nth(3).click();
  await hand.nth(4).click();
  const tossed = bar.view(A).self.hand.filter((card, i) => i === 0 || i === 4).map((card) => card.instanceId);
  await button(ada, 'Swap 2 cards').click();
  await expect(ada.getByText('Your hand is set. They are still fondling theirs.').first()).toBeAttached(SLOW);
  expect(bar.snapshot().actions[0].intent.toss.sort()).toEqual(tossed.sort());

  const act = async (page) => {
    const over = page.getByRole('heading', { name: OVER });
    if (await over.count() && await over.first().isVisible().catch(() => false)) return 'over';
    // The button unmounts as the mulligan lands. A click that already went
    // through can still be retrying against the detached node until the whole
    // test times out. Bound each one, and try again next pass.
    const tap = (target) => target.click({ timeout: 5_000 }).catch(() => {});
    const keep = button(page, 'Keep the hand');
    if (await keep.isVisible().catch(() => false)) {
      await tap(keep);
      return 'keep';
    }
    for (const [move, target] of [
      ['face', button(page, 'Hit their face')],
      ['hit', page.locator('[data-turn="yours"] [data-lit="target"]').first()],
      ['aim', page.locator('[data-turn="yours"] [data-lit="ready"]').first()],
      ['play', page.locator('[data-turn="yours"] [data-hand-press]').first()],
      ['end', page.locator('[data-turn="yours"]').getByRole('button', { name: 'End turn' })],
    ]) {
      if (await target.isVisible().catch(() => false)) {
        await tap(target);
        return move;
      }
    }
    return 'wait';
  };

  let finished = false;
  const did = new Set();
  const until = Date.now() + 75_000;
  while (!finished && Date.now() < until) {
    const round = [await act(ada), await act(bea)];
    round.forEach((move) => did.add(move));
    finished = did.has('over');
    if (round.every((move) => move === 'wait')) await ada.waitForTimeout(300);
  }
  for (const move of ['play', 'aim', 'end']) expect(did, 'a move nobody could make by hand').toContain(move);
  if (!finished) {
    await button(ada, 'Forfeit').click();
    await button(ada, 'Forfeit. That is a loss').click();
  }
  await expect(ada.getByRole('heading', { name: OVER })).toBeVisible({ timeout: 15_000 });
  await expect(bea.getByRole('heading', { name: OVER })).toBeVisible({ timeout: 15_000 });
  await button(ada, 'Sit again').click();
  await stage(ada, 'queue');
  const finishedMatch = bar.snapshot();
  const played = replay(finishedMatch.setup, finishedMatch.actions);
  expect(played.ok, played.error).toBe(true);
  expect(played.hash).toBe(stateHash(finishedMatch.live.state));
  await ada.context().close();
  await bea.context().close();
});

test('pub brawl lobby is centred on desktop and uses its width', async ({ browser }) => {
  const page = await seat(browser, room(), { viewport: { width: 1440, height: 900 } });
  await enterPub(page);
  const box = await page.locator('[data-screen="pub"]').boundingBox();
  expect(Math.abs(box.x - (1440 - box.x - box.width)), 'pub brawl lobby is not centred on desktop').toBeLessThanOrEqual(4);
  expect(box.width).toBeGreaterThan(900);
  // Side by side, with the deck on the left.
  const deck = await page.getByRole('heading', { name: 'What you brought' }).boundingBox();
  const code = await page.getByRole('heading', { name: 'Invited' }).boundingBox();
  expect(code.x).toBeGreaterThan(deck.x + 300);
  await page.context().close();
});

test('the deck is chosen by seeing it, and that is the deck that is sent', async ({ browser }) => {
  const bar = room();
  const sent = [];
  const page = await seat(browser, bar, {
    boot: { refuse: (name, body) => { if (body.op === 'join') sent.push(body.deck); return null; }, social: { ok: true, rating: 1084, tier: 'Regular' } },
  });
  await enterPub(page);
  await expect(page.locator('[data-pub-standing]')).toContainText('1084', SLOW);
  const words = page.locator('[data-pub-deck-words]');
  const before = await words.textContent();
  await page.getByRole('radio', { name: /^Rough night\s*, average cost \d\.\d$/ }).check();
  await expect(words).not.toHaveText(before);
  await expect(words).toContainText(/Average cost \d\.\d\./);
  await button(page, 'Take a stool').click();
  await stage(page, 'queue');
  expect(sent).toEqual([OTHER_DECK]);
  await button(page, 'Leave the queue').click();
  await stage(page, 'lobby');
  await page.context().close();
});

test('a bear is aimed, its targets light up, and the hit lands', async ({ browser }) => {
  const bar = dealt({ seed: 21 });
  const before = untilSwing(bar);
  const page = await seat(browser, bar);
  await enterPub(page);
  await stage(page, 'table');
  const table = page.locator('[data-pub-table]');
  await expect(table).toHaveAttribute('data-turn', 'yours', SLOW);
  await expect(page.locator('[data-lit="ready"]')).toHaveCount(before.legal.attackers.length);

  const swing = page.getByRole('button', { name: /^Swing with / }).first();
  await swing.click();
  await expect(swing).toHaveAttribute('aria-pressed', 'true');
  const aimed = before.self.field.find((card) => card.instanceId === before.legal.attackers[0].id);
  await expect(page.locator('[data-pub-prompt]')).toContainText(aimed.name);
  const open = before.legal.attackers[0].targets;
  await expect(page.locator('[data-lit="target"]')).toHaveCount(open.filter((id) => id !== 'face').length);

  // Escape puts it down again and leaves the match alone.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-lit="target"]')).toHaveCount(0);
  await stage(page, 'table');

  await swing.click();
  await page.locator('[data-lit="target"]').first().click();
  await expect.poll(() => bar.snapshot().actions.at(-1).intent.type).toBe('attack');
  await expect(page.getByRole('log', { name: 'What just happened' })).not.toBeEmpty();
  await page.context().close();
});

/** Play the match on, both sides, until one of the first seat's bears has its own move to press. */
const untilMove = (bar) => {
  for (let turn = 0; turn < 12; turn += 1) {
    const view = bar.view(A);
    if (view.turn === view.you && view.legal.moves.length) return view;
    const id = view.turn === view.you ? A : B;
    // A table seats three, so the bears with something to press sit down first.
    for (let next = bar.view(id); next.legal.play.length; next = bar.view(id)) {
      const pressed = next.self.hand.find((card) => next.legal.play.includes(card.instanceId) && moveOn(card)?.cost);
      bar.move(id, { type: 'play', instanceId: pressed?.instanceId ?? next.legal.play[0] });
    }
    bar.move(id, { type: 'end' });
  }
  throw new Error('nobody had a move to press in twelve turns');
};

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 664 }, { width: 1280, height: 800 }]) {
  const at = `${viewport.width}x${viewport.height}`;
  test(`a bear is picked for its own move at ${at}`, async ({ browser }, testInfo) => {
    const bar = dealt({ seed: 21, moves: true });
    const before = untilMove(bar);
    const page = await seat(browser, bar, { viewport });
    await enterPub(page);
    await stage(page, 'table');
    await expect(page.locator('[data-pub-table]')).toHaveAttribute('data-turn', 'yours', SLOW);
    const id = before.legal.moves[0];
    const bear = page.locator(`[data-pub-card="${id}"]`);
    await bear.click();
    const press = page.locator('[data-move-button]');
    await expect(press).toBeVisible();
    await expect(press).toBeInViewport({ ratio: 1 });
    await expect(button(page, 'End turn')).toBeInViewport({ ratio: 1 });
    await looksRight(page, `a bear picked for its move at ${at}`);
    await page.screenshot({ path: artifactPath(testInfo, 'pub-moves', `pub-move-${at}.png`) });

    await press.click();
    await expect.poll(() => bar.snapshot().actions.at(-1).intent).toEqual({ type: 'move', instanceId: id });
    const after = bar.view(A);
    expect(after.self.energy).toBeLessThan(before.self.energy);
    expect(after.legal.moves).not.toContain(id);
    await expect(page.getByRole('log', { name: 'What just happened' })).not.toBeEmpty();
    await page.context().close();
  });
}

test('a match is played from the keyboard, and every card can be read', async ({ browser }) => {
  const bar = dealt();
  // With the socket up the next look at the table is seconds away, so nothing
  // after a move's own answer may be what puts the focus right.
  let quiet = false;
  const page = await seat(browser, bar, {
    viewport: { width: 390, height: 844 },
    boot: { refuse: (name, body) => (quiet && body.op === 'sync' ? 'handled' : null) },
  });
  await enterPub(page);
  await stage(page, 'table');
  await expect(page.locator('[data-pub-focus]')).toBeFocused(SLOW);
  await page.keyboard.press('i');
  await expect(page.locator('[data-pub-look]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pub-look]')).toHaveCount(0);

  const { name, instanceId } = bar.view(A).self.hand.find((card) => bar.view(A).legal.play.includes(card.instanceId));
  const played = page.locator(`[data-hand-card="${instanceId}"]`);
  quiet = true;
  await played.getByRole('button', { name: `Play ${name}` }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => bar.snapshot().actions.at(-1).intent.type).toBe('play');
  // The card has left the hand and the focus is on what is there now. Read once
  // the card has finished leaving, since it is drawn, focus and all, until then.
  await expect(played).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.textContent)).toMatch(/^Play |^End turn$/);
  await button(page, 'End turn').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-turn="theirs"]')).toBeVisible(SLOW);
  await expect(button(page, 'End turn')).toHaveAttribute('aria-disabled', 'true');
  await page.context().close();
});

test('a refused move says why and a slow one says it is coming', async ({ browser }) => {
  const bar = dealt();
  let mood = 'refuse';
  const page = await seat(browser, bar, {
    boot: {
      refuse: async (name, body) => {
        if (body.op !== 'act' || body.intent.type !== 'end') return null;
        if (mood === 'refuse') return { ok: false, error: 'slow' };
        await new Promise((resolve) => { setTimeout(resolve, 4_000); });
        return null;
      },
    },
  });
  await enterPub(page);
  await stage(page, 'table');
  await button(page, 'End turn').click();
  await expect(page.getByText('Easy. Give the bar a moment, then try that again.')).toBeVisible(SLOW);
  await expect(page.locator('[data-turn="yours"]')).toBeVisible();
  mood = 'slow';
  await button(page, 'End turn').click();
  await expect(page.getByText('Still waiting on the bar. Your move is on its way.')).toBeVisible(SLOW);
  await expect(page.locator('[data-turn="theirs"]')).toBeVisible(SLOW);
  await expect(page.getByText('Still waiting on the bar. Your move is on its way.')).toHaveCount(0);
  await page.context().close();
});

test('nothing forfeits on one press: not the flag, not the menu, not Back', async ({ browser }) => {
  const bar = dealt();
  const page = await seat(browser, bar, { viewport: { width: 390, height: 844 } });
  await enterPub(page);
  await stage(page, 'table');
  const ask = page.getByRole('dialog', { name: 'Forfeit the match?' });
  const leave = page.getByRole('dialog', { name: 'Leave the match?' });

  await button(page, 'Forfeit').click();
  await expect(ask).toContainText('10 ladder points');
  await expect(button(ask, 'Keep your stool')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(button(page, 'Forfeit')).toBeFocused();

  await button(page, '← Menu').click();
  await expect(leave).toBeVisible();
  await button(leave, 'Keep your stool').click();
  await expect(leave).toHaveCount(0);

  await page.goBack();
  await expect(leave).toBeVisible();
  await page.goBack();
  await expect(leave).toHaveCount(0);
  expect(bar.view(A).phase).toBe('main');
  await stage(page, 'table');

  await button(page, '← Menu').click();
  await button(leave, 'Forfeit. That is a loss').click({ delay: 20 });
  await expect(button(page, 'Battle')).toBeVisible(SLOW);
  expect(bar.view(A)).toMatchObject({ phase: 'over', youWon: false });
  // The loss it caused is on this device's record as well.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.totalBattles)).toBe(1);
  await page.context().close();
});

test('an invite is copied, opened from its link and seats two', async ({ browser }) => {
  test.setTimeout(90_000);
  const bar = room();
  const ada = await seat(browser, bar, { permissions: ['clipboard-read', 'clipboard-write'] });
  await enterPub(ada);
  await ada.getByRole('group', { name: 'House rule' }).locator('label').nth(1).click();
  await button(ada, 'Friend challenge').click();
  await expect(ada.getByLabel('Invite link')).toHaveValue(new RegExp(`\\?pub=${CODE}$`), SLOW);
  await button(ada, 'Copy link').click();
  await expect(ada.getByText('Link copied. They meet the door first.')).toBeVisible();
  expect(await ada.evaluate(() => navigator.clipboard.readText())).toContain(`?pub=${CODE}`);
  expect(bar.invites.get(CODE).rule).not.toBe('standard');

  // The link goes to the table it is for, not to the menu.
  const bea = await seat(browser, bar, { id: B, boot: { path: `/?pub=${CODE}` } });
  await expect(bea.getByLabel('Invite code')).toHaveValue(CODE, SLOW);
  await expect(bea.locator('[data-pub-host]')).toContainText('QA Bear is waiting', SLOW);
  await button(bea, 'Sit at their table').click();
  // The one who sat, and the one who was waiting without pressing anything.
  await expect(bea.locator('[data-pub-mulligan]')).toBeVisible(SLOW);
  await expect(ada.locator('[data-pub-mulligan]')).toBeVisible({ timeout: 20_000 });
  await ada.context().close();
  await bea.context().close();
});

test('a used code is refused beside the box it was typed in', async ({ browser }) => {
  const page = await seat(browser, room());
  await enterPub(page);
  await page.getByLabel('Invite code').fill('ffffffffff');
  await button(page, 'Sit at their table').click();
  await expect(page.locator('#pub-code-note')).toHaveText('That code is not open. It is used up, or mistyped.');
  await expect(page.getByLabel('Invite code')).toHaveAttribute('aria-describedby', 'pub-code-note');
  await page.context().close();
});

test('a reload in the middle of a match goes straight back to the table', async ({ browser }) => {
  const bar = dealt();
  const page = await seat(browser, bar);
  await enterPub(page);
  await stage(page, 'table');
  await page.reload();
  // By itself: the clock did not stop for the reload, and the menu says nothing
  // of a match that is on.
  await stage(page, 'table');
  await expect(page.locator('[data-pub-reveal]')).toHaveCount(0);
  await page.context().close();
});

test('a page that closes in the queue takes its player off the stool', async ({ browser }) => {
  const bar = room();
  const page = await seat(browser, bar);
  await enterPub(page);
  await button(page, 'Take a stool').click();
  await stage(page, 'queue');
  expect(bar.queued()).toEqual([A]);
  // The event a close raises. Playwright now and then loses the keepalive
  // request of a page that has really gone (cloud-save.spec.js).
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })));
  await expect.poll(() => bar.queued()).toEqual([]);
  await page.context().close();
});

// Every stage at every size it has to work at: nothing runs off the side,
// every control has 44 pixels for a finger both ways, and axe has no complaint.
const SIZES = [
  { width: 320, height: 568 }, { width: 360, height: 640 }, { width: 390, height: 844 },
  { width: 768, height: 1024 }, { width: 1366, height: 768 },
];
// What a finger meets, not the box: a hand overlaps, so each card is measured
// along a line through the strip of it that shows.
const shortOf44 = (page) => page.evaluate(() => {
  // What is open over the table covers what is under it, so it is measured alone.
  const scope = document.querySelector('[role="dialog"]') || document.querySelector('#pub-taunts') || document.querySelector('[data-screen="pub"]');
  const short = [];
  for (const el of scope.querySelectorAll('button, [role="button"][tabindex="0"], a[href], input:not([type="radio"])')) {
    if (!el.getClientRects().length) continue;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const box = el.getBoundingClientRect();
    const on = (x, y) => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === el || el.contains(hit)); };
    const across = [];
    for (let x = Math.floor(box.left); x <= box.right; x += 1) if (on(x, box.top + box.height / 2)) across.push(x);
    const wide = across.length;
    const middle = across[Math.floor(wide / 2)];
    let tall = 0;
    if (wide) for (let y = Math.floor(box.top); y <= box.bottom; y += 1) if (on(middle, y)) tall += 1;
    if (wide < 44 || tall < 44) short.push(`${el.getAttribute('aria-label') || el.textContent.trim()}: ${wide}x${tall}`);
  }
  window.scrollTo(0, 0);
  return short;
});
const looksRight = async (page, label) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label} runs off the side`).toBeLessThanOrEqual(0);
  await expect.poll(() => shortOf44(page), { message: `${label}: controls under 44px`, timeout: 5_000 }).toEqual([]);
  // Settled first: a half-faded line reads as a colour nobody will see.
  await page.waitForTimeout(700);
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.html.slice(0, 160)} ${n.failureSummary}`).join(' | ')}`), label).toEqual([]);
};

for (const viewport of SIZES) {
  const at = `${viewport.width}x${viewport.height}`;
  test(`every stage of the pub fits at ${at}`, async ({ browser }) => {
    test.setTimeout(150_000);
    const bar = room({ seed: 21 });
    const page = await seat(browser, bar, { viewport, boot: { social: { ok: true, rating: 1084 } } });
    await enterPub(page);
    await button(page, 'Friend challenge').click();
    await expect(page.locator('[data-pub-invite]')).toBeVisible(SLOW);
    await looksRight(page, `the lobby at ${at}`);
    await button(page, 'Take a stool').click();
    await stage(page, 'queue');
    await looksRight(page, `the queue at ${at}`);

    bar.handle(B, 'pvp-queue', { op: 'join', deck: HOUSE_DECK });
    await expect(page.locator('[data-pub-mulligan]')).toBeVisible(SLOW);
    await looksRight(page, `the opening hand at ${at}`);
    await button(page, 'Keep the hand').click();
    await expect.poll(() => bar.view(A).mulliganDone).toBe(true);
    bar.move(B, { type: 'mulligan', toss: [] });
    untilSwing(bar);
    await expect(page.locator('[data-lit="ready"]').first()).toBeVisible(SLOW);
    await looksRight(page, `the table at ${at}`);
    // Both rows, the hand and every control are on the screen at once.
    const outside = await page.evaluate(() => [...document.querySelectorAll('[data-pub-table] li, [data-pub-table] button')]
      .filter((el) => el.getClientRects().length && !el.closest('[role="region"]'))
      .filter((el) => { const r = el.getBoundingClientRect(); return r.top < -1 || r.bottom > window.innerHeight + 1; })
      .map((el) => el.textContent.slice(0, 40)));
    expect(outside, `off the screen at ${at}`).toEqual([]);

    await page.getByRole('button', { name: /^Swing with / }).first().click();
    await looksRight(page, `aiming at ${at}`);
    await page.keyboard.press('Escape');
    await button(page, 'Taunts').click();
    await looksRight(page, `the taunts at ${at}`);
    await page.keyboard.press('Escape');
    await button(page, 'Forfeit').click();
    await looksRight(page, `the question at ${at}`);
    await button(page, 'Forfeit. That is a loss').click();
    await expect(page.getByRole('heading', { name: OVER })).toBeVisible(SLOW);
    await looksRight(page, `the end at ${at}`);
    await page.context().close();
  });
}

// The line that says the server is not answering lies across the top, where the
// rival's rail and "← Menu" are. The table starts below it.
for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 664 }]) {
  test(`the table makes room for the outage line at ${viewport.width}x${viewport.height}`, async ({ browser }) => {
    test.skip(!!process.env.E2E_PREVIEW, 'reaches into the health module from /src');
    const bar = room({ seed: 21 });
    const page = await seat(browser, bar, { viewport });
    await enterPub(page);
    await button(page, 'Take a stool').click();
    await stage(page, 'queue');
    bar.handle(B, 'pvp-queue', { op: 'join', deck: HOUSE_DECK });
    await button(page, 'Keep the hand').click(SLOW);
    await expect.poll(() => bar.view(A).mulliganDone).toBe(true);
    bar.move(B, { type: 'mulligan', toss: [] });
    untilSwing(bar);
    await expect(page.locator('[data-lit="ready"]').first()).toBeVisible(SLOW);
    await page.evaluate(async () => {
      const health = await import('/src/lib/supabaseHealth.js');
      health.noteFailure();
      health.noteFailure();
    });
    const line = page.getByRole('status').filter({ hasText: "The club's books aren't answering" });
    await expect(line).toBeVisible();
    await expect.poll(() => line.evaluate((el) => {
      const foot = el.getBoundingClientRect().bottom;
      return [...document.querySelectorAll('button, [data-pub-foe], [data-pub-table] li')]
        .filter((on) => !el.contains(on) && on.getClientRects().length)
        .filter((on) => { const r = on.getBoundingClientRect(); return r.top < foot || r.bottom > window.innerHeight + 1; })
        .map((on) => on.getAttribute('aria-label') || on.textContent.slice(0, 40));
    }), { message: 'under the line, or pushed off the screen' }).toEqual([]);
    await page.context().close();
  });
}

// Leaving the pub drops the invite the player arrived with. A ghost fight is a
// way out too, and used to leave the old code waiting in the field.
test('an invite link\'s code is gone from the pub after a ghost fight', async ({ page }) => {
  await stubSupabase(page);
  // As the function answers: a seat that was never taken is 'empty'.
  let waiting = false;
  await page.route('**/functions/v1/pvp-queue', (route) => {
    const { op } = route.request().postDataJSON() || {};
    if (op === 'join') waiting = true;
    if (op === 'leave') waiting = false;
    return route.fulfill({
      json: waiting ? { ok: true, status: 'waiting', offerGhost: true, rating: 1000 } : { ok: true, status: op === 'leave' ? 'left' : 'empty', offerGhost: false },
    });
  });
  await page.route('**/rest/v1/rpc/draw_ghost', (route) => route.fulfill({
    json: {
      ok: true, match_id: '33333333-3333-4333-8333-333333333333', rival_name: 'DreadBear',
      label: 'Saved deck', deck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      rival_rating: 1050, your_rating: 1000, kind: 'ghost',
    },
  }));
  await seedSignedIn(page);
  await page.goto('/?pub=PUBCODE1');
  await expect(page.getByLabel('Invite code')).toHaveValue('PUBCODE1', SLOW);
  await page.getByRole('button', { name: 'Take a stool' }).click();
  await page.getByRole('button', { name: 'Nobody human. Fight a ghost.' }).click(SLOW);
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: '← Menu' }).click();
  await page.getByRole('dialog', { name: 'Leave this battle?' })
    .getByRole('button', { name: 'Concede — counts as a loss' }).click();

  // Every ladder brawl ends at the ladder.
  const ladder = page.getByRole('dialog', { name: 'The ladder' });
  await ladder.getByRole('button', { name: 'Close the ladder' }).click(SLOW);
  await expect(ladder).toHaveCount(0);
  await page.getByRole('button', { name: 'Pub Brawl' }).click();
  await expect(page.getByLabel('Invite code')).toHaveValue('', SLOW);
});
