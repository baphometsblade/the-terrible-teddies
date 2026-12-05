import { describe, expect, it } from 'vitest';
import { attackLabel, blockedAttackLabel, faceAside, previewFace, previewStrike, strikeBadge, strikePrompt } from './combatPreview';

const bear = (over) => ({
  type: 'action', instanceId: 'a', name: 'Barry', attack: 4, defense: 2, ability: 'none', ...over,
});

describe('a hidden bear', () => {
  const holly = (over) => bear({
    instanceId: 'holly', name: 'Heels-in-Hand Holly', ability: 'stealth', attack: 2, defense: 2, currentHp: 2, ...over,
  });

  it('does not name a stealthed Holly as a swing with no outcome', () => {
    const hidden = holly({ stealthActive: true });
    expect(blockedAttackLabel(hidden, [hidden])).toBe(
      'Can\u2019t see it, can\u2019t hit it. Heels-in-Hand Holly is in stealth this turn. Try again once it shows itself.',
    );
    expect(blockedAttackLabel(hidden, [hidden])).not.toBe('Attack Heels-in-Hand Holly');
  });

  it('prices her again once stealth has cleared, keyword and all', () => {
    const shown = holly({ stealthActive: false });
    const hit = previewStrike(bear({ attack: 1, name: 'Quickie Quinn' }), shown, []);
    expect(hit.kills).toBe(false);
    expect(hit.dmg).toBe(1);
    expect(strikeBadge(hit)).toBe('−1');
    expect(attackLabel(shown.name, hit)).toBe('Attack Heels-in-Hand Holly for 1. 1 HP left.');
    expect(blockedAttackLabel(shown, [shown])).toBe('Attack Heels-in-Hand Holly');
  });
});

describe('previewStrike', () => {
  it('says when the hit kills, halves, tramples, or grows fury', () => {
    const kill = previewStrike(bear({ attack: 4 }), bear({ instanceId: 't', name: 'Sally', defense: 2, currentHp: 2 }), []);
    expect(kill.kills).toBe(true);
    expect(kill.overkill).toBe(2);

    const shield = previewStrike(
      bear({ attack: 4 }),
      bear({ instanceId: 's', ability: 'shield', defense: 5, currentHp: 5 }),
      [],
    );
    expect(shield.halved).toBe(true);
    expect(shield.dmg).toBe(2);
    expect(shield.kills).toBe(false);

    const fury = previewStrike(
      bear({ attack: 1 }),
      bear({ instanceId: 'f', ability: 'fury', attack: 2, defense: 4, currentHp: 4 }),
      [],
    );
    expect(fury.fury).toBe(true);
    expect(fury.hpLeft).toBe(3);
  });

  it('turns a swing into a badge and a name a screen reader can hear before it lands', () => {
    const kill = previewStrike(bear({ attack: 4 }), bear({ instanceId: 't', name: 'Sally', defense: 2, currentHp: 2 }), []);
    expect(strikeBadge(kill)).toBe('Kills');
    expect(attackLabel('Sally', kill)).toBe('Attack Sally for 4. Ruins them, and 2 keeps going.');

    const chip = previewStrike(bear({ attack: 1 }), bear({ instanceId: 'm', name: 'Mickey', defense: 4, currentHp: 4 }), []);
    expect(strikeBadge(chip)).toBe('−1');
    expect(attackLabel('Mickey', chip)).toBe('Attack Mickey for 1. 3 HP left.');

    const shield = previewStrike(
      bear({ attack: 4 }),
      bear({ instanceId: 's', name: 'Landlord', ability: 'shield', defense: 5, currentHp: 5 }),
      [],
    );
    expect(attackLabel('Landlord', shield)).toBe('Attack Landlord for 2. 3 HP left. Rubber takes the edge off.');

    const glance = previewStrike(
      bear({ attack: 1 }),
      bear({ instanceId: 'g', name: 'Luxe', ability: 'shield', defense: 5, currentHp: 5 }),
      [],
    );
    expect(strikeBadge(glance)).toBe('0');
    expect(attackLabel('Luxe', glance)).toBe('Attack Luxe for 0. 5 HP left. Rubber takes the edge off.');

    const waked = previewStrike(
      bear({ attack: 1 }),
      bear({ instanceId: 'f', name: 'Cuddles', ability: 'fury', attack: 2, defense: 4, currentHp: 4 }),
      [],
    );
    expect(attackLabel('Cuddles', waked)).toBe('Attack Cuddles for 1. 3 HP left. That wakes the whiskey.');

    const blind = bear({ name: 'Blackout Betty', ability: 'blackout', attack: 3 });
    expect(attackLabel('Anybody', previewStrike(blind, bear({ defense: 2, currentHp: 2 }), []), blind))
      .toBe('Attack a bear. Blackout Betty picks. About 3 if it lands clean.');
  });
});

