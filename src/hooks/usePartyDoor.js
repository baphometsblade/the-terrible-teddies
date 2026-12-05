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

// A read or a claim that never answers must not hold the button. Long enough
// for a slow round trip, short enough that a hung request can be tried again.
const READ_MS = 12000;
const CLAIM_MS = 20000;

const withDeadline = (work, ms, label) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(label);
      err.code = 'timeout';
      reject(err);
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
};

const stillCurrent = (uid, serial) => (
  latestSerial.get(uid) === serial && useGameStore.getState().ownerUserId === uid
);

const markReadFailed = (uid, serial) => {
  if (stillCurrent(uid, serial)) readFailed = true;
};

const publish = (door, uid) => {
  snapshot = door;
  snapshotUid = uid;
  for (const listener of listeners) listener(door, uid);
};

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
    let asked;
    try {
      asked = await sessionUserId();
    } catch (err) {
      markReadFailed(uid, serial);
      throw err;
    }
    if (!stillCurrent(uid, serial)) return null;
    if (asked !== uid) {
      markReadFailed(uid, serial);
      return null;
    }
    let door;
    try {
      door = await withDeadline(fetchPartyDoor(), READ_MS, 'party door timed out');
    } catch (err) {
      markReadFailed(uid, serial);
      throw err;
    }
    let still;
    try {
      still = await sessionUserId();
    } catch (err) {
      markReadFailed(uid, serial);
      throw err;
    }
    if (!stillCurrent(uid, serial)) return null;
    if (still !== uid) {
      markReadFailed(uid, serial);
      return null;
    }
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
  // A claim that left before midnight must not paint yesterday's "already
  // open" over the door a newer read has already shown for tonight.
  const olderThanShown = snapshotUid === uid && snapshot?.doorDate && next.doorDate < snapshot.doorDate;
  if (!olderThanShown) publishPartyDoor(next, uid);
  useGameStore.getState().reconcilePartyDoor(next.purse, uid);
  return olderThanShown ? null : (next.claimed ? partyPaid(next.coins) : PARTY_QUIET);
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
    let retries = 0;
    let retryTimer = 0;
    const ask = (fresh = false) => refreshPartyDoor(uid, { fresh }).then(() => {
      retries = 0;
    }).catch((err) => {
      console.error('Party door:', err?.message || err);
      // One short run of retries while the tab is open. After that, coming
      // back to the tab or Brisbane midnight asks again. Not a loop.
      if (document.visibilityState !== 'visible' || retries >= 3) return;
      retries += 1;
      retryTimer = window.setTimeout(() => ask(true), 4000 * retries);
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
      clearTimeout(retryTimer);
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
    let gaveUp = false;
    const giveUp = setTimeout(() => {
      gaveUp = true;
      if (claimToken.current !== token) return;
      busy.current = false;
      setPending(false);
      setSaid(PARTY_QUIET);
    }, CLAIM_MS);
    (async () => {
      const asked = await sessionUserId();
      if (claimToken.current !== token || asked !== claimUid || useGameStore.getState().ownerUserId !== claimUid) return;
      const next = await withDeadline(claimPartyDoorRpc(), CLAIM_MS, 'party door claim timed out');
      const still = await sessionUserId();
      if (claimToken.current !== token || still !== claimUid || useGameStore.getState().ownerUserId !== claimUid) return;
      const line = settlePartyClaim({ next, uid: claimUid });
      if (line && !gaveUp) setSaid(line);
    })().catch((err) => {
      console.error('Party door:', err?.message || err);
      if (!gaveUp && claimToken.current === token && useGameStore.getState().ownerUserId === claimUid) setSaid(PARTY_QUIET);
    }).finally(() => {
      clearTimeout(giveUp);
      if (gaveUp || claimToken.current !== token) return;
      busy.current = false;
      setPending(false);
    });
  };

  return { door, claim, pending, said };
}
