import { describe, expect, it } from 'vitest';
import { BEAR_MOVES } from '@/data/bearMoves';
import { fuzzFight } from '@/lib/houseFuzz';
import { HOUSE_MAX_TURNS } from '@/lib/houseBattle';
import { HOUSE_ENGINES } from '@/lib/houseEngine';
import { BOARD_LINES, RIVAL_LINES, fillLine } from '@/lib/houseLines';
import { emptySlip, foeLine, slipLine } from '@/lib/turnSlip';
import { commitBarSpecial, playPlainSpecial } from '@/lib/barService';
import { COMBO_PLAY, COMBO_SWING } from '@/lib/comboTalk';
import { CHUCK_CARDS } from '@/data/chuckCrew';
import { moveKind } from '@/lib/moves';
import {
  BEAT, RALLY_PARTY, STORY_LINES, beatsOf, foeNameOf, tableFx, tableOf, tell, tellAll, tellBack, waveQuip,
} from './fightStory';

const say = (key) => BOARD_LINES[key][0];
const bear = (id, extra = {}) => ({
  id, instanceId: `i-${id}`, name: `Bear ${id}`, type: 'action', ability: 'none', attack: 3, defense: 4, currentHp: 4, ...extra,
});
const table = (extra = {}) => ({ playerHp: 20, opponentHp: 20, playerField: [], opponentField: [], ...extra });

describe('one blow, told', () => {
  const attacker = bear(1);
  const target = bear(2);
  const hit = (extra) => ({
    kind: 'hit', side: 'player', attacker, target, dmg: 2, overkill: 0, survivor: { ...target, currentHp: 2 }, ...extra,
  });

  it('says who hit whom for what, floats what the card lost, and lunges', () => {
    const told = tell(hit(), { say });
    expect(told.lines).toEqual(['Bear 1 smacked Bear 2 for 2 (2 HP left)']);
    expect(told.fx).toEqual([
      { card: 'i-1', strike: true },
      { card: 'i-2', hit: true, tone: 'damage', text: '−2' },
    ]);
    expect(told.sounds).toEqual(['hitLight']);
    expect(told.mvp).toEqual([{ id: 'i-1', name: 'Bear 1', damage: 2 }]);
    expect(told.recap).toEqual(['Bear 1 hit Bear 2 for 2']);
    expect(told.note(emptySlip())).toMatchObject({ damage: 2, kills: 0, swings: 1 });
    expect(told.speak).toBeNull();
  });

  // A trample is one blow in two places: the card's number and the face's add
  // up to the hit, or the board shows it twice over.
  it('splits a trample between the card and the face behind it', () => {
    const told = tell(hit({ dmg: 6, overkill: 2, survivor: null }), { say });
    expect(told.lines[0]).toBe("UNSTUFFED! Bear 1 took Bear 2 apart — 2 trampled right into Chuck's beans");
    expect(told.fx.map((e) => [e.card ?? e.face, e.text])).toEqual([['i-1', undefined], ['i-2', '−4'], ['opponent', '−2']]);
    expect(told.speak).toBe('oppLosesCreature');
  });

  it("tells Chuck's blow from the other side, and gives him no credit", () => {
    const told = tell(hit({ side: 'opponent', dmg: 6, overkill: 2, survivor: null }), { say });
    expect(told.lines[0]).toBe('Bear 1 UNSTUFFED Bear 2 — 2 trampled into your beans');
    expect(told.fx.at(-1)).toMatchObject({ face: 'player', text: '−2' });
    expect(told.mvp).toEqual([]);
    expect(told.recap).toEqual([]);
  });

  it('names fury, and a bear cut off', () => {
    const angry = bear(2, { ability: 'fury', furyStacks: 0 });
    const after = { ...angry, currentHp: 2, attack: 4, furyStacks: 1, hungover: true };
    const told = tell(hit({ attacker: bear(1, { ability: 'cutoff' }), target: angry, survivor: after }), { say });
    expect(told.lines.join(' ')).toMatch(/Bear 2.*fury activated! \+1 attack/);
    expect(told.lines).toContain('Bear 1 cut Bear 2 off. They can watch the next one.');
  });

  it('puts the second swing and the second card of a round on the record', () => {
    expect(tell(hit(), { say, slip: { ...emptySlip(), swings: 1 } }).lines[0]).toBe(COMBO_SWING);
    expect(tell(hit(), { say, slip: { ...emptySlip(), swings: 2 } }).lines).not.toContain(COMBO_SWING);
    const play = { kind: 'play', side: 'player', card: bear(3), arrival: null, table: table() };
    expect(tell(play, { say, before: table(), slip: { ...emptySlip(), played: 1 } }).lines).toEqual([COMBO_PLAY, 'Played Bear 3']);
  });
});

