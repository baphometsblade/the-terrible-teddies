// Screenshots a spec keeps for a look. Nothing asserts on the pixels.
//
// The default is Playwright's per-test output directory (test-results/,
// gitignored). The runner owns that directory, so a machine with no writable
// /opt path can still run the suite. Set E2E_ARTIFACTS to gather every
// spec's shots under one directory instead: an absolute path, or one
// relative to the repo. `folder` keeps two specs from sharing a file name.
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const segment = (value) => {
  if (typeof value !== 'string' || value.length === 0 || value === '.' || value === '..'
    || value.includes('/') || value.includes('\\')) {
    throw new Error(`artifact path needs a single name, got ${JSON.stringify(value)}`);
  }
  return value;
};

/**
 * @param {{ outputPath: (...parts: string[]) => string }} testInfo
 * @param {string} folder spec group, such as "party-door"
 * @param {string} name file name, such as "menu-desktop.png"
 */
export const artifactPath = (testInfo, folder, name) => {
  const group = segment(folder);
  const file = segment(name);
  const override = typeof process.env.E2E_ARTIFACTS === 'string' ? process.env.E2E_ARTIFACTS.trim() : '';
  if (override) {
    const dir = path.resolve(override, group);
    mkdirSync(dir, { recursive: true });
    return path.join(dir, file);
  }
  if (!testInfo || typeof testInfo.outputPath !== 'function') {
    throw new Error('artifactPath needs testInfo when E2E_ARTIFACTS is unset');
  }
  return testInfo.outputPath(group, file);
};
