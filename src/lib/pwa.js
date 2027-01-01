// Register the installable shell. Production only: the dev server's refresh
// must not share a worker with a preview. The worker keeps hashed assets and
// card art for the next visit, and never stores the document: the age door
// and a deploy's new chunk names both live there (public/sw.js).

export const registerShell = (nav = globalThis.navigator, prod = import.meta.env.PROD, target = globalThis.window) => {
  if (!prod || !nav?.serviceWorker || !target?.addEventListener) return;
  target.addEventListener('load', () => {
    nav.serviceWorker.register('/sw.js').catch(() => {});
  });
};

/** True when the page is already running as an installed app. */
export const isInstalled = (nav = globalThis.navigator, match = globalThis.matchMedia) => {
  try {
    if (typeof match === 'function' && match('(display-mode: standalone)').matches) return true;
  } catch {
    /* matchMedia can throw in a locked-down webview */
  }
  return nav?.standalone === true;
};

// One deferred install event for the whole page. The browser fires
// beforeinstallprompt once and does not replay it, so the listener has to be
// up before the menu (the door is still on screen) and the event has to
// survive leaving the menu. Every button shares that one event: the first
// prompt consumes it, and every offer goes away together.
const hubs = new WeakMap();

const hubFor = (target) => {
  let hub = hubs.get(target);
  if (!hub) {
    hub = { pending: null, subscribers: new Set(), bound: false, unbind: null };
    hubs.set(target, hub);
  }
  return hub;
};

const publish = (hub) => {
  const offer = hub.pending ? { prompt: () => consume(hub) } : null;
  for (const notify of hub.subscribers) notify(offer);
};

const consume = async (hub) => {
  const event = hub.pending;
  hub.pending = null;
  publish(hub);
  if (!event) return 'unavailable';
  try {
    const prompted = event.prompt();
    if (prompted && typeof prompted.then === 'function') await prompted;
    const choice = await event.userChoice;
    return choice?.outcome || 'dismissed';
  } catch {
    return 'unavailable';
  }
};

/** Start listening. Call once at boot, before any screen that can show the offer. */
export const armInstallPrompt = (target = globalThis.window) => {
  if (!target?.addEventListener) return () => {};
  const hub = hubFor(target);
  if (hub.bound) return hub.unbind || (() => {});
  const onBefore = (event) => {
    event.preventDefault();
    hub.pending = event;
    publish(hub);
  };
  target.addEventListener('beforeinstallprompt', onBefore);
  hub.bound = true;
  hub.unbind = () => {
    target.removeEventListener('beforeinstallprompt', onBefore);
    hub.bound = false;
    hub.unbind = null;
  };
  return hub.unbind;
};

/**
 * Subscribe to the page's install offer. `onPrompt` is called with the offer,
 * or with null when there is none (including the moment the prompt is used
 * or dismissed). Returns an unsubscribe. The captured event stays put.
 */
export const listenForInstall = (onPrompt, target = globalThis.window) => {
  if (!target?.addEventListener) return () => {};
  armInstallPrompt(target);
  const hub = hubFor(target);
  hub.subscribers.add(onPrompt);
  onPrompt(hub.pending ? { prompt: () => consume(hub) } : null);
  return () => hub.subscribers.delete(onPrompt);
};

/** Drop a target's capture. Tests only: the page keeps its listener. */
export const resetInstallCapture = (target = globalThis.window) => {
  const hub = hubs.get(target);
  if (!hub) return;
  hub.unbind?.();
  hubs.delete(target);
};
