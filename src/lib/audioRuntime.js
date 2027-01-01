// Starts after first paint, never in the entry chunk. Unlocks on the first
// gesture, follows the store's mixer, pauses when the tab hides, and plays
// the small UI, economy and sheet sounds the screens themselves do not own.

import { useGameStore } from '@/stores/gameStore';
import { effectiveMusicVolume } from '@/lib/audioMix';
import { getAudioEngine } from '@/lib/audioEngine';
import { playSound } from '@/utils/sounds';

let started = false;
let stopRuntime = null;

const mixFrom = (state) => ({
  masterVolume: state.audioMuted ? 0 : (state.masterVolume ?? 1),
  sfxVolume: state.soundEnabled === false ? 0 : (state.sfxVolume ?? 1),
  musicVolume: state.musicOn === true ? (state.musicVolume ?? 0) : 0,
});

const applyMix = (engine, state) => {
  engine.setMix(mixFrom(state));
  if (effectiveMusicVolume(state) > 0) engine.startMusic('pubLoop');
  else engine.stopMusic();
};

const isControl = (el) => {
  if (!el || el.nodeType !== 1) return false;
  const tag = el.tagName;
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
  const role = el.getAttribute?.('role');
  return role === 'button' || role === 'switch' || role === 'tab' || role === 'menuitem';
};

const closestControl = (node) => {
  let el = node;
  while (el && el !== document.body) {
    if (isControl(el)) return el;
    el = el.parentElement;
  }
  return null;
};

export function startAudioRuntime() {
  if (started || typeof window === 'undefined') return stopRuntime;
  started = true;
  const engine = getAudioEngine();

  const unlock = () => {
    engine.unlock();
    applyMix(engine, useGameStore.getState());
  };

  const onPointer = (event) => {
    unlock();
    const card = event.target?.closest?.('[data-card-id]');
    const soundOn = useGameStore.getState().soundEnabled;
    if (card) {
      playSound('select', soundOn);
      return;
    }
    const control = closestControl(event.target);
    if (!control || control.disabled) return;
    const role = control.getAttribute('role');
    if (control.dataset.dest) return;
    if (role === 'tab' || control.dataset.audio === 'tab') playSound('tab', soundOn);
    else playSound('tap', soundOn);
  };

  const onOver = (event) => {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    const card = event.target?.closest?.('[data-card-id]');
    if (!card || card === event.relatedTarget?.closest?.('[data-card-id]')) return;
    playSound('hover', useGameStore.getState().soundEnabled);
  };

  const onKey = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
    unlock();
    const control = closestControl(event.target);
    if (!control || control.disabled || control.dataset.dest) return;
    // Space on a focused link scrolls; it does not activate the link.
    if ((event.key === ' ' || event.key === 'Spacebar') && control.tagName === 'A') return;
    const soundOn = useGameStore.getState().soundEnabled;
    const role = control.getAttribute('role');
    if (role === 'tab' || control.dataset.audio === 'tab') playSound('tab', soundOn);
    else playSound('tap', soundOn);
  };

  const onVisibility = () => {
    engine.setHidden(document.visibilityState === 'hidden');
    if (document.visibilityState !== 'hidden') applyMix(engine, useGameStore.getState());
  };

  let dialogs = document.documentElement.dataset.dialog || '';
  const dialogWatch = new MutationObserver(() => {
    const next = document.documentElement.dataset.dialog || '';
    if (next === dialogs) return;
    const soundOn = useGameStore.getState().soundEnabled;
    if (next && !dialogs) playSound('sheetOpen', soundOn);
    else if (!next && dialogs) playSound('sheetClose', soundOn);
    else if (Number(next) > Number(dialogs || 0)) playSound('sheetOpen', soundOn);
    else playSound('sheetClose', soundOn);
    dialogs = next;
  });
  dialogWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-dialog'] });

  let screen = document.documentElement.dataset.screen || '';
  const screenWatch = new MutationObserver(() => {
    const next = document.documentElement.dataset.screen || '';
    if (next && next !== screen) playSound('tab', useGameStore.getState().soundEnabled);
    screen = next;
  });
  screenWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-screen'] });

  const snapshot = (state) => ({
    coins: state.coins,
    gems: state.gems,
    level: state.level,
    claimed: (state.claimedChallenges || []).length,
    levelUps: (state.pendingLevelUps || []).length,
    owner: state.ownerUserId,
    rev: state.cloudRev,
  });
  let prev = snapshot(useGameStore.getState());

  const unsub = useGameStore.subscribe((state) => {
    applyMix(engine, state);
    const next = snapshot(state);
    const replaced = next.owner !== prev.owner || next.rev !== prev.rev;
    if (!replaced) {
      const soundOn = state.soundEnabled;
      if (next.coins > prev.coins) playSound('coin', soundOn);
      if (next.gems > prev.gems) playSound('gem', soundOn);
      if (next.levelUps > prev.levelUps) playSound('levelUp', soundOn);
      if (next.claimed > prev.claimed) playSound('quest', soundOn);
    }
    prev = next;
  });

  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('pointerover', onOver, true);
  window.addEventListener('keydown', onKey, true);
  document.addEventListener('visibilitychange', onVisibility);
  applyMix(engine, useGameStore.getState());

  stopRuntime = () => {
    window.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('pointerover', onOver, true);
    window.removeEventListener('keydown', onKey, true);
    document.removeEventListener('visibilitychange', onVisibility);
    dialogWatch.disconnect();
    screenWatch.disconnect();
    unsub();
    engine.stop();
    started = false;
    stopRuntime = null;
  };
  return stopRuntime;
}

