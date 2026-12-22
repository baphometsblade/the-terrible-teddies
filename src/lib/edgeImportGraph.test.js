import { readFileSync, existsSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const ENTRY = resolve(ROOT, 'supabase/functions/verify-house-reward/index.ts');
const LOCAL_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json']);

function specifiers(text) {
  const found = [];
  const from = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  let match = from.exec(text);
  while (match) {
    found.push(match[1]);
    match = from.exec(text);
  }
  return found;
}

function isExternal(spec) {
  return /^(https?:|npm:|jsr:|node:|deno:|data:)/.test(spec);
}

function resolveLocal(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec);
  const candidates = extname(base) ? [base] : [
    `${base}.js`, `${base}.ts`, `${base}.tsx`, `${base}.jsx`, `${base}.mjs`,
    resolve(base, 'index.js'), resolve(base, 'index.ts'),
  ];
  return candidates.find((path) => existsSync(path)) || null;
}

describe('verify-house-reward import graph', () => {
  it('uses relative paths ending in .js, which Deno can load', () => {
    const seen = new Set();
    const bad = [];
    const walk = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = readFileSync(file, 'utf8');
      for (const spec of specifiers(text)) {
        if (spec.startsWith('@/')) bad.push(`${file} imports ${spec}`);
        if (spec.startsWith('.') && !LOCAL_EXT.has(extname(spec))) {
          bad.push(`${file} imports ${spec} without an extension`);
        }
        if (isExternal(spec) || spec.startsWith('@/') || !spec.startsWith('.')) continue;
        const next = resolveLocal(file, spec);
        if (!next) bad.push(`${file} imports ${spec}, which does not resolve`);
        else walk(next);
      }
    };
    walk(ENTRY);
    expect(bad).toEqual([]);
    expect(seen.size).toBeGreaterThan(5);
  });
});
