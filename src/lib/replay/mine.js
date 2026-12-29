import { useEffect, useState } from 'react';
import { listReplays } from './client.js';
import { onNightMarked } from './marks.js';

// The account id when this session may call replay_mine, otherwise null.
// A token refresh keeps the same id, so the list is not fetched again.
// Sign-in, sign-out and an account switch all change it.
export function replayMineKey(session) {
  const token = session?.access_token;
  const id = session?.user?.id;
  if (typeof token !== 'string' || token.length === 0) return null;
  if (typeof id !== 'string' || id.length === 0) return null;
  return id;
}

// The nights on the player's file. Empty until a session exists, fetched
// when one appears, and cleared when it goes. listReplays itself also
// refuses to call without a session, so a render that races auth still
// does not send the anon key.
export function useReplayNights(session) {
  const [nights, setNights] = useState([]);
  const key = replayMineKey(session);
  useEffect(() => {
    if (!key) {
      setNights([]);
      return undefined;
    }
    let live = true;
    listReplays().then((result) => {
      if (live) setNights(Array.isArray(result?.rows) ? result.rows : []);
    });
    return () => { live = false; };
  }, [key]);
  useEffect(() => onNightMarked((id, marks) => {
    setNights((rows) => rows.map((row) => (row.id === id ? { ...row, ...marks } : row)));
  }), []);
  return nights;
}
