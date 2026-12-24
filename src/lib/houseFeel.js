// What a server-dealt fight shows and says. The house engine returns state
// (and, on the board's path, a trace of what it did). This turns that trace
// into the same log lines, floating numbers, recap and tape notes the
// board's own rules already write, so a screen reader hears the fight and
// "Watch it back" has a night to keep.

import { gainedFuryStack } from '../utils/battleUtils.js';
import { classifyHit, withImpact } from './combatJuice.js';
import { hitAside, hitFlavor } from './critTalk.js';
import { fatigueLine } from './fatigue.js';
import { BOARD_LINES, fillLine } from './houseLines.js';
import { holdLine } from '../utils/opponentMind.js';
import { OPPONENT_NAME } from '../utils/teddyTalk.js';
import { MAX_HAND_SIZE } from '../components/GameBoard/turn.js';
import {
  emptySlip, noteHeal, noteHit, noteHold, notePlay, noteTrap,
} from './turnSlip.js';
import { COMBO_PLAY, COMBO_SWING } from './comboTalk.js';
import { spokenBarLog } from './barService.js';

const pick = (line, key) => (typeof line === 'function' ? line(key) : BOARD_LINES[key][0]);

const markHit = (event, { dmg, killed, overkill }) => {
  const impact = classifyHit({ dmg, killed, overkill });
  const flavor = hitFlavor({ dmg, killed, overkill });
  return withImpact(flavor ? { ...event, flavor } : event, impact);
};

/**
 * Turn a house-engine trace into what the table should show.
 * `line(key)` picks a BOARD_LINES variant; omit it and the first line is used.
 */
