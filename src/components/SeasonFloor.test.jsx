import { describe, it, expect, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import SeasonFloor from './SeasonFloor';
import { ALL_CARDS } from '@/stores/gameStore';
import { abilityLabel } from '@/lib/abilities';
import { moveFor } from '@/lib/moves';

// Before a season opens its tab is the peek: a list of what is coming, with
// each card's rules in a line. A bear's move is one of them.
const bears = ALL_CARDS.filter((card) => moveFor(card) && abilityLabel(card.ability)).slice(0, 3);
const other = ALL_CARDS.find((card) => !moveFor(card));
const season = {
  id: 'a_season', name: 'A Season', status: 'upcoming', card_ids: [...bears, other].map((card) => card.id),
};

let host;
let root;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('the peek at a season', () => {
  it.each([['on its way', true, 'upcoming'], ['in preview', false, 'preview']])('names each bear\'s move, %s', (_when, comingSoon, status) => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root.render(createElement(SeasonFloor, { season: { ...season, status }, comingSoon })));
    const rows = [...host.querySelectorAll('li')];
    expect(rows).toHaveLength(season.card_ids.length);
    bears.forEach((card, i) => {
      expect(rows[i].textContent).toContain(card.name);
      expect(rows[i].textContent.endsWith(` · ${abilityLabel(card.ability)} · ${moveFor(card).name}`)).toBe(true);
    });
    expect(rows.at(-1).textContent).toContain(other.name);
    expect(rows.at(-1).textContent.trim().endsWith('·')).toBe(false);
  });
});
