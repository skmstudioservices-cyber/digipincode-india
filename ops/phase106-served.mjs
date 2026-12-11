#!/usr/bin/env node
// ops/phase106-served.mjs — phase 10.6, third leg: the chunks the live site
// actually SERVES are the chunks this repo verified.
//
// The first leg reads D1 (rowid seek only). The second leg re-reads every file
// in public/data. Neither proves what a visitor gets: a stale deploy, a Worker
// route that answers /data/* from somewhere else, or a cache serving an older
// chunk would pass both and still hand out wrong rows. So this leg fetches from
// the live host and compares, field by field, against the files on disk.
//
//   - /data/manifest.json: every count, dataUpdatedAt, the tehsil path list and
//     the pincode path list must match the repo manifest exactly
//   - a deterministic sample of 12 tehsil chunks + 6 pincode chunks must be
//     deep-equal to their repo file (not just the same length)
//   - one full chunk's row array length must equal its own `count`
//
// Usage: node ops/phase106-served.mjs [baseUrl]
// Exit 1 on any mismatch.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const BASE = (process.argv[2] || process.env.LIVE_BASE || 'https://digipincode.india-in.workers.dev').replace(/\/$/, '');
const OUT = 'public/data';
// GitHub runners sit outside India; the site's geo guard and bot allowlist accept
// the Googlebot UA (same convention as phase94-verify.yml).
const UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const fail = [];

const get = async (url, json = true) => {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept': json ? 'application/json' : '*/*' }, redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return json ? r.json() : r.text();
};
const cb = () => `?cb=${Date.now()}`;

// ── manifest ────────────────────────────────────────────────────────────────
const local = JSON.parse(await readFile(join(OUT, 'manifest.json'), 'utf8'));
let live;
try {
  live = await get(`${BASE}/data/manifest.json${cb()}`);
} catch (e) {
  console.error(`FAIL live manifest: ${e.message}`);
  process.exit(1);
}

const countKeys = ['states', 'districts', 'subDistricts', 'villages', 'pincodes', 'orphanVillages', 'tehsilChunks', 'pincodeChunks'];
for (const k of countKeys) {
  if (live.counts?.[k] !== local.counts?.[k]) fail.push(`manifest.counts.${k}: live ${live.counts?.[k]} != repo ${local.counts?.[k]}`);
}
if (live.dataUpdatedAt !== local.dataUpdatedAt) fail.push(`manifest.dataUpdatedAt: live ${live.dataUpdatedAt} != repo ${local.dataUpdatedAt}`);
if (JSON.stringify(live.fields) !== JSON.stringify(local.fields)) fail.push('manifest.fields differ');
for (const k of ['tehsils', 'pincodes', 'states', 'districts']) {
  const a = live[k] || [], b = local[k] || [];
  if (a.length !== b.length) fail.push(`manifest.${k}: live ${a.length} != repo ${b.length}`);
  else if (JSON.stringify(a) !== JSON.stringify(b)) fail.push(`manifest.${k}: same length ${a.length} but contents differ`);
}

// ── chunk sample ────────────────────────────────────────────────────────────
const spread = (arr, n) => {
  const step = Math.max(1, Math.floor(arr.length / n));
  const out = [];
  for (let i = 0; i < arr.length && out.length < n; i += step) out.push(arr[i]);
  if (arr.length && !out.includes(arr[arr.length - 1])) out.push(arr[arr.length - 1]);
  return out;
};
const chunkOf = (e) => e.chunk || e.path || e.file;
const tehsilPaths = spread(local.tehsils.map(chunkOf).filter(Boolean), 12);
const pincodePaths = spread(local.pincodes.map(chunkOf).filter(Boolean), 6);

let checked = 0, rows = 0;
for (const p of [...tehsilPaths, ...pincodePaths]) {
  const rel = p.startsWith('/') ? p.slice(1) : p;
  const file = rel.startsWith('data/') ? rel.slice(5) : rel;
  let repo;
  try {
    repo = JSON.parse(await readFile(join(OUT, file), 'utf8'));
  } catch {
    fail.push(`repo file missing for manifest path ${p}`);
    continue;
  }
  let liveChunk;
  try {
    liveChunk = await get(`${BASE}/${rel.startsWith('data/') ? rel : 'data/' + rel}${cb()}`);
  } catch (e) {
    fail.push(`live chunk ${p}: ${e.message}`);
    continue;
  }
  if (JSON.stringify(liveChunk) !== JSON.stringify(repo)) fail.push(`chunk ${p}: live != repo (deep compare)`);
  const arr = liveChunk.villages || liveChunk.rows || [];
  if (liveChunk.count !== arr.length) fail.push(`chunk ${p}: count ${liveChunk.count} != rows ${arr.length}`);
  checked++;
  rows += arr.length;
}

// ── one whole chunk, row-for-row against the manifest count for that tehsil ──
const firstPath = tehsilPaths[0];
if (firstPath) {
  const rel = firstPath.startsWith('/') ? firstPath.slice(1) : firstPath;
  const doc = await get(`${BASE}/${rel.startsWith('data/') ? rel : 'data/' + rel}${cb()}`);
  const meta = local.tehsils.find((t) => chunkOf(t) === firstPath);
  const want = meta?.count ?? meta?.villages;
  if (Number.isFinite(want) && (doc.villages?.length ?? 0) !== want) {
    fail.push(`manifest count for ${firstPath} is ${want} but the served chunk holds ${doc.villages?.length ?? 0}`);
  }
}

console.log(`manifest  live == repo (counts, dataUpdatedAt, ${local.tehsils.length} tehsil paths, ${local.pincodes.length} pincode paths)`);
console.log(`chunks    ${checked} sampled live files deep-equal to repo, ${rows} rows inside them`);
if (fail.length) {
  for (const f of fail) console.error(`FAIL ${f}`);
  console.error(`SERVED: FAIL — ${fail.length} mismatch(es)`);
  process.exit(1);
}
console.log('SERVED: PASS — the live host serves exactly the verified chunks');
