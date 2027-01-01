import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Crosshair, Flag, MessageCircle, RotateCw, ScrollText, X } from 'lucide-react';
import { TAUNTS, tauntLine } from '@/lib/social/taunts';
import { attackLabel, faceAside, previewFace, previewStrike, strikeBadge } from '@/lib/combatPreview';
import { pressable } from '@/lib/a11y';
import { spokenBarLog } from '@/lib/barService';
import { DOUBLE_PRESS_MS, ignoreKeyRepeat } from '@/lib/keyRepeat';
import { FOCUS_OUTLINE, FOCUS_RING } from '@/lib/focus';
import { moveRules } from '@/lib/moveWords';
import MoveButton from '../GameBoard/MoveButton';
import PubCard from './PubCard';
import PubHand from './PubHand';
import PubLook from './PubLook';
import PubMulligan from './PubMulligan';
import { FoeRail, SelfRail } from './PubRails';
import { BTN, focusLost, ICON_BTN, useBox, useSeconds } from './pubKit';
import { promptFor, TABLE, THEIR_TURN } from './pubLines';
import {
  CARD_H, CARD_W, changes, clockTone, clockWords, handState, handZoom, isYours, moveWhy, newLines, openMoves, pressedMove, ROW_GAP,
  rowZoom, waitingOnThem,
} from './pubTable';

const PLAQUE_BRASS = 'linear-gradient(180deg, #fde68a 0%, #fbbf24 45%, #d97706 100%)';
const PLAQUE_CRIMSON = 'linear-gradient(180deg, #ef4444 0%, #b91c1c 50%, #7f1d1d 100%)';

const FX_MS = 1200;
const SAID_MS = 7000;

/** A line said across the table, up long enough to read, and gone by itself. */
function useSaid() {
  const [said, setSaid] = useState({ foe: '', self: '' });
  const timers = useRef({});
  const say = useCallback((who, line) => {
    clearTimeout(timers.current[who]);
    setSaid((was) => ({ ...was, [who]: line }));
    timers.current[who] = setTimeout(() => setSaid((was) => ({ ...was, [who]: '' })), SAID_MS);
  }, []);
  useEffect(() => {
    const held = timers.current;
    return () => Object.values(held).forEach(clearTimeout);
  }, []);
  return [said, say];
}

/** The clock at thirty seconds and at ten, for a screen reader. Empty otherwise. */
function ClockWords({ view, yours, skew }) {
  const seconds = useSeconds(view.deadline, skew);
  return <p role="status" className="sr-only" data-pub-clock-words="">{clockWords(seconds, yours, view.phase === 'mulligan')}</p>;
}

/** Clock and turn in one plate. Drawn every second, and spoken by ClockWords twice. */
function Plaque({ view, yours, skew }) {
  const seconds = useSeconds(view.deadline, skew);
  const tone = clockTone(seconds, yours);
  const label = view.phase === 'mulligan' ? 'Opening hand' : yours ? 'Your turn' : 'Their turn';
  return (
    <div
      data-pub-plaque=""
      className={`inline-flex shrink-0 items-center gap-2 rounded-full py-1 pl-3 pr-1 font-display text-[13px] font-extrabold shadow-[0_3px_8px_rgba(0,0,0,0.5)] sm:text-base ${yours ? 'text-night-950' : 'text-white'}`}
      style={{ background: yours ? PLAQUE_BRASS : PLAQUE_CRIMSON }}
    >
      <span className="whitespace-nowrap">{label}</span>
      {seconds !== null && (
        <span
          role="timer"
          data-clock={tone}
          className={`min-w-[3.25rem] rounded-full px-2 py-0.5 text-center tabular-nums ${tone === 'last' ? 'bg-red-800 text-white' : tone === 'low' ? 'bg-orange-950 text-orange-200' : 'bg-night-950 text-plush-100'}`}
        >
          {seconds}s
        </span>
      )}
    </div>
  );
}

