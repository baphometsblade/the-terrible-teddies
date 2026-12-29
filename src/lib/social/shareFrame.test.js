import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import loadConfig from 'tailwindcss/loadConfig';
import { RARITY_ORDER } from '../rarity.js';
import { drawVictoryCard, victorySpec } from './victoryCard.js';
import { drawPullCard, pullSpec } from './pullShare.js';
import { drawNightlyCard, nightlySpecFor } from './nightlyShare.js';
import { BRASS_TEXT, FELT_LIGHT, INK, metalOf, shareInk } from './shareFrame.js';
import { bearSvg } from './shareBear.jsx';

// The three pictures a player can send are what a stranger sees of the game.
// They were set in the browser's own serif on plain navy, and the ladder's
// printed the rung and the rating twice.

const HERE = resolve(process.cwd(), 'src/lib/social');
const NIGHT = '2026-12-08';

// A context that keeps what is written on it, and in what face.
const recorder = () => {
  const drawn = [];
  const ctx = {
    font: '',
    measureText: (text) => ({ width: text.length * Number(/(\d+)px/.exec(ctx.font)[1]) * 0.6 }),
    fillText: (text, x, y) => drawn.push({ text, x, y, font: ctx.font }),
    fillRect() {}, strokeRect() {}, beginPath() {}, rect() {}, fill() {}, stroke() {},
  };
  return { ctx, drawn };
};
const CARDS = {
  'a standing': [drawVictoryCard, victorySpec({ name: 'Ada', tier: 'Getting Handsy', rating: 1100 })],
  'a ladder win': [drawVictoryCard, victorySpec({ name: 'Ada', won: true, tier: 'Getting Handsy', rating: 1112, rivalName: 'DreadBear' })],
  'a ladder loss': [drawVictoryCard, victorySpec({ name: 'Ada', won: false, tier: 'Getting Handsy', rating: 988, rivalName: 'DreadBear' })],
  'a pull': [drawPullCard, pullSpec([...RARITY_ORDER, 'common', 'common', 'rare'].map((rarity) => ({ rarity })))],
  'a Nightly win': [drawNightlyCard, nightlySpecFor({ dailyKey: NIGHT, dailyResult: 'win', dailyStreak: 4, dailyBest: 11 }, NIGHT, { turn: 7, health: 12 })],
  'a Nightly loss': [drawNightlyCard, nightlySpecFor({ dailyKey: NIGHT, dailyResult: 'loss', dailyStreak: 0, dailyBest: 11 }, NIGHT, { turn: 9, health: 0 })],
};
const wordsOf = ([draw, spec]) => {
  const { ctx, drawn } = recorder();
  expect(draw(ctx, spec)).toBe(true);
  return drawn;
};

describe('the pictures players share', () => {
  it('are never set in the browser\'s own serif', () => {
    const drawing = readdirSync(HERE)
      .filter((name) => /\.jsx?$/.test(name) && !/\.test\./.test(name))
      .map((name) => [name, readFileSync(resolve(HERE, name), 'utf8')])
      .filter(([, source]) => /\bctx\b/.test(source));
    expect(drawing.map(([name]) => name)).toEqual(expect.arrayContaining(['nightlyShare.js', 'pullShare.js', 'victoryCard.js']));
    for (const [name, source] of drawing) {
      expect(source, name).not.toMatch(/Georgia|Times New Roman|(?<!sans-)\bserif\b/);
    }
  });

  it.each(Object.entries(CARDS))('%s is set in the game\'s own face, inside the frame', (_name, card) => {
    const drawn = wordsOf(card);
    expect(drawn.length).toBeGreaterThan(3);
    for (const { text, font, y } of drawn) {
      expect(font, text).toMatch(/^(600|800) \d+px "Baloo 2"/);
      expect(y, text).toBeGreaterThan(40);
      expect(y, text).toBeLessThan(960 - 56);
    }
  });

  it.each(Object.entries(CARDS))('%s says the name of the game once, and that it is for adults', (_name, card) => {
    const words = wordsOf(card).map((d) => d.text);
    expect(words.filter((word) => /terrible teddies/i.test(word))).toEqual(['Terrible Teddies']);
    expect(words.filter((word) => word === '18+')).toHaveLength(1);
  });

  it.each(['a standing', 'a ladder win', 'a ladder loss'])('%s prints the rung and the rating once each', (name) => {
    const [, spec] = CARDS[name];
    const words = wordsOf(CARDS[name]).map((d) => d.text).join('\n');
    expect(words.split(spec.tier)).toHaveLength(2);
    expect(words.split(spec.rating)).toHaveLength(2);
  });

  it('makes the rating the largest thing on a ladder card', () => {
    const drawn = wordsOf(CARDS['a standing']);
    const px = ({ font }) => Number(/(\d+)px/.exec(font)[1]);
    const rating = drawn.find((d) => d.text === '1100');
    for (const other of drawn) if (other !== rating) expect(px(other), other.text).toBeLessThan(px(rating));
  });

  it('counts a pull once, by rarity', () => {
    const words = wordsOf(CARDS['a pull']).map((d) => d.text);
    for (const [rarity, count] of Object.entries(CARDS['a pull'][1].counts)) {
      expect(words.filter((word) => word.toLowerCase() === rarity)).toHaveLength(1);
      expect(words, rarity).toContain(String(count));
    }
  });
});