export function feelHouseEvents(events, {
  foe = OPPONENT_NAME,
  line,
  playerSlip = emptySlip(),
  foeSlip = emptySlip(),
} = {}) {
  const logs = [];
  const fx = [];
  const sounds = [];
  const recap = [];
  const tape = [];
  const speak = [];
  const mvp = [];
  let slip = playerSlip || emptySlip();
  let foeRound = foeSlip || emptySlip();
  let killedYours = false;
  let faceOnYou = 0;
  let toast = null;
  let foePlayed = false;

  const say = (text) => { if (text) logs.push(text); };

  for (const event of events || []) {
    if (!event || !event.kind) continue;

    if (event.kind === 'play' && event.card) {
      const card = event.card;
      if (event.side === 'player') {
        slip = notePlay(slip);
        if (slip.played === 2) say(COMBO_PLAY);
        say(`Played ${card.name}${card.ability && card.ability !== 'none' ? ` (${card.ability})` : ''}`);
        recap.push(`Played ${card.name}`);
        tape.push({ s: 'a', t: 'play', c: card.id });
        sounds.push('cardPlay');
      } else {
        foeRound = notePlay(foeRound);
        say(fillLine(pick(line, 'chuckPlays'), { card: card.name }));
        tape.push({ s: 'b', t: 'play', c: card.id });
        // The local board plays the card sound once for Chuck's whole drop
        // and says his play quip once, not once per card.
        if (!foePlayed) {
          sounds.push('cardPlay');
          speak.push('oppPlays');
          foePlayed = true;
        }
      }
      continue;
    }

    if (event.kind === 'special' && event.card) {
      const card = event.card;
      if (event.side === 'opponent') {
        if (event.log) say(spokenBarLog(event.log));
        else say(`${card.name} did nothing the bar recognises.`);
        if (event.healed > 0) {
          fx.push({ face: 'opponent', tone: 'heal', text: `+${event.healed}` });
          foeRound = noteHeal(foeRound, event.healed);
          sounds.push('heal');
        }
        if (event.fieldFx?.length) fx.push(...event.fieldFx);
        continue;
      }
      if (event.log) {
        say(spokenBarLog(event.log));
        if (event.healed > 0) {
          fx.push({ face: 'player', tone: 'heal', text: `+${event.healed}` });
          slip = noteHeal(slip, event.healed);
          sounds.push('heal');
        }
        if (event.drawn > 0) sounds.push('draw');
        if (event.fieldFx?.length) fx.push(...event.fieldFx);
        if (!event.healed && !event.topped && !event.buff && !event.drawn && !event.energyCut && !event.due) {
          toast = { title: 'Already fully stuffed', description: spokenBarLog(event.log) };
        }
        continue;
      }
      if (event.effect === 'heal') {
        sounds.push('heal');
        if (event.healed > 0) {
          fx.push({ face: 'player', tone: 'heal', text: `+${event.healed}` });
          slip = noteHeal(slip, event.healed);
          say(`${card.name}: +${event.healed} HP. No questions asked.`);
        } else {
          say(`${card.name} did nothing — you were already at full HP.`);
          toast = {
            title: 'Already fully stuffed',
            description: `${card.name} did nothing — you were already at full HP.`,
          };
        }
        continue;
      }
      if (event.effect === 'draw') {
        sounds.push('draw');
        if (event.drawn > 0) say(`${card.name}: drew ${event.drawn} — the dealer likes you`);
        else {
          say(`${card.name} drew nothing — your deck is empty.`);
          toast = { title: "Keg's empty", description: `${card.name} came up empty — your deck is out of cards.` };
        }
        continue;
      }
      if (event.effect === 'buff') {
        const squad = event.squad || [];
        fx.push(...squad.map((id) => ({ card: id, tone: 'buff', text: `+${event.buff}` })));
        if (squad.length > 0) say(`Your whole squad is FIRED UP — +${event.buff} attack across the board!`);
        else {
          say(`${card.name} did nothing — no teddy of yours on the table to pump.`);
          toast = { title: 'Nobody to juice', description: `${card.name} did nothing — you have no teddy on the table.` };
        }
      }
      continue;
    }

    if (event.kind === 'arrival') {
      (event.logs || []).forEach(say);
      if (event.healing > 0) {
        fx.push({ face: event.side === 'player' ? 'player' : 'opponent', tone: 'heal', text: `+${event.healing}` });
        if (event.side === 'opponent') foeRound = noteHeal(foeRound, event.healing);
      }
      if (event.damage > 0) {
        fx.push({
          face: event.side === 'player' ? 'opponent' : 'player',
          hit: true,
          tone: 'damage',
          text: `−${event.damage}`,
        });
        if (event.side === 'opponent') foeRound = noteHit(foeRound, { damage: event.damage, swing: false });
      }
      continue;
    }

    if (event.kind === 'hit' && event.attacker && event.target) {
      const killed = !event.survivor;
      const overkill = event.overkill || 0;
      const dmg = event.dmg || 0;
      const taken = killed ? dmg - overkill : dmg;
      fx.push({ card: event.attacker.instanceId, strike: true });
      if (taken > 0) {
        fx.push(markHit(
          { card: event.target.instanceId, hit: true, tone: 'damage', text: `−${taken}` },
          { dmg, killed, overkill },
        ));
      }
      sounds.push('attack');
      if (event.side === 'player') {
        slip = noteHit(slip, { damage: dmg, killed, face: killed ? overkill : 0 });
        if (slip.swings === 2) say(COMBO_SWING);
        mvp.push({ id: event.attacker.instanceId, name: event.attacker.name, damage: dmg });
        recap.push(`${event.attacker.name} hit ${event.target.name} for ${dmg}`);
        tape.push({ s: 'a', t: 'hit', c: event.attacker.id, g: event.target.id });
        if (event.survivor) {
          if (event.target.ability === 'fury') {
            say(gainedFuryStack(event.target, event.survivor)
              ? `${event.target.name}'s fury activated! +1 attack`
              : `${event.target.name} is already as furious as they get — capped at +3.`);
          }
          say(`${event.attacker.name} smacked ${event.target.name} for ${dmg} (${event.survivor.currentHp} HP left)`);
          if (event.attacker.ability === 'cutoff' && event.survivor.hungover) {
            say(`${event.attacker.name} cut ${event.target.name} off. They can watch the next one.`);
          }
        } else {
          if (overkill > 0) {
            fx.push(markHit(
              { face: 'opponent', hit: true, tone: 'damage', text: `−${overkill}` },
              { dmg, killed, overkill },
            ));
          }
          say(`UNSTUFFED! ${event.attacker.name} took ${event.target.name} apart${overkill > 0 ? ` — ${overkill} trampled right into ${foe}'s beans` : ''}`);
          speak.push('oppLosesCreature');
        }
        const aside = hitAside({
          attacker: event.attacker.name,
          target: event.target.name,
          killed,
          overkill,
          dmg,
          foe,
        });
        if (aside) say(aside);
      } else {
        foeRound = noteHit(foeRound, { damage: dmg, killed, face: killed ? overkill : 0 });
        tape.push({ s: 'b', t: 'hit', c: event.attacker.id, g: event.target.id });
        if (event.survivor) {
          if (event.target.ability === 'fury') {
            say(gainedFuryStack(event.target, event.survivor)
              ? `${event.target.name} is FURIOUS now! +1 attack`
              : `${event.target.name} is capped out at +3 fury — poke away.`);
          }
          say(fillLine(pick(line, 'oppHit'), {
            attacker: event.attacker.name,
            target: event.target.name,
            dmg,
            hp: event.survivor.currentHp,
          }));
          if (event.attacker.ability === 'cutoff' && event.survivor.hungover) {
            say(`${event.attacker.name} cut ${event.target.name} off. They can watch the next one.`);
          }
        } else {
          killedYours = true;
          if (overkill > 0) {
            fx.push(markHit(
              { face: 'player', hit: true, tone: 'damage', text: `−${overkill}` },
              { dmg, killed, overkill },
            ));
          }
          say(`${event.attacker.name} UNSTUFFED ${event.target.name}${overkill > 0 ? ` — ${overkill} trampled into your beans` : ''}`);
        }
        const aside = hitAside({
          attacker: event.attacker.name,
          target: event.target.name,
          killed,
          overkill,
          dmg,
          foe: 'you',
        });
        if (aside) say(aside);
      }
      continue;
    }

    if (event.kind === 'face' && event.attacker) {
      const dmg = event.dmg || 0;
      const killed = !!event.killed;
      fx.push({ card: event.attacker.instanceId, strike: true });
      sounds.push('attack');
      if (event.side === 'player') {
        slip = noteHit(slip, { damage: dmg, face: dmg });
        if (slip.swings === 2) say(COMBO_SWING);
        mvp.push({ id: event.attacker.instanceId, name: event.attacker.name, damage: dmg });
        recap.push(`${event.attacker.name} hit ${foe} for ${dmg}`);
        tape.push({ s: 'a', t: 'face', c: event.attacker.id });
        if (dmg > 0) {
          fx.push(markHit(
            { face: 'opponent', hit: true, tone: 'damage', text: `−${dmg}` },
            { dmg, killed, overkill: 0 },
          ));
        }
        say(`${event.attacker.name} decked ${foe} in the face for ${dmg}!`);
        const aside = hitAside({
          attacker: event.attacker.name, dmg, killed, face: true, foe,
        });
        if (aside) say(aside);
        if (dmg >= 4) speak.push('oppTakesFaceHit');
      } else {
        foeRound = noteHit(foeRound, { damage: dmg, face: dmg });
        tape.push({ s: 'b', t: 'face', c: event.attacker.id });
        faceOnYou += dmg;
        if (dmg > 0) {
          fx.push(markHit(
            { face: 'player', hit: true, tone: 'damage', text: `−${dmg}` },
            { dmg, killed, overkill: 0 },
          ));
        }
        const aside = hitAside({
          attacker: event.attacker.name, dmg, killed, face: true, foe: 'You',
        });
        if (aside) say(aside);
        say(fillLine(pick(line, 'oppFace'), { attacker: event.attacker.name, dmg }));
      }
      continue;
    }

    if (event.kind === 'trap' && event.trap) {
      sounds.push('trap');
      fx.push({ card: event.attacker?.instanceId, strike: true });
      if (event.damage > 0) {
        fx.push({
          face: event.side === 'player' ? 'player' : 'opponent',
          hit: true,
          tone: 'damage',
          text: `−${event.damage}`,
        });
      }
      if (event.side === 'player') {
        say(`${event.trap.name} sprang! ${event.damage} damage, right in your pride`);
        tape.push({ s: 'a', t: 'face', c: event.attacker.id });
        if (event.interest) say(`${event.trap.name} takes ${event.interest} off ${event.attacker.name}. The tab collects.`);
      } else {
        foeRound = noteTrap(foeRound);
        say(`Your ${event.trap.name} sprang! ${foe} ate ${event.damage} damage. Delicious.`);
        tape.push({ s: 'b', t: 'face', c: event.attacker.id });
        if (event.interest) say(`${event.trap.name} takes ${event.interest} off ${event.attacker.name}. The tab collects.`);
      }
      continue;
    }

    if (event.kind === 'hold' && event.attacker) {
      foeRound = noteHold(foeRound);
      say(holdLine(event.attacker.name));
      continue;
    }

    if (event.kind === 'rally') {
      fx.push(...(event.ids || []).map((id) => ({ card: id, tone: 'buff', text: '+1' })));
      sounds.push('heal');
      say('RALLY! Your teddies scream something unprintable — +1 attack, fully restuffed!');
      speak.push('playerRally');
      continue;
    }

    if (event.kind === 'fatigue') {
      if (event.amount > 0) {
        fx.push({
          face: event.side === 'player' ? 'player' : 'opponent',
          hit: true,
          tone: 'damage',
          text: `−${event.amount}`,
        });
        say(fatigueLine(event.side, event.amount, foe));
      }
      continue;
    }

    if (event.kind === 'draw' && event.card) {
      sounds.push('draw');
      say(`Drew ${event.card.name}`);
      continue;
    }

    if (event.kind === 'skipDraw') {
      say(`Hand is full (${MAX_HAND_SIZE}) — skipped draw. Put something down.`);
      continue;
    }

    if (event.kind === 'playerTabHeal' && event.gained > 0) {
      fx.push({ face: 'player', tone: 'heal', text: `+${event.gained}` });
      slip = noteHeal(slip, event.gained);
      say(`The tab tops you up. +${event.gained} HP.`);
      continue;
    }

    if (event.kind === 'playerTabDue') {
      say('The tab comes due.');
      continue;
    }

    if (event.kind === 'bossMend' && event.healed > 0) {
      fx.push({ face: 'opponent', tone: 'heal', text: `+${event.healed}` });
      foeRound = noteHeal(foeRound, event.healed);
      say(`Donna is still catcalling. ${foe} mends ${event.healed}.`);
      continue;
    }

    if (event.kind === 'oppTab' && event.paid > 0) {
      say(`${foe} pays the tab. -${event.paid} HP.`);
      continue;
    }

    if (event.kind === 'oppTabTip' && event.tip > 0) {
      foeRound = noteHeal(foeRound, event.tip);
      say(`The tab tops ${foe} up. +${event.tip} HP.`);
      continue;
    }

    if (event.kind === 'opponentTurn') {
      say(pick(line, 'chuckTurn'));
      continue;
    }
  }

  if (killedYours) speak.push('oppKills');
  else if (faceOnYou > 0) speak.push('oppHitsFace');

  return {
    logs,
    fx,
    sounds,
    recap,
    tape,
    speak,
    mvp,
    slip,
    foeSlip: foeRound,
    toast,
  };
}

/** Split an end-of-turn trace into Chuck's half and the draw that follows. */
export function splitEndTrace(events) {
  const list = events || [];
  const oppAt = list.findIndex((event) => event.kind === 'opponentTurn');
  const youAt = list.findIndex((event) => event.kind === 'playerTurn');
  return {
    before: oppAt < 0 ? list : list.slice(0, oppAt),
    opponent: oppAt < 0 ? [] : list.slice(oppAt, youAt < 0 ? list.length : youAt),
    after: youAt < 0 ? [] : list.slice(youAt + 1),
  };
}
