import { useEffect, useRef, useState } from 'react';
import { claimPartyDoorRpc, fetchPartyDoor } from '@/utils/supabaseClient';
import {
  PARTY_QUIET, lastBrisbaneMidnight, msUntilBrisbaneDate, partyDoorStale, partyPaid,
} from '@/lib/partyDoor';
import { useGameStore } from '@/stores/gameStore';

// One in-flight read per account. A claim bumps the generation so a view that
// left before the insert cannot paint the door shut again over the row that
// just landed. The snapshot is that account's: a second account signing in
// on this device must not be handed the first account's purse or its
// "already open" night.
//
// A read that fails (a dropped connection, a server error, an answer that
// never comes) publishes nothing. The door already on screen stays up, and
// the account is owed a read: the hook asks again a few times while the tab
// is in view, and again when the tab comes back. A failure used to read as
// "no door tonight" and hid the button until Brisbane midnight or a reload,
// including mid-session, from the purse check that every token refresh runs.

let generation = 0;
let readSerial = 0;
const newestRead = new Map();
let inflight = null;
let inflightUid = null;
let inflightAt = 0;
let snapshot = null;
let snapshotUid = null;
let owedUid = null;
const listeners = new Set();

// A read or a claim that never answers must not hold the door or the button.
// Long enough for a slow phone round trip, short enough to try again.
export const PARTY_READ_MS = 12_000;
export const PARTY_CLAIM_MS = 15_000;
// After a failed read, while the tab is in view: ask again 4, 8 and 12 s
// later, then leave it to the tab's return or Brisbane midnight. Not a loop.
export const PARTY_RETRY_MS = Object.freeze([4_000, 8_000, 12_000]);

const withDeadline = (work, ms, label) => {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(label);
      err.code = 'timeout';
      reject(err);
    }, ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
};

const publish = (door, uid) => {
  snapshot = door;
  snapshotUid = uid;
  for (const listener of listeners) listener(door, uid);
};

const forgetReads = () => {
  newestRead.clear();
  inflight = null;
  inflightUid = null;
  inflightAt = 0;
  owedUid = null;
};

export function dropPartyDoor() {
  generation += 1;
  forgetReads();
  publish(null, null);
}

/** True when this account's last read failed and nothing has answered since. */
export const partyDoorOwed = (uid) => Boolean(uid) && owedUid === uid;

/**
 * Read tonight's door for an account. A second call shares the read already
 * in flight for that account, unless that read started before the latest
 * Brisbane midnight: it answers for last night. Only the newest read for an
 * account may publish, so an older one landing late cannot cover tonight.
 * A failure rejects and publishes nothing (see partyDoorOwed).
 */
export function refreshPartyDoor(forUserId) {
  const uid = forUserId === undefined ? useGameStore.getState().ownerUserId : forUserId;
  if (!uid) {
    dropPartyDoor();
    return Promise.resolve(null);
  }
  const now = Date.now();
  if (inflight && inflightUid === uid && inflightAt >= lastBrisbaneMidnight(now)) return inflight;
  const gen = generation;
  readSerial += 1;
  const serial = readSerial;
  newestRead.set(uid, serial);
  const current = () => gen === generation
    && newestRead.get(uid) === serial
    && useGameStore.getState().ownerUserId === uid;
  let promise;
  promise = withDeadline(fetchPartyDoor(), PARTY_READ_MS, 'Party door: no answer')
    .then((door) => {
      if (!current()) return null;
      if (owedUid === uid) owedUid = null;
      publish(door, uid);
      return door;
    }, (err) => {
      if (current()) owedUid = uid;
      throw err;
    })
    .finally(() => {
      if (inflight === promise) {
        inflight = null;
        inflightUid = null;
        inflightAt = 0;
      }
    });
  inflight = promise;
  inflightUid = uid;
  inflightAt = now;
  return promise;
}

export function publishPartyDoor(door, uid) {
  generation += 1;
  publish(door, uid ?? null);
}

/**
 * Credit a claim only for the account that asked. Returns the line to say,
 * or null when the account has changed and nothing should be said or paid.
 */
