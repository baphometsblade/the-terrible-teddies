// @vitest-environment node
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { artifactPath } from '../../e2e/helpers/artifacts.js';

const FORBIDDEN = '/opt/cursor/artifacts';

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return walk(full);
  return full.endsWith('.js') ? [full] : [];
});

describe('e2e artifact paths', () => {
  const made = [];

  afterEach(() => {
    delete process.env.E2E_ARTIFACTS;
    while (made.length) rmSync(made.pop(), { recursive: true, force: true });
  });

  it('uses the test output directory when E2E_ARTIFACTS is unset', () => {
    const info = {
      outputPath: (...parts) => path.join('/tmp/playwright-out', ...parts),
    };
    expect(artifactPath(info, 'party-door', 'menu-desktop.png'))
      .toBe(path.join('/tmp/playwright-out', 'party-door', 'menu-desktop.png'));
  });

  it('treats a blank override as unset', () => {
    process.env.E2E_ARTIFACTS = '   ';
    const info = { outputPath: (...parts) => parts.join('/') };
    expect(artifactPath(info, 'practice-hand', 'table-phone.png')).toBe('practice-hand/table-phone.png');
  });

  it('writes under E2E_ARTIFACTS, absolute or relative to the repo, and creates the folder', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'e2e-art-'));
    made.push(root);
    process.env.E2E_ARTIFACTS = root;
    const absolute = artifactPath(null, 'season-live', 'menu-phone.png');
    expect(absolute).toBe(path.join(root, 'season-live', 'menu-phone.png'));
    expect(existsSync(path.dirname(absolute))).toBe(true);

    const relativeRoot = path.join('test-results', 'artifact-unit');
    made.push(path.resolve(relativeRoot));
    process.env.E2E_ARTIFACTS = relativeRoot;
    const relative = artifactPath(null, 'season-banner', 'peek-phone.png');
    expect(relative).toBe(path.resolve(relativeRoot, 'season-banner', 'peek-phone.png'));
    expect(existsSync(path.dirname(relative))).toBe(true);
    expect(relative.startsWith(FORBIDDEN)).toBe(false);
  });

  it('refuses a segment that could leave the folder', () => {
    expect(() => artifactPath({ outputPath: () => '/tmp/x' }, '..', 'a.png')).toThrow(/single name/);
    expect(() => artifactPath({ outputPath: () => '/tmp/x' }, 'party-door', '../a.png')).toThrow(/single name/);
    expect(() => artifactPath(null, 'party-door', 'a.png')).toThrow(/needs testInfo/);
  });

  it('keeps every e2e spec off a hardcoded machine directory', () => {
    const files = walk(path.resolve('e2e'));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toContain(FORBIDDEN);
    }
    const specs = files.filter((file) => file.endsWith('.spec.js'));
    for (const file of specs) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/mkdirSync/);
    }
  });
});