describe('what is not a blow', () => {
  it('a trap bites the side that swung, and says what it took', () => {
    const trap = { instanceId: 't', name: 'Honey Trap', type: 'trap' };
    const mine = tell({ kind: 'trap', side: 'player', attacker: bear(1), trap, damage: 4, taxed: 2 }, { say });
    expect(mine.lines).toEqual([
      'Honey Trap sprang! 4 damage, right in your pride',
      'Honey Trap takes 2 off Bear 1. The tab collects.',
    ]);
    expect(mine.fx.at(-1)).toEqual({ face: 'player', hit: true, tone: 'damage', text: '−4' });
    const his = tell({ kind: 'trap', side: 'opponent', attacker: bear(1), trap, damage: 4, taxed: 0 }, { say });
    expect(his.lines).toEqual(['Your Honey Trap sprang! Chuck ate 4 damage. Delicious.']);
    expect(his.fx.at(-1).face).toBe('opponent');
  });

  it('a card that lands with a rule gets the callout, and its arrival is in the log and in numbers', () => {
    const pal = bear(5);
    const poured = bear(6, { ability: 'pour' });
    const told = tell({
      kind: 'play',
      side: 'player',
      card: poured,
      arrival: { logs: ['It poured.'], healing: 2, damage: 0 },
      table: table({ playerHp: 22, playerField: [{ ...pal, attack: 4 }, poured] }),
    }, { say, before: table({ playerField: [pal] }) });
    expect(told.lines).toEqual([
      'Played Bear 6 (Pour). Heals restore 2 extra HP while this bear is on your side',
      'It poured.',
    ]);
    expect(told.popup).toEqual({ name: 'Bear 6', ability: 'pour' });
    expect(told.fx).toEqual([
      { card: 'i-5', tone: 'buff', text: '+1' },
      { face: 'player', tone: 'heal', text: '+2' },
    ]);
  });

  it("a bear's own move is called out by its row, unless it is one that comes round by itself", () => {
    const does = (id) => {
      const mover = bear(Number(id));
      return tell({ kind: 'move', side: 'player', card: mover, move: id, did: [], down: [], table: table({ playerField: [mover] }) },
        { say, before: table({ playerField: [mover] }) });
    };
    const ids = Object.keys(BEAR_MOVES).filter((id) => /^\d+$/.test(id));
    const quiet = ids.filter((id) => !does(id).popup);
    expect(quiet).toEqual(ids.filter((id) => moveKind(BEAR_MOVES[id]) === 'passive'));
    expect(quiet.length).toBeGreaterThan(0);
    ids.filter((id) => !quiet.includes(id)).forEach((id) => {
      expect(does(id).popup).toEqual({ name: `Bear ${id}`, move: BEAR_MOVES[id] });
    });
    // The night's summary names it as a title: most are whole phrases of their
    // own, and "did Kisses It Better" is no sentence.
    ids.forEach((id) => {
      expect(does(id).recap).toEqual(BEAR_MOVES[id].cost ? [`Bear ${id}: ${BEAR_MOVES[id].name}`] : []);
    });
  });

  it('a legal play that did nothing is the one that gets a toast', () => {
    const card = { name: 'Dry Glass', type: 'special' };
    const full = { kind: 'special', side: 'player', card, plain: { healed: 0 }, table: table() };
    expect(tell(full, { say, before: table() }).toast).toEqual({
      title: 'Already fully stuffed', description: 'Dry Glass did nothing — you were already at full HP.',
    });
    const some = { ...full, plain: { healed: 3 }, table: table({ playerHp: 23 }) };
    expect(tell(some, { say, before: table() })).toMatchObject({
      toast: null, lines: ['Dry Glass: +3 HP. No questions asked.'], fx: [{ face: 'player', tone: 'heal', text: '+3' }],
    });
    const pump = { ...full, plain: { buff: 2 } };
    expect(tell(pump, { say, before: table() }).toast.title).toBe('Nobody to juice');
  });

  // The bar words its own cards to whoever plays them, and "you" is the player.
  // Chuck's crew on some nights holds them, and so can any ghost's deck.
  it("a special of the bar's own on his side says whose glass it was", () => {
    const his = (id, side) => {
      const card = CHUCK_CARDS.find((entry) => entry.id === id);
      const seat = { health: 20, maxHealth: 30, field: [], deck: [], hand: [], ...side };
      const result = playPlainSpecial(seat, card) || commitBarSpecial(seat, card);
      return tell({ kind: 'special', side: 'opponent', card, result, table: table() }, { say, before: table() }).lines[1];
    };
    const hurt = bear(1, { currentHp: 2 });
    expect(his('ck-top-up', { field: [hurt] })).toBe('Top-Up tops the table. +2 for Chuck, 2 across the glasses.');
    expect(his('ck-top-up', { health: 30 })).toBe('Top-Up did nothing. Everyone was already full.');
    expect(his('ck-last-orders', { health: 30 })).toBe('Last Orders did nothing. He was already full, and the lights were not up.');
    expect(his('ck-last-orders', {})).toBe('Last Orders. Not last call yet. +3 HP, and he waters it.');
    expect(his('ck-last-orders', { health: 2 })).toBe('Last Orders. Last call, so the round is real. +6 HP, and the table hits harder.');
    expect(his('ck-cut-off', {})).toBe("You're Cut Off. Your next round is short 2. He took the bottle.");
    expect(his('ck-on-the-tab', {})).toBe('On the Tab. He plays off the top of the deck, so no cards and no bill.');
  });

  // A ghost's deck holds draws and drinks too, and there is no "he" to a name.
  it('and in a ladder fight it was the rival', () => {
    const theirs = (card, side) => {
      const seat = { health: 20, maxHealth: 30, field: [], deck: [], hand: [], ...side };
      const result = playPlainSpecial(seat, card) || commitBarSpecial(seat, card);
      return tell({ kind: 'special', side: 'opponent', card, result, table: table() }, { say, rival: 'Ada', before: table() }).lines[1];
    };
    const bar = (effect) => ({ name: 'Round', type: 'special', effect, amount: 2 });
    expect(theirs(bar('draw'))).toBe('Round draws nothing. Ada plays off the top of the deck.');
    expect(theirs(bar('onTab'))).toBe('Round. Ada plays off the top of the deck, so no cards and no bill.');
    expect(theirs(bar('cutOff'))).toBe('Round. Your next round is short 2. Ada took the bottle.');
    expect(theirs(bar('topUp'))).toBe('Round tops the table. +2 for Ada, 0 across the glasses.');
    expect(theirs(bar('lastOrders'), { health: 30 })).toBe('Round did nothing. Ada was already full, and the lights were not up.');
  });

  it('a rally is every bear at once, with the confetti', () => {
    const told = tell({
      kind: 'rally', side: 'player', table: table({ playerField: [bear(1), bear(2), { ...bear(3), type: 'trap' }] }),
    }, { say });
    expect(told.fx.map((e) => e.card)).toEqual(['i-1', 'i-2']);
    expect(told.party).toBe(RALLY_PARTY);
    expect(told.speak).toBe('playerRally');
  });

  it('nothing that is not in the list says anything', () => {
    expect(tell({ kind: 'nothing-known' }, { say })).toMatchObject({ lines: [], fx: [], sounds: [] });
  });
});

