import { useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { REPORT_REASONS } from '@/lib/social/room';

const btn = `inline-flex h-11 items-center justify-center gap-2 rounded-xl px-4 font-display font-bold ${FOCUS_OUTLINE}`;

// One of a short list, said in full: a greeting, or what a report is about.
export const Choice = ({ on, onPick, disabled, children }) => (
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

/**
 * Reporting a deck (the Room) or a pal (their card): shut behind a button that
 * says so, one reason picked, and nothing filed before Send. `onSend(reason)`
 * answers whether the bar took it; a refused report keeps its reason, a filed
 * one shuts the block and holds nothing for the next.
 */
export const ReportBlock = ({ id, label, ask, busy, onSend, className = '' }) => {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(null);
  const toggle = useRef(null);
  const reasons = useRef(null);

  const send = async () => {
    if (!await onSend(reason)) return;
    // Send goes with the block, and the focus would go with Send. A player who
    // has moved on while the bar was writing it down is left where they are.
    const active = document.activeElement;
    if (active === document.body || reasons.current?.contains(active)) toggle.current?.focus({ preventScroll: true });
    setOpen(false);
    setReason(null);
  };

  return (
    <>
      <button
        ref={toggle}
        type="button"
        id={id}
        aria-expanded={open}
        aria-controls={open ? `${id}-reasons` : undefined}
        onClick={() => { setOpen(!open); setReason(null); }}
        className={`${btn} btn-glass ${className}`}
      >
        {label}
        <ChevronDown aria-hidden="true" className={`h-4 w-4 ${open ? 'rotate-180' : ''}`} strokeWidth={2.4} />
      </button>
      {open && (
        <div ref={reasons} id={`${id}-reasons`} role="group" aria-labelledby={id} className="mt-2 space-y-2">
          <p className="text-sm text-plush-200">{ask}</p>
          {REPORT_REASONS.map((row) => (
            <Choice key={row.id} on={reason === row.id} onPick={() => setReason(row.id)} disabled={busy}>{row.label}</Choice>
          ))}
          <button type="button" onClick={send} disabled={busy || !reason} className={`${btn} btn-brass w-full disabled:cursor-not-allowed disabled:opacity-50`}>
            Send the report
          </button>
        </div>
      )}
    </>
  );
};
