import { describe, expect, it } from 'vitest';
import { newLines } from '@/components/pub/pubTable';
import { BEAR_MOVES } from '@/data/bearMoves';
import { MAX_NAME_IN_TAIL, attackLabel, blockedAttackLabel, faceAside, previewFace, previewStrike, strikeBadge, strikePrompt } from './combatPreview';
import { applyIntent, createMatch, legalIntents, matchRules, projectFor } from './combat/engine';
import { rewardCatalog } from './houseCards';
import { HOUSE_ENGINE_VERSION } from './houseEngine';
import { dice, fuzzFight } from './houseFuzz';
import { stampMove } from './moves';
import { moveLine } from './moveWords';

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

// Two real bears with their moves on, in the fight's own shape. The target's
// figures are set here, so retuning a card moves nothing.
const dressed = (id, over) => stampMove(bear({ id, ...over }));
const table = (attacker, defenders, over = {}) => ({
  health: 30, maxHealth: 30, hand: [], deckCount: 5, foe: { field: defenders, health: 30, maxHealth: 30 }, ...over,
});

describe('what the swing sets off', () => {
  const barry = (over) => bear({ instanceId: 'me', name: 'Bar-Fight Barry', attack: 3, defense: 4, currentHp: 4, ...over });
  // 1 back to whoever hits her, every time.
  const landlady = (over) => dressed(22, { instanceId: 'them', name: 'Holiday Holly', attack: 1, defense: 5, currentHp: 5, ...over });
  const swing = (attacker, target, over) => {
    const ctx = table(attacker, [target], over);
    const hit = previewStrike(attacker, target, [attacker], ctx);
    const prompt = strikePrompt({ attacker, attackerField: [attacker], defenderField: [target], ctx });
    return { hit, badge: strikeBadge(hit), label: attackLabel(target.name, hit, attacker), prompt };
  };

  it('says what the target gives back, by the name of its move and in the figures the log will print', () => {
    const said = swing(barry(), landlady());
    expect(said.hit).toMatchObject({ dmg: 3, kills: false, hpLeft: 2, back: 1, lost: false, gone: false });
    expect(said.badge).toBe('−3');
    expect(said.label).toBe('Attack Holiday Holly for 3. 2 HP left. Holiday Holly: Do Not Disturb. 1 off Bar-Fight Barry.');
    expect(said.prompt.tail).toBe('3 to Holly, 1 back');
    expect(said.prompt.full).toBe('Bar-Fight Barry puts 3 on Holiday Holly. 2 HP left. Holiday Holly: Do Not Disturb. 1 off Bar-Fight Barry.');
  });

  it('says when the swinger does not come back from it', () => {
    const alone = swing(barry({ currentHp: 1 }), landlady());
    expect(alone.hit).toMatchObject({ kills: false, lost: true, gone: false });
    expect(alone.prompt.tail).toBe('3 dmg, ruins yours');
    expect(alone.label).toContain('1 off Bar-Fight Barry. Bar-Fight Barry goes down.');

    const both = swing(barry({ currentHp: 1 }), landlady({ currentHp: 3 }));
    expect(both.hit).toMatchObject({ kills: true, lost: true, gone: true });
    expect(both.badge).toBe('Kills');
    expect(both.prompt.tail).toBe('3 dmg, ruins both');

    const dear = swing(barry(), landlady({ currentHp: 3 }));
    expect(dear.prompt.tail).toBe('ruins Holly, 1 back');
  });

  it('calls it a kill when the swinger\u2019s own move finishes what the swing left', () => {
    // Every swing takes 1 more off their weakest while it has company.
    const pair = dressed('lo-two-for-one', { instanceId: 'me', name: 'Two-for-One Tess', attack: 2, defense: 4, currentHp: 4 });
    const friend = bear({ instanceId: 'pal' });
    const sally = bear({ instanceId: 'them', name: 'Shit-Talk Sally', attack: 1, defense: 3, currentHp: 3 });
    const field = [pair, friend];
    const hit = previewStrike(pair, sally, field, table(pair, [sally]));
    expect(hit).toMatchObject({ dmg: 2, kills: false, hpLeft: 1, gone: true, lost: false });
    expect(strikeBadge(hit)).toBe('Kills');
    expect(attackLabel(sally.name, hit)).toMatch(/^Attack Shit-Talk Sally for 2\. 1 HP left\. Two-for-One Tess: .*1 off Shit-Talk Sally\. Shit-Talk Sally goes down\.$/);
  });

  it('leaves out what the swinger does for itself whoever it is aimed at', () => {
    const mickey = dressed(2, { instanceId: 'me', name: 'Sticky Mickey', attack: 2, defense: 3, currentHp: 3 });
    const sally = bear({ instanceId: 'them', name: 'Shit-Talk Sally', defense: 5, currentHp: 5 });
    const said = swing(mickey, sally);
    expect(said.hit.moves).toHaveLength(1);
    expect(said.label).toBe('Attack Shit-Talk Sally for 2. 3 HP left.');
    expect(said.prompt.tail).toBe('2 dmg, Sally stays');
  });

  it('claims nothing about moves without the whole table, or for cards from before there were any', () => {
    const plain = { ...landlady(), move: undefined };
    const words = 'Attack Holiday Holly for 3. 2 HP left.';
    expect(swing(barry(), plain).label).toBe(words);
    const hit = previewStrike(barry(), landlady(), [barry()], { health: 30 });
    expect(hit).toMatchObject({ moves: [], back: 0, lost: false, gone: false });
    expect(attackLabel('Holiday Holly', hit)).toBe(words);
    expect(strikePrompt({ attacker: barry(), attackerField: [barry()], defenderField: [landlady()], health: 30 }).tail)
      .toBe('3 dmg, Holly stays');
  });

  it('says nothing of a trap that a move would never touch, and nothing of moves when one springs', () => {
    const attacker = dressed(65, { instanceId: 'me', attack: 3, summoningSick: false });
    const trap = { type: 'trap', name: 'Honey Trap', amount: 3, instanceId: 't' };
    const aside = (defenders) => faceAside({
      attacker, attackerField: [attacker], defenderField: defenders, ctx: table(attacker, defenders),
    });
    expect(aside([])).toBe('3 on Chuck. Barry: Instalments. 1 less energy next turn.');
    expect(aside([trap])).toBe('Honey Trap bites back for 3.');
  });
});

