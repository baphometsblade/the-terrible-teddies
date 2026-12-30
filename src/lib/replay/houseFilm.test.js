import { describe, expect, it } from 'vitest';
import { BEAR_MOVES } from '../../data/bearMoves.js';
import { applyHouseIntent, createHouseFight, houseHash } from '../houseBattle.js';
import { HOUSE_ENGINE_VERSION, HOUSE_ENGINES, LEGACY_HOUSE_ENGINE, hasMoves } from '../houseEngine.js';
import { rewardCatalog } from '../houseCards.js';
import { MODIFIERS } from '../dailyFight.js';
import { dice, fuzzFight } from '../houseFuzz.js';
import { packHouseLog, playHouseLog, playLog, witnessedHash } from './codec.js';
import { filmHouseLog } from './houseFilm.js';

const CARDS = rewardCatalog();
const BY_ID = new Map(CARDS.map((card) => [card.id, card]));
const NAMES = ['Ada', 'Chuck'];

/** Fight `seed`, played to its end (every fifth one conceded), as the board would file it. */
function night(seed, engine) {
  const { pick } = dice(seed * 104729 + engine);
  const ids = (size) => Array.from({ length: size }, () => pick(CARDS).id);
  const deal = {
    player_ids: ids(8 + (seed % 3)),
    opponent_ids: ids(6 + (seed % 5)),
    difficulty: pick(['easy', 'normal', 'hard']),
    rule: pick(['standard', 'openBar', 'rough', 'twoDrink', 'boss']),
    modifier: pick([null, null, ...MODIFIERS.map((row) => row.id)]),
  };
  const setup = {
    seed,
    engine,
    playerCards: deal.player_ids.map((id) => BY_ID.get(id)),
    opponentCards: deal.opponent_ids.map((id) => BY_ID.get(id)),
    difficulty: deal.difficulty,
    ruleId: deal.rule,
    nightly: MODIFIERS.find((row) => row.id === deal.modifier) || null,
  };
  let state = createHouseFight(setup);
  fuzzFight(seed, {
    engine,
    deal: () => state,
    onStep: ({ step }) => { if (step.ok) state = step.state; },
  });
  if (seed % 5 === 0) {
    // Cut short: the same moves up to the middle, and a concession.
    const moves = state.actions.slice(0, 1 + Math.floor(state.actions.length / 2));
    state = createHouseFight(setup);
    for (const intent of [...moves, { t: 'concede' }]) {
      const step = applyHouseIntent(state, intent);
      if (step.ok) state = step.state;
    }
  }
  return { setup, state, sent: { seed, engine, deal, names: NAMES, kind: 'house', actions: state.actions } };
}

/** The walk as it was before there was a film: the moves alone, no events. */
function plainWalk({ setup, sent }) {
  let state = createHouseFight(setup);
  for (const intent of sent.actions) state = applyHouseIntent(state, intent).state;
  return state;
}

const face = (seat) => ({ health: seat.health, field: seat.field, hand: seat.hand });

