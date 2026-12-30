import { describe, it, expect, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ALL_CARDS } from '@/stores/gameStore';
import { ABILITY_LABELS, abilityLabel, abilityRules } from '@/lib/abilities';
import TeddyCard from './TeddyCard';
import { CardDetailDialog } from './TeddyCollection';
import { CardPreview } from './GameBoard/GameBoard';

// An ability has two names: the key the engine reads ('fury') and the word the
// card prints ('Whiskey'). The panel beside a card printed the key, so a player
// who opened it to learn what the word meant was told a different word.

// One card for each ability there is on a card.
const holders = Object.keys(ABILITY_LABELS)
  .map((key) => ALL_CARDS.find((card) => card.ability === key))
  .filter(Boolean);
// The keys that are not also the printed word ('smitten' is Smitten).
const renamed = holders.filter((card) => abilityLabel(card.ability).toLowerCase() !== card.ability);

let host;
let root;
const render = (element) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(element));
  return host;
};
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
});

const PLACEMENT = { place: 'mid', x: 0, y: 0, w: 300, h: 300, zoom: 1, layout: 'column' };

describe('an ability is called what the card calls it', () => {
  it('has cards to check', () => {
    expect(holders.length).toBeGreaterThan(15);
    expect(renamed.length).toBeGreaterThan(10);
  });

  it('in the Collection\'s detail', () => {
    for (const card of holders) {
      render(createElement(CardDetailDialog, { cards: [{ ...card, owned: true }], index: 0, onIndex() {}, onClose() {} }));
      const stat = [...host.querySelectorAll('dt')].find((dt) => dt.textContent === 'Ability').parentElement;
      expect(stat.querySelector('dd > span').textContent, card.name).toBe(abilityLabel(card.ability));
      act(() => root.unmount());
      host.remove();
    }
  });

  it('in the caption of the card enlarged on the board', () => {
    for (const card of holders) {
      render(createElement(CardPreview, { card, placement: PLACEMENT, rules: abilityRules(card.ability) }));
      const names = [...host.querySelectorAll('p > span.font-display')].map((el) => el.textContent);
      expect(names, card.name).toContain(abilityLabel(card.ability));
      if (renamed.includes(card)) expect(names, card.name).not.toContain(card.ability);
      act(() => root.unmount());
      host.remove();
    }
  });

  it('in the tooltip on the card itself', () => {
    for (const card of renamed) {
      render(createElement(TeddyCard, { teddy: card }));
      const tips = [...host.querySelectorAll('[title]')].map((el) => el.getAttribute('title'));
      expect(tips, card.name).toContain(abilityLabel(card.ability));
      expect(tips, card.name).not.toContain(card.ability);
      act(() => root.unmount());
      host.remove();
    }
  });

  // The three places above are not the only ones that could: no screen draws
  // the key as text.
  it('and no screen draws the key as text', () => {
    const files = [];
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.jsx$/.test(path) && !/\.test\.jsx$/.test(path)) files.push(path);
    });
    walk('src');
    expect(files.length).toBeGreaterThan(50);
    // {card.ability} anywhere but in a prop or a template string, and
    // {ability} straight after a tag.
    const drawn = /(?<![=$])\{\s*[\w$?.[\]]+\.ability\s*\}|(?<!=)>\s*\{\s*ability\s*\}/g;
    const found = files.flatMap((path) => (readFileSync(path, 'utf8').match(drawn) || []).map((hit) => `${path}: ${hit}`));
    expect(found).toEqual([]);
  });
});
