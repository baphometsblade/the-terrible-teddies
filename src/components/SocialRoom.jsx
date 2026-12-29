import { useEffect, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { useGameStore, ALL_CARDS } from '@/stores/gameStore';
import { safeName, cleanCode } from '@/lib/social/ladder';
import { cardsFromIds } from '@/lib/social/ghostDeck';
import { collectiblePool } from '@/lib/seasons';
import { cleanTag, cleanGangName, REFERRAL_BONUS, REFERRAL_CAP, REPORT_REASONS } from '@/lib/social/room';
import { TAUNTS } from '@/lib/social/taunts';
import { copyText } from '@/lib/social/victoryCard';
import { loadRoom, loadFollows, loadGangs, loadCup, followPlayer, unfollowPlayer,
  createGang, joinGang, leaveGang, enterCup, drawCup, setGreeting, matchAside,
  setRival, clearRival, submitReport, redeemReferral, loadLineup, ticketFrom, reasonText,
} from '@/lib/social/client';
import FriendsBar from './FriendsBar';
import { feedReplays, openReplay } from '@/lib/replay/client';
import { nightTitle } from '@/lib/replay/nightTitle';

const btn = `inline-flex h-11 items-center justify-center gap-2 rounded-xl px-4 font-display font-bold ${FOCUS_OUTLINE}`;
const field = `mt-1 h-11 w-full rounded-xl border border-white/10 bg-night-950/60 px-3 text-plush-100 ${FOCUS_OUTLINE}`;

const startFrom = (ticket, onStart, setNotice, greeting) => {
  const cards = cardsFromIds(ticket.deck, collectiblePool(ALL_CARDS));
  if (cards.length < 8) {
    setNotice('That deck did not survive the night.');
    return;
  }
  onStart({
    matchId: ticket.matchId,
    rivalName: safeName(ticket.rivalName, 'A rival'),
    label: safeName(ticket.label, 'Saved deck'),
    cards,
    greeting,
  });
};

// One of a short list, said in full: a greeting, or what is wrong with a deck.
const Choice = ({ on, onPick, disabled, children }) => (
  <button
    type="button"
    aria-pressed={on}
    onClick={onPick}
    disabled={disabled}
    className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold text-plush-100 btn-glass ${FOCUS_OUTLINE}`}
  >
    <span
      aria-hidden="true"
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${on ? 'border-brass-300 bg-brass-300 text-night-950' : 'border-plush-300'}`}
    >
      {on && <Check className="h-3.5 w-3.5" strokeWidth={3.5} />}
    </span>
    {children}
  </button>
);

