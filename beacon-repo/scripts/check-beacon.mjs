#!/usr/bin/env node
// Fails the build if the beacon drifts from its own contract.
import { readFileSync } from 'node:fs';
const js = readFileSync(new URL('../beacon.js', import.meta.url), 'utf8');
const ver = Number(readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim());
const need = ['site','path','ref','event','dwell','scroll','kw','sid','v'];
const missing = need.filter(f => !new RegExp(`\\b${f}:`).test(js));
const checks = [
  ['fields', missing.length === 0, missing.join(',') || 'all present'],
  ['version-in-file', new RegExp(`var VERSION = ${ver};`).test(js), `VERSION file = ${ver}`],
  ['dnt', /doNotTrack/.test(js), 'DNT respected'],
  ['size', js.length < 4096, `${js.length} bytes`],
  // Strip block and line comments first: the header cites the repo URL, which is
  // not a network call. Only live code may reference a host, and only ours.
  ['no-third-party', !/https?:\/\/(?!skm-analytics)/.test(js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')), 'only the collector URL in live code'],
];
let bad = 0;
for (const [id, ok, detail] of checks) { if (!ok) bad++; console.log(`${ok ? '✓' : '✗'} ${id} — ${detail}`); }
if (bad) { console.error(`\n✗ beacon check failed: ${bad}`); process.exit(1); }
console.log('\n✓ beacon green');
