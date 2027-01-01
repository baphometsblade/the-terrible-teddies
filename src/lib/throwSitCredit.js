// A throw-down sit pays once per pair. The mark lives beside the save so a
// lost answer, a reload, or a second tab cannot credit the same sit twice.

const memory = new Set();

const markKey = (owner, code) => `terrible-teddies-throw-sit:${owner || 'none'}:${code}`;

export const throwSitAlreadyPaid = (owner, code) => {
  const key = `${owner || 'none'}:${code}`;
  if (memory.has(key)) return true;
  try {
    return localStorage.getItem(markKey(owner, code)) === '1';
  } catch {
    return false;
  }
};

export const rememberThrowSit = (owner, code) => {
  memory.add(`${owner || 'none'}:${code}`);
  try {
    localStorage.setItem(markKey(owner, code), '1');
  } catch {
    // The in-memory mark still stops this page paying twice.
  }
};
