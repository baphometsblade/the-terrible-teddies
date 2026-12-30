import { test, expect, bootToMainMenu, SLOW, slowOpener } from './helpers/session.js';

// Pulling a card: onto the table to play it, at a target to swing. It is the
// second way to do both (a tap and the keyboard are the first, board.spec.js),
// so what is checked here is that it does the same thing, that letting go
// anywhere else does nothing, and that a finger is as good as a mouse.
const middle = async (locator) => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const ghost = (page) => page.locator('[data-drag-ghost]');
const thread = (page) => page.locator('.aim-thread');
const own = (page) => page.locator('[data-field="player"]:not([data-exiting])');
const hand = (page) => page.locator('[data-hand-id]:not([inert])');
const attacker = (page) => page.getByRole('button', { name: /^Select .+ to attack$/ });

// Six bears and nothing else, so whatever is pulled is a creature.
const toBattle = async (page) => {
  await page.addInitScript(() => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    stored.state.currentDeck = [1, 2, 3, 4, 5, 6];
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await slowOpener(page);
  await page.reload();
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
};
const toTurnTwo = async (page) => {
  await page.getByRole('button', { name: 'End Turn' }).click();
  await expect(page.getByText(/Turn 2/)).toBeVisible(SLOW);
  await expect(attacker(page).first()).toBeVisible(SLOW);
};

// One hand to pull with: a mouse, or a finger through the browser's own touch
// input, so that touch-action and pointercancel are the real ones.
const mouse = (page) => ({
  down: async (p) => { await page.mouse.move(p.x, p.y); await page.mouse.down(); },
  to: (p) => page.mouse.move(p.x, p.y, { steps: 8 }),
  up: () => page.mouse.up(),
});
const finger = async (page) => {
  const cdp = await page.context().newCDPSession(page);
  let at = null;
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  return {
    down: (p) => { at = p; return send('touchStart', [p]); },
    to: async (p) => {
      for (let i = 1; i <= 8; i++) {
        await send('touchMove', [{ x: at.x + ((p.x - at.x) * i) / 8, y: at.y + ((p.y - at.y) * i) / 8 }]);
      }
      at = p;
    },
    up: () => send('touchEnd', []),
  };
};

const pulls = (use, touch) => {
  test.use(use);

  test('a bear pulled onto the table is played, once', async ({ page }) => {
    await bootToMainMenu(page);
    await toBattle(page);
    const by = touch ? await finger(page) : mouse(page);
    const playable = page.getByRole('button', { name: /^Play / }).first();
    const held = await hand(page).count();
    const from = await playable.boundingBox();
    const start = { x: from.x + 22, y: from.y + from.height / 2 };
    const felt = await middle(page.locator('.felt-table'));

    // Let go over the hand again: nothing was played.
    await by.down(start);
    await by.to({ x: felt.x, y: felt.y + 40 });
    await expect(ghost(page)).toBeVisible();
    await expect(page.locator('[data-drop="over"]')).toHaveCount(1);
    await by.to({ x: start.x, y: start.y - 4 });
    await expect(page.locator('[data-drop="over"]')).toHaveCount(0);
    await by.up();
    await expect(ghost(page)).toHaveCount(0);
    await expect(own(page)).toHaveCount(0);
    await expect(hand(page)).toHaveCount(held);

    await by.down(start);
    await by.to({ x: felt.x, y: felt.y + 40 });
    await by.up();
    await expect(own(page)).toHaveCount(1);
    await expect(ghost(page)).toHaveCount(0);
    await expect(hand(page)).toHaveCount(held - 1);
    await expect(page.locator('[data-turn-slip]')).toContainText('played 1');
  });

  test('a ready bear pulled at a target swings at it, and nowhere else', async ({ page }) => {
    await bootToMainMenu(page);
    await toBattle(page);
    await page.getByRole('button', { name: /^Play / }).first().focus();
    await page.keyboard.press('Enter');
    await expect(own(page)).toHaveCount(1);
    await toTurnTwo(page);
    const by = touch ? await finger(page) : mouse(page);
    const bear = attacker(page).first();
    const start = await middle(bear);

    // Pulled out and brought back to its own place it stays picked, as a tap
    // would leave it. Let go over nothing it is put down. Neither is a swing.
    const prompt = page.getByText(/^Pick a victim/);
    const hand0 = await middle(hand(page).first());
    await by.down(start);
    await by.to({ x: start.x + 90, y: start.y - 60 });
    await expect(thread(page)).toBeVisible();
    await by.to(start);
    await by.up();
    await expect(prompt).toBeVisible();
    await by.down(await middle(own(page).first()));
    await by.to(hand0);
    await by.up();
    await expect(prompt).toHaveCount(0);
    await expect(page.getByText('Exhausted')).toHaveCount(0);

    const foe = page.locator('[data-field="opponent"]:not([data-exiting])').first();
    const mark = (await foe.count()) ? foe : page.locator('[data-hero="opponent"]');
    await by.down(await middle(own(page).first()));
    await by.to(await middle(mark));
    await by.up();
    await expect(thread(page)).toHaveCount(0);
    await expect(attacker(page)).toHaveCount(0);
    await expect(page.locator('[data-turn-slip]')).toContainText(/dealt \d|traps?|dropped/);
  });
};

test.describe('with a mouse', () => pulls({ viewport: { width: 1280, height: 800 } }, false));
test.describe('with a finger', () => pulls({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, true));
