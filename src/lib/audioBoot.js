// After first paint, fetch the audio runtime. Kept apart so App can ask
// without pulling the mixer, the catalog, or any clip onto its own chunk.
// Unlock listeners go on at once: a tap before the chunk arrives still
// counts, and a failed import is tried again on the next gesture.

import { getAudioEngine } from './audioEngine';

let scheduled = false;
let loading = false;

const unlockNow = () => {
  getAudioEngine().unlock();
};

const loadRuntime = () => {
  if (loading) return;
  loading = true;
  import('./audioRuntime')
    .then((mod) => {
      loading = false;
      mod.startAudioRuntime();
    })
    .catch(() => {
      loading = false;
    });
};

export function scheduleAudioRuntime() {
  if (typeof window === 'undefined' || scheduled) return;
  scheduled = true;
  window.addEventListener('pointerdown', unlockNow, true);
  window.addEventListener('keydown', unlockNow, true);
  const retry = () => loadRuntime();
  window.addEventListener('pointerdown', retry, true);
  window.addEventListener('keydown', retry, true);
  const afterPaint = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(loadRuntime, { timeout: 1200 });
    else setTimeout(loadRuntime, 1);
  };
  if (document.readyState === 'complete') afterPaint();
  else window.addEventListener('load', afterPaint, { once: true });
}
