import { useState } from 'react';
import { supabase } from '@/utils/supabaseClient';
import { FOCUS_OUTLINE } from '@/lib/focus';
import {
  EXPORT_FILENAME,
  accountActionMessage,
  clearLocalAccount,
  exportJson,
  isExportPayload,
} from '@/lib/accountData';
import { readConsent, writeConsent } from '@/lib/consent';
import { dropQueuedAnalytics, initializePostHog } from '@/utils/analytics';
import analytics from '@/utils/analytics';
import { armWebVitals } from '@/lib/productEvents';
import { withRetry } from '@/lib/retry';

const ACTION = `flex h-11 w-full items-center justify-center gap-2 rounded-xl font-display font-bold ${FOCUS_OUTLINE}`;
const CHOICE = `flex h-11 items-center justify-center rounded-lg font-display font-bold ${FOCUS_OUTLINE}`;

// What the download holds, in the words this page uses for it, and the
// sections of export_my_data's answer that carry each. The sentence above the
// button and the line after a download are both made from this table, so the
// promise and the receipt cannot use different words. The file is the server's
// to fill: this client ships when the work is merged and the SQL when the
// owner applies it, and a server that has not got the complete export yet
// answers with the profile, save, gems and payments alone. A section the answer
// does not carry is named after the download, so the page never leaves a
// player holding a copy that is shorter than it said.
const EXPORT_PARTS = [
  { words: 'profile', sections: ['player'] },
  { words: 'save', sections: ['save'] },
  { words: 'gems and payments', sections: ['gems', 'purchases'] },
  { words: 'pals', sections: ['social'] },
  { words: 'ladder and brawl history', sections: ['ladder', 'pvp', 'replays'] },
  { words: 'packs', sections: ['packs'] },
  { words: 'rewards', sections: ['rewards'] },
  { words: 'notification settings', sections: ['notifications'] },
];

