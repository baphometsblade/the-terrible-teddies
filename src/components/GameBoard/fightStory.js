// What a move looks and sounds like, and what the log says about it.
//
// One place for both kinds of fight. The board's own rules (a fight the server
// did not deal) hand over what they just worked out; a fight the server dealt
// hands over the events the house engine recorded (houseBattle.js). Either way
// the words, the floating numbers, the sound and the round's tally come from
// here, so the two cannot drift apart: they did, and the fight most players
// get was the silent one.
//
// Pure: `tell` returns the story and the board does the telling. The House's
// lists (BOARD_LINES) are reached through `say(key)`, so the board's rule that
// no line comes up twice running holds here too.
import { classifyHit, withImpact } from '@/lib/combatJuice';
import { hitAside, hitFlavor } from '@/lib/critTalk';
import { COMBO_PLAY, COMBO_SWING } from '@/lib/comboTalk';
import { emptySlip, foeLine, noteHeal, noteHit, noteHold, notePlay, noteTrap, slipLine } from '@/lib/turnSlip';
import { fatigueLine } from '@/lib/fatigue';
import { fillLine } from '@/lib/houseLines';
import { mulliganOpponentLine } from '@/lib/mulligan';
import { OPPONENT_NAME } from '@/utils/teddyTalk';
import { holdLine } from '@/utils/opponentMind';
import { gainedFuryStack } from '@/utils/battleUtils';
import { spokenBarLog } from '@/lib/barService';
import { abilityLabel, abilityRules } from '@/lib/abilities';
import { moveFor, moveKind, tallyMoves } from '@/lib/moves';
import { moveLine } from '@/lib/moveWords';
import { MAX_HAND_SIZE } from './turn';

// The lines only a dealt fight needs. The House's voice, and plain: the first
// one is the end of a fight (fightStory.test.js holds each to its slot).
export const STORY_LINES = {
  limit: 'Closing time. {turns} rounds, nobody down. The house gives it to {rival}.',
  hurry: 'Hurry him up',
  hurryDeck: 'Hurry it up',
};

/**
 * Who is across the table, by the one name the whole fight uses: the rail, the
 * plaque, the meter, the log and the result. Chuck, unless the fight is a
 * ladder ticket (`brawl`), which is against a rival's saved deck.
 */
export const foeNameOf = (brawl) => (brawl ? brawl.rivalName || 'A rival' : OPPONENT_NAME);

export const RALLY_PARTY = {
  particleCount: 120,
  spread: 90,
  origin: { y: 0.7 },
  colors: ['#fbbf24', '#f59e0b', '#f97316', '#fde68a'],
};

const minus = (n) => `−${n}`;
const plus = (n) => `+${n}`;
const hpOf = (card) => card.currentHp ?? card.defense ?? 0;
const other = (side) => (side === 'player' ? 'opponent' : 'player');

const faceHit = (face, amount) => (
  amount > 0 ? [{ face, hit: true, tone: 'damage', text: minus(amount) }] : []
);
const faceHeal = (face, amount) => (
  amount > 0 ? [{ face, tone: 'heal', text: plus(amount) }] : []
);

/** What of a fight the numbers are read from: both faces and both rows. */
export const tableOf = (state) => ({
  playerHp: state.player.hp,
  opponentHp: state.opponent.hp,
  playerField: state.player.field,
  opponentField: state.opponent.field,
});

/**
 * The numbers between two tables: what each face and each creature gained or
 * lost. For the things that are not a swing (a drink, a coin, a swap, a bill),
 * where the table is the only account of who got what. A creature is followed
 * by its id wherever it went, since mistletoe sends one across the felt, and
 * `arriving` is the one that was not on the table before. Attack that fell is
 * left to the log: a red number on a card means it was hit.
 */
export const tableFx = (before, after, arriving = null) => {
  if (!before || !after) return [];
  const was = new Map(
    [...before.playerField, ...before.opponentField, ...(arriving ? [arriving] : [])]
      .map((card) => [card.instanceId, card]),
  );
  const fx = [];
  for (const card of [...after.playerField, ...after.opponentField]) {
    const old = was.get(card.instanceId);
    // Creatures only: a trap's attack is never shown or used.
    if (!old || card.type !== 'action') continue;
    const attack = (card.attack ?? 0) - (old.attack ?? 0);
    const hp = hpOf(card) - hpOf(old);
    if (attack > 0) fx.push({ card: card.instanceId, tone: 'buff', text: plus(attack) });
    if (hp > 0) fx.push({ card: card.instanceId, tone: 'heal', text: plus(hp) });
    if (hp < 0) fx.push({ card: card.instanceId, hit: true, tone: 'damage', text: minus(-hp) });
  }
  for (const [face, key] of [['player', 'playerHp'], ['opponent', 'opponentHp']]) {
    const moved = after[key] - before[key];
    fx.push(...(moved < 0 ? faceHit(face, -moved) : faceHeal(face, moved)));
  }
  return fx;
};

