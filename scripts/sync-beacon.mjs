#!/usr/bin/env node
// One source, one generated copy. beacon-repo/beacon.js is the file a human edits;
// analytics-worker/src/beacon-src.js is what the worker serves at /beacon.js.
// Run this after editing the beacon. Preflight fails if the two drift apart.
import { readFileSync, writeFileSync } from 'node:fs';
const src = readFileSync(new URL('../beacon-repo/beacon.js', import.meta.url), 'utf8');
const esc = src.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
const out = `// GENERATED — do not edit. Source: beacon-repo/beacon.js (scripts/sync-beacon.mjs).\n// Served by this worker at /beacon.js so every site can load one file.\nexport const BEACON_SRC = \`${esc}\`;\n`;
writeFileSync(new URL('../analytics-worker/src/beacon-src.js', import.meta.url), out);
console.log(`synced beacon (${src.length} bytes)`);
