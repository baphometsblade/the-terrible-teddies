// House Special and host-pay marks. They live beside the save so a lost
// answer cannot credit twice, and a reset clears the pending ones so a
// wiped special does not come back in the same session.

const credited = new Set();

const markKey = (owner, key) => `terrible-teddies-paid:${owner || 'none'}:${key}`;

export const specialAlreadyPaid = (owner, key) => {
  if (credited.has(`${owner}:${key}`)) return true;
  try {
    return localStorage.getItem(markKey(owner, key)) === '1';
  } catch {
    return false;
  }
};

export const rememberSpecialPaid = (owner, key) => {
  credited.add(`${owner}:${key}`);
  try {
    localStorage.setItem(markKey(owner, key), '1');
  } catch {
    // The in-memory mark still stops this page paying twice.
  }
};

export const forgetPendingSpecials = (owner) => {
  const prefix = `${owner || 'none'}:pending:`;
  for (const key of [...credited]) {
    if (key.startsWith(prefix)) credited.delete(key);
  }
  try {
    const storePrefix = `terrible-teddies-paid:${owner || 'none'}:pending:`;
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const name = localStorage.key(i);
      if (name && name.startsWith(storePrefix)) localStorage.removeItem(name);
    }
  } catch {
    // A blocked store cannot keep a pending special across the reset either.
  }
};
