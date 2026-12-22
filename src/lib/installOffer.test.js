import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { iosNeedsHomeScreen } from './push/policy';
import {
  INSTALL_DISMISS_KEY, installOfferKind, isIosBrowser, playerEngaged,
  readInstallDismissed, writeInstallDismissed,
} from './installOffer';

const read = (rel) => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('who is offered an install', () => {
  it('waits for a fight or a return visit', () => {
    expect(playerEngaged({})).toBe(false);
    expect(playerEngaged({ totalBattles: 0, consecutiveLogins: 1 })).toBe(false);
    expect(playerEngaged({ totalBattles: 1 })).toBe(true);
    expect(playerEngaged({ consecutiveLogins: 2 })).toBe(true);
  });

  it('stays hidden when installed, dismissed, or still a first visit', () => {
    const ready = { installed: false, dismissed: false, engaged: true, hasPrompt: true, ios: false };
    expect(installOfferKind(ready)).toBe('prompt');
    expect(installOfferKind({ ...ready, installed: true })).toBeNull();
    expect(installOfferKind({ ...ready, dismissed: true })).toBeNull();
    expect(installOfferKind({ ...ready, engaged: false })).toBeNull();
    expect(installOfferKind({ ...ready, hasPrompt: false })).toBeNull();
    expect(installOfferKind({ ...ready, hasPrompt: false, ios: true })).toBe('ios');
    expect(installOfferKind({ ...ready, hasPrompt: true, ios: true })).toBe('prompt');
  });

  it('remembers a dismissal, and treats a blocked store as not dismissed', () => {
    const bag = new Map();
    const storage = {
      getItem: (key) => bag.get(key) ?? null,
      setItem: (key, value) => bag.set(key, value),
    };
    expect(readInstallDismissed(storage)).toBe(false);
    writeInstallDismissed(storage);
    expect(bag.get(INSTALL_DISMISS_KEY)).toBe('1');
    expect(readInstallDismissed(storage)).toBe(true);
    expect(readInstallDismissed({ getItem() { throw new Error('no'); } })).toBe(false);
    expect(() => writeInstallDismissed({ setItem() { throw new Error('no'); } })).not.toThrow();
  });

  it('sniffs iOS the same way the push hint does', () => {
    const phones = [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
      'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Mobile/15E148',
      'Mozilla/5.0 (Linux; Android 14) Chrome/120.0.0.0',
    ];
    for (const ua of phones) {
      expect(isIosBrowser(ua), ua).toBe(iosNeedsHomeScreen(ua, false));
    }
  });

  it('is not mounted on the landing or the door', () => {
    for (const file of ['src/components/PublicLanding.jsx', 'src/components/DoorGate.jsx', 'src/components/FrontOfHouse.jsx', 'src/components/TheDoor.jsx']) {
      const src = read(file);
      expect(src, file).not.toContain('HomeScreenOffer');
      expect(src, file).not.toContain('installOffer');
    }
    expect(read('src/components/MainMenu.jsx')).toContain('HomeScreenOffer');
  });
});