describe('the numbers between two tables', () => {
  it('follow a bear across the felt and leave a loss of attack to the log', () => {
    const kissed = bear(1);
    const fx = tableFx(
      table({ playerField: [kissed] }),
      table({ opponentField: [{ ...kissed, currentHp: 3, attack: 1 }], opponentHp: 17 }),
    );
    expect(fx).toEqual([
      { card: 'i-1', hit: true, tone: 'damage', text: '−1' },
      { face: 'opponent', hit: true, tone: 'damage', text: '−3' },
    ]);
  });
});

describe("Chuck's turn, cut into parts", () => {
  const t = table();
  const play = (n) => ({ kind: 'play', side: 'opponent', card: bear(n), arrival: null, table: t });
  const face = (dmg, playerHp) => ({
    kind: 'face', side: 'opponent', attacker: bear(9), dmg, killed: playerHp === 0, table: table({ playerHp }),
  });
  const kill = {
    kind: 'hit', side: 'opponent', attacker: bear(9), target: bear(1), dmg: 4, overkill: 0, survivor: null, table: t,
  };
  const opening = { kind: 'foe-turn', side: 'opponent', table: t };
  const settle = { kind: 'settle', side: 'opponent', table: t };
  const turn = { kind: 'turn', side: 'player', turn: 2, energy: 2, table: t };
  const draw = { kind: 'draw', side: 'player', card: bear(8), full: false, table: t };
  const kinds = (beats) => beats.map((beat) => beat.events.map((event) => event.kind).join('+'));

  it('plays one card at a time, then one swing at a time, then hands over', () => {
    const beats = beatsOf([opening, play(1), play(2), kill, face(3, 17), settle, turn, draw]);
    expect(kinds(beats)).toEqual(['foe-turn+play', 'play', 'hit', 'face+settle', 'turn+draw']);
    expect(beats.map((beat) => beat.wait)).toEqual([BEAT.open, BEAT.play, BEAT.breath, BEAT.swing, BEAT.close]);
    // He talks once his cards are down and once his bears are done, not over
    // every one of them.
    expect(beats.map((beat) => beat.speak)).toEqual([null, 'oppPlays', null, 'oppKills', null]);
  });

  it('lands his cards together and his swings together with the motion off', () => {
    const beats = beatsOf([opening, play(1), play(2), kill, face(3, 17), settle, turn, draw], { still: true });
    expect(kinds(beats)).toEqual(['foe-turn+play+play', 'hit+face+settle', 'turn+draw']);
    expect(beats.map((beat) => beat.wait)).toEqual([BEAT.open, BEAT.open, BEAT.close]);
  });

  it('stops at the swing that ends the fight, and lets it be seen', () => {
    const beats = beatsOf([opening, face(3, 17), face(20, 0), face(3, 0), settle]);
    expect(kinds(beats)).toEqual(['foe-turn', 'face', 'face+face+settle', '']);
    expect(beats.at(-1).wait).toBe(BEAT.fatal);
  });

  // One move that is pressed and one that comes round by itself.
  const does = (id, side = 'opponent') => ({
    kind: 'move', side, card: { instanceId: `m-${id}`, name: `Bear ${id}` }, move: String(id), did: [{ op: 'heal', n: 1 }], down: [],
    table: { playerHp: 20, opponentHp: 20, playerField: [], opponentField: [] },
  });
  const pressed = Object.keys(BEAR_MOVES).find((id) => BEAR_MOVES[id].cost);
  const byItself = Object.keys(BEAR_MOVES).find((id) => BEAR_MOVES[id].on);

  it("shows a bear's own move after what set it off, and what one thing set off together", () => {
    const beats = beatsOf([opening, does(byItself), play(1), does(byItself), does(byItself), does(pressed), kill, does(byItself), settle, turn, draw]);
    expect(kinds(beats)).toEqual(['foe-turn+move', 'play', 'move+move', 'move', 'hit', 'move+settle', 'turn+draw']);
    expect(beats.map((beat) => beat.wait)).toEqual([BEAT.open, BEAT.play, BEAT.move, BEAT.move, BEAT.breath, BEAT.move, BEAT.close]);
    expect(beats.map((beat) => beat.speak)).toEqual([null, null, null, 'oppPlays', null, 'oppKills', null]);
  });

  it('keeps them with their part of the turn when nothing moves', () => {
    const beats = beatsOf([opening, does(byItself), play(1), does(pressed), kill, does(byItself), settle, turn, draw], { still: true });
    expect(kinds(beats)).toEqual(['foe-turn+move+play+move', 'hit+move+settle', 'turn+draw']);
  });

  it('gloats about the best of the wave', () => {
    expect(waveQuip([face(3, 17), kill])).toBe('oppKills');
    expect(waveQuip([face(3, 17)])).toBe('oppHitsFace');
    expect(waveQuip([face(0, 17)])).toBeNull();
    expect(waveQuip([{ kind: 'hold', side: 'opponent', card: bear(1) }])).toBeNull();
  });
});

