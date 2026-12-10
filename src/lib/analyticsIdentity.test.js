import { describe, expect, it } from 'vitest';
import { identitySteps } from './analyticsIdentity';

const UID = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-8888-7777-6666-555555555555';
const ANON = '019a0000-0000-7000-8000-000000000001';

const anonymous = { distinctId: ANON, identified: false };
const holding = (id) => ({ distinctId: id, identified: true });

// What PostHog is told once auth has settled, given who it already holds for
// this device. Every tab shares that, so it also knows about a sign-out or a
// sign-in in another tab.
describe('identitySteps', () => {
  it('leaves a guest with the anonymous id the device already has', () => {
    expect(identitySteps(null, anonymous)).toEqual([]);
  });

  it('lets go of an account no session holds any more (signed out here or in another tab)', () => {
    expect(identitySteps(null, holding(UID))).toEqual(['reset']);
  });

  it('does not identify a signed-in player PostHog already holds', () => {
    expect(identitySteps(UID, holding(UID))).toEqual([]);
  });

  it('identifies a first sign-in on this device, keeping the guest id it grew out of', () => {
    expect(identitySteps(UID, anonymous)).toEqual(['identify']);
  });

  it('starts afresh for another account before identifying it', () => {
    expect(identitySteps(UID, holding(OTHER))).toEqual(['reset', 'identify']);
  });

  it('reads an identity it cannot see as anonymous', () => {
    for (const held of [undefined, {}, { distinctId: undefined, identified: false }]) {
      expect(identitySteps(null, held)).toEqual([]);
      expect(identitySteps(UID, held)).toEqual(['identify']);
    }
  });
});
