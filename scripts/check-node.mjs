#!/usr/bin/env node
// Phase 6.3 — Node version pin (11 Dec 2026).
// Astro 7.5.0 declares engines.node ">=22.23.4" and engines.npm ">=9.6.5"
// (verified against registry.npmjs.org). This guard runs as `prebuild`, so a
// build on an older Node fails loudly here instead of half-succeeding in Astro.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
const want = pkg.engines?.node ?? '>=22.23.4';

const cmp = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
};

export function satisfiesNode(current, range = want) {
  const m = /^>=\s*(\d+\.\d+\.\d+)$/.exec(range.trim());
  if (!m) throw new Error(`unsupported engines.node range: ${range}`);
  return cmp(current, m[1]) >= 0;
}

const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isMain && !satisfiesNode(process.versions.node)) {
  console.error(
    `✗ Node ${process.versions.node} is below the pinned ${want} required by Astro 7.5.0.\n` +
      `  Use the version in .nvmrc (22.23.4): nvm use`
  );
  process.exit(1);
} else if (isMain) {
  console.log(`✓ Node ${process.versions.node} satisfies engines.node ${want}`);
}
