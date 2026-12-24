import { describe, expect, it } from 'vitest';
import { applyHouseIntent, createHouseFight, traceHouseIntent } from './houseBattle';
import { feelHouseEvents, splitEndTrace } from './houseFeel';

const body = (id, attack, defense, ability = 'none', cost = 1) => ({
  id, name: `Card ${id}`, attack, defense, type: 'action', cost, ability, rarity: 'common',
});

function dealt() {
  let state = createHouseFight({
    seed: 7,
    difficulty: 'easy',
    ruleId: 'standard',
    playerCards: [
      body('a', 6, 6, 'rush'), body('b', 6, 6, 'rush'), body('c', 4, 6), body('d', 4, 6), body('e', 4, 6),
      body('f', 3, 4), body('g', 3, 4), body('h', 2, 5),
    ],
    opponentCards: [body(1, 1, 1), body(2, 1, 1), body(3, 1, 1), body(4, 1, 1)],
  });
  state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
  return state;
}

describe('feel of a dealt fight', () => {
  it('says what a play and a swing did, in the same words as the board', () => {
    const start = dealt();
    const card = start.player.hand.find((row) => row.ability === 'rush');
    const played = traceHouseIntent(start, { t: 'play', i: card.instanceId });
    const playFeel = feelHouseEvents(played.events);
    expect(playFeel.logs.some((line) => line.includes(`Played ${card.name}`))).toBe(true);
    expect(playFeel.tape).toEqual([{ s: 'a', t: 'play', c: card.id }]);

    const ready = {
      ...played.state,
      player: {
        ...played.state.player,
        field: played.state.player.field.map((row) => ({ ...row, summoningSick: false })),
      },
    };
    const attacker = ready.player.field.find((row) => row.instanceId === card.instanceId) || ready.player.field[0];
    const target = ready.opponent.field.find((row) => row.type === 'action');
    const swung = traceHouseIntent(ready, { t: 'attack', a: attacker.instanceId, g: target.instanceId });
    expect(swung.ok).toBe(true);
    const hitFeel = feelHouseEvents(swung.events);
    expect(hitFeel.logs.some((line) => /smacked|UNSTUFFED/.test(line))).toBe(true);
    expect(hitFeel.fx.some((event) => event.strike)).toBe(true);
    expect(hitFeel.recap.some((line) => line.includes('hit'))).toBe(true);
  });

  it('splits an end into the tab, Chuck, and the draw', () => {
    const start = dealt();
    const ended = traceHouseIntent(start, { t: 'end' });
    const parts = splitEndTrace(ended.events);
    expect(parts.opponent[0]?.kind).toBe('opponentTurn');
    const foeFeel = feelHouseEvents(parts.opponent);
    expect(foeFeel.logs.some((line) => /Chuck's turn/.test(line))).toBe(true);
    const afterFeel = feelHouseEvents(parts.after);
    expect(afterFeel.logs.some((line) => /^Drew /.test(line) || /skipped draw/.test(line) || /Fatigue/.test(line))).toBe(true);
  });
});
