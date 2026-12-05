import { useEffect, useRef, useState } from 'react';
import { claimPartyDoorRpc, fetchPartyDoor, sessionUserId } from '@/utils/supabaseClient';
import { PARTY_QUIET, msUntilBrisbaneDate, partyDoorStale, partyPaid } from '@/lib/partyDoor';
import { useGameStore } from '@/stores/gameStore';

// One live read per account. A newer read for the same account retires the
// older one, so a response that left before a switch (or before Brisbane
// midnight) cannot paint over the door that is current now. The snapshot is
// that account's: a second account signing in on this device must not be
// handed the first account's purse or its "already open" night.

let nextSerial = 0;
const latestSerial = new Map();
let inflight = null;
let inflightUid = null;
let snapshot = null;
let snapshotUid = null;
let readFailed = false;
const listeners = new Set();

const publish = (door, uid) => {
  snapshot = door;
  snapshotUid = uid;
  for (const listener of listeners) listener(door, uid);
};

const stillCurrent = (uid, serial) => (
  latestSerial.get(uid) === serial && useGameStore.getState().ownerUserId === uid
);

export function dropPartyDoor() {
  nextSerial += 1;
  latestSerial.clear();
  inflight = null;
  inflightUid = null;
  readFailed = false;
  publish(null, null);
}

/**
 * Read tonight's door for `forUserId`. A second call for the same account
 * shares the read already in flight, unless `fresh` is set: midnight and a
 * retry must not reuse a request that started on the previous night or
 * before the failure.
 */
export function refreshPartyDoor(forUserId, { fresh = false } = {}) {
  const uid = forUserId === undefined ? useGameStore.getState().ownerUserId : forUserId;
  if (!uid) {
    dropPartyDoor();
    return Promise.resolve(null);
  }
  if (!fresh && inflight && inflightUid === uid) return inflight;

  const serial = ++nextSerial;
  latestSerial.set(uid, serial);
  let promise;
  promise = (async () => {
    const asked = await sessionUserId();
    if (!stillCurrent(uid, serial) || asked !== uid) return null;
    let door;
    try {
      door = await fetchPartyDoor();
    } catch (err) {
      if (stillCurrent(uid, serial)) readFailed = true;
      throw err;
    }
    const still = await sessionUserId();
    if (!stillCurrent(uid, serial) || still !== uid) return null;
    readFailed = false;
    publish(door, uid);
    if (door) useGameStore.getState().reconcilePartyDoor(door.purse, uid);
    return door;
  })().finally(() => {
    if (inflight === promise) {
      inflight = null;
      inflightUid = null;
    }
  });
  inflight = promise;
  inflightUid = uid;
  return promise;
}

// A caller that still passes only the door publishes it for the account in
// the store, which is who the view is showing. A null account is not a view.
export function publishPartyDoor(door, uid) {
  const account = uid === undefined ? useGameStore.getState().ownerUserId : uid;
  nextSerial += 1;
  if (account) latestSerial.set(account, nextSerial);
  if (account) publish(door, account);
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

/** A failed read, or a door whose Brisbane date is no longer tonight. */
export function partyDoorNeedsRetry(shownDate) {
  return readFailed || partyDoorStale(shownDate);
}

export function resetPartyDoorForTests() {
  nextSerial += 1;
  latestSerial.clear();
  inflight = null;
  inflightUid = null;
  snapshot = null;
  snapshotUid = null;
  readFailed = false;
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
  const claimToken = useRef(0);
  const door = held && held.uid === uid ? held.door : null;

  useEffect(() => {
    // The claim lock belongs to the account that pressed the button. The
    // next account must not sit disabled until that request settles.
    claimToken.current += 1;
    busy.current = false;
    setPending(false);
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
    const ask = (fresh = false) => refreshPartyDoor(uid, { fresh }).catch((err) => {
      console.error('Party door:', err?.message || err);
    });
    ask(false);
    // A tab that stays open across Brisbane midnight would otherwise keep
    // yesterday's "already open" and hide tonight's button. The timer is
    // late in a background tab; coming back asks again if the date moved
    // or the last read failed. `fresh` so a request that started before
    // midnight is not reused as tonight's answer.
    let timer = 0;
    const arm = () => {
      timer = window.setTimeout(() => {
        ask(true);
        arm();
      }, msUntilBrisbaneDate());
    };
    arm();
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      const shown = snapshotUid === uid ? snapshot?.doorDate : null;
      if (partyDoorNeedsRetry(shown)) ask(true);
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
    const token = claimToken.current;
    busy.current = true;
    setPending(true);
    (async () => {
      const asked = await sessionUserId();
      if (claimToken.current !== token || asked !== claimUid || useGameStore.getState().ownerUserId !== claimUid) return;
      const next = await claimPartyDoorRpc();
      const still = await sessionUserId();
      if (claimToken.current !== token || still !== claimUid || useGameStore.getState().ownerUserId !== claimUid) return;
      const line = settlePartyClaim({ next, uid: claimUid });
      if (line) setSaid(line);
    })().catch((err) => {
      console.error('Party door:', err?.message || err);
      if (claimToken.current === token && useGameStore.getState().ownerUserId === claimUid) setSaid(PARTY_QUIET);
    }).finally(() => {
      if (claimToken.current !== token) return;
      busy.current = false;
      setPending(false);
    });
  };

  return { door, claim, pending, said };
}
