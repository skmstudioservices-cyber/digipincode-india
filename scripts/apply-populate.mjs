#!/usr/bin/env node
// Applies D1 seed SQL files (from the d1-data-v1 release asset, unzipped into populate/)
// in manifest order. Tracks applied files in a `seed_applied` table so daily re-runs
// (D1 free tier = ~100k row writes/day per database) continue where they left off.
// Target DB: pincode-india-db (apac location hint — closest available region to India).
// Usage: node scripts/apply-populate.mjs [max_rows_to_write_this_run]   (default 90000)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const maxRows = parseInt(process.argv[2] || '90000', 10);
const DB = process.env.D1_DB || 'pincode-india-db';
const dir = 'populate';
const manifest = JSON.parse(fs.readFileSync(`${dir}/manifest.json`, 'utf8'));
const tables = ['states', 'districts', 'sub_districts', 'pincodes', 'villages'];

function run(args) {
  return execFileSync('npx', ['wrangler', 'd1', 'execute', DB, '--remote', '--json', ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function parseJsonOut(out) {
  const start = out.indexOf('[');
  const end = out.lastIndexOf(']');
  if (start < 0 || end < 0) throw new Error('no JSON in wrangler output: ' + out.slice(0, 300));
  return JSON.parse(out.slice(start, end + 1));
}

// 10 Dec 2026 — COUNT(*) over `villages` (384,479) plus the other four tables read
// 409,110 rows: 8.2% of the 5M/day cap, for five numbers. D1 bills rows scanned, not
// rows returned, so a full count of a 384k-row table is the most expensive thing this
// repo does. MAX(rowid) is one index seek (5 rows in total) and equals the row count
// while rowids are dense — which they are here: bulk-loaded once, never deleted.
// A true COUNT(*) is allowed only in a deliberate audit run with VERIFY_COUNTS=1, and
// it must be named as such in the run log. See docs/D1-CHEAP-HEALTH-CHECKS.md.
function count(table) {
  const sql = process.env.VERIFY_COUNTS === '1'
    ? `SELECT COUNT(*) AS n FROM ${table}`
    : `SELECT MAX(rowid) AS n FROM ${table}`;
  const j = parseJsonOut(run(['--command', sql]));
  return Number(j[0]?.results?.[0]?.n ?? 0);
}

// 1. tracking table
run(['--command', 'CREATE TABLE IF NOT EXISTS seed_applied (file TEXT PRIMARY KEY, rows INTEGER, applied_at TEXT DEFAULT (datetime(\'now\')))']);

// 2. already-applied files
const appliedSet = new Set(
  parseJsonOut(run(['--command', 'SELECT file FROM seed_applied']))[0]?.results?.map((r) => r.file) ?? []
);

let budget = maxRows;
let applied = 0;
let stoppedAt = null;

// 10 Dec 2026 — early exit. The seed finished long ago: this run wrote 0 rows and
// still paid for the five counts below. Check the manifest against seed_applied
// first and stop before spending anything, while keeping the resume path intact for
// the day the seed is extended.
if (manifest.files.every((f) => appliedSet.has(f.file))) {
  console.log('All seed files already applied — nothing to write. Skipping the row-count confirmation; re-run with VERIFY_COUNTS=1 to force a full count.');
  process.exit(0);
}
for (const f of manifest.files) {
  if (appliedSet.has(f.file)) continue;
  if (f.rows > budget) { stoppedAt = f; break; }
  process.stdout.write(`Applying ${f.file} (${f.table}, ${f.rows} rows)... `);
  run(['--file', `${dir}/${f.file}`]);
  run(['--command', `INSERT OR IGNORE INTO seed_applied (file, rows) VALUES ('${f.file}', ${f.rows})`]);
  console.log('ok');
  applied += f.rows;
  budget -= f.rows;
}

console.log(`Wrote ${applied} rows across files this run (daily write limit guard: ${maxRows}). Target DB: ${DB}`);
if (stoppedAt) console.log(`Stopped before ${stoppedAt.file} — re-run after the UTC daily reset to continue.`);
if (applied === 0 && !stoppedAt) console.log('All seed files applied. You can remove the d1-apply schedule now.');

const counts = {};
for (const t of tables) counts[t] = count(t);
console.log('Current rows:', JSON.stringify(counts));
