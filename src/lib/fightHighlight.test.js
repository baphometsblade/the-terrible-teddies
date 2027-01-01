import { describe, expect, it } from 'vitest';
import { highlightSpec, highlightWords } from './fightHighlight';
import { arrivalFrom } from './arrival';

describe('a fight highlight', () => {
  it('names the result, the turn and the door, and nothing from the recap', () => {
    const spec = highlightSpec({ won: true, turn: 7, health: 12 });
    expect(spec.title).toBe('Still standing');
    expect(spec.line).toBe('Turn 7. 12 health left.');
    expect(spec.url).toContain('utm_medium=recap');
    expect(arrivalFrom(new URL(spec.url).search)).toBe('recap');
    const words = highlightWords(spec);
    expect(words).not.toMatch(/Chuck|nipple|bear/i);
    expect(highlightSpec({ won: false, turn: 4, health: 9 }).line).toBe('Turn 4.');
  });
});
