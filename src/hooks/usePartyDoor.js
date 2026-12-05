import { useEffect, useRef, useState } from 'react';
import { claimPartyDoorRpc, fetchPartyDoor } from '@/utils/supabaseClient';
import { PARTY_QUIET, partyPaid } from '@/lib/partyDoor';
import { useGameStore } from '@/stores/gameStore';

// One in-flight read for the banner and the floor. A claim bumps the
// generation so a view that left before the insert cannot paint the door
// shut again over the row that just landed.
let generation = 0;
let inflight = null;
let snapshot = null;
const listeners = new Set();

const publish = (door) => {
  snapshot = door;
  for (const listener of listeners) listener(door);
};

export function refreshPartyDoor() {
  if (inflight) return inflight;
  const gen = generation;
  inflight = fetchPartyDoor()
    .then((door) => {
      if (gen === generation) publish(door);
      return door;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

export function publishPartyDoor(door) {
  generation += 1;
  publish(door);
}

export function subscribePartyDoor(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetPartyDoorForTests() {
  generation += 1;
  inflight = null;
  snapshot = null;
  listeners.clear();
}

/**
 * The live door, or null while the house has not answered (and in unit
 * tests, which never call the network). `claim` credits coins only through
 * the store's purse reconcile.
 */
export function usePartyDoor() {
  const [door, setDoor] = useState(() => (import.meta.env.MODE === 'test' ? null : snapshot));
  const [pending, setPending] = useState(false);
  const [said, setSaid] = useState('');
  const busy = useRef(false);

  useEffect(() => {
    if (import.meta.env.MODE === 'test') return undefined;
    setDoor(snapshot);
    const unsub = subscribePartyDoor(setDoor);
    refreshPartyDoor().catch(() => {});
    return unsub;
  }, []);

  const claim = () => {
    if (busy.current || !door || door.claimed) return;
    busy.current = true;
    setPending(true);
    claimPartyDoorRpc()
      .then((next) => {
        if (!next) {
          setSaid(PARTY_QUIET);
          return;
        }
        publishPartyDoor(next);
        const uid = useGameStore.getState().ownerUserId;
        useGameStore.getState().reconcilePartyDoor(next.purse, uid);
        setSaid(next.claimed ? partyPaid(next.coins) : PARTY_QUIET);
      })
      .catch(() => setSaid(PARTY_QUIET))
      .finally(() => {
        busy.current = false;
        setPending(false);
      });
  };

  return { door, claim, pending, said };
}
