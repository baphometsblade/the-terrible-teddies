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
    expect(afterFeel.logs.some((line) => /^Drew /.test(line))).toBe(true);
  });

  it('does not toast a bar special that still changed the fight', () => {
    const start = dealt();
    const cut = {
      id: 'cut', name: "You're Cut Off", attack: 0, defense: 0, type: 'special',
      cost: 1, ability: 'none', effect: 'cutOff', amount: 2, rarity: 'uncommon',
      instanceId: 'cut-1',
    };
    start.player.hand = [cut, ...start.player.hand.slice(1)];
    start.player.energy = 10;
    const played = traceHouseIntent(start, { t: 'play', i: cut.instanceId });
    expect(played.ok).toBe(true);
    const special = played.events.find((event) => event.kind === 'special');
    expect(special.energyCut).toBe(2);
    expect(feelHouseEvents(played.events).toast).toBeNull();

    const tabStart = dealt();
    const tab = {
      id: 'tab', name: 'On the Tab', attack: 0, defense: 0, type: 'special',
      cost: 1, ability: 'none', effect: 'onTab', amount: 2, rarity: 'common',
      instanceId: 'tab-1',
    };
    tabStart.player.hand = [tab];
    tabStart.player.energy = 10;
    tabStart.player.deck = [];
    const tabbed = traceHouseIntent(tabStart, { t: 'play', i: tab.instanceId });
    expect(tabbed.ok).toBe(true);
    const tabSpecial = tabbed.events.find((event) => event.kind === 'special');
    expect(tabSpecial.due).toBe(2);
    expect(tabSpecial.drawn).toBe(0);
    expect(feelHouseEvents(tabbed.events).toast).toBeNull();
  });

  it('floats a top-up onto the wounded glasses, not only the face', () => {
    const start = dealt();
    const hurt = {
      ...body('hurt', 2, 4),
      instanceId: 'hurt-glass',
      currentHp: 1,
      summoningSick: false,
    };
    const top = {
      id: 'top', name: 'Top-Up', attack: 0, defense: 0, type: 'special',
      cost: 1, ability: 'none', effect: 'topUp', amount: 2, rarity: 'uncommon',
      instanceId: 'top-1',
    };
    start.player.hand = [top, ...start.player.hand.slice(1)];
    start.player.energy = 10;
    start.player.hp = 28;
    start.player.field = [hurt];
    const played = traceHouseIntent(start, { t: 'play', i: top.instanceId });
    expect(played.ok).toBe(true);
    const feel = feelHouseEvents(played.events);
    expect(feel.logs.some((line) => line.includes('+2 HP') && !line.includes('for you'))).toBe(true);
    expect(feel.fx.some((event) => event.face === 'player' && event.text === '+2')).toBe(true);
    expect(feel.fx.some((event) => event.card === 'hurt-glass' && event.tone === 'heal' && event.text === '+2')).toBe(true);
  });

  it('floats Chuck\'s bar heal and the glasses he topped', () => {
    const feel = feelHouseEvents([{
      kind: 'special',
      side: 'opponent',
      card: { id: 'top', name: 'Top-Up' },
      log: 'Top-Up tops the table. +2 HP, 2 across the glasses.',
      healed: 2,
      fieldFx: [{ card: 'his-glass', tone: 'heal', text: '+2' }],
    }]);
    expect(feel.fx.some((event) => event.face === 'opponent' && event.tone === 'heal' && event.text === '+2')).toBe(true);
    expect(feel.fx.some((event) => event.card === 'his-glass' && event.text === '+2')).toBe(true);
    expect(feel.foeSlip.healed).toBe(2);
  });

  it('still toasts a bar special that did nothing', () => {
    const start = dealt();
    const orders = {
      id: 'orders', name: 'Last Orders', attack: 0, defense: 0, type: 'special',
      cost: 1, ability: 'none', effect: 'lastOrders', amount: 4, rarity: 'common',
      instanceId: 'orders-1',
    };
    start.player.hand = [orders, ...start.player.hand.slice(1)];
    start.player.energy = 10;
    start.player.hp = 30;
    const played = traceHouseIntent(start, { t: 'play', i: orders.instanceId });
    expect(played.ok).toBe(true);
    expect(feelHouseEvents(played.events).toast?.title).toBe('Already fully stuffed');
  });

  it('records an opponent arrival heal on the round slip', () => {
    const feel = feelHouseEvents([{
      kind: 'arrival',
      side: 'opponent',
      logs: ['Patch drew Nice. +3 HP.'],
      healing: 3,
      damage: 0,
    }]);
    expect(feel.foeSlip.healed).toBe(3);
    expect(feel.fx.some((event) => event.tone === 'heal' && event.text === '+3')).toBe(true);
  });

  it('records a boss mend on the foe slip', () => {
    const feel = feelHouseEvents([{ kind: 'bossMend', healed: 2 }]);
    expect(feel.foeSlip.healed).toBe(2);
    expect(feel.logs.some((line) => /mends 2/.test(line))).toBe(true);
  });

  it('gives a finishing face hit the kill impact the local board uses', () => {
    const start = dealt();
    const rusher = {
      ...body('finisher', 8, 8, 'rush'),
      instanceId: 'finisher-1',
      summoningSick: false,
      currentHp: 8,
    };
    start.player.field = [rusher];
    start.opponent.field = [];
    start.opponent.hp = 5;
    const swung = traceHouseIntent(start, { t: 'attack', a: rusher.instanceId, g: 'face' });
    expect(swung.ok).toBe(true);
    const face = swung.events.find((event) => event.kind === 'face');
    expect(face.killed).toBe(true);
    const feel = feelHouseEvents(swung.events);
    const blow = feel.fx.find((event) => event.face === 'opponent' && event.hit);
    expect(blow.impact?.shake).toBe('lg');
    expect(feel.logs.some((line) => /Right on the mouth/.test(line))).toBe(true);
  });

  it('gives Chuck a finishing face hit the same kill impact', () => {
    const start = dealt();
    start.player.hp = 3;
    start.player.field = [];
    start.opponent.field = [{
      ...body('closer', 6, 6),
      instanceId: 'closer-1',
      summoningSick: false,
      currentHp: 6,
    }];
    const ended = traceHouseIntent(start, { t: 'end' });
    expect(ended.ok).toBe(true);
    const face = ended.events.find((event) => event.kind === 'face' && event.side === 'opponent');
    expect(face?.killed).toBe(true);
    const feel = feelHouseEvents(ended.events);
    const blow = feel.fx.find((event) => event.face === 'player' && event.hit);
    expect(blow?.impact?.shake).toBe('lg');
  });

  it('says Chuck played once, and plays the card sound once, for a whole drop', () => {
    const feel = feelHouseEvents([
      { kind: 'play', side: 'opponent', card: { id: 1, name: 'One' } },
      { kind: 'play', side: 'opponent', card: { id: 2, name: 'Two' } },
    ]);
    expect(feel.speak).toEqual(['oppPlays']);
    expect(feel.sounds).toEqual(['cardPlay']);
    expect(feel.logs.filter((line) => /Chuck|One|Two/.test(line)).length).toBeGreaterThan(1);
  });

  it('does not give a swing after the player is already down the kill impact', () => {
    const feel = feelHouseEvents([
      {
        kind: 'face', side: 'opponent', dmg: 4, killed: true,
        attacker: { instanceId: 'a', id: 1, name: 'First' },
      },
      {
        kind: 'face', side: 'opponent', dmg: 4, killed: false,
        attacker: { instanceId: 'b', id: 2, name: 'Second' },
      },
    ]);
    const blows = feel.fx.filter((event) => event.face === 'player' && event.hit);
    expect(blows[0].impact?.shake).toBe('lg');
    expect(blows[1].impact?.shake).not.toBe('lg');
  });

  it('still announces a draw that kills by fatigue', () => {
    const feel = feelHouseEvents([{ kind: 'fatigue', side: 'player', amount: 2 }]);
    expect(feel.logs.some((line) => /Fatigue|fatigue|keg/i.test(line))).toBe(true);
    expect(feel.fx.some((event) => event.face === 'player' && event.text === '−2')).toBe(true);
  });
});
