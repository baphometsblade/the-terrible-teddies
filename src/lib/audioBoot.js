// After first paint, fetch the audio runtime. Kept apart so App can ask
// without pulling the mixer, the catalog, or any clip onto its own chunk.

export function scheduleAudioRuntime() {
  if (typeof window === 'undefined') return;
  const go = () => {
    import('./audioRuntime').then((mod) => mod.startAudioRuntime()).catch(() => {});
  };
  const afterPaint = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 1200 });
    else setTimeout(go, 1);
  };
  if (document.readyState === 'complete') afterPaint();
  else window.addEventListener('load', afterPaint, { once: true });
}