// What a press came to is said through the ladder's own line (SocialHouse):
// `setNotice`.
const SocialRoom = ({ onStartBrawl, setNotice }) => {
  const [room, setRoom] = useState(null);
  const [follows, setFollows] = useState([]);
  const [feed, setFeed] = useState([]);
  const [gangs, setGangs] = useState([]);
  const [cup, setCup] = useState([]);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [gangName, setGangName] = useState('');
  const [gangTag, setGangTag] = useState('');
  const [joinTag, setJoinTag] = useState('');
  const [lineup, setLineup] = useState(null);
  const [referral, setReferral] = useState('');
  // The report: whether its block is open, and the reason picked in it.
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState(null);

  const refresh = async () => {
    const [mine, people, houses, table] = await Promise.all([
      loadRoom(), loadFollows(), loadGangs(), loadCup(),
    ]);
    setRoom(mine);
    setFollows(people.rows || []);
    setGangs(houses.rows || []);
    setCup(table.rows || []);
    const nights = await feedReplays();
    setFeed(nights?.rows || []);
  };

  useEffect(() => { refresh(); }, []);

  const run = async (work) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try { await work(); } finally { setBusy(false); }
  };

  const unavailable = room?.reason === 'unavailable';

  const onFollow = () => run(async () => {
    const clean = cleanCode(code);
    if (!clean) { setNotice('That is not a code.'); return; }
    const result = await followPlayer(clean);
    if (result.ok === false) { setNotice(reasonText(result, 'follow')); return; }
    setNotice('You are watching them now. Try not to be weird.');
    await refresh();
  });

  const onRival = () => run(async () => {
    const clean = cleanCode(code);
    if (!clean) { setNotice('That is not a code.'); return; }
    const result = await setRival(clean);
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    setNotice('Rival marked. They will hear about it. Eventually.');
    await refresh();
  });

  const onReport = () => run(async () => {
    const clean = cleanCode(code);
    if (!clean) { setNotice('That is not a code.'); return; }
    const result = await submitReport(clean, reason);
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    setReporting(false);
    setReason(null);
    setNotice('The bar has it. They do not get a copy.');
  });

  const onLineup = () => run(async () => {
    const clean = cleanCode(code);
    if (!clean) { setNotice('That is not a code.'); return; }
    const result = await loadLineup(clean);
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    const ids = Array.isArray(result.deck) ? result.deck.map(Number) : [];
    const owned = new Set(useGameStore.getState().ownedCards);
    const cards = cardsFromIds(ids, collectiblePool(ALL_CARDS));
    const keep = cards.filter((card) => owned.has(card.id)).map((card) => card.id);
    setLineup({ name: result.username, cards, keep });
  });

  const onKeep = () => {
    if (!lineup) return;
    useGameStore.getState().saveDeck('Borrowed lineup', lineup.keep);
    setNotice(lineup.keep.length
      ? `Kept ${lineup.keep.length} you already own. The rest stay theirs.`
      : 'You do not own a single one. Tragic.');
  };

  const onRefer = () => run(async () => {
    const clean = cleanCode(referral);
    if (!clean) { setNotice('That is not a code.'); return; }
    const result = await redeemReferral(clean);
    if (result.ok === false) { setNotice(reasonText(result, 'referral')); return; }
    setNotice(`The bar slipped you ${result.bonus} rating. Do not spend it all in one place.`);
    await refresh();
  });

  const onGang = () => run(async () => {
    const name = cleanGangName(gangName);
    const tag = cleanTag(gangTag);
    if (!name || !tag) { setNotice('A gang needs a name and a 3 or 4 letter tag.'); return; }
    const result = await createGang(name, tag);
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    setNotice(`${tag} is yours. Try to deserve it.`);
    await refresh();
  });

  const onJoin = () => run(async () => {
    const tag = cleanTag(joinTag);
    if (!tag) { setNotice('A tag is 3 or 4 letters.'); return; }
    const result = await joinGang(tag);
    if (result.ok === false) { setNotice(reasonText(result, 'gang')); return; }
    setNotice(`You are in ${tag}. Act like it.`);
    await refresh();
  });

  const onCup = () => run(async () => {
    const entered = await enterCup();
    if (entered.ok === false) { setNotice(reasonText(entered)); return; }
    const result = await drawCup();
    const ticket = ticketFrom(result);
    if (!ticket) { setNotice(reasonText(result, 'cup')); return; }
    const aside = await matchAside(ticket.matchId);
    startFrom(ticket, onStartBrawl, setNotice, aside?.greeting);
  });

  const onGreet = (id) => run(async () => {
    const result = await setGreeting(id);
    if (result.ok === false) { setNotice(reasonText(result)); return; }
    setNotice('That is what they hear when they sit down.');
    await refresh();
  });

  const onCopyReferral = () => run(async () => {
    const ok = await copyText(room.referral_code);
    setNotice(ok ? 'Code copied. Give it to someone who owes you.' : room.referral_code);
  });

  if (unavailable) {
    return <p className="text-plush-200">The back room is not open on this server yet.</p>;
  }

  return (
    <div className="space-y-6">
      <FriendsBar onStartBrawl={onStartBrawl} setNotice={setNotice} />

      <section>
        <h3 className="label-caps text-plush-300">Ribbon</h3>
        <p className="mt-2 text-plush-100">
          {room?.ribbon ? `${room.ribbon}. From ${room.ribbon_season}.` : 'Play a week and Monday leaves you something.'}
        </p>
      </section>

      <section>
        <h3 className="label-caps text-plush-300">Your rival</h3>
        {room?.rival ? (
          <p className="mt-2 text-sm text-plush-100">
            {safeName(room.rival.username, 'A rival')}. You {room.rival.wins}, them {room.rival.losses}.
            <button type="button" onClick={() => run(async () => { await clearRival(); await refresh(); })} className={`${btn} btn-glass ml-0 mt-2 w-full`}>
              Drop them
            </button>
          </p>
        ) : <p className="mt-2 text-sm text-plush-200">Nobody yet. Pick someone whose deck you cannot stop thinking about.</p>}
      </section>

      <section>
        <h3 className="label-caps text-plush-300">A code</h3>
        <label className="block text-sm text-plush-200" htmlFor="room-code">
          Their challenge code
          <input id="room-code" value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={40} className={field} />
        </label>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={onFollow} disabled={busy} className={`${btn} btn-brass`}>Follow</button>
          <button type="button" onClick={onRival} disabled={busy} className={`${btn} btn-glass`}>Make them the rival</button>
          <button type="button" onClick={onLineup} disabled={busy} className={`${btn} btn-glass`}>Peek at the lineup</button>
        </div>
        {lineup && (
          <div className="mt-3">
            <p className="text-sm text-plush-100">{safeName(lineup.name, 'Someone')} left these out.</p>
            <ul className="mt-2 space-y-1 text-sm text-plush-200">
              {lineup.cards.map((card) => <li key={card.instanceId}>{card.name}</li>)}
            </ul>
            <button type="button" onClick={onKeep} className={`${btn} btn-brass mt-3`}>Keep what you own</button>
          </div>
        )}
        <button
          type="button"
          id="room-report"
          aria-expanded={reporting}
          aria-controls={reporting ? 'room-report-reasons' : undefined}
          onClick={() => { setReporting(!reporting); setReason(null); }}
          className={`${btn} btn-glass mt-4`}
        >
          Report this deck
          <ChevronDown aria-hidden="true" className={`h-4 w-4 ${reporting ? 'rotate-180' : ''}`} strokeWidth={2.4} />
        </button>
        {reporting && (
          <div id="room-report-reasons" role="group" aria-labelledby="room-report" className="mt-2 space-y-2">
            <p className="text-sm text-plush-200">Pick what is wrong with the deck behind that code, then send it to the bar.</p>
            {REPORT_REASONS.map((row) => (
              <Choice key={row.id} on={reason === row.id} onPick={() => setReason(row.id)} disabled={busy}>{row.label}</Choice>
            ))}
            <button type="button" onClick={onReport} disabled={busy || !reason} className={`${btn} btn-brass w-full`}>
              Send the report
            </button>
          </div>
        )}
      </section>

      <section>
        <h3 className="label-caps text-plush-300">Who you follow</h3>
        {follows.length === 0 && <p className="mt-2 text-sm text-plush-200">Nobody. The stool next to you is free.</p>}
        <ul className="mt-2 space-y-2">
          {follows.map((row) => (
            <li key={row.code || row.username} className="flex min-h-11 items-center justify-between gap-2 rounded-xl btn-glass px-3">
              <span className="min-w-0 truncate font-display font-bold text-white">{row.username}</span>
              <span className="shrink-0 text-xs text-plush-200">{row.tier} · {row.rating}</span>
              <button type="button" className={`${btn} btn-glass px-3`} onClick={() => run(async () => { await unfollowPlayer(row.code); await refresh(); })}>Drop</button>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3 className="label-caps text-plush-300">From the stools you follow</h3>
        {feed.length === 0 && <p className="mt-2 text-sm text-plush-200">Nothing they left the door open for.</p>}
        <ul className="mt-2 space-y-2">
          {feed.map((row) => (
            <li key={row.id}>
              <button type="button" onClick={() => openReplay({ id: row.id })} className={`${btn} btn-glass w-full justify-between px-3`}>
                <span className="truncate">{nightTitle(row.names)}</span>
                <span>Watch it back</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3 className="label-caps text-plush-300">Your gang</h3>
        {room?.gang ? (
          <div className="mt-2">
            <p className="text-plush-100">{room.gang.tag} · {room.gang.name}. {room.gang.members} in the booth.</p>
            <button type="button" onClick={() => run(async () => { await leaveGang(); await refresh(); })} className={`${btn} btn-glass mt-2`}>Leave the gang</button>
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            <label className="block text-sm text-plush-200" htmlFor="gang-name">Name
              <input id="gang-name" value={gangName} onChange={(e) => setGangName(e.target.value)} maxLength={20} className={field} />
            </label>
            <label className="block text-sm text-plush-200" htmlFor="gang-tag">Tag
              <input id="gang-tag" value={gangTag} onChange={(e) => setGangTag(e.target.value)} maxLength={4} autoCapitalize="characters" className={field} />
            </label>
            <button type="button" onClick={onGang} disabled={busy} className={`${btn} btn-brass w-full`}>Start a gang</button>
            <label className="block text-sm text-plush-200" htmlFor="gang-join">Join one
              <input id="gang-join" value={joinTag} onChange={(e) => setJoinTag(e.target.value)} maxLength={4} className={field} />
            </label>
            <button type="button" onClick={onJoin} disabled={busy} className={`${btn} btn-glass w-full`}>Join that tag</button>
          </div>
        )}
        <ol className="mt-3 space-y-2">
          {gangs.map((row) => (
            <li key={row.tag} className="flex min-h-11 items-center gap-3 rounded-xl btn-glass px-3">
              <span className="w-8 font-display font-extrabold tabular-nums">{row.place}</span>
              <span className="min-w-0 flex-1 truncate font-display font-bold text-white">{row.tag} · {row.name}</span>
              <span className="text-xs text-plush-200">{row.members} · {row.rating}{row.pvp_wins ? ` · ${row.pvp_wins} live` : ''}</span>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h3 className="label-caps text-plush-300">Last Call Cup</h3>
        <p className="mt-2 text-sm text-plush-200">
          Three dances this week, against whoever entered and left a deck. {room?.cup?.played ?? 0} of 3 done.
        </p>
        <button type="button" onClick={onCup} disabled={busy} className={`${btn} btn-brass mt-2 w-full`}>
          {room?.cup?.entered ? 'Draw the next dance' : 'Enter, then dance'}
        </button>
        <ol className="mt-3 space-y-2">
          {cup.map((row) => (
            <li key={`${row.place}-${row.username}`} className="flex min-h-11 items-center gap-3 rounded-xl btn-glass px-3">
              <span className="w-8 font-display font-extrabold tabular-nums">{row.place}</span>
              <span className="min-w-0 flex-1 truncate font-display font-bold text-white">{row.username}</span>
              <span className="text-xs text-plush-200">{row.wins} wins · {row.played} played</span>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h3 className="label-caps text-plush-300">What you say when they sit</h3>
        <div className="mt-2 space-y-2">
          {TAUNTS.map((taunt) => (
            <Choice key={taunt.id} on={room?.greeting === taunt.id} onPick={() => onGreet(taunt.id)} disabled={busy}>{taunt.line}</Choice>
          ))}
        </div>
      </section>

      <section>
        <h3 className="label-caps text-plush-300">Referral codes</h3>
        <p className="mt-2 text-sm text-plush-200">
          They finish a ladder fight, then type your code in here. You both get up to {REFERRAL_BONUS} rating. A player cashes one code, once, and yours pays you {REFERRAL_CAP} times a week.
        </p>
        {room?.referral_code && (
          <div className="mt-2 flex min-h-11 flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-plush-100">Yours: <span className="font-bold tabular-nums">{room.referral_code}</span></p>
            <button type="button" onClick={onCopyReferral} disabled={busy} className={`${btn} btn-glass`}>Copy your code</button>
          </div>
        )}
        <label className="mt-2 block text-sm text-plush-200" htmlFor="referral-code">
          Their referral code
          <input id="referral-code" value={referral} onChange={(e) => setReferral(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={40} className={field} />
        </label>
        <button type="button" onClick={onRefer} disabled={busy} className={`${btn} btn-glass mt-2 w-full`}>Cash a referral</button>
      </section>
    </div>
  );
};

export default SocialRoom;