// The preview against the engines themselves, over whole fights: what it says a
// press will do is what the press then does, moves and all.
describe('the preview keeps its word', () => {
  const sides = ({ player, opponent }) => ({
    health: player.hp, maxHealth: player.maxHp, hand: player.hand, deckCount: player.deck.length,
    foe: { field: opponent.field, health: opponent.hp, maxHealth: opponent.maxHp },
  });
  const told = (one) => moveLine({ ...one, name: one.card.name });

  it.each([
    ['one bear for every move', undefined, 260],
    ['the cards in the game', rewardCatalog(), 160],
  ])('on the house engine, with %s', (_what, cards, fights) => {
    const seen = { hits: 0, faces: 0, back: 0, lost: 0, moves: 0 };
    let longest = 0;
    for (let seed = 1; seed <= fights; seed += 1) {
      fuzzFight(seed, {
        engine: HOUSE_ENGINE_VERSION,
        cards,
        record: true,
        onStep: ({ before, intent, step, events }) => {
          if (intent.t !== 'attack') return;
          const at = `fight ${seed}, turn ${before.turn}`;
          const attacker = before.player.field.find((card) => card.instanceId === intent.a);
          const ctx = sides(before);
          const bonus = before.rule.damage || 0;
          const after = events.filter((event) => event.kind === 'move').map(told);
          const struck = events.find((event) => event.kind === 'hit');
          if (!struck) {
            const face = events.find((event) => event.kind === 'face');
            if (!face) return;
            const seenFace = previewFace(attacker, before.player.field, ctx, bonus);
            expect(seenFace.dmg, at).toBe(face.dmg);
            expect(seenFace.moves.map(moveLine), at).toEqual(after);
            seen.faces += 1;
            return;
          }
          const hit = previewStrike(attacker, struck.target, before.player.field, ctx, bonus);
          expect({ dmg: hit.dmg, kills: hit.kills, overkill: hit.overkill, hpLeft: hit.hpLeft }, at).toEqual({
            dmg: struck.dmg, kills: !struck.survivor, overkill: struck.overkill, hpLeft: struck.survivor?.currentHp ?? 0,
          });
          expect(hit.moves.map(moveLine), at).toEqual(after);
          const stood = (field, id) => field.some((card) => card.instanceId === id);
          expect(hit.gone, at).toBe(!stood(step.state.opponent.field, struck.target.instanceId));
          expect(hit.lost, at).toBe(!stood(step.state.player.field, attacker.instanceId));
          const { tail } = strikePrompt({
            attacker, attackerField: before.player.field, defenderField: before.opponent.field, focusId: struck.target.instanceId, ctx, bonus,
          });
          longest = Math.max(longest, tail.length);
          seen.hits += 1;
          seen.moves += after.length ? 1 : 0;
          seen.back += hit.back ? 1 : 0;
          seen.lost += hit.lost ? 1 : 0;
        },
      });
    }
    // It has to have met every kind of swing it is asked about.
    for (const [what, times] of Object.entries(seen)) expect(times, what).toBeGreaterThan(5);
    // The prompt is one line that ends in an ellipsis where it runs out.
    expect(longest).toBeLessThanOrEqual('10 dmg, ruins '.length + MAX_NAME_IN_TAIL);
  });

  it('in a Pub Brawl, from what one seat is shown', () => {
    const bears = rewardCatalog().filter((card) => card.type === 'action');
    const ofAMove = (line) => Object.values(BEAR_MOVES).some(({ name }) => line.includes(`: ${name}. `));
    const seen = { hits: 0, moves: 0 };
    for (let seed = 1; seed <= 60; seed += 1) {
      const chance = dice(seed);
      const deck = () => Array.from({ length: 10 }, () => chance.pick(bears));
      let state = createMatch({ seed, deckA: deck(), deckB: deck(), nameA: 'Ann', nameB: 'Bob', rules: matchRules(null) });
      for (let step = 0; step < 300 && state.phase !== 'over'; step += 1) {
        const seat = state.phase === 'mulligan' ? (state.mulligan.a ? 'b' : 'a') : state.turn;
        const legal = legalIntents(state, seat);
        const { self, opponent: foe } = projectFor(state, seat);
        const swings = legal.attackers.flatMap(({ id, targets }) => targets.map((targetId) => ({ type: 'attack', attackerId: id, targetId })));
        const others = [...legal.play.map((instanceId) => ({ type: 'play', instanceId })), ...legal.moves.map((instanceId) => ({ type: 'move', instanceId }))];
        const intent = legal.mulligan ? { type: 'mulligan', toss: [] } : chance.pick([...swings, ...others, { type: 'end' }]);
        const next = applyIntent(state, { seat, intent });
        expect(next.ok).toBe(true);
        const attacker = self.field.find((card) => card.instanceId === intent.attackerId);
        const target = foe.field.find((card) => card.instanceId === intent.targetId);
        // A Blackout picks its own, so there is nothing to have been told.
        if (attacker && target && attacker.ability !== 'blackout') {
          const hit = previewStrike(attacker, target, self.field, { ...self, foe });
          const [swing, ...rest] = newLines(state.log, next.state.log);
          expect(swing).toContain(hit.kills ? `unstuffs ${target.name}.` : `hits ${target.name} for ${hit.dmg}. ${hit.hpLeft} left.`);
          expect(rest.filter(ofAMove), `match ${seed}, step ${step}`).toEqual(hit.moves.map(moveLine));
          seen.hits += 1;
          seen.moves += hit.moves.length ? 1 : 0;
        }
        state = next.state;
      }
    }
    expect(seen.hits).toBeGreaterThan(100);
    expect(seen.moves).toBeGreaterThan(20);
  });
});
