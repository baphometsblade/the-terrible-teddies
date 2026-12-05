// One line for the sign-in screen. The clock string is already formatted
// from the server's now (floorClock / doorClock). This module does not read
// a clock, and it does not mention odds: those stay on the pack table.

import { DOOR_DUE, DOOR_KICKER, DOOR_UNKNOWN, doorClock } from '@/lib/seasonDoorCopy';
import { FLOOR_DUE, FLOOR_KICKER, floorClock } from '@/lib/seasonFloorCopy';

/**
 * The sign beside the door, once the server has a row.
 * `clock` is a countdown string or '' when the moment has passed.
 * `clock` null means the server's timestamps could not be read.
 */
export function seasonTease({ name, upcoming, preview, clock }) {
  if (!name) return '';
  if (upcoming) {
    if (clock === '') return `${DOOR_KICKER}. ${name}. ${DOOR_DUE}`;
    if (clock) return `${DOOR_KICKER}. ${name}. ${doorClock(clock)}`;
    return `${DOOR_KICKER}. ${name}. ${DOOR_UNKNOWN}`;
  }
  if (preview) return `Limited. ${name}. Preview. Packs still wait for the server.`;
  if (clock === '') return `${FLOOR_KICKER}. ${name}. ${FLOOR_DUE}`;
  if (clock) return `${FLOOR_KICKER}. ${name}. ${floorClock(clock)}`;
  return `${FLOOR_KICKER}. ${name}.`;
}
