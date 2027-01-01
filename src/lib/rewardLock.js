// One tab at a time applies a named reward, so two tabs that both see a
// missing mark cannot each credit the same sit or House Special.

export const withRewardLock = async (name, run) => {
  const locks = globalThis.navigator?.locks;
  if (locks?.request) return locks.request(`terrible-teddies:${name}`, run);
  return run();
};
