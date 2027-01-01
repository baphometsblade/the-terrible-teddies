import { useId } from 'react';
import { Check, Copy, Share2 } from 'lucide-react';
import { HOUSE_RULES, houseRuleById } from '@/lib/houseRules';
import { FOCUS_RING } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { SectionHeading } from '@/components/ui/game-chrome';
import PubFan from './PubFan';
import { BTN } from './pubKit';
import { HOW, INVITE, LOBBY, TABLE, termsLine } from './pubLines';
import { deckCards, deckSummary, deckWords } from './pubTable';

const RULES = HOUSE_RULES.filter((row) => row.id !== 'boss');

/** A choice of one: real radios, so the arrow keys and a screen reader know it. */
function Choice({ legend, name, value, options, onPick, className = '', itemClass = '' }) {
  const group = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="label-caps mb-2 text-plush-300">{legend}</legend>
      <div className={className}>
        {options.map((option) => (
          <label key={option.value} className="relative block min-w-0 cursor-pointer">
            <input
              type="radio"
              name={`${group}-${name}`}
              value={option.value}
              checked={option.value === value}
              onChange={() => onPick(option.value)}
              className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
            <span
              className={`pointer-events-none flex min-h-11 items-center justify-center rounded-xl px-3 font-display text-sm font-bold peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brass-300 ${option.value === value ? 'seg-on' : 'seg-off'} ${itemClass}`}
            >
              {option.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A deck on the list, with what its cards cost to play. */
const DeckName = ({ name, cards }) => {
  const { average } = deckSummary(deckCards(cards));
  return (
    <>
      <span className="min-w-0 flex-1 truncate text-left">{name}</span>
      {average !== null && (
        <span className="shrink-0 text-xs font-semibold tabular-nums text-plush-200">
          <span aria-hidden="true">avg </span>
          <span className="sr-only">, average cost </span>
          {average}
        </span>
      )}
    </>
  );
};

const Refusal = ({ id, children }) => (
  <p id={id} role="status" className={children ? 'text-sm font-semibold leading-snug text-orange-200' : 'sr-only'}>
    {children}
  </p>
);

/**
 * Before a match: the deck, laid out where it can be judged; the queue; and
 * the two ways to pick who sits opposite. Everything a press here needs from
 * the server is the parent's; this only asks.
 */
export default function PubLobby({
  decks, deckIndex, onDeck, cards, deckError, standing, busy, onJoin, joinNote,
  rule, onRule, invite, terms, link, linkNote, canShare, onInvite, onCopy, onShare, inviteNote,
  code, onCode, host, onAccept, codeNote, invited, offline,
}) {
  const summary = deckSummary(cards);
  const picked = houseRuleById(rule);
  const shut = !!deckError;

  const mine = (
    <div key="mine" className="contents lg:block lg:min-w-0 lg:space-y-4">
      <section aria-labelledby="pub-deck-title" className="panel-glass min-w-0 rounded-2xl p-4 sm:p-5 order-1">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
          <h2 id="pub-deck-title" className="min-w-0 font-display text-xl font-extrabold leading-tight text-white">{LOBBY.deck}</h2>
          {standing && (
            <p data-pub-standing="" className="text-right sm:row-span-2">
              <span className="block font-display text-2xl font-extrabold leading-none tabular-nums text-brass-200">
                <span className="sr-only">Your rating: </span>
                {standing.rating}
              </span>
              <span className="mt-1 block text-xs font-semibold text-plush-200">{standing.tier}</span>
            </p>
          )}
          <p className="col-span-2 mt-0.5 text-[13px] italic text-plush-300 sm:col-span-1">{LOBBY.deckAside}</p>
        </div>

        <div className="felt-table felt-print relative mt-3 overflow-hidden rounded-xl px-2 pb-2 pt-3">
          <PubFan cards={summary.sorted} loading="eager" />
        </div>
        <p className="mt-3 text-sm text-plush-100" data-pub-deck-words="">
          {summary.average !== null && (
            <>
              <span className="font-bold text-white">{`Average cost ${summary.average}.`}</span>
              {` ${deckWords(summary)}.`}
            </>
          )}
          <span className="sr-only">{` ${summary.sorted.map((card) => card.name).join(', ')}.`}</span>
        </p>

        {decks.length > 1 && (
          <div className="mt-4">
            <Choice
              legend="Deck"
              name="deck"
              value={String(deckIndex)}
              options={decks.map((row, index) => ({ value: String(index), label: <DeckName name={row.name} cards={row.cards} /> }))}
              onPick={(value) => onDeck(Number(value))}
              className="seg-well grid gap-1 sm:grid-cols-2"
              itemClass="!justify-start"
            />
          </div>
        )}

        <div className="mt-4 space-y-2">
          <Refusal id="pub-join-note">{deckError || joinNote}</Refusal>
          <button
            type="button"
            onKeyDown={ignoreKeyRepeat}
            onClick={busy ? undefined : onJoin}
            disabled={shut}
            aria-describedby={deckError || joinNote ? 'pub-join-note' : undefined}
            className={`${BTN} h-14 w-full text-lg ${invited ? 'btn-glass' : 'btn-brass'}`}
          >
            {LOBBY.join}
          </button>
          <p className="text-center text-[13px] text-plush-200">{LOBBY.rated}</p>
        </div>
      </section>

      <section aria-labelledby="pub-how-title" className="panel-glass min-w-0 rounded-2xl p-4 sm:p-5 order-4">
        <SectionHeading as="h2" id="pub-how-title">{LOBBY.how}</SectionHeading>
        <ol className="space-y-2 text-sm leading-snug text-plush-100">
          {HOW.map((line, index) => (
            <li key={line} className="flex gap-2.5">
              <span aria-hidden="true" className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-night-950 font-display text-[11px] font-extrabold text-brass-200 ring-1 ring-brass-300/40">{index + 1}</span>
              <span>{line}</span>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-[13px] italic text-plush-300">{LOBBY.howAside}</p>
      </section>
    </div>
  );
  const theirs = (
    <div key="theirs" className="contents lg:order-2 lg:block lg:min-w-0 lg:space-y-4">
      <section aria-labelledby="pub-code-title" className={`panel-glass relative min-w-0 rounded-2xl p-4 sm:p-5 ${invited ? 'trim-brass' : 'order-2'}`}>
        <h2 id="pub-code-title" className="font-display text-xl font-extrabold text-white">{LOBBY.code}</h2>
        <p className="mt-0.5 text-[13px] italic text-plush-300">{LOBBY.codeAside}</p>
        {host && (
          <p data-pub-host="" className="mt-3 text-sm text-plush-100">
            <span className="font-bold text-white">{host.name}</span>
            {` is waiting. House rule: ${host.rule.label}. ${host.rule.blurb}`}
          </p>
        )}
        <form
          className="mt-3 flex flex-col gap-2 min-[380px]:flex-row min-[380px]:items-end"
          onSubmit={(event) => { event.preventDefault(); if (!shut && !busy && code.trim()) onAccept(); }}
        >
          <label className="block min-w-0 flex-1 text-sm text-plush-200" htmlFor="pub-code">
            Invite code
            <input
              id="pub-code"
              value={code}
              onChange={(event) => onCode(event.target.value)}
              className={`mt-1 min-h-11 w-full rounded-xl bg-night-950 px-3 text-base text-white ring-1 ring-white/15 placeholder:text-plush-400 ${FOCUS_RING}`}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby={codeNote ? 'pub-code-note' : undefined}
            />
          </label>
          <button type="submit" onKeyDown={ignoreKeyRepeat} disabled={shut || !code.trim()} className={`${BTN} ${invited ? 'btn-brass' : 'btn-glass'}`}>
            Sit at their table
          </button>
        </form>
        <div className={codeNote ? 'mt-2' : ''}><Refusal id="pub-code-note">{codeNote}</Refusal></div>
      </section>

      <section aria-labelledby="pub-invite-title" className="panel-glass min-w-0 rounded-2xl p-4 sm:p-5 order-3">
        <h2 id="pub-invite-title" className="font-display text-xl font-extrabold text-white">{LOBBY.invite}</h2>
        <p className="mt-0.5 text-[13px] italic text-plush-300">{LOBBY.inviteAside}</p>
        <div className="mt-4">
          <Choice
            legend="House rule"
            name="rule"
            value={rule}
            options={RULES.map((row) => ({ value: row.id, label: row.label }))}
            onPick={onRule}
            className="seg-well grid grid-cols-2 gap-1"
          />
          <p className="mt-2 text-sm text-plush-100" data-pub-rule="">{picked.blurb}</p>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
          {['friend', 'gang'].map((kind) => (
            <button
              key={kind}
              type="button"
              onKeyDown={ignoreKeyRepeat}
              onClick={busy ? undefined : () => onInvite(kind)}
              disabled={shut}
              className={`${BTN} btn-glass px-2 text-sm`}
            >
              {INVITE[kind]}
            </button>
          ))}
        </div>
        <div className={inviteNote ? 'mt-3' : ''}><Refusal>{inviteNote}</Refusal></div>
        {invite && (
          <div data-pub-invite="" className="mt-4 rounded-xl bg-night-950/70 p-3 ring-1 ring-brass-300/40">
            <p className="text-sm font-semibold text-white">{INVITE.ready}</p>
            <p data-pub-terms="" className="mt-1 text-[13px] text-plush-100">{termsLine(terms)}</p>
            <label className="mt-2 block text-[13px] text-plush-200" htmlFor="pub-link">
              Invite link
              <input
                id="pub-link"
                readOnly
                value={link}
                onFocus={(event) => event.target.select()}
                className={`mt-1 min-h-11 w-full rounded-lg bg-black/40 px-3 text-sm text-plush-100 ring-1 ring-white/15 ${FOCUS_RING}`}
              />
            </label>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={onCopy} className={`${BTN} btn-glass flex-1 text-sm`}>
                {linkNote === INVITE.copied
                  ? <Check aria-hidden="true" className="h-4 w-4" strokeWidth={2.6} />
                  : <Copy aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />}
                Copy link
              </button>
              {canShare && (
                <button type="button" onClick={onShare} className={`${BTN} btn-glass flex-1 text-sm`}>
                  <Share2 aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />
                  Share
                </button>
              )}
            </div>
            <p role="status" className={linkNote ? 'mt-2 text-[13px] font-semibold text-brass-200' : 'sr-only'}>{linkNote}</p>
            <p className="mt-2 text-[13px] leading-snug text-plush-200">
              {INVITE.stay}
              <span aria-hidden="true" className="italic text-plush-300">{` ${INVITE.aside}`}</span>
            </p>
          </div>
        )}
      </section>
    </div>
  );

  // Two columns from lg: yours, and whoever is asking. On a phone the four
  // panels are one column, and a code that came with a link is the first of
  // them, in the tab order as well as to the eye.
  return (
    <div className="mt-5 flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:items-start lg:gap-5">
      {offline && (
        <p role="status" className="order-0 text-sm font-semibold text-orange-200 lg:col-span-2">{TABLE.offline}</p>
      )}
      {invited ? [theirs, mine] : [mine, theirs]}
    </div>
  );
}
