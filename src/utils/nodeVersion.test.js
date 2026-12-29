// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Vercel builds the site, and runs api/, on the newest Node that package.json's
// engines allows. A range with no ceiling put production on a major no check
// had ever run on, and would have moved it again with the next one. So engines
// names one major, and everything that picks a Node picks that one.

const ROOT = process.cwd();
const read = (path) => readFileSync(resolve(ROOT, path), 'utf8');
const engines = JSON.parse(read('package.json')).engines.node;
const major = /^(\d+)\.x$/.exec(engines)?.[1];

describe('one Node, everywhere', () => {
  it('is one major in package.json, and the lockfile says the same', () => {
    expect(major, `engines.node is "${engines}"`).toBeDefined();
    expect(JSON.parse(read('package-lock.json')).packages[''].engines.node).toBe(engines);
  });

  it('is what every CI job sets up', () => {
    const picked = readdirSync(resolve(ROOT, '.github/workflows'))
      .flatMap((file) => [...read(`.github/workflows/${file}`).matchAll(/^\s*node-version:\s*(.+?)\s*$/gm)]
        .map((match) => `${file}: ${match[1]}`));
    expect(picked.length).toBeGreaterThan(0);
    expect([...new Set(picked)]).toEqual([`node.js.yml: ${engines}`]);
  });

  it('is what Netlify builds the preview with', () => {
    expect(/^\s*NODE_VERSION = "([^"]+)"$/m.exec(read('netlify.toml'))?.[1]).toBe(major);
  });

  it('is what the documents tell a person to install', () => {
    expect(read('README.md')).toContain(`Node ${major} (\`package.json\` engines)`);
    expect(read('docs/LOCAL_CI.md')).toContain(`Node ${engines}`);
  });
});
