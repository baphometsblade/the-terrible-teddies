// The front page against the game it sells. Every figure on it is worked out
// again here from the tables the game plays from, and the copy the page is
// printed with is held to the room it has and to who is speaking.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALL_CARDS, FRESH_START } from '@/stores/gameStore';
import { applyHouseIntent, createHouseFight } from '@/lib/houseBattle';
import { liveDifficultyConfig } from '@/lib/houseEngine';
import { playerEnergyForTurn } from '@/components/GameBoard/turn';
import { canAttack } from '@/utils/battleUtils';
import { createMatch } from '@/lib/combat/engine';
import { dailyFightFor } from '@/lib/dailyFight';
import { stampMove } from '@/lib/moves';
import { practiceGate } from '@/lib/practice';
import { structuredData } from '@/lib/structuredData';
import { CONTENT_NOTICE } from '@/lib/contentNotice';
import { LANDING } from '@/lib/publicCopy';
import { BUNDLED_SEASONS, BUNDLED_SEASON_IDS } from '@/data/seasonsCatalog';
import * as copy from './copy';
import { BOX, BOX_TITLE, BUDGET, CAST, CLOSING, FIGHT, FIGHT_WORDS, STEPS, STEPS_TITLE } from './copy';

const source = (path) => readFileSync(join(process.cwd(), path), 'utf8');
const card = (id) => ALL_CARDS.find((c) => c.id === id);
const box = (id) => BOX.find((item) => item.id === id);
const step = (id) => STEPS.find((item) => item.id === id);
const numbers = (text) => (text.match(/\d+/g) || []).map(Number);

const deal = (difficulty) => createHouseFight({
  seed: 7,
  playerCards: FRESH_START.cardIds.map(card),
  opponentCards: FRESH_START.cardIds.map(card),
  difficulty,
});
const DIFFICULTIES = Object.keys(liveDifficultyConfig());

