import { useEffect, useRef, useState } from 'react';
import { claimPartyDoorRpc, fetchPartyDoor } from '@/utils/supabaseClient';
import { PARTY_QUIET, msUntilBrisbaneDate, partyDoorStale, partyPaid } from '@/lib/partyDoor';
import { useGameStore } from '@/stores/gameStore';

// One in-flight read per account. A claim bumps the generation so a view that
// left before the insert cannot paint the door shut again over the row that
// just landed. The snapshot is that account's: a second account signing in
// on this device must not be handed the first account's purse or its
// "already open" night.

let generation = 0;
let inflight = null;
let inflightUid = null;
let snapshot = null;
let snapshotUid = null;
const listeners = new Set();

const publish = (door, uid) => {
  snapshot = door;
  snapshotUid = uid;
  for (const listener of listeners) listener(door, uid);
};

export function dropPartyDoor() {
  generation += 1;
  inflight = null;
  inflightUid = null;
  publish(null, null);
}

export function refreshPartyDoor(forUserId) {
  const uid = forUserId === undefined ? useGameStore.getState().ownerUserId : forUserId;
  if (!uid) {
    dropPartyDoor();
    return Promise.resolve(null);
  }
  if (inflight && inflightUid === uid) return inflight;
  const gen = generation;
  let promise;
  promise = fetchPartyDoor()
    .then((door) => {
      if (gen !== generation || useGameStore.getState().ownerUserId !== uid) return null;
      publish(door, uid);
      return door;
    })
    .finally(() => {
      if (inflight === promise) {
        inflight = null;
        inflightUid = null;
      }
    });
  inflight = promise;
  inflightUid = uid;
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
  publishPartyDoor(next, uid);
  useGameStore.getState().reconcilePartyDoor(next.purse, uid);
  return next.claimed ? partyPaid(next.coins) : PARTY_QUIET;
}

export function subscribePartyDoor(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetPartyDoorForTests() {
  generation += 1;
  inflight = null;
  inflightUid = null;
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
  const door = held && held.uid === uid ? held.door : null;

  useEffect(() => {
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
    const ask = () => refreshPartyDoor(uid).catch((err) => {
      console.error('Party door:', err?.message || err);
    });
    ask();
    // A tab that stays open across Brisbane midnight would otherwise keep
    // yesterday's "already open" and hide tonight's button. The timer is
    // late in a background tab; coming back asks again if the date moved.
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
      if (partyDoorStale(shown)) ask();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
      unsub();
    };
  }, [uid]);

  const claim = () => {
    if (busy.current || !door || door.claimed) return;
    const claimUid = useGameStore.getState().ownerUserId;
    if (!claimUid) return;
    busy.current = true;
    setPending(true);
    claimPartyDoorRpc()
      .then((next) => {
        const line = settlePartyClaim({ next, uid: claimUid });
        if (line) setSaid(line);
      })
      .catch((err) => {
        console.error('Party door:', err?.message || err);
        if (useGameStore.getState().ownerUserId === claimUid) setSaid(PARTY_QUIET);
      })
      .finally(() => {
        busy.current = false;
        setPending(false);
      });
  };

  return { door, claim, pending, said };
}
