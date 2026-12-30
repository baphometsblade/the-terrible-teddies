import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import RapSheets, { ALSO, DRAWERS, sheetsInDeck } from './RapSheets';
import { ABILITY_SHEETS, TUTORIAL_STEPS } from './Tutorial';
import { ALL_CARDS, FRESH_START, useGameStore } from '@/stores/gameStore';
import { ABILITY_LABELS, ABILITY_RULES } from '@/lib/abilities';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const shipped = [...new Set(ALL_CARDS.map((c) => c.ability).filter((a) => a && a !== 'none'))].sort();

describe('the ability page has a place for every ability', () => {
  it('files each one a card carries in exactly one drawer', () => {
    const filed = DRAWERS.flatMap((d) => d.keys);
    expect([...filed].sort()).toEqual([...new Set(filed)].sort());
    expect(shipped.filter((a) => !filed.includes(a)), 'in no drawer').toEqual([]);
    expect(filed.filter((a) => !ABILITY_RULES[a]), 'filed, but no such ability').toEqual([]);
    for (const { keys } of DRAWERS) expect(keys.length).toBeGreaterThan(0);
  });

  it('heads each sheet with the word the card prints, and has a joke for every one', () => {
    expect(ABILITY_SHEETS.filter((s) => !s.key).map((s) => s.name), 'headed with a word no card prints').toEqual([]);
    expect(ABILITY_SHEETS.map((s) => s.key).sort()).toEqual(DRAWERS.flatMap((d) => d.keys).sort());
    for (const sheet of ABILITY_SHEETS) {
      expect(sheet.name).toBe(ABILITY_LABELS[sheet.key]);
      expect(sheet.joke.length, sheet.key).toBeGreaterThan(20);
      expect(sheet.joke.length, sheet.key).toBeLessThanOrEqual(140);
    }
  });

  it('gives the old word only where it is not the new one', () => {
    for (const { name, engine } of ABILITY_SHEETS) if (engine) expect(engine).not.toBe(name);
  });
});

describe('the ability page', () => {
  let container;
  let root;
  const tab = (name) => [...container.querySelectorAll('[role="group"] button')].find((b) => b.textContent === name);
  const shown = () => [...container.querySelectorAll('[data-ability]')].map((el) => el.dataset.ability);
  const open = async (deck) => {
    useGameStore.setState({ currentDeck: deck });
    await act(async () => { root.render(<RapSheets sheets={ABILITY_SHEETS} />); });
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
  });

  it('opens on what is in the player\'s own deck, and names the bears', async () => {
    const deck = FRESH_START.cardIds;
    await open(deck);
    expect(tab('Yours').getAttribute('aria-pressed')).toBe('true');
    const mine = sheetsInDeck(deck);
    expect(mine.size).toBeGreaterThan(0);
    expect(shown()).toEqual([...mine.keys()]);
    for (const [key, bears] of mine) {
      const row = container.querySelector(`[data-ability="${key}"]`);
      expect(row.textContent).toContain(ABILITY_RULES[key]);
      for (const bear of bears) expect(row.textContent).toContain(bear);
    }
  });

  it('gets to every ability there is, a drawer at a time', async () => {
    await open(FRESH_START.cardIds);
    const seen = new Set();
    for (const { label, keys, line } of DRAWERS) {
      await act(async () => { tab(label).click(); });
      expect(tab(label).getAttribute('aria-pressed')).toBe('true');
      expect(tab('Yours').getAttribute('aria-pressed')).toBe('false');
      expect(shown()).toEqual(keys);
      expect(container.textContent).toContain(line);
      keys.forEach((k) => seen.add(k));
    }
    expect(shipped.filter((a) => !seen.has(a))).toEqual([]);
  });

  it('opens on the bouncers for a deck with nothing on file, and says so in its own drawer', async () => {
    const plain = ALL_CARDS.filter((c) => !c.ability || c.ability === 'none').slice(0, 4).map((c) => c.id);
    await open(plain);
    expect(tab('Guards').getAttribute('aria-pressed')).toBe('true');
    await act(async () => { tab('Yours').click(); });
    expect(shown()).toEqual([]);
    expect(container.textContent).toMatch(/nothing on file/i);
  });

  it('says in every drawer where the moves are, and they are there', async () => {
    await open(FRESH_START.cardIds);
    for (const label of ['Yours', ...DRAWERS.map((d) => d.label)]) {
      await act(async () => { tab(label).click(); });
      expect(container.textContent, label).toContain(ALSO);
    }
    expect(ALSO).toMatch(/next page/);
    expect(TUTORIAL_STEPS[TUTORIAL_STEPS.findIndex((step) => step.sheets) + 1].moves).toBe(true);
  });

  it('counts two copies of one bear once, and takes a deck it cannot read', () => {
    const [id] = FRESH_START.cardIds.filter((i) => (ALL_CARDS.find((c) => c.id === i)?.ability ?? 'none') !== 'none');
    expect([...sheetsInDeck([id, id, 'nobody']).values()][0]).toHaveLength(1);
    expect(sheetsInDeck(null).size).toBe(0);
  });
});