/** The last dozen things that happened. Newest first where it has a column to itself. */
const TurnLog = ({ lines, newestFirst = false }) => {
  const rows = lines.map((line, index) => ({ line, index, latest: index === lines.length - 1 }));
  if (newestFirst) rows.reverse();
  return (
    <ol className="space-y-1.5 text-[13px] leading-snug text-plush-200">
      {rows.map((row) => (
        <li key={`${row.index}-${row.line}`} className={row.latest ? 'font-semibold text-white' : undefined}>{spokenBarLog(row.line)}</li>
      ))}
    </ol>
  );
};

/**
 * A live match. It draws the view the server sent and offers only the moves the
 * server listed as legal (`view.legal`), so a press here is a request and never
 * a result. Nothing on the table moves until the answer does. `onSay` puts a
 * line on the strip for a press that is not worth asking about.
 */
export default function PubTable({
  view, skew = 0, notice, offline, slow, busy, onSend, onSay, onForfeit,
}) {
  const yours = isYours(view);
  const main = view.phase === 'main';
  const moves = useMemo(() => openMoves(view), [view]);
  const [attackerId, setAttackerId] = useState(null);
  const [raisedId, setRaisedId] = useState(null);
  const [look, setLook] = useState(null);
  const [tray, setTray] = useState('');
  const [floats, setFloats] = useState([]);
  const [said, say] = useSaid();
  const [rootRef, root] = useBox();
  const [rowRef, row] = useBox();
  const shell = useRef(null);
  const endRef = useRef(null);
  const sayRef = useRef(null);
  const last = useRef(null);
  const spot = useRef(null);
  const struck = useRef({ id: null, at: 0 });
  const moved = useRef({ id: null, at: -Infinity });
  const heard = useRef([]);
  const [spoken, setSpoken] = useState({ at: 0, lines: [] });

  const foe = view.opponent || {};
  const self = view.self || {};
  const foeField = foe.field || [];
  const selfField = self.field || [];

  // A bear is picked up to swing, for its own move, or for either. One that can
  // do neither any more (it has, or the turn has gone) is put down.
  const canMove = (card) => !!pressedMove(card) && moves.moves.has(card.instanceId);
  const picked = selfField.find((card) => card.instanceId === attackerId);
  const held = picked && (moves.attackers.has(attackerId) || canMove(picked)) ? picked : null;
  const ownMove = held && pressedMove(held);
  const targets = held ? moves.attackers.get(attackerId) : null;
  const attacker = targets ? held : null;
  const faceOpen = !!attacker && targets.has('face');
  const bonus = view.rules?.damage || 0;
  // The whole table, since a swing sets off the bears' own moves on both sides.
  const aimCtx = { ...self, foe };

  const wide = root.w >= 720;
  const docked = wide && root.h >= 560;
  const narrow = root.w > 0 && root.w < 344;

  // What the last move did: numbers off the cards and faces it touched, the
  // lines the log gained for a screen reader, and anything said across the table.
  useEffect(() => {
    const prev = last.current;
    last.current = view;
    if (!prev || prev.matchId !== view.matchId) {
      heard.current = view.log || [];
      return;
    }
    if (prev.version === view.version) return;
    const fresh = newLines(prev.log, view.log);
    if (fresh.length) setSpoken({ at: view.version, lines: fresh });
    for (const who of ['opponent', 'self']) {
      const seat = view[who];
      const quip = seat?.taunt && (seat.taunt !== prev[who]?.taunt
        || fresh.some((line) => line.startsWith(`${seat.name} says something`)));
      if (quip) say(who === 'self' ? 'self' : 'foe', tauntLine(seat.taunt) || '');
    }
    // What was picked up goes back down when the table has moved. A line said
    // across it moves nothing, and it may be said in the middle of an aim. A bear
    // that did its own move and can still swing stays up: most of what it does
    // for itself is worth a swing.
    if (JSON.stringify(prev.legal) !== JSON.stringify(view.legal)) {
      const { id } = moved.current;
      moved.current.id = null;
      setAttackerId(id && openMoves(view).attackers.has(id) ? id : null);
      setRaisedId(null);
    }
    // A card held up goes with its card, and a new turn clears the felt.
    setLook((was) => {
      if (!was || prev.turn !== view.turn) return null;
      const rows = [...(view.self?.hand || []), ...(view.self?.field || []), ...(view.opponent?.field || [])];
      const card = rows.find((row) => row.instanceId === was.card.instanceId);
      return card ? { ...was, card } : null;
    });
    const rows = changes(prev, view);
    if (rows.length) setFloats(rows);
  }, [view, say]);

  // On their own clock: the socket and the poll send the same view again, and
  // that must neither keep the numbers up nor take them down early.
  useEffect(() => {
    if (!floats.length) return undefined;
    const timer = setTimeout(() => setFloats([]), FX_MS);
    return () => clearTimeout(timer);
  }, [floats]);

  // A card that was played or a bear that swung takes the keyboard's place with
  // it. The focus goes to what is there now, or to End turn, never to the page.
  // A card that has gone is drawn for a moment longer, on its way out, and
  // would keep the focus until it takes it off the page.
  useEffect(() => {
    if (!spot.current || !shell.current) return;
    const held = (rows, id) => (rows || []).some((card) => String(card.instanceId) === id);
    const going = (node) => {
      const { pubCard, handCard } = node?.closest('[data-pub-card], [data-hand-card]')?.dataset || {};
      if (handCard) return !held(view.self?.hand, handCard);
      return !!pubCard && !held(view.self?.field, pubCard) && !held(view.opponent?.field, pubCard);
    };
    if (!focusLost() && !going(document.activeElement)) return;
    const { kind, index } = spot.current;
    spot.current = null;
    const found = [...shell.current.querySelectorAll(kind === 'hand' ? '[data-hand-press]' : '[data-lit="ready"], [data-lit="move"]')].filter((node) => !going(node));
    (found[Math.min(index, found.length - 1)] || endRef.current)?.focus();
  }, [view]);

  const send = (intent, where) => {
    if (intent.type === 'attack') struck.current = { id: intent.targetId, at: performance.now() };
    if (busy) return;
    if (intent.type !== 'move') moved.current.id = null;
    spot.current = where || null;
    onSend(intent);
  };

  // A bear does its own move, for energy. One the server did not list is not
  // asked about: the strip says why not, and nothing is spent.
  const pressMove = (card) => {
    if (busy || !yours || !main || !pressedMove(card)) return;
    if (!canMove(card)) {
      onSay?.(moveWhy(card, self.energy));
      return;
    }
    moved.current = { id: card.instanceId, at: performance.now() };
    setTray('');
    if (!docked) setLook(null);
    send({ type: 'move', instanceId: card.instanceId }, { kind: 'field', index: 0 });
  };

  const drop = () => {
    if (tray === 'taunts') sayRef.current?.focus();
    setAttackerId(null);
    setRaisedId(null);
    setLook(null);
    setTray('');
  };

  const seeAll = () => [
    ...foeField.map((card) => ({ card, where: 'foe' })),
    ...selfField.map((card) => ({ card, where: 'self' })),
    ...(self.hand || []).map((card) => ({ card, where: 'hand' })),
  ];

  const onKeyDown = (event) => {
    if (event.key === 'Escape' && (attackerId || raisedId || look || tray)) {
      event.stopPropagation();
      drop();
      return;
    }
    // Every card on the table held up in turn, for a keyboard: most of them are
    // not controls, so there is nothing to tab to.
    if ((event.key === 'i' || event.key === 'I') && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const all = seeAll();
      if (!all.length) return;
      const at = all.findIndex((entry) => entry.card.instanceId === look?.card.instanceId);
      setLook(all[(at + (event.shiftKey ? all.length - 1 : 1)) % all.length] || all[0]);
      return;
    }
    // M is a bear's own move: the focused one's, or the one picked up.
    if ((event.key === 'm' || event.key === 'M') && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const id = event.target.closest?.('[data-pub-card]')?.dataset.pubCard;
      const bear = selfField.find((card) => String(card.instanceId) === id) || held;
      if (bear) pressMove(bear);
    }
  };

  const lookAt = (card, where) => setLook({ card, where });
  // Picked up, or put back down. On a phone too narrow to say what its move does
  // across the felt, a bear picked for that alone is held up to be read, over the
  // side nothing is aimed from.
  const pick = (card) => {
    const down = held?.instanceId === card.instanceId;
    setRaisedId(null);
    setTray('');
    setLook(docked || (narrow && !down && !moves.attackers.has(card.instanceId)) ? { card, where: 'self' } : null);
    setAttackerId(down ? null : card.instanceId);
  };
  // Over the felt, the card covers half the table, so only a tap or a key
  // brings it up: a pointer passing by would cover what it was pointing at.
  const glance = (card, where) => { if (docked) lookAt(card, where); };
  const read = (card, where) => {
    // The second tap of a double tap on a target is not a wish to read it: on a
    // phone the card would lie over the bears still waiting to swing.
    if (card.instanceId === struck.current.id && performance.now() - struck.current.at < DOUBLE_PRESS_MS) return;
    if (!docked && look?.card.instanceId === card.instanceId) setLook(null);
    else lookAt(card, where);
  };

  const slots = Math.max(3, foeField.length + (faceOpen ? 1 : 0), selfField.length);
  const zoom = rowZoom(row.w, row.h, slots);
  const inHand = handZoom(root.h);
  const raised = raisedId ? (self.hand || []).find((card) => card.instanceId === raisedId) : null;
  const raisedState = raised ? handState(raised, view, moves) : null;
  const hint = raised && look?.card.instanceId === raisedId
    ? (raisedState.open ? 'Tap it again to play.' : raisedState.why) : '';

  // A bear's move needs the room of the three small controls on a phone.
  const giveWay = ownMove ? 'max-md:hidden' : '';
  const canPlay = moves.play.size > 0;
  const canSwing = moves.attackers.size > 0;
  const canPress = moves.moves.size > 0;
  const moveAlone = !!held && !attacker;
  const prompt = main && yours
    ? promptFor({
      aiming: attacker?.name, faceOpen, move: moveAlone ? moveRules(ownMove) : '', canPlay, canSwing, canPress, narrow,
    })
    : waitingOnThem(view) ? TABLE.waiting : THEIR_TURN[(view.turnNumber || 0) % THEIR_TURN.length];
  const line = notice || (offline && TABLE.offline) || (slow && TABLE.slow) || (view.selfAway && TABLE.selfAway) || (view.opponentAway && TABLE.away) || '';
  const done = yours && main && !canPlay && !canSwing && !canPress && !moves.rally;

  // The opening hand is dealt on the felt, so the foot of the table waits.
  const opening = view.phase === 'mulligan' && !view.mulliganDone;
  // What is said is drawn over their side, and not over anything opened there.
  const clear = docked || (!look && tray !== 'log');

  const floatsOn = (on) => floats.filter((entry) => entry.on === on);
  const rowStyle = { gap: ROW_GAP * zoom };

  return (
    <section
      ref={(node) => { shell.current = node; rootRef(node); }}
      aria-label={`Match against ${foe.name || 'a rival'}`}
      data-turn={yours ? 'yours' : 'theirs'}
      data-pub-table=""
      onKeyDown={onKeyDown}
      className="game-surface fixed inset-0 z-10 mx-auto flex w-full max-w-[70rem] flex-col gap-1.5 px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pl-[calc(0.5rem+env(safe-area-inset-left))] pr-[calc(0.5rem+env(safe-area-inset-right))] pt-[calc(1rem+var(--top-room))] sm:gap-2 md:px-4 md:pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
    >
      <div className="rotate-hint">
        <RotateCw aria-hidden="true" className="h-8 w-8 text-brass-300" strokeWidth={2} />
        <p className="font-display text-xl font-extrabold text-white">Turn your phone upright</p>
        <p className="text-sm text-plush-200">The table does not fit lying down. You usually do.</p>
      </div>

      {/* Beside App's "← Menu", which stays in the corner over this. */}
      <div className="flex shrink-0 pl-[6rem] min-[1360px]:pl-0">
        <FoeRail foe={foe} away={!!view.opponentAway} lit={faceOpen} floats={floatsOn('foe')} said={clear ? said.foe : ''} />
      </div>

      <div className="flex min-h-0 flex-1 gap-3">
        <div className="table-rail flex min-h-0 min-w-0 flex-1">
          <div className="felt-table felt-print relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[15px] px-2 py-1.5 sm:px-4 sm:py-2">
            {opening ? (
              <PubMulligan
                hand={self.hand || []}
                field={selfField}
                busy={busy}
                plaque={<Plaque view={view} yours={yours} skew={skew} />}
                notice={line}
                onDone={(toss) => send({ type: 'mulligan', toss }, { kind: 'hand', index: 0 })}
              />
            ) : (
              <>
                <div ref={rowRef} className="flex min-h-0 flex-1 basis-0 items-center justify-center">
                  <ul aria-label="Their side" className="flex items-center justify-center" style={rowStyle}>
                    <AnimatePresence initial={false}>
                      {foeField.map((card) => {
                        const open = !!attacker && targets.has(card.instanceId);
                        const hit = open ? previewStrike(attacker, card, selfField, aimCtx, bonus) : null;
                        return (
                          <PubCard
                            key={card.instanceId}
                            card={card}
                            side="foe"
                            zoom={zoom}
                            field={foeField}
                            health={foe.health}
                            press={open ? () => send({ type: 'attack', attackerId, targetId: card.instanceId }, { kind: 'field', index: 0 }) : null}
                            name={open ? attackLabel(card.name, hit, attacker) : ''}
                            lit={open ? 'target' : null}
                            badge={attacker?.ability === 'blackout' ? '' : strikeBadge(hit)}
                            floats={floatsOn(card.instanceId)}
                            onGlance={glance}
                            onRead={read}
                          />
                        );
                      })}
                    </AnimatePresence>
                    {faceOpen && (
                      <li className="shrink-0" style={{ width: CARD_W * zoom, height: CARD_H * zoom }}>
                        <div
                          {...pressable(() => send({ type: 'attack', attackerId, targetId: 'face' }, { kind: 'field', index: 0 }), 'Hit their face')}
                          aria-describedby="pub-face-words"
                          className={`grid h-full w-full cursor-pointer place-items-center rounded-xl border-2 border-dashed border-red-300 bg-red-950/80 px-1 text-center text-white shadow-[0_0_22px_5px_rgba(239,68,68,0.4)] ${FOCUS_OUTLINE}`}
                        >
                          <span>
                            <Crosshair aria-hidden="true" className="mx-auto h-6 w-6 text-red-200" strokeWidth={2.4} />
                            <span className="mt-1 block font-display text-sm font-extrabold leading-tight">Their face</span>
                            {!foeField.some((card) => card.type === 'trap') && (
                              <span className="block font-display text-lg font-extrabold leading-none tabular-nums text-red-200">
                                −{previewFace(attacker, selfField, aimCtx, bonus).dmg}
                              </span>
                            )}
                          </span>
                        </div>
                        <span id="pub-face-words" className="sr-only">
                          {faceAside({
                            foeName: foe.name, attacker, attackerField: selfField, defenderField: foeField, ctx: aimCtx, bonus,
                          })}
                        </span>
                      </li>
                    )}
                    {!foeField.length && !faceOpen && <li className="text-sm text-plush-200/90">{TABLE.bareFoe}</li>}
                  </ul>
                </div>

                <div className="flex h-11 shrink-0 items-center gap-2.5 sm:gap-4">
                  <Plaque view={view} yours={yours} skew={skew} />
                  <p role="status" className={line ? 'line-clamp-2 min-w-0 flex-1 text-[13px] font-semibold leading-tight text-orange-200 sm:text-sm' : 'sr-only'}>
                    {line}
                  </p>
                  {!line && (
                    <p
                      data-pub-prompt=""
                      data-move-prompt={moveAlone ? '' : undefined}
                      className={`min-w-0 flex-1 text-plush-100 ${moveAlone ? 'line-clamp-3 text-[12px] leading-[14px]' : 'line-clamp-2 text-[13px] leading-tight'} sm:text-sm sm:leading-tight`}
                    >
                      {prompt}
                    </p>
                  )}
                  {held && (
                    <button type="button" onClick={() => pick(held)} aria-label={`Put ${held.name} back down`} className={`${ICON_BTN} btn-glass`}>
                      <X aria-hidden="true" className="h-5 w-5" strokeWidth={2.4} />
                    </button>
                  )}
                </div>

                <div className="flex min-h-0 flex-1 basis-0 items-center justify-center">
                  <ul aria-label="Your side" className="flex items-center justify-center" style={rowStyle}>
                    <AnimatePresence initial={false}>
                      {selfField.map((card) => {
                        const swings = moves.attackers.has(card.instanceId);
                        const presses = canMove(card);
                        const ready = swings || presses;
                        const up = held === card;
                        return (
                          <PubCard
                            key={card.instanceId}
                            card={card}
                            side="self"
                            zoom={zoom}
                            field={selfField}
                            health={self.health}
                            press={ready ? () => pick(card) : null}
                            name={ready && !swings ? `Pick ${card.name} for its move, ${pressedMove(card).name}` : `Swing with ${card.name}`}
                            pressed={ready ? up : undefined}
                            lit={up ? 'picked' : swings ? 'ready' : presses ? 'move' : null}
                            canMove={presses}
                            floats={floatsOn(card.instanceId)}
                            onGlance={glance}
                            onRead={read}
                          />
                        );
                      })}
                    </AnimatePresence>
                    {!selfField.length && <li className="text-sm text-plush-200/90">{TABLE.bareSelf}</li>}
                  </ul>
                </div>
              </>
            )}

            {!docked && look && <PubLook look={look} view={view} hint={hint} onClose={() => { setLook(null); setRaisedId(null); }} />}
            {tray === 'log' && !wide && (
              <motion.div
                id="pub-log"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                className="dialog-panel absolute inset-x-1 bottom-1 z-30 flex max-h-[calc(100%-0.5rem)] flex-col rounded-2xl p-3"
              >
                <h3 className="label-caps mb-2 text-brass-200">What happened</h3>
                <div tabIndex={0} role="region" aria-label="The log" className={`min-h-0 overflow-y-auto rounded-lg ${FOCUS_RING}`}>
                  <TurnLog lines={view.log || []} />
                </div>
              </motion.div>
            )}
          </div>
        </div>

        {wide && (
          <aside aria-label="The bar beside the table" className="flex w-56 shrink-0 flex-col gap-3 lg:w-64">
            {docked && <PubLook look={look} view={view} docked tall={root.h >= 960} />}
            <div className="panel-glass flex min-h-0 flex-1 flex-col rounded-2xl p-4">
              <h3 className="label-caps mb-2 text-brass-200">What happened</h3>
              <div tabIndex={0} role="region" aria-label="The log" className={`min-h-0 flex-1 overflow-y-auto rounded-lg ${FOCUS_RING}`}>
                <TurnLog lines={view.log || []} newestFirst />
              </div>
            </div>
          </aside>
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-1.5 sm:gap-2 md:flex-row">
        {!opening && (
          <SelfRail
            view={view}
            yours={yours}
            moves={moves}
            onRally={() => send({ type: 'rally' })}
            floats={floatsOn('self')}
            said={said.self}
          />
        )}
        {/* When a move has been pressed its button goes, and what stands beside it
            slides under the second tap of a double tap. */}
        <div
          className={`relative flex shrink-0 items-center gap-1.5 sm:gap-2 ${opening ? 'md:ml-auto' : ''}`}
          onClickCapture={(event) => { if (performance.now() - moved.current.at < DOUBLE_PRESS_MS) event.stopPropagation(); }}
        >
          {ownMove && (
            <MoveButton
              bear={held}
              move={ownMove}
              title={moveRules(ownMove)}
              ready={canMove(held)}
              primary={moveAlone}
              className={`${BTN} shrink-0 md:!max-w-[11rem]`}
              onPress={() => pressMove(held)}
            />
          )}
          <button
            ref={sayRef}
            type="button"
            aria-label="Taunts"
            aria-expanded={tray === 'taunts'}
            aria-controls={tray === 'taunts' ? 'pub-taunts' : undefined}
            onClick={() => setTray((was) => (was === 'taunts' ? '' : 'taunts'))}
            className={`${ICON_BTN} btn-glass ${giveWay} ${tray === 'taunts' ? 'text-brass-200' : ''}`}
          >
            <MessageCircle aria-hidden="true" className="h-5 w-5" strokeWidth={2.2} />
          </button>
          {tray === 'taunts' && (
            <motion.div
              id="pub-taunts"
              role="group"
              aria-label={TABLE.taunts}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16 }}
              className="dialog-panel absolute bottom-[calc(100%+8px)] left-0 z-40 w-[min(26rem,calc(100vw-1rem))] rounded-2xl p-3 md:left-auto md:right-0"
            >
              <p className="font-display text-base font-extrabold leading-tight text-white">{TABLE.taunts}</p>
              <p className="mb-2 text-[13px] text-plush-300">{TABLE.tauntsAside}</p>
              <ul className="grid grid-cols-2 gap-1.5">
                {TAUNTS.map((taunt) => (
                  <li key={taunt.id}>
                    <button
                      type="button"
                      onKeyDown={ignoreKeyRepeat}
                      onClick={() => { setTray(''); sayRef.current?.focus(); send({ type: 'emote', tauntId: taunt.id }); }}
                      className={`tile-glass flex h-full min-h-11 w-full items-center rounded-xl px-2.5 py-1.5 text-left text-xs font-semibold leading-tight text-plush-100 sm:text-[13px] ${FOCUS_OUTLINE}`}
                    >
                      {taunt.line}
                    </button>
                  </li>
                ))}
              </ul>
            </motion.div>
          )}
          {!wide && (
            <button
              type="button"
              aria-label="Log"
              aria-expanded={tray === 'log'}
              aria-controls={tray === 'log' ? 'pub-log' : undefined}
              onClick={() => { setLook(null); setTray((was) => (was === 'log' ? '' : 'log')); }}
              className={`${ICON_BTN} btn-glass ${giveWay} ${tray === 'log' ? 'text-brass-200' : ''}`}
            >
              <ScrollText aria-hidden="true" className="h-5 w-5" strokeWidth={2.2} />
            </button>
          )}
          <button type="button" aria-label="Forfeit" onClick={onForfeit} className={`${ICON_BTN} btn-glass ${giveWay}`}>
            <Flag aria-hidden="true" className="h-5 w-5" strokeWidth={2.2} />
          </button>
          {!opening && (
            <button
              ref={endRef}
              type="button"
              onKeyDown={ignoreKeyRepeat}
              aria-disabled={!moves.end}
              onClick={moves.end ? () => send({ type: 'end' }) : undefined}
              className={`${BTN} flex-1 whitespace-nowrap md:min-w-[8.5rem] ${done ? 'btn-brass end-turn-ready' : `btn-glass ${moves.end ? '' : 'cursor-default text-plush-300'}`}`}
            >
              End turn
            </button>
          )}
        </div>
      </div>

      {!opening && (
        <PubHand
          view={view}
          moves={moves}
          yours={yours}
          zoom={inHand}
          raisedId={raisedId}
          onRaise={(card) => { setAttackerId(null); setTray(''); setRaisedId(raisedId === card.instanceId ? null : card.instanceId); read(card, 'hand'); }}
          onPlay={(card, index) => send({ type: 'play', instanceId: card.instanceId }, { kind: 'hand', index })}
          onLook={glance}
        />
      )}

      {/* For a screen reader: what just happened, and the clock at thirty and at
          ten. The clock on the plate changes every second and says nothing. */}
      <div role="log" aria-label="What just happened" className="sr-only">
        {spoken.lines.map((entry, index) => <p key={`${spoken.at}-${index}`}>{spokenBarLog(entry)}</p>)}
      </div>
      <ClockWords view={view} yours={yours} skew={skew} />
      {said.foe && <p role="status" className="sr-only">{`${foe.name} says: ${said.foe}`}</p>}
    </section>
  );
}