const same = (slip) => slip;

/** Nothing happened, in the shape everything that did comes back in. */
const quiet = () => ({
  // The log, oldest first. The accessible record: everything else is drawn.
  lines: [],
  fx: [],
  sounds: [],
  // The round's tally, as a step from one to the next, so it can be handed to
  // a state setter.
  note: same,
  // One of Chuck's pools, or null.
  speak: null,
  // His round in one line, for the chip under the controls.
  foeNote: null,
  mvp: [],
  recap: [],
  toast: null,
  popup: null,
  party: null,
});

// What a move sounds like, by the first of these it did.
const MOVE_SOUNDS = [
  [['dmg', 'face'], 'hitLight'],
  [['heal', 'mend', 'pad'], 'heal'],
  [['draw'], 'draw'],
  [['pump', 'surge', 'sap', 'sit', 'hide', 'again', 'rouse', 'cut'], 'cardPlay'],
];

const hitSounds = (dmg, killed) => {
  const sounds = [killed || dmg >= 5 ? 'hitHeavy' : 'hitLight'];
  if (killed) sounds.push('ko');
  return sounds;
};

const TELL = {
  mulligan: ({ tossed }, { rival }) => (tossed > 0 ? { lines: [mulliganOpponentLine(rival, tossed)] } : {}),

  draw: ({ side, card, full }) => {
    if (side !== 'player') return {};
    if (card) return { lines: [`Drew ${card.name}`], sounds: ['draw'] };
    return full ? { lines: [`Hand is full (${MAX_HAND_SIZE}) — skipped draw. Put something down.`] } : {};
  },

  fatigue: ({ side, amount }, { rival }) => ({
    lines: [fatigueLine(side, amount, rival)],
    fx: faceHit(side, amount),
  }),

  play: ({ side, card, arrival, table }, { before, slip, say }) => {
    const landed = arrival || { logs: [], healing: 0, damage: 0 };
    const fx = tableFx(before, table, card);
    if (side === 'opponent') {
      return {
        lines: [fillLine(say('chuckPlays'), { card: card.name }), ...landed.logs],
        fx,
        sounds: ['cardPlay'],
        note: (s) => {
          const played = notePlay(s);
          const poured = landed.healing ? noteHeal(played, landed.healing) : played;
          return landed.damage ? noteHit(poured, { damage: landed.damage, swing: false }) : poured;
        },
      };
    }
    const rule = card.ability && card.ability !== 'none' ? card.ability : null;
    const label = rule ? abilityLabel(rule) : '';
    const rules = rule ? abilityRules(rule) : '';
    // The callout is visual and short-lived. The log is what a screen reader
    // hears, so it carries the same name and rules the callout shows.
    const played = `Played ${card.name}${label ? ` (${label})` : ''}${rules ? `. ${rules}` : ''}`;
    return {
      lines: [
        ...(slip.played + 1 === 2 ? [COMBO_PLAY] : []),
        played,
        ...landed.logs,
      ],
      fx,
      sounds: ['cardPlay'],
      note: notePlay,
      recap: [`Played ${card.name}`],
      popup: rule ? { name: card.name, ability: rule } : null,
    };
  },

  // A special: the bar's own answer in `result` (barService.js), or a plain
  // heal, draw or buff in `plain`. What it did shows on the board and the log
  // records it, so none of that gets a toast. A toast is for the case the
  // board cannot show: a legal play that did nothing.
  special: ({ side, card, result, plain, table }, { before, slip, say, rival }) => {
    const did = plain
      ? plainWords(card, plain, before)
      : barWords(result, side === 'opponent' ? hisWords(card, result, rival) : spokenBarLog(result.log));
    const healed = plain ? plain.healed || 0 : result.healed || 0;
    const note = (s) => (healed > 0 ? noteHeal(notePlay(s), healed) : notePlay(s));
    const fx = tableFx(before, table);
    if (side === 'opponent') {
      return {
        lines: [fillLine(say('chuckPlays'), { card: card.name }), ...did.lines],
        fx,
        sounds: ['special', 'cardPlay', ...(healed > 0 ? ['heal'] : [])],
        note,
      };
    }
    return {
      lines: [...did.lines, ...(slip.played + 1 === 2 ? [COMBO_PLAY] : [])],
      fx,
      sounds: ['special', ...did.sounds, 'cardPlay'],
      note,
      recap: [`Played ${card.name}`],
      toast: did.toast,
    };
  },

  // A card whose effect nothing on this side of the bar resolves.
  spent: ({ side, card }, { slip, say }) => ({
    lines: [
      ...(side === 'opponent' ? [fillLine(say('chuckPlays'), { card: card.name })] : []),
      ...(side === 'player' && slip.played + 1 === 2 ? [COMBO_PLAY] : []),
      `${card.name} did nothing the bar recognises.`,
    ],
    sounds: ['cardPlay'],
    note: notePlay,
    recap: side === 'player' ? [`Played ${card.name}`] : [],
  }),

  hit: ({ side, attacker, target, dmg, overkill, survivor }, { slip, say, rival }) => {
    const mine = side === 'player';
    const killed = !survivor;
    const impact = classifyHit({ dmg, killed, overkill });
    const flavor = hitFlavor({ dmg, killed, overkill });
    const mark = (event) => withImpact(flavor ? { ...event, flavor } : event, impact);
    // On a kill the card shows what it actually lost, and any trample shows on
    // the face: the two add up to the hit, rather than the hit twice over.
    const taken = survivor ? dmg : dmg - overkill;
    const lines = mine && (slip.swings || 0) + 1 === 2 ? [COMBO_SWING] : [];
    if (survivor) {
      if (target.ability === 'fury') lines.push(furyLine(side, target, survivor));
      lines.push(mine
        ? `${attacker.name} smacked ${target.name} for ${dmg} (${survivor.currentHp} HP left)`
        : fillLine(say('oppHit'), { attacker: attacker.name, target: target.name, dmg, hp: survivor.currentHp }));
      if (attacker.ability === 'cutoff' && survivor.hungover) {
        lines.push(`${attacker.name} cut ${target.name} off. They can watch the next one.`);
      }
    } else if (mine) {
      lines.push(`UNSTUFFED! ${attacker.name} took ${target.name} apart${overkill > 0 ? ` — ${overkill} trampled right into ${rival}'s beans` : ''}`);
    } else {
      lines.push(`${attacker.name} UNSTUFFED ${target.name}${overkill > 0 ? ` — ${overkill} trampled into your beans` : ''}`);
    }
    const aside = hitAside({
      attacker: attacker.name, target: target.name, killed, overkill, dmg, foe: mine ? rival : 'you',
    });
    if (aside) lines.push(aside);
    return {
      lines,
      fx: [
        { card: attacker.instanceId, strike: true },
        ...(taken > 0 ? [mark({ card: target.instanceId, hit: true, tone: 'damage', text: minus(taken) })] : []),
        ...(killed ? faceHit(other(side), overkill).map(mark) : []),
      ],
      sounds: hitSounds(dmg, killed),
      note: (s) => noteHit(s, { damage: dmg, killed, face: killed ? overkill : 0 }),
      ...(mine ? credit(attacker, target.name, dmg) : {}),
      speak: mine && killed ? 'oppLosesCreature' : null,
    };
  },

  face: ({ side, attacker, dmg, killed }, { slip, say, rival }) => {
    const mine = side === 'player';
    const impact = classifyHit({ dmg, killed, overkill: 0 });
    const flavor = hitFlavor({ dmg, killed, overkill: 0 });
    const aside = hitAside({ attacker: attacker.name, dmg, killed, face: true, foe: mine ? rival : 'You' });
    return {
      lines: [
        ...(mine && (slip.swings || 0) + 1 === 2 ? [COMBO_SWING] : []),
        mine
          ? `${attacker.name} decked ${rival} in the face for ${dmg}!`
          : fillLine(say('oppFace'), { attacker: attacker.name, dmg }),
        ...(aside ? [aside] : []),
      ],
      fx: [
        { card: attacker.instanceId, strike: true },
        ...faceHit(other(side), dmg).map((event) => withImpact(flavor ? { ...event, flavor } : event, impact)),
      ],
      sounds: hitSounds(dmg, killed),
      note: (s) => noteHit(s, { damage: dmg, face: dmg }),
      ...(mine ? credit(attacker, rival, dmg) : {}),
      speak: mine && dmg >= 4 ? 'oppTakesFaceHit' : null,
    };
  },

  // A swing at the face that walked into a trap: the swinger's side takes it.
  trap: ({ side, attacker, trap, damage, taxed }, { rival }) => ({
    lines: [
      side === 'player'
        ? `${trap.name} sprang! ${damage} damage, right in your pride`
        : `Your ${trap.name} sprang! ${rival} ate ${damage} damage. Delicious.`,
      ...(taxed ? [`${trap.name} takes ${taxed} off ${attacker.name}. The tab collects.`] : []),
    ],
    fx: [{ card: attacker.instanceId, strike: true }, ...faceHit(side, damage)],
    sounds: ['trap'],
    note: side === 'opponent' ? noteTrap : same,
  }),

  // A bear's own move (lib/moves.js): `did` is what came of it, and `down` who.
  move: ({ side, card, move, did, down, table }, { before }) => {
    const mine = side === 'player';
    const one = { mine: true, name: card.name, move, did, down };
    const { dealt, healed, face } = tallyMoves([one]).me;
    const sound = MOVE_SOUNDS.find(([ops]) => did.some((row) => ops.includes(row.op)));
    // The table shows what everyone still on it gained and lost. Off it are the
    // bears that went down, and attack that is only for this turn.
    const gone = new Set(down.map((row) => row.id));
    const unseen = did.flatMap(({ op, to = [] }) => {
      if (op === 'dmg') return to.filter((row) => gone.has(row.id)).map((row) => ({ card: row.id, hit: true, tone: 'damage', text: minus(row.n) }));
      if (op === 'surge') return to.map((row) => ({ card: row.id, tone: 'buff', text: plus(row.n) }));
      return [];
    });
    const told = moveFor({ id: move });
    return {
      lines: [moveLine(one)],
      fx: [...tableFx(before, table), ...unseen],
      sounds: sound ? [sound[1]] : [],
      note: (s) => {
        const poured = healed ? noteHeal(s, healed) : s;
        return dealt ? noteHit(poured, { damage: dealt, face, killed: down.length > 0, swing: false }) : poured;
      },
      ...(mine && dealt ? { mvp: [{ id: card.instanceId, name: card.name, damage: dealt }] } : {}),
      recap: mine && told.cost ? [`${card.name}: ${told.name}`] : [],
      // What was asked for, or waited for, is worth a word in the middle of the
      // table. What comes round every turn is not: the numbers and the log say it.
      popup: moveKind(told) === 'passive' ? null : { name: card.name, move: told },
    };
  },

  hold: ({ card }) => ({ lines: [holdLine(card.name)], sounds: ['block'], note: noteHold }),

  rally: ({ table }) => ({
    lines: ['RALLY! Your teddies scream something unprintable — +1 attack, fully restuffed!'],
    fx: table.playerField.filter((card) => card.type === 'action')
      .map((card) => ({ card: card.instanceId, tone: 'buff', text: '+1' })),
    sounds: ['heal'],
    speak: 'playerRally',
    party: RALLY_PARTY,
  }),

  tip: ({ side, healed }, { rival }) => ({
    lines: [side === 'player'
      ? `The tab tops you up. +${healed} HP.`
      : `The tab tops ${rival} up. +${healed} HP.`],
    fx: faceHeal(side, healed),
    note: (s) => noteHeal(s, healed),
  }),

  mend: ({ healed }, { rival }) => ({
    lines: [`Donna is still catcalling. ${rival} mends ${healed}.`],
    fx: faceHeal('opponent', healed),
    note: (s) => noteHeal(s, healed),
  }),

  tab: ({ side, paid }, { rival }) => {
    if (side === 'player') {
      return { lines: [`The tab comes due.${paid ? ` -${paid} HP.` : ''}`], fx: faceHit('player', paid) };
    }
    return paid ? { lines: [`${rival} pays the tab. -${paid} HP.`], fx: faceHit('opponent', paid) } : {};
  },

  end: (_, { slip, say }) => ({ lines: [slipLine(slip), say('endTurn')] }),
  'foe-turn': (_, { say }) => ({ lines: [say('chuckTurn')] }),
  settle: () => ({}),
  turn: (_, { slip, say, rival }) => {
    const summary = foeLine(slip, rival);
    return { lines: [summary, say('yourTurn')], foeNote: summary };
  },
  limit: ({ turns }, { rival }) => ({ lines: [fillLine(STORY_LINES.limit, { turns, rival })] }),
};

function furyLine(side, target, survivor) {
  const gained = gainedFuryStack(target, survivor);
  if (side === 'player') {
    return gained
      ? `${target.name}'s fury activated! +1 attack`
      : `${target.name} is already as furious as they get — capped at +3.`;
  }
  return gained
    ? `${target.name} is FURIOUS now! +1 attack`
    : `${target.name} is capped out at +3 fury — poke away.`;
}

/** What one of the player's own hits adds to the night. */
function credit(attacker, victim, dmg) {
  return {
    mvp: [{ id: attacker.instanceId, name: attacker.name, damage: dmg }],
    recap: [`${attacker.name} hit ${victim} for ${dmg}`],
  };
}

function barWords(bar, line) {
  const idle = !bar.healed && !bar.topped && !bar.buff && !bar.drawn && !bar.energyCut && !bar.due;
  return {
    lines: [line],
    sounds: [...(bar.healed > 0 ? ['heal'] : []), ...(bar.drawn > 0 ? ['draw'] : [])],
    toast: idle ? { title: 'Already fully stuffed', description: line } : null,
  };
}

// barService words these to whoever plays them: "you" drank it, "they" are
// short next round. Chuck plays them too, and the log is read by the player.
// He is a "he"; a rival is only the name they gave.
function hisWords(card, bar, rival) {
  const he = rival === OPPONENT_NAME ? 'He' : rival;
  if (bar.effect === 'topUp' && (bar.healed || bar.topped)) {
    return `${card.name} tops the table. +${bar.healed} for ${rival}, ${bar.topped} across the glasses.`;
  }
  if (bar.effect === 'lastOrders' && !bar.healed && !bar.desperate) {
    return `${card.name} did nothing. ${he} was already full, and the lights were not up.`;
  }
  if (bar.effect === 'cutOff') return `${card.name}. Your next round is short ${bar.energyCut}. ${he} took the bottle.`;
  return spokenBarLog(bar.log).replace('He plays off', `${he} plays off`);
}

function plainWords(card, { healed, drawn, buff }, before) {
  if (healed !== undefined) {
    const nothing = `${card.name} did nothing — you were already at full HP.`;
    return healed > 0
      ? { lines: [`${card.name}: +${healed} HP. No questions asked.`], sounds: ['heal'], toast: null }
      : { lines: [nothing], sounds: ['heal'], toast: { title: 'Already fully stuffed', description: nothing } };
  }
  if (drawn !== undefined) {
    return drawn > 0
      ? { lines: [`${card.name}: drew ${drawn} — the dealer likes you`], sounds: ['draw'], toast: null }
      : {
        lines: [`${card.name} drew nothing — your deck is empty.`],
        sounds: ['draw'],
        toast: { title: "Keg's empty", description: `${card.name} came up empty — your deck is out of cards.` },
      };
  }
  return before?.playerField.some((row) => row.type === 'action')
    ? { lines: [`Your whole squad is FIRED UP — +${buff} attack across the board!`], sounds: [], toast: null }
    : {
      lines: [`${card.name} did nothing — no teddy of yours on the table to pump.`],
      sounds: [],
      toast: { title: 'Nobody to juice', description: `${card.name} did nothing — you have no teddy on the table.` },
    };
}

/**
 * The story of one event. `before` is the table it happened on, `slip` that
 * side's round so far, `say(key)` a line from one of the House's lists and
 * `rival` the name of whoever is across the table (foeNameOf).
 */
export const tell = (event, { before = null, slip = emptySlip(), say = () => '', rival = OPPONENT_NAME } = {}) => ({
  ...quiet(),
  ...(TELL[event.kind] ? TELL[event.kind](event, { before, slip, say, rival }) : {}),
});

/**
 * Several events as one telling: every line in order, every number at once,
 * each sound once. Hands back the slip and the table it ended on, for the
 * next part of the same turn.
 */
export const tellAll = (events, { before = null, slip = emptySlip(), say, rival } = {}) => {
  const whole = quiet();
  let table = before;
  let round = slip;
  for (const event of events) {
    const part = tell(event, { before: table, slip: round, say, rival });
    round = part.note(round);
    table = event.table || table;
    for (const key of ['lines', 'fx', 'sounds', 'mvp', 'recap']) whole[key].push(...part[key]);
    for (const key of ['speak', 'foeNote', 'toast', 'popup', 'party']) whole[key] = part[key] || whole[key];
  }
  whole.sounds = [...new Set(whole.sounds)];
  return { ...whole, slip: round, table };
};

// --- Watched back ---------------------------------------------------------
// The same events for whoever has the tape on. The board talks to the player
// ("right in your pride"), and a night may be watched by a friend, over a fight
// whose other stool was a ghost and not Chuck. So both seats go by name here
// and a line says what happened and to whom, the way the Pub Brawl engine words
// its own log (lib/combat/engine.js), which plays in the same dialog.

const ran = (attack) => `+${attack} attack across the table.`;

/** What a drink did, in one sentence: the bar's own answer or a plain special's. */
function poured(card, bar, them, crowd) {
  switch (card.effect) {
    case 'topUp':
      return bar.healed || bar.topped ? `+${bar.healed} HP, ${bar.topped} across the glasses.` : 'Everyone was already full.';
    case 'lastOrders':
      if (bar.desperate) return `Last call. +${bar.healed} HP${crowd ? ` and ${ran(bar.buff)}` : '.'}`;
      return bar.healed ? `Not last call yet. +${bar.healed} HP.` : 'Already full, and the lights were not up.';
    case 'cutOff':
      return `${them}'s next round is short ${bar.energyCut}.`;
    case 'onTab':
      return bar.due ? `Drew ${bar.drawn}. The bill is ${bar.due}, due next round.` : 'No cards and no bill.';
    case 'heal':
      return bar.healed ? `+${bar.healed} HP.` : 'Already full.';
    case 'draw':
      return bar.drawn ? `Drew ${bar.drawn}.` : 'Drew nothing.';
    default:
      return bar.buff && crowd ? ran(bar.buff) : 'Nobody on the table to pump.';
  }
}

const BACK = {
  draw: ({ side, card, full }, who) => {
    if (side !== 'player') return '';
    if (card) return `${who} draws ${card.name}.`;
    return full ? `${who}'s hand is full. The draw stays in the deck.` : '';
  },
  fatigue: ({ amount }, who) => `${who}'s keg is dry. Fatigue ${amount}.`,
  play: ({ card, arrival }, who) => {
    const label = abilityLabel(card.ability);
    return [`${who} plays ${card.name}${label ? ` (${label})` : ''}.`, ...(arrival?.logs || [])].join(' ');
  },
  special: ({ side, card, result, plain, table }, who, them) => {
    const crowd = (side === 'player' ? table.playerField : table.opponentField).some((row) => row.type === 'action');
    return `${who} plays ${card.name}. ${poured(card, result || plain, them, crowd)}`;
  },
  spent: ({ card }, who) => `${who} plays ${card.name}. It did nothing the bar recognises.`,
  hit: ({ attacker, target, dmg, overkill, survivor }, who, them) => {
    if (!survivor) {
      return `${attacker.name} unstuffs ${target.name} for ${dmg}.${overkill > 0 ? ` ${overkill} reaches ${them}.` : ''}`;
    }
    return [
      `${attacker.name} hits ${target.name} for ${dmg}. ${survivor.currentHp} HP left.`,
      ...(target.ability === 'fury' && gainedFuryStack(target, survivor) ? [`${target.name} is furious now. +1 attack.`] : []),
      ...(attacker.ability === 'cutoff' && survivor.hungover ? ['They miss their next swing.'] : []),
    ].join(' ');
  },
  face: ({ attacker, dmg }, who, them) => `${attacker.name} hits ${them} for ${dmg}.`,
  trap: ({ attacker, trap, damage, taxed }, who) => [
    `${attacker.name} walks into ${trap.name}. ${damage} to ${who}.`,
    ...(taxed ? [`${taxed} off ${attacker.name}'s attack.`] : []),
  ].join(' '),
  move: ({ card, move, did, down }) => moveLine({ name: card.name, move, did, down }),
  hold: ({ card }) => holdLine(card.name),
  rally: (_, who) => `${who} rallies. +1 attack, fully restuffed.`,
  tip: ({ healed }, who) => `The tab tops ${who} up. +${healed} HP.`,
  mend: ({ healed }, who) => `Donna is still catcalling. ${who} mends ${healed}.`,
  tab: ({ paid }, who) => (paid ? `${who} pays the tab. ${minus(paid)} HP.` : ''),
  'foe-turn': (_, who, them) => `${them}'s turn.`,
  turn: ({ turn }, who) => `Round ${turn}. ${who}'s turn.`,
  limit: ({ turns }, who, them) => fillLine(STORY_LINES.limit, { turns, rival: them }),
};

/**
 * One event in words for somebody watching it back, or '' for one that is not
 * worth a beat of its own (a pass, his readying up). `names` are the seats:
 * `{ player, opponent }`.
 */
export const tellBack = (event, names) => {
  const side = event.side || 'player';
  return BACK[event.kind]?.(event, names[side], names[other(side)]) || '';
};

// How long each part of Chuck's turn is given, in milliseconds, counted from
// the part before it. `open`, `breath` and `close` are the waits the board's
// own rules have always had around his cards and his swings.
export const BEAT = { open: 1000, play: 450, move: 500, breath: 900, swing: 550, close: 500, fatal: 700 };

const PLAYS = new Set(['play', 'special', 'spent']);
const SWINGS = new Set(['hit', 'face', 'trap', 'hold']);

/** One gloat for a wave, best material first: a kill outranks a jab. */
export const waveQuip = (events) => {
  const swings = events.filter((event) => event.side === 'opponent' && (event.kind === 'hit' || event.kind === 'face'));
  if (swings.some((event) => event.kind === 'hit' && !event.survivor)) return 'oppKills';
  if (swings.some((event) => event.kind === 'face' && event.dmg > 0)) return 'oppHitsFace';
  return null;
};

/**
 * Chuck's turn as the parts it is shown in: what he pays and plays, one card
 * at a time, then his swings, one at a time, then the hand-over. `events` is
 * what the engine recorded after the player's own `end`. Each beat is
 * `{ wait, events, speak }`, and the last one is the hand-over (or the end of
 * the fight, with nothing in it).
 *
 * `still` is the Animations switch or reduced motion: his cards land together
 * and his swings land together, which is how the board's own rules do it.
 *
 * A swing that takes the player's last point takes the rest of the wave with
 * it: nobody needs to watch the others queue up.
 */
export const beatsOf = (events, { still = false } = {}) => {
  const from = events.findIndex((event) => event.kind === 'turn' || event.kind === 'limit'
    || (event.kind === 'tab' && event.side === 'player'));
  const his = from === -1 ? events : events.slice(0, from);
  const closing = from === -1 ? [] : events.slice(from);

  const plays = his.filter((event) => PLAYS.has(event.kind));
  const swings = his.filter((event) => SWINGS.has(event.kind));
  const pause = still ? BEAT.open : plays.length > 0 ? BEAT.breath : BEAT.swing;

  // In the order they happened: a bear's own move is told after the thing that
  // set it off, and everything on the table is as that move found it.
  const beats = [{ wait: BEAT.open, events: [], speak: null }];
  const last = () => beats[beats.length - 1];
  const add = (event, wait) => {
    if (wait === null) last().events.push(event);
    else beats.push({ wait, events: [event], speak: null });
  };
  let played = 0;
  let swung = 0;
  let fallen = false;
  let before = null;
  for (const event of his) {
    if (PLAYS.has(event.kind)) {
      add(event, still || (played === 0 && before?.kind !== 'move') ? null : BEAT.play);
      played += 1;
    } else if (SWINGS.has(event.kind)) {
      if (swung === 0 && played > 0) last().speak = 'oppPlays';
      add(event, swung === 0 ? pause : still || fallen ? null : BEAT.swing);
      swung += 1;
    } else if (event.kind === 'move') {
      // Moves set off together are shown together. One he pressed stands alone.
      const together = before?.kind === 'move' && !moveFor({ id: event.move })?.cost;
      add(event, still || fallen || together || played + swung === 0 ? null : BEAT.move);
    } else add(event, null);
    if (event.table?.playerHp <= 0) fallen = true;
    before = event;
  }
  if (swings.length > 0) last().speak = waveQuip(swings);
  else if (plays.length > 0) last().speak = 'oppPlays';

  const over = !closing.some((event) => event.kind === 'turn');
  const wait = over && !still ? BEAT.fatal : swings.length > 0 ? BEAT.close : pause;
  beats.push({ wait, events: closing, speak: null });
  return beats;
};
