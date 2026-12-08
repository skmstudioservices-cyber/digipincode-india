#!/usr/bin/env node
// ops/verify-chunks.mjs — independent verification of the JSON chunks.
// Method 2: re-reads the files on disk (not the exporter's in-memory counters)
// and proves rows-in-D1 == rows-in-chunks.
//
// Usage: node ops/verify-chunks.mjs <villagesInD1> <pincodesInD1> [--json]
// Exit 1 on any mismatch.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const OUT = 'public/data';
const wantVillages = Number(process.argv[2]);
const wantPincodes = Number(process.argv[3]);
const asJson = process.argv.includes('--json');

if (!Number.isFinite(wantVillages) || !Number.isFinite(wantPincodes)) {
  console.error('usage: node ops/verify-chunks.mjs <villagesInD1> <pincodesInD1>');
  process.exit(2);
}

const fail = [];
const sumDir = async (dir, field) => {
  let files = 0;
  let rows = 0;
  for (const f of await readdir(join(OUT, dir))) {
    if (!f.endsWith('.json') || f === '_orphans.json') continue;
    files++;
    const doc = JSON.parse(await readFile(join(OUT, dir, f), 'utf8'));
    const arr = doc[field];
    if (!Array.isArray(arr)) { fail.push(`${dir}/${f}: missing ${field}`); continue; }
    if (doc.count !== arr.length) fail.push(`${dir}/${f}: count ${doc.count} != rows ${arr.length}`);
    rows += arr.length;
  }
  return { files, rows };
};

const tehsil = await sumDir('tehsil', 'villages');
const pincode = await sumDir('pincode', 'rows');

// _orphans.json holds real D1 rows whose parent chain is broken — counted, never dropped
let orphanRows = 0;
try {
  const o = JSON.parse(await readFile(join(OUT, 'tehsil', '_orphans.json'), 'utf8'));
  orphanRows = o.count ?? o.orphans?.length ?? 0;
  if (orphanRows !== (o.orphans?.length ?? 0)) fail.push('_orphans.json: count != rows');
} catch { /* no orphans file = zero orphans */ }

const manifest = JSON.parse(await readFile(join(OUT, 'manifest.json'), 'utf8'));

if (tehsil.rows + orphanRows !== wantVillages) {
  fail.push(`villages: D1 ${wantVillages} != chunks ${tehsil.rows} + orphans ${orphanRows}`);
}
if (pincode.rows !== wantPincodes) {
  fail.push(`pincodes: D1 ${wantPincodes} != chunks ${pincode.rows}`);
}
if (manifest.counts.villages !== wantVillages) fail.push(`manifest villages ${manifest.counts.villages} != D1 ${wantVillages}`);
if (manifest.counts.pincodes !== wantPincodes) fail.push(`manifest pincodes ${manifest.counts.pincodes} != D1 ${wantPincodes}`);
if (manifest.tehsils.length !== tehsil.files) {
  fail.push(`manifest tehsils ${manifest.tehsils.length} != tehsil files ${tehsil.files}`);
}

const report = {
  ok: fail.length === 0,
  villagesInD1: wantVillages,
  villagesInChunks: tehsil.rows,
  orphanVillages: orphanRows,
  pincodesInD1: wantPincodes,
  pincodesInChunks: pincode.rows,
  tehsilFiles: tehsil.files,
  pincodeFiles: pincode.files,
  failures: fail,
};

if (asJson) console.log(JSON.stringify(report));
else {
  console.log(`villages  D1 ${wantVillages}  chunks ${tehsil.rows}  orphans ${orphanRows}`);
  console.log(`pincodes  D1 ${wantPincodes}  chunks ${pincode.rows}`);
  console.log(`files     tehsil ${tehsil.files}  pincode ${pincode.files}`);
  console.log(report.ok ? 'VERIFY: PASS — rows in = rows out' : 'VERIFY: FAIL\n - ' + fail.join('\n - '));
}
process.exit(report.ok ? 0 : 1);