const sayList = (items) => (items.length < 2
  ? items.join('')
  : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

// The parts of the promise this answer does not keep. A section the account
// has nothing in still comes back (null or empty), so only a missing key counts.
const shortOf = (data) => EXPORT_PARTS
  .filter((part) => part.sections.some((key) => !Object.prototype.hasOwnProperty.call(data, key)))
  .map((part) => part.words);

const download = (text) => {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = EXPORT_FILENAME;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};

// Export and deletion for the signed-in account, plus the analytics choice
// so a player can change it after the banner has gone. Deletion is one
// request: it is not retried, because a lost response must not be read as
// "try the delete again" after the account is already gone.
const AccountData = () => {
  const [consent, setConsent] = useState(() => readConsent());
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [json, setJson] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [phrase, setPhrase] = useState('');

  const setChoice = (choice) => {
    writeConsent(choice);
    setConsent(choice);
    if (choice === 'granted') {
      initializePostHog();
      armWebVitals();
      import('@/lib/productEvents').then((mod) => mod.flushFunnelMarks()).catch(() => {});
    } else {
      dropQueuedAnalytics();
      analytics.reset();
      import('@/lib/productEvents').then((mod) => mod.dropPendingProduct()).catch(() => {});
    }
  };

  const onExport = async () => {
    setBusy('export');
    setMessage('');
    const result = await withRetry(() => supabase.rpc('export_my_data'));
    setBusy('');
    if (result?.error || !isExportPayload(result?.data)) {
      setMessage(accountActionMessage(result?.error, 'The copy did not come back.', 'export'));
      return;
    }
    const text = exportJson(result.data);
    setJson(text);
    try { download(text); } catch { /* the text below is the copy they can select */ }
    const short = shortOf(result.data);
    setMessage(
      'Your copy is ready. A file download has started, and the same text is below.'
      + (short.length ? ` This copy does not hold ${sayList(short)}, which the server cannot hand over yet.` : ''),
    );
  };

  const onDelete = async () => {
    if (phrase !== 'DELETE') return;
    setBusy('delete');
    setMessage('');
    const { error } = await supabase.rpc('delete_my_account');
    if (error) {
      setBusy('');
      setMessage(accountActionMessage(error, 'The account was not deleted. Nothing was changed.', 'delete'));
      return;
    }
    // No scope: every session the account has, not this device's alone.
    try { await supabase.auth.signOut(); } catch { /* the session is already gone */ }
    clearLocalAccount();
    window.location.replace('/');
  };

  return (
    <section>
      <h3 className="label-caps mb-2.5 text-plush-300">Your data</h3>
      <div className="panel-glass space-y-3 rounded-xl p-4">
        <p className="text-sm leading-relaxed text-plush-100">
          Download what this account has stored: {sayList(EXPORT_PARTS.map((part) => part.words))}. Other players show by name only, and keys and codes are left out. You can also delete the account. Deleting removes the profile and the cloud save. Payment records stay, with the account taken off them. The game on this device is cleared too.
        </p>
        <div>
          <p className="text-sm font-semibold text-plush-100">Analytics</p>
          <p className="mt-1 text-xs leading-snug text-plush-300">
            {consent === 'granted' ? 'Allowed on this device.' : consent === 'denied' ? 'Refused on this device.' : 'Not chosen yet.'}
          </p>
          <div className="seg-well mt-2 grid grid-cols-2 gap-1" role="group" aria-label="Analytics">
            <button type="button" className={`${CHOICE} ${consent === 'granted' ? 'seg-on' : 'seg-off'}`} onClick={() => setChoice('granted')} aria-pressed={consent === 'granted'}>
              Allow
            </button>
            <button type="button" className={`${CHOICE} ${consent === 'denied' ? 'seg-on' : 'seg-off'}`} onClick={() => setChoice('denied')} aria-pressed={consent === 'denied'}>
              Refuse
            </button>
          </div>
        </div>
        <button type="button" className={`${ACTION} btn-glass`} onClick={onExport} disabled={busy === 'export'}>
          {busy === 'export' ? 'Preparing the copy…' : 'Download my data'}
        </button>
        {json && (
          <textarea
            readOnly
            value={json}
            aria-label="Your account data"
            className="h-32 w-full resize-y rounded-xl bg-night-950/80 p-3 text-xs leading-relaxed text-plush-100 ring-1 ring-inset ring-white/15"
          />
        )}
        {!confirming ? (
          <button
            type="button"
            onClick={() => { setConfirming(true); setPhrase(''); }}
            className="flex h-11 w-full items-center justify-center rounded-xl bg-red-950/40 font-display font-bold text-red-200 ring-1 ring-inset ring-red-400/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300"
          >
            Delete my account
          </button>
        ) : (
          <div className="rounded-xl bg-red-950/40 p-4 ring-1 ring-inset ring-red-400/40">
            <p className="mb-2 text-sm font-semibold text-red-100">This cannot be undone. Type DELETE to confirm.</p>
            <input
              type="text"
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              aria-label="Type DELETE to confirm account deletion"
              autoComplete="off"
              className="mb-3 h-11 w-full rounded-xl bg-night-950/80 px-3 text-base font-semibold tracking-[0.12em] text-white ring-1 ring-inset ring-red-400/40 focus:outline-none focus:ring-2 focus:ring-red-300"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onDelete}
                disabled={phrase !== 'DELETE' || busy === 'delete'}
                className="flex h-11 flex-1 items-center justify-center rounded-xl bg-red-600 font-display font-bold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy === 'delete' ? 'Deleting…' : 'Delete the account'}
              </button>
              <button type="button" className={`${ACTION} btn-glass flex-1`} onClick={() => { setConfirming(false); setPhrase(''); }}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {message && (
          <p role={message.startsWith('Your copy') ? 'status' : 'alert'} className="text-xs leading-snug text-plush-200">
            {message}
          </p>
        )}
      </div>
    </section>
  );
};

export default AccountData;