describe('a house night on film', () => {
  // The film is made of what the engine says happened. What the night is (the
  // log, its hash, how it ended) has to be what it was when the walk only
  // looked at the state after each move: the server compares the hash.
  it('ends every fight where the plain walk ends it, on the same log and hash', () => {
    let nights = 0;
    let short = 0;
    for (const engine of [LEGACY_HOUSE_ENGINE, HOUSE_ENGINE_VERSION]) {
      for (let seed = 1; seed <= 150; seed += 1) {
        const played = night(seed, engine);
        const plain = plainWalk(played);
        const log = packHouseLog(played.sent);
        // A night past the byte budget is not kept, now or before.
        if (!log) { short += 1; continue; }
        nights += 1;
        const hash = houseHash(plain);
        expect(log.hash).toBe(hash);
        expect(log.actions).toEqual(played.sent.actions);
        expect(witnessedHash(log)).toBe(hash);
        expect(playLog(log)).toEqual({ ok: true, hash, winner: plain.winner });

        const film = filmHouseLog(log);
        expect(film).toMatchObject({ ok: true, hash, winner: plain.winner });
        const last = film.frames.at(-1);
        expect(face(last.seats.a)).toEqual({ health: plain.player.hp, field: plain.player.field, hand: plain.player.hand });
        expect(face(last.seats.b)).toEqual({ health: plain.opponent.hp, field: plain.opponent.field, hand: [] });
      }
    }
    expect(nights).toBeGreaterThan(250);
    expect(short).toBeLessThan(50);
  }, 120_000);

  it('opens on the deal, with nothing said yet', () => {
    const { setup, sent } = night(7, HOUSE_ENGINE_VERSION);
    const opening = filmHouseLog(packHouseLog(sent)).frames[0];
    const dealt = createHouseFight(setup);
    expect(opening.caption).toBe('');
    expect(opening.seats.a).toMatchObject({ name: 'Ada', health: dealt.player.hp, field: [], hand: dealt.player.hand });
    expect(opening.seats.b).toMatchObject({ name: 'Chuck', health: dealt.opponent.hp, field: dealt.opponent.field });
  });

  // Every End Turn used to be one jump: his cards, his swings and the bears
  // they took all landed between two frames, and the caption was a draw.
  it("shows Chuck's turn a card and a swing at a time, and says who did what to whom", () => {
    let plays = 0;
    let swings = 0;
    let kills = 0;
    let moved = 0;
    for (let seed = 1; seed <= 100; seed += 1) {
      const { setup, sent } = night(seed, HOUSE_ENGINE_VERSION);
      const log = packHouseLog(sent);
      if (!log) continue;
      const { frames } = filmHouseLog(log);
      let state = createHouseFight(setup);
      let at = 1;
      const next = (test) => {
        const found = frames.findIndex((frame, index) => index >= at && test(frame));
        expect(found, `seed ${seed}`).toBeGreaterThanOrEqual(at);
        at = found + 1;
        return frames[found];
      };
      for (const intent of sent.actions) {
        const events = [];
        state = applyHouseIntent(state, intent, events).state;
        for (const event of events) {
          const his = event.side === 'opponent';
          const [mine, theirs] = his ? ['b', 'a'] : ['a', 'b'];
          const [who, them] = his ? ['Chuck', 'Ada'] : ['Ada', 'Chuck'];
          if (event.kind === 'play') {
            const shown = next((frame) => frame.caption.startsWith(`${who} plays ${event.card.name}`));
            expect(shown.seats[mine].field.map((card) => card.instanceId))
              .toEqual((his ? event.table.opponentField : event.table.playerField).map((card) => card.instanceId));
            if (his) plays += 1;
          } else if (event.kind === 'hit') {
            const shown = next((frame) => frame.caption.startsWith(`${event.attacker.name} `) && frame.caption.includes(event.target.name));
            expect(shown.caption).toContain(` for ${event.dmg}.`);
            const stands = shown.seats[theirs].field.some((card) => card.instanceId === event.target.instanceId);
            expect(stands).toBe(Boolean(event.survivor));
            if (his) swings += 1;
            if (his && !event.survivor) kills += 1;
          } else if (event.kind === 'face') {
            const shown = next((frame) => frame.caption.startsWith(`${event.attacker.name} hits ${them} for ${event.dmg}.`));
            expect(shown.seats[theirs].health).toBe(his ? event.table.playerHp : event.table.opponentHp);
            if (his) swings += 1;
          } else if (event.kind === 'move') {
            const shown = next((frame) => frame.caption.startsWith(`${event.card.name}: ${BEAR_MOVES[event.move].name}. `));
            expect(shown.seats.a.health).toBe(event.table.playerHp);
            expect(shown.seats.b.health).toBe(event.table.opponentHp);
            moved += 1;
          }
          // The rest of a wave that has already won is one beat with the blow
          // that did it, as it is on the board.
          if (state.phase === 'over' && (event.table.playerHp <= 0 || event.table.opponentHp <= 0)) break;
        }
      }
    }
    expect(plays).toBeGreaterThan(100);
    expect(swings).toBeGreaterThan(100);
    expect(kills).toBeGreaterThan(20);
    expect(moved).toBeGreaterThan(500);
  }, 60_000);

  // A log says which table it was dealt on, and the one before this had no
  // moves of the bears' own. Those nights are kept, and must not grow any.
  it('gives no bear a move in a night dealt before there were any', () => {
    const lines = Object.values(BEAR_MOVES).map(({ name }) => `: ${name}. `);
    const count = (engine) => {
      const sum = { nights: 0, stamped: 0, told: 0 };
      for (let seed = 1; seed <= 40; seed += 1) {
        const log = packHouseLog(night(seed, engine).sent);
        if (!log) continue;
        sum.nights += 1;
        for (const { caption, seats } of filmHouseLog(log).frames) {
          const cards = [...seats.a.field, ...seats.a.hand, ...seats.b.field];
          sum.stamped += cards.filter((card) => card.move !== undefined || card.moveUsed !== undefined).length;
          sum.told += lines.some((line) => caption.includes(line)) ? 1 : 0;
        }
      }
      return sum;
    };
    for (const engine of HOUSE_ENGINES.filter((version) => !hasMoves(version))) {
      const sum = count(engine);
      expect(sum.nights, `engine ${engine}`).toBeGreaterThan(30);
      expect(sum, `engine ${engine}`).toMatchObject({ stamped: 0, told: 0 });
    }
    const live = count(HOUSE_ENGINE_VERSION);
    expect(live.stamped).toBeGreaterThan(0);
    expect(live.told).toBeGreaterThan(100);
  }, 60_000);

  it('never moves a number or a bear without a word for it', () => {
    const faces = (frame) => [
      frame.seats.a.health, frame.seats.b.health,
      ...[...frame.seats.a.field, '|', ...frame.seats.b.field].map((card) => (
        typeof card === 'string' ? card : `${card.instanceId}:${card.attack}:${card.currentHp}`
      )),
    ].join(' ');
    let frames = 0;
    for (let seed = 1; seed <= 120; seed += 1) {
      const log = packHouseLog(night(seed, HOUSE_ENGINE_VERSION).sent);
      if (!log) continue;
      const film = filmHouseLog(log).frames;
      frames += film.length;
      for (let i = 1; i < film.length; i += 1) {
        if (faces(film[i]) !== faces(film[i - 1])) expect(film[i].caption, `seed ${seed}, beat ${i}`).not.toBe('');
      }
    }
    expect(frames).toBeGreaterThan(2000);
  }, 60_000);

  it('says how the night ended when nobody was knocked over', () => {
    const conceded = night(10, HOUSE_ENGINE_VERSION);
    expect(conceded.sent.actions.at(-1)).toEqual({ t: 'concede' });
    const film = filmHouseLog(packHouseLog(conceded.sent));
    expect(film.frames.at(-1).caption).toBe('Ada concedes. That is a loss.');
  });

  it("hands over nothing it built when the night does not walk, and says why", () => {
    const log = packHouseLog(night(3, HOUSE_ENGINE_VERSION).sent);
    expect(filmHouseLog({ ...log, hash: 'not-the-hash' })).toMatchObject({ ok: false, error: 'hash' });
    expect(filmHouseLog({ ...log, deal: { ...log.deal, opponent_ids: ['no-such-card'] } })).toMatchObject({ ok: false, error: 'deck', frames: [] });
    expect(filmHouseLog({ ...log, v: 99 })).toMatchObject({ ok: false, error: 'incompatible' });
  });

  // The function that keeps a night walks it and looks at the hash. It is not
  // to pay for a film nobody will watch.
  it('leaves the film out of the walk the server makes', () => {
    const log = packHouseLog(night(4, HOUSE_ENGINE_VERSION).sent);
    expect(playHouseLog(log)).not.toHaveProperty('frames');
    expect(playLog(log)).not.toHaveProperty('frames');
  });
});