describe('faceAside', () => {
  it('prices a clean mouth, a trap, and a Quickie that has to wait', () => {
    const attacker = bear({ name: 'Barry', attack: 3, summoningSick: false });
    expect(faceAside({ attacker, attackerField: [attacker], defenderField: [] })).toBe('3 on Chuck.');
    const trap = { type: 'trap', name: 'Honey Trap', amount: 4, instanceId: 't' };
    expect(faceAside({ attacker, attackerField: [attacker], defenderField: [trap] })).toBe('Honey Trap bites back for 4.');
    const rush = bear({ name: 'Quickie Quinn', ability: 'rush', summoningSick: true, attack: 2 });
    expect(faceAside({ attacker: rush, attackerField: [rush], defenderField: [] })).toBe('Chuck waits. Creatures only this turn.');
    expect(faceAside({ attacker: rush, attackerField: [rush], defenderField: [trap] }))
      .toBe('Chuck waits. Creatures only this turn.');
  });

  it('adds a house-rule point before it says whether the swing kills', () => {
    const hit = previewStrike(
      bear({ attack: 1 }),
      bear({ instanceId: 't', defense: 2, currentHp: 2 }),
      [],
      undefined,
      1,
    );
    expect(hit.dmg).toBe(2);
    expect(hit.kills).toBe(true);
    expect(faceAside({
      attacker: bear({ attack: 3, summoningSick: false }),
      attackerField: [bear({ attack: 3 })],
      defenderField: [],
      bonus: 1,
    })).toBe('4 on Chuck.');
  });
});

describe('strikePrompt', () => {
  it('names the kill on the first legal target, and the one under the finger', () => {
    const sally = bear({ instanceId: 's', name: 'Shit-Talk Sally', attack: 2, defense: 2, currentHp: 2 });
    const mick = bear({ instanceId: 'm', name: 'Sticky Mickey', attack: 1, defense: 5, currentHp: 5 });
    const open = strikePrompt({
      attacker: bear({ name: 'Bar-Fight Barry', attack: 2 }),
      defenderField: [mick, sally],
    });
    expect(open.tail).toMatch(/dmg/);
    expect(open.full).toContain('Sticky Mickey');

    const aimed = strikePrompt({
      attacker: bear({ name: 'Bar-Fight Barry', attack: 4 }),
      defenderField: [mick, sally],
      focusId: 's',
    });
    expect(aimed.tail).toContain('ruins Sally');
    expect(aimed.full).toContain('onto Chuck');
  });

  it('tells a Quickie it cannot reach the face yet', () => {
    const rush = bear({ name: 'Quickie Quinn', ability: 'rush', summoningSick: true, attack: 2 });
    expect(previewFace(rush, [rush]).blocked).toBe('creatures');
    const line = strikePrompt({ attacker: rush, attackerField: [rush], defenderField: [] });
    expect(line.tail).toBe('creatures only');
    expect(line.full).toMatch(/Chuck waits/);
  });

  it('prices a clear face, and a trap that would spring', () => {
    const attacker = bear({ name: 'Barry', attack: 3, summoningSick: false });
    expect(strikePrompt({ attacker, attackerField: [attacker], defenderField: [] }).tail).toBe('3 on Chuck');
    const trap = { type: 'trap', name: 'Honey Trap', amount: 3, instanceId: 't' };
    expect(strikePrompt({
      attacker, attackerField: [attacker], defenderField: [trap],
    }).tail).toBe('trap bites, 3 back');
  });
});