export function settlePartyClaim({ next, uid }) {
  if (!uid || useGameStore.getState().ownerUserId !== uid) return null;
  if (!next) return PARTY_QUIET;
  // A claim that left just before Brisbane midnight answers for last night.
  // Its coins are real, but its "already open" must not cover tonight's door
  // if a newer read has shown it.
  const shown = snapshotUid === uid ? snapshot?.doorDate : null;
  if (!(shown && next.doorDate < shown)) publishPartyDoor(next, uid);
  useGameStore.getState().reconcilePartyDoor(next.purse, uid);
  return next.claimed ? partyPaid(next.coins) : PARTY_QUIET;
}

export function subscribePartyDoor(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetPartyDoorForTests() {
  generation += 1;
  forgetReads();
  snapshot = null;
  snapshotUid = null;
  listeners.clear();
}

/**
 * The live door for the signed-in account, or null while the house has not
 * answered (and in unit tests, which never call the network). `claim`
 * credits coins only through the store's purse reconcile.
 */
export function usePartyDoor() {
  const uid = useGameStore((s) => s.ownerUserId);
  const [held, setHeld] = useState(() => {
    if (import.meta.env.MODE === 'test') return null;
    const id = useGameStore.getState().ownerUserId;
    return snapshotUid === id && snapshot ? { uid: id, door: snapshot } : null;
  });
  const [pending, setPending] = useState(false);
  const [said, setSaid] = useState('');
  const busy = useRef(false);
  const claimTurn = useRef(0);
  const door = held && held.uid === uid ? held.door : null;

  useEffect(() => {
    // A claim in flight belongs to the account that pressed. The next
    // account on this device must not sit on a dead button until it
    // settles, or read the last account's line.
    claimTurn.current += 1;
    busy.current = false;
    setPending(false);
    setSaid('');
    if (import.meta.env.MODE === 'test') return undefined;
    if (!uid) {
      setHeld(null);
      dropPartyDoor();
      return undefined;
    }
    setHeld(snapshotUid === uid && snapshot ? { uid, door: snapshot } : null);
    const unsub = subscribePartyDoor((next, nextUid) => {
      if (nextUid === uid) setHeld(next ? { uid, door: next } : null);
    });
    let live = true;
    let tries = 0;
    let retryTimer = 0;
    const ask = () => {
      clearTimeout(retryTimer);
      retryTimer = 0;
      refreshPartyDoor(uid).then(() => {
        tries = 0;
      }, (err) => {
        console.error('Party door:', err?.message || err);
        if (!live || document.visibilityState !== 'visible' || tries >= PARTY_RETRY_MS.length) return;
        retryTimer = window.setTimeout(ask, PARTY_RETRY_MS[tries]);
        tries += 1;
      });
    };
    ask();
    // A tab that stays open across Brisbane midnight would otherwise keep
    // yesterday's "already open" and hide tonight's button. The timer is
    // late in a background tab; coming back asks again if the date moved or
    // the last read failed.
    let timer = 0;
    const arm = () => {
      timer = window.setTimeout(() => {
        ask();
        arm();
      }, msUntilBrisbaneDate());
    };
    arm();
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      const shown = snapshotUid === uid ? snapshot?.doorDate : null;
      if (partyDoorOwed(uid) || partyDoorStale(shown)) {
        tries = 0;
        ask();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onVis);
      unsub();
    };
  }, [uid]);

  const claim = () => {
    if (busy.current || !door || door.claimed) return;
    const claimUid = useGameStore.getState().ownerUserId;
    if (!claimUid) return;
    const turn = claimTurn.current;
    const mine = () => claimTurn.current === turn && useGameStore.getState().ownerUserId === claimUid;
    busy.current = true;
    setPending(true);
    withDeadline(claimPartyDoorRpc(), PARTY_CLAIM_MS, 'Party door: the claim got no answer')
      .then((next) => {
        if (!mine()) return;
        const line = settlePartyClaim({ next, uid: claimUid });
        if (line) setSaid(line);
      })
      .catch(async (err) => {
        console.error('Party door:', err?.message || err);
        if (!mine()) return;
        // The claim may have landed with its answer lost on the way back.
        // One read settles it: tonight already open means it was paid, and
        // the purse credits it once, as pressing again would.
        const after = await refreshPartyDoor(claimUid).catch(() => null);
        if (!mine()) return;
        const line = after?.claimed ? settlePartyClaim({ next: after, uid: claimUid }) : PARTY_QUIET;
        if (line) setSaid(line);
      })
      .finally(() => {
        if (claimTurn.current !== turn) return;
        busy.current = false;
        setPending(false);
      });
  };

  return { door, claim, pending, said };
}