// Every fight, on both versions of the table, told the way the board tells it.
describe('a whole fight, told', () => {
  const NUMBER = /^[−+]\d+$/;
  const turns = [];
  const moves = [];
  for (const engine of HOUSE_ENGINES) {
    for (let seed = 1; seed <= 60; seed += 1) {
      fuzzFight(seed, {
        engine,
        record: true,
        onStep: ({ before, intent, step, events }) => {
          const row = { where: `${engine}/${seed}/${before.turn}/${intent.t}`, before, step, events };
          (intent.t === 'end' ? turns : moves).push(row);
        },
      });
    }
  }
  const checkWords = (told, where) => {
    for (const line of told.lines) {
      expect(typeof line, where).toBe('string');
      expect(line.length, where).toBeGreaterThan(3);
      expect(line, where).not.toMatch(/undefined|NaN|null|\{\w+\}|\[object/);
    }
    for (const event of told.fx) {
      expect(Boolean(event.card) !== Boolean(event.face), where).toBe(true);
      if (event.text) expect(event.text, where).toMatch(NUMBER);
    }
  };

  it('never says a word that is not one', () => {
    expect(moves.length + turns.length).toBeGreaterThan(1500);
    for (const { where, before, events } of [...moves, ...turns]) {
      checkWords(tellAll(events, { before: tableOf(before), say }), where);
    }
  });

  it('writes at least one line for every move the player makes', () => {
    for (const { where, before, events } of [...moves, ...turns]) {
      expect(tellAll(events, { before: tableOf(before), say }).lines.length, where).toBeGreaterThan(0);
    }
  });

  // A ladder fight is a rival's saved deck from the first line to the last.
  it('names the rival, and never Chuck, when the deck is a rival\'s', () => {
    const sayRival = (key) => fillLine(RIVAL_LINES[key][0], { rival: 'Ada' });
    let named = 0;
    for (const { where, before, events } of [...moves, ...turns]) {
      const told = tellAll(events, { before: tableOf(before), say: sayRival, rival: 'Ada' });
      const words = [...told.lines, told.foeNote, told.toast?.title, told.toast?.description].filter(Boolean);
      for (const line of words) {
        expect(line, where).not.toMatch(/Chuck/);
        if (/\bAda\b/.test(line)) named += 1;
      }
    }
    expect(named).toBeGreaterThan(1000);
  });

  // The figure over a face is what its health bar did, whichever of the two
  // ways of reading it the event uses. A blow past the last point shows whole.
  it('floats over each face what its health bar lost or gained', () => {
    for (const { where, before, events } of [...moves, ...turns]) {
      let at = tableOf(before);
      for (const event of events) {
        const { fx } = tell(event, { before: at, say });
        const next = event.table;
        for (const [face, key] of [['player', 'playerHp'], ['opponent', 'opponentHp']]) {
          const said = fx.filter((e) => e.face === face).reduce((sum, e) => sum + Number(e.text.replace('−', '-')), 0);
          const moved = next[key] - at[key];
          if (next[key] > 0 || said >= 0) expect(said, `${where} ${event.kind} ${face}`).toBe(moved);
          else expect(said, `${where} ${event.kind} ${face}`).toBeLessThanOrEqual(moved);
        }
        at = next;
      }
    }
  });

  it.each([[false], [true]])('loses nothing between End Turn and the next hand (still: %s)', (still) => {
    let hands = 0;
    let ends = 0;
    for (const { where, before, step, events } of turns) {
      const own = events.findIndex((event) => event.kind === 'end') + 1;
      expect(own, where).toBeGreaterThan(0);
      const rest = events.slice(own);
      const beats = beatsOf(rest, { still });
      const shown = beats.flatMap((beat) => beat.events);
      // The same events, each once. Only what he pays and plays before a swing
      // can change places, and the engine never deals them out of that order.
      expect(shown, where).toEqual(rest);
      expect(beats.every((beat) => beat.wait > 0), where).toBe(true);

      // Told part by part or all at once (hurried), the log and the slip agree.
      const start = tellAll(events.slice(0, own), { before: tableOf(before), say });
      let slip = emptySlip();
      let at = start.table;
      const lines = [];
      for (const beat of beats) {
        const told = tellAll(beat.events, { before: at, slip, say });
        lines.push(...told.lines);
        slip = told.slip;
        at = told.table;
      }
      const whole = tellAll(rest, { before: start.table, slip: emptySlip(), say });
      expect(lines, where).toEqual(whole.lines);
      expect(at, where).toEqual(tableOf(step.state));

      if (step.state.phase === 'over') {
        ends += 1;
        expect(beats.at(-1).events.some((event) => event.kind === 'draw'), where).toBe(false);
      } else {
        hands += 1;
        expect(beats.at(-1).events.map((event) => event.kind), where).toContain('turn');
        expect(lines, where).toContain(whole.foeNote);
      }
    }
    expect(hands).toBeGreaterThan(300);
    expect(ends).toBeGreaterThan(10);
  });

  // The board asks the two health bars who won (GameBoard's game-over effect).
  it('ends with one side at nothing, or with the bar closed and said so', () => {
    let seen = 0;
    for (const { where, step, events } of [...moves, ...turns]) {
      const { state } = step;
      if (state.phase !== 'over') continue;
      seen += 1;
      if (state.player.hp > 0 && state.opponent.hp > 0) {
        expect(events.at(-1), where).toMatchObject({ kind: 'limit' });
        expect(state.winner, where).toBe('opponent');
      } else {
        expect(state.winner, where).toBe(state.opponent.hp <= 0 ? 'player' : 'opponent');
      }
    }
    expect(seen).toBe(HOUSE_ENGINES.length * 60);
  });
});

// The same fights for whoever has the tape on, who may be a friend of the one
// who played it, over a stool that was not always Chuck's.
describe('a fight, watched back', () => {
  const seats = { player: 'Ada', opponent: 'Bo' };
  const seen = new Map();
  for (const engine of HOUSE_ENGINES) {
    for (let seed = 1; seed <= 60; seed += 1) {
      fuzzFight(seed, {
        engine,
        record: true,
        onStep: ({ events }) => {
          for (const event of events) {
            const rows = seen.get(event.kind) || [];
            rows.push({ event, line: tellBack(event, seats) });
            seen.set(event.kind, rows);
          }
        },
      });
    }
  }
  const lines = [...seen.values()].flat().map((row) => row.line).filter(Boolean);

  it('names both seats and never talks to the one watching', () => {
    expect(lines.length).toBeGreaterThan(2000);
    // A move is called what its card calls it ("Thank You, Harder"). The rest
    // of the line is ours.
    const titles = Object.values(BEAR_MOVES).map((move) => move.name);
    const plainly = (text) => titles.reduce((rest, title) => rest.replace(`: ${title}. `, ': '), text);
    for (const line of lines.map(plainly)) {
      expect(line).not.toMatch(/undefined|NaN|null|\{\w+\}|\[object/);
      expect(line).not.toMatch(/\b(you|your|yours|Chuck)\b|!/i);
    }
  });

  it('has words for every blow, card and loss, whoever made it', () => {
    for (const kind of ['play', 'special', 'spent', 'move', 'hit', 'face', 'trap', 'fatigue']) {
      const rows = seen.get(kind) || [];
      expect(rows.length, kind).toBeGreaterThan(0);
      for (const { line } of rows) expect(line, kind).not.toBe('');
    }
    for (const { event, line } of seen.get('face')) {
      expect(line).toBe(`${event.attacker.name} hits ${event.side === 'player' ? 'Bo' : 'Ada'} for ${event.dmg}.`);
    }
  });

  // The other hand is face down here, as it is on the board.
  it('names a card drawn by the player and not one drawn across the table', () => {
    const card = bear(1);
    expect(tellBack({ kind: 'draw', side: 'player', card }, seats)).toBe('Ada draws Bear 1.');
    expect(tellBack({ kind: 'draw', side: 'opponent', card }, seats)).toBe('');
  });

  it('gives a night nobody won to the stool that had it', () => {
    expect(tellBack({ kind: 'limit', turns: HOUSE_MAX_TURNS }, seats))
      .toBe('Closing time. 80 rounds, nobody down. The house gives it to Bo.');
    expect(tellBack({ kind: 'no-such-thing' }, seats)).toBe('');
  });
});

describe('who is across the table', () => {
  it("is Chuck in his own fights and the rival's name in a ladder fight", () => {
    expect(foeNameOf(null)).toBe('Chuck');
    expect(foeNameOf({ rivalName: 'Ada' })).toBe('Ada');
    expect(foeNameOf({ rivalName: '' })).toBe('A rival');
  });
});

describe('the copy fits where it goes', () => {
  // The line under the table on Chuck's turn shares a 320px row with the log
  // and the hurry buttons: two lines of about 34 characters.
  it('the line under the table is two short ones on the narrowest phone', () => {
    for (const line of BOARD_LINES.thinking) expect(line.length, line).toBeLessThanOrEqual(56);
  });

  it('the new lines are short, plain and the House talking', () => {
    const limit = tell({ kind: 'limit', turns: HOUSE_MAX_TURNS }, { say }).lines[0];
    expect(limit).toBe('Closing time. 80 rounds, nobody down. The house gives it to Chuck.');
    expect(limit.length).toBeLessThanOrEqual(90);
    const longest = tell({ kind: 'limit', turns: HOUSE_MAX_TURNS }, { say, rival: 'W'.repeat(24) }).lines[0];
    expect(longest).toContain('The house gives it to WWW');
    expect(longest.length).toBeLessThanOrEqual(90);
    expect(STORY_LINES.hurry.length).toBeLessThanOrEqual(14);
    expect(STORY_LINES.hurryDeck.length).toBeLessThanOrEqual(14);
    expect(STORY_LINES.hurryDeck).not.toMatch(/\bhim\b/);
    for (const line of Object.values(STORY_LINES)) expect(line).not.toMatch(/!|—/);
  });

  it('both rounds are read back in the slip\'s own words', () => {
    const slip = { ...emptySlip(), played: 1, damage: 4 };
    expect(tell({ kind: 'end', side: 'player' }, { say, slip }).lines[0]).toBe(slipLine(slip));
    const his = tell({ kind: 'turn', side: 'player' }, { say, slip, rival: 'Ada' });
    expect(his.lines[0]).toBe(foeLine(slip, 'Ada'));
    expect(his.foeNote).toBe(his.lines[0]);
  });
});