// A canvas reads no classes, so the frame has the game's colours written out.
describe('the frame\'s colours', () => {
  const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8');

  it('are the ones the palette has', () => {
    const { night, felt, plush, brass } = loadConfig(resolve(process.cwd(), 'tailwind.config.js')).theme.extend.colors;
    expect(INK).toEqual({
      night: night[950], wood: night[900], felt: felt[800], cream: plush[100], plush: plush[200], soft: plush[300], brass: brass[300],
    });
  });

  it('light the cloth and the brass as the board does', () => {
    const css = read('src/index.css');
    const rule = (name) => new RegExp(`\\.${name} \\{([^}]*)\\}`).exec(css)[1];
    for (const [, colour] of BRASS_TEXT) expect(rule('text-brass-gradient')).toContain(colour);
    for (const light of Object.values(FELT_LIGHT)) expect(rule('felt-table')).toContain(light);
  });

  it('have a metal for every tier', () => {
    for (const rarity of RARITY_ORDER) {
      const stops = metalOf(rarity);
      expect(stops.length, rarity).toBeGreaterThan(2);
      for (const [at] of stops) expect(at).toBeLessThanOrEqual(1);
    }
  });
});

// The front page's bear, drawn on its own: a picture has no page around it to
// lend it the paint, and a missing one leaves a black bear without an error.
describe('the bear on the picture', () => {
  const bears = Object.values(CARDS).map(([, spec]) => spec.bear);

  it.each([...bears, { who: 'lana', down: true }].map((bear) => [`${bear.who}${bear.down ? ', down' : ''}`, bear]))('%s brings his own paint and size', (_name, bear) => {
    const source = bearSvg(bear);
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.documentElement.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(Number(doc.documentElement.getAttribute('width'))).toBeGreaterThan(0);
    expect(Number(doc.documentElement.getAttribute('height'))).toBeGreaterThan(0);
    const used = [...source.matchAll(/url\(#([^)]+)\)/g)].map(([, id]) => id);
    expect(used.length).toBeGreaterThan(0);
    for (const id of new Set(used)) expect(doc.querySelectorAll(`[id="${id}"]`), id).toHaveLength(1);
  });
});

// A canvas draws a face the page has not fetched yet as the next one in the
// list, and a picture is drawn once.
describe('what a picture waits for', () => {
  afterEach(() => {
    delete document.fonts;
    vi.useRealTimers();
  });
  const spec = victorySpec({ name: 'Ada', rating: 1100 });

  it('is both weights of the game\'s face', async () => {
    const asked = [];
    let arrive;
    const arrived = new Promise((resolve) => { arrive = resolve; });
    Object.defineProperty(document, 'fonts', {
      configurable: true, value: { load: (font) => { asked.push(font); return arrived; } },
    });
    let ready = false;
    const work = shareInk(spec).then(() => { ready = true; });
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(asked.map((font) => /^(\d+) \d+px "Baloo 2"/.exec(font)?.[1])).toEqual(['600', '800']);
    expect(ready).toBe(false);
    arrive([]);
    await work;
    expect(ready).toBe(true);
  });

  it.each([
    ['never comes', () => new Promise(() => {})],
    ['is refused', () => Promise.reject(new Error('refused'))],
  ])('is not waited for past three seconds when it %s', async (_how, load) => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    const ready = vi.fn();
    shareInk(spec).then(ready);
    await vi.advanceTimersByTimeAsync(3000);
    expect(ready).toHaveBeenCalledWith(null);
  });
});