describe('the fight on the table', () => {
  it('is played with real cards, at the numbers a Normal fight puts on them', () => {
    const { attackMod, defenseMod } = liveDifficultyConfig().normal;
    for (const [side, bears] of [['his', [CAST.hank]], ['yours', [CAST.walt, CAST.lana]]]) {
      for (const bear of bears) {
        const real = card(bear.id);
        const theirs = side === 'his';
        expect({ name: bear.name, rarity: bear.rarity, cost: bear.cost, attack: bear.attack, health: bear.health }, bear.name)
          .toEqual({
            name: real.name,
            rarity: real.rarity,
            cost: real.cost,
            attack: real.attack + (theirs ? attackMod : 0),
            health: real.defense + (theirs ? defenseMod : 0),
          });
        expect(real.type, bear.name).toBe('action');
      }
    }
  });

  it('deals both sides the health a Normal fight does', () => {
    const fight = deal('normal');
    expect(FIGHT.chuckHealth).toBe(fight.opponent.hp);
    expect(FIGHT.playerHealth).toBe(fight.player.hp);
  });

  // The loop's own fight, played on the house engine from the same table.
  it('goes the way the rules take it', () => {
    const table = { ...deal('normal'), phase: 'main' };
    const seat = (bear) => stampMove({
      ...card(bear.id), instanceId: bear.who, attack: bear.attack, currentHp: bear.health, summoningSick: false, hasAttacked: false,
    });
    table.player = { ...table.player, field: [seat(CAST.walt), seat(CAST.lana)] };
    table.opponent = { ...table.opponent, field: [seat(CAST.hank)] };

    // Step two's sentence: a bear in the way is a bear in the way.
    expect(applyHouseIntent(table, { t: 'attack', a: 'lana', g: 'face' })).toMatchObject({ ok: false, reason: 'blocked' });

    const first = applyHouseIntent(table, { t: 'attack', a: 'walt', g: 'hank' });
    expect(first.ok).toBe(true);
    expect(first.state.opponent.field).toEqual([]);
    expect(first.state.opponent.hp).toBe(FIGHT.chuckHealth);
    expect(first.state.player.field.map((bear) => bear.instanceId)).toEqual(['walt', 'lana']);

    const second = applyHouseIntent(first.state, { t: 'attack', a: 'lana', g: 'face' });
    expect(second.ok).toBe(true);
    expect(second.state.opponent.hp).toBe(FIGHT.chuckHealth - CAST.lana.attack);

    // One drink puts back what she took: a real card's heal.
    expect(FIGHT.drink).toBe(CAST.lana.attack);
    expect(ALL_CARDS.some((c) => c.effect === 'heal' && c.amount === FIGHT.drink)).toBe(true);
  });

  it('empties his meter by what he lost', () => {
    const css = source('src/components/landing/landing.css');
    const [, least] = css.match(/@keyframes lf-chuck-bar \{[\s\S]*?scaleX\((0\.\d+)\)/);
    expect(Number(least)).toBeCloseTo((FIGHT.chuckHealth - CAST.lana.attack) / FIGHT.chuckHealth, 2);
  });

  it('is described to a screen reader with the numbers in the picture', () => {
    for (const bear of Object.values(CAST)) expect(FIGHT_WORDS).toContain(bear.name);
    expect(numbers(FIGHT_WORDS)).toEqual([FIGHT.chuckHealth, FIGHT.playerHealth]);
  });

  // Most of the deck's names are not fit for a page a search engine reads. The
  // three on the table were picked because theirs are. (Chuck is a card too, but
  // on this page he is the opponent.)
  it('names those three cards and no others, in the copy and in what a crawler reads', () => {
    const html = source('index.html');
    const seo = html.slice(html.indexOf('id="seo-landing"'));
    const words = JSON.stringify([copy, LANDING]) + seo;
    const escaped = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const named = ALL_CARDS.map((c) => c.name).filter((name) => name !== 'Chuck' && new RegExp(`\\b${escaped(name)}(?!\\w)`, 'i').test(words));
    expect(named.sort()).toEqual(Object.values(CAST).map((bear) => bear.name).sort());
  });
});

describe('how a fight goes', () => {
  it('quotes the energy curve', () => {
    const curve = Array.from({ length: 60 }, (_, i) => playerEnergyForTurn(i + 1));
    expect(numbers(step('play').text)).toEqual([curve[0], Math.max(...curve)]);
  });

  it('says most bears wait a turn, and most do', () => {
    const bears = ALL_CARDS.filter((c) => c.type === 'action');
    const waiting = bears.filter((c) => c.ability !== 'rush');
    expect(waiting.length).toBeGreaterThan(bears.length / 2);
    expect(canAttack({ ...waiting[0], currentHp: waiting[0].defense, summoningSick: true })).toBe(false);
    expect(step('play').text).toMatch(/Most bears need a turn/);
  });

  it('quotes the health on both sides of the table, easiest first', () => {
    const chucks = DIFFICULTIES.map((difficulty) => deal(difficulty).opponent.hp);
    expect(numbers(step('finish').text)).toEqual([deal('normal').player.hp, ...chucks]);
  });
});

describe('what is in the box', () => {
  it('counts the cards', () => {
    expect(Number(box('cards').figure)).toBe(ALL_CARDS.length);
    const kinds = new Set(ALL_CARDS.map((c) => c.type));
    expect([...kinds].sort()).toEqual(['action', 'special', 'trap']);
  });

  // A seasonal card is in no pack and no grant once its season is over
  // (isCardAvailable), so a count that leaves that out is a promise the shop
  // breaks in January.
  it('says how many of them are only dealt at Christmas', () => {
    const seasonal = ALL_CARDS.filter((c) => BUNDLED_SEASON_IDS.has(c.id));
    expect(seasonal).toHaveLength(10);
    expect(BUNDLED_SEASONS.map((s) => s.theme)).toEqual(['christmas-party']);
    expect(box('cards').text).toContain('Ten only come out at Christmas.');
  });

  it('counts the ways to have Chuck, by name', () => {
    expect(Number(box('hard').figure)).toBe(DIFFICULTIES.length);
    for (const name of DIFFICULTIES) expect(box('hard').text.toLowerCase()).toContain(name);
  });

  it('has one Nightly a date, the same for everyone who opens it', () => {
    const tonight = dailyFightFor(new Date(2026, 11, 23, 9));
    expect(dailyFightFor(new Date(2026, 11, 23, 23))).toEqual(tonight);
    expect(dailyFightFor(new Date(2026, 11, 24, 9)).key).not.toBe(tonight.key);
    expect(box('nightly').figure).toBe('1');
  });

  it('counts the seats at a Pub Brawl', () => {
    const deck = FRESH_START.cardIds.slice(0, 10);
    const match = createMatch({ seed: 1, deckA: deck, deckB: deck, nameA: 'A', nameB: 'B' });
    expect(Object.keys(match.seats)).toHaveLength(Number(box('pub').figure));
  });

  it('is free to sit down to, before an account', () => {
    const offer = structuredData().offers;
    expect(box('free').figure).toBe(`$${offer.price}`);
    expect(offer.priceCurrency).toBe('USD');
    expect(practiceGate({ ...FRESH_START, ownerUserId: null })).toBe('offer');
    // Gems are sold for money when the till is open. The page may not leave
    // that out next to a zero.
    expect(box('free').text).toMatch(/Gems are optional, and cost real money/);
  });
});

describe('the words', () => {
  const chuck = [FIGHT.opener, FIGHT.hit, FIGHT.twin];
  const house = [
    ...Object.values(LANDING), STEPS_TITLE, BOX_TITLE, ...Object.values(CLOSING), FIGHT.caption, FIGHT.yours, FIGHT.his, FIGHT_WORDS,
    ...STEPS.flatMap((s) => [s.title, s.text]),
    ...BOX.flatMap((b) => [b.label, b.text]),
  ];

  it('fit the room they have', () => {
    for (const line of chuck) expect(line.length, line).toBeLessThanOrEqual(BUDGET.bubble);
    expect(FIGHT.caption.length).toBeLessThanOrEqual(BUDGET.caption);
    for (const s of STEPS) {
      expect(s.title.length, s.title).toBeLessThanOrEqual(BUDGET.stepTitle);
      expect(s.text.length, s.text).toBeLessThanOrEqual(BUDGET.stepText);
    }
    for (const b of BOX) {
      expect(b.label.length, b.label).toBeLessThanOrEqual(BUDGET.boxLabel);
      expect(b.text.length, b.text).toBeLessThanOrEqual(BUDGET.boxText);
    }
    for (const label of [LANDING.enter, CLOSING.enter]) expect(label.length, label).toBeLessThanOrEqual(BUDGET.enter);
  });

  it('are Chuck in capitals, and the house never raising its voice', () => {
    for (const line of chuck) expect(line).toBe(line.toUpperCase());
    for (const line of house) {
      expect(line, line).not.toContain('!');
      expect(line, line).not.toMatch(/\b[A-Z]{3,}\b/);
    }
  });

  it('give the two ways in two names, so neither is mistaken for the other', () => {
    expect(CLOSING.enter).not.toBe(LANDING.enter);
    expect(LANDING.enter).toContain('door');
    expect(CLOSING.enter).toContain('door');
  });

  it('stay fit for a search result', () => {
    const page = [...house, ...chuck].join(' ');
    expect(page).not.toMatch(/\b(fuck|shit|cock|dick|pussy|cunt|cum|tits|porn|blowjob|naked|nude)\w*/i);
  });
});

describe('the page for whoever does not run JavaScript', () => {
  const html = source('index.html');
  const start = html.indexOf('<div id="seo-landing"');
  const doc = new DOMParser().parseFromString(html.slice(start, html.indexOf('<noscript>', start)), 'text/html');
  const textOf = (selector) => [...doc.querySelectorAll(selector)].map((el) => el.textContent.replace(/\s+/g, ' ').trim());

  it('says what the drawn one says, in the same order', () => {
    expect(textOf('h1')).toEqual([LANDING.title]);
    expect(textOf('h2')).toEqual([STEPS_TITLE, BOX_TITLE, LANDING.lede]);
    expect(textOf('h3')).toEqual([...STEPS.map((s) => s.title), ...BOX.map((b) => `${b.figure} ${b.label}`)]);
    const paragraphs = textOf('p');
    for (const line of [
      LANDING.eyebrow, LANDING.hook, LANDING.facts, LANDING.body, LANDING.detail,
      ...STEPS.map((s) => s.text), ...BOX.map((b) => b.text),
      `Adults only. Contains ${CONTENT_NOTICE}.`,
    ]) expect(paragraphs, line).toContain(line);
  });

  it('keeps the legal links', () => {
    expect([...doc.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/terms', '/privacy']);
  });
});

describe('what the drawn half may load', () => {
  const files = ['LandingTour.js', 'copy.js', 'bears.jsx', 'TableScene.jsx', 'HouseTour.jsx', 'landing.css'];

  it('is no card art and none of the game', () => {
    for (const file of files) {
      const text = source(`src/components/landing/${file}`).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      expect(text, file).not.toMatch(/\/cards\/|url\((?!#)|gameStore|TeddyCard|game-chrome|framer-motion|supabase/);
    }
  });

  // An ordinary CSS import would join the one stylesheet every first paint
  // waits for, the door's and the game's with it.
  it('brings its own styles along', () => {
    const importers = files.filter((file) => source(`src/components/landing/${file}`).includes('landing.css'));
    expect(importers.filter((file) => file !== 'landing.css')).toEqual(['TableScene.jsx']);
    expect(source('src/components/landing/TableScene.jsx')).toContain("from './landing.css?inline'");
  });

  it('moves transform and opacity only, and stops when it is asked to', () => {
    const css = source('src/components/landing/landing.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const frames = [...css.matchAll(/@keyframes [\w-]+ \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map((m) => m[1]);
    expect(frames.length).toBe([...css.matchAll(/@keyframes/g)].length);
    for (const body of frames) {
      for (const [, name] of body.matchAll(/([a-z-]+)\s*:/g)) {
        expect(['transform', 'opacity', 'animation-timing-function']).toContain(name);
      }
    }
    expect(css).toContain('[data-motion="off"]');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).not.toContain('backdrop-filter');
  });
});
