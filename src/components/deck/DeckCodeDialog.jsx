import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Copy, Ticket } from 'lucide-react';
import { DialogClose, Medallion } from '@/components/ui/game-chrome';
import { useDialog } from '@/hooks/useDialog';
import { sameDeck } from '@/lib/deck';
import { deckCode, readDeckCode, splitByOwned } from '@/lib/deckCode';
import { DECK_SIZE } from '@/lib/deckTools';
import { FOCUS_OUTLINE, FOCUS_RING } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { RARITY_METAL } from '@/lib/rarity';
import { copyText } from '@/lib/social/victoryCard';
import CardStrip from './CardStrip';
import { CODE_COPY, CODE_REFUSALS } from './deckCopy';
import { postThrowDown } from '@/lib/throwDownClient';
import { THROW_COPY, throwDeckOf, throwLink } from '@/lib/throwDown';
import { useGameStore } from '@/stores/gameStore';

const BUTTON =
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 font-display text-sm font-bold ${FOCUS_OUTLINE}`;
const COPIED_MS = 2500;

/**
 * Deck codes, both ways: the code of the deck in the builder, and a box that
 * reads a friend's. A code that names cards the player has not got says which,
 * and loads around them only when told to (`onLoad(ids, { fill })`).
 */
const DeckCodeDialog = ({ deckIds, ownedIds, catalog, onLoad, onClose }) => {
  const ref = useDialog(onClose);
  const titleId = useId();
  const boxId = useId();
  const helpId = useId();
  const boxRef = useRef(null);
  const [copy, setCopy] = useState('idle');
  const [text, setText] = useState('');
  // The answer to the last code asked about: null until something is.
  const [answer, setAnswer] = useState(null);
  const [throwNote, setThrowNote] = useState('');
  const [postingThrow, setPostingThrow] = useState(false);
  const pasted = useRef(false);
  const known = useMemo(() => new Set(catalog.map((card) => card.id)), [catalog]);

  const code = useMemo(() => deckCode(deckIds), [deckIds]);
  const byId = useMemo(() => new Map(catalog.map((card) => [card.id, card])), [catalog]);

  useEffect(() => {
    if (copy !== 'copied') return undefined;
    const t = setTimeout(() => setCopy('idle'), COPIED_MS);
    return () => clearTimeout(t);
  }, [copy]);

  const copyCode = async () => setCopy((await copyText(code)) ? 'copied' : 'failed');

  const postThrow = async () => {
    if (postingThrow) return;
    const filed = throwDeckOf(deckIds, known);
    if (!filed.ok) {
      setThrowNote(filed.reason);
      return;
    }
    const owner = useGameStore.getState().ownerUserId;
    setPostingThrow(true);
    const posted = await postThrowDown(filed.ids, owner);
    setPostingThrow(false);
    if (!posted || posted.ok === false) {
      setThrowNote(posted?.reason === 'capped' ? 'Three dares this week is the house limit.' : THROW_COPY.signIn);
      return;
    }
    const url = throwLink(posted.code);
    if (url && await copyText(url)) setThrowNote(THROW_COPY.posted);
    else setThrowNote(url || THROW_COPY.posted);
  };

  // A good code is read the moment it is in the box. A bad one is only told
  // off after a paste or a press, never letter by letter while it is typed.
  const change = (value) => {
    setText(value);
    const read = readDeckCode(value, catalog);
    setAnswer(read.ok || pasted.current ? read : null);
    pasted.current = false;
  };
  const read = () => {
    const result = readDeckCode(text, catalog);
    setAnswer(result);
    if (!result.ok) boxRef.current?.focus();
  };

  const theirs = useMemo(() => {
    if (!answer?.ok) return null;
    const { have, missing } = splitByOwned(answer.ids, ownedIds);
    return {
      ids: answer.ids,
      have,
      missing,
      short: answer.ids.length - have.length,
      same: sameDeck(answer.ids, deckIds),
    };
  }, [answer, ownedIds, deckIds]);

  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-code-dialog=""
      initial={{ scale: 0.94, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.96, opacity: 0 }}
      className="dialog-panel relative my-auto w-full max-w-md rounded-2xl p-4 sm:p-6"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={ignoreKeyRepeat}
    >
      <div className="flex items-center gap-3 pr-12">
        <Medallion icon={Ticket} />
        <div className="min-w-0">
          <h2 id={titleId} className="font-display text-xl font-extrabold leading-tight text-white">{CODE_COPY.title}</h2>
          <p className="label-caps mt-1 text-[10px] text-brass-200">{CODE_COPY.kicker}</p>
        </div>
      </div>

      <section className="mt-5" aria-label={CODE_COPY.yours}>
        <h3 className="label-caps text-plush-300">{CODE_COPY.yours}</h3>
        {code ? (
          <>
            <p className="mt-1.5 text-sm leading-snug text-plush-200">{CODE_COPY.yoursHelp}</p>
            {/* select-all: one tap or click takes the whole code, for a
                browser that will not copy it. */}
            <code
              data-deck-code=""
              className="mt-2.5 block select-all rounded-xl bg-night-950/60 px-3 py-2.5 text-center font-mono text-[15px] font-semibold leading-relaxed tracking-wide text-brass-200 shadow-[inset_0_2px_4px_rgba(0,0,0,0.4)] ring-1 ring-inset ring-white/10"
            >
              {code}
            </code>
            <button type="button" data-autofocus="" onClick={copyCode} className={`${BUTTON} btn-glass mt-2 w-full`}>
              {copy === 'copied'
                ? <Check aria-hidden="true" className="h-4 w-4 text-emerald-300" strokeWidth={2.8} />
                : <Copy aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />}
              {copy === 'copied' ? CODE_COPY.copied : CODE_COPY.copy}
            </button>
            <button type="button" data-throw-post="" onClick={postThrow} disabled={postingThrow} className={`${BUTTON} btn-glass mt-2 w-full`}>
              {THROW_COPY.post}
            </button>
            <p role="status" className={throwNote ? 'mt-2 text-sm leading-snug text-brass-200' : 'sr-only'}>{throwNote}</p>
          </>
        ) : (
          <p className="mt-1.5 text-sm leading-snug text-plush-200">{CODE_COPY.yoursEmpty}</p>
        )}
        <p role="status" className={copy === 'failed' ? 'mt-2 text-sm leading-snug text-orange-200' : 'sr-only'}>
          {copy === 'failed' ? CODE_COPY.copyFailed : copy === 'copied' ? CODE_COPY.copied : ''}
        </p>
      </section>

      <section className="mt-5 border-t border-white/[0.08] pt-4" aria-label={CODE_COPY.theirs}>
        <h3 className="label-caps text-plush-300"><label htmlFor={boxId}>{CODE_COPY.theirs}</label></h3>
        <p id={helpId} className="mt-1.5 text-sm leading-snug text-plush-200">{CODE_COPY.theirsHelp}</p>
        <div className="mt-2.5 flex gap-2">
          <textarea
            ref={boxRef}
            id={boxId}
            rows={3}
            value={text}
            onPaste={() => { pasted.current = true; }}
            onChange={(e) => change(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey) return;
              e.preventDefault();
              read();
            }}
            aria-label={`${CODE_COPY.theirs}: ${CODE_COPY.title.toLowerCase()}`}
            aria-describedby={helpId}
            aria-invalid={answer && !answer.ok ? true : undefined}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="TT1-"
            className={`min-w-0 flex-1 resize-none rounded-xl border border-white/10 bg-night-950/60 px-3 py-2 font-mono text-base leading-snug text-plush-100 shadow-[inset_0_2px_4px_rgba(0,0,0,0.4)] placeholder:text-plush-400 ${FOCUS_RING}`}
          />
          <button type="button" onClick={read} className={`${BUTTON} btn-glass shrink-0 self-end`}>{CODE_COPY.read}</button>
        </div>

        <div role="status" data-code-answer="">
          {answer && !answer.ok && (
            <p className="mt-2.5 text-sm font-semibold leading-snug text-orange-200">{CODE_REFUSALS[answer.reason]}</p>
          )}
          {theirs && (
            <div className="mt-3">
              <CardStrip cards={theirs.ids.map((id) => byId.get(id))} dimmed={new Set(theirs.missing.map((row) => row.id))} />
              <p className="mt-2.5 text-sm font-semibold leading-snug text-plush-100">
                {theirs.same ? CODE_COPY.same
                  : theirs.have.length === 0 ? CODE_COPY.noneOwned
                    : theirs.short > 0 ? CODE_COPY.missing(theirs.short, theirs.ids.length)
                      : CODE_COPY.owned(theirs.ids.length)}
              </p>
              {theirs.missing.length > 0 && (
                <ul data-missing="" className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                  {theirs.missing.map(({ id, count }) => (
                    <li key={id} className="inline-flex items-center gap-1.5 text-sm text-plush-200">
                      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/40" style={{ background: RARITY_METAL[byId.get(id).rarity] }} />
                      {byId.get(id).name}{count > 1 ? ` x${count}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        {theirs && !theirs.same && theirs.have.length > 0 && (
          <div className="mt-3 flex flex-col gap-2">
            {theirs.short > 0 && theirs.have.length < DECK_SIZE && (
              <button type="button" onClick={() => onLoad(theirs.have, { fill: true })} className={`${BUTTON} btn-brass w-full`}>
                {CODE_COPY.loadFill(theirs.have.length)}
              </button>
            )}
            <button type="button" onClick={() => onLoad(theirs.have, { fill: false })} className={`${BUTTON} w-full ${theirs.short > 0 ? 'btn-glass' : 'btn-brass'}`}>
              {theirs.short > 0 ? CODE_COPY.loadHave(theirs.have.length) : CODE_COPY.load}
            </button>
          </div>
        )}
      </section>

      <DialogClose label="Close" onClick={onClose} className="absolute right-4 top-4 sm:right-6 sm:top-6" />
    </motion.div>
  );
};

export default DeckCodeDialog;
