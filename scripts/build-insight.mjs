#!/usr/bin/env node
// Phase 8.4 (11 Dec 2026) — "insight text per state and district".
//
// WHAT THIS DOES
// Reads the static phase-2 JSON chunks already committed under public/data/
// (one file per tehsil + one per state) and computes, ONCE, the numbers that
// make a state or district page say something a reader cannot get from the
// card lists: how deep the directory goes, where the villages actually sit,
// and what the post-office mix means.
//
// Writes src/data/insight.json, which is imported at build time and therefore
// costs ZERO D1 reads at request time. This is the whole point of the phase:
// insight without a query.
//
// HONESTY RULE
// Only counts that exist in the data are emitted. `population` is NULL for
// every village in this dataset (checked: villages.population, all rows null),
// so this file carries NO population figure and the pages make no claim about
// people. Nothing here is estimated, rounded up or invented.
//
// Run: node scripts/build-insight.mjs
// Output is deterministic for a given input — re-running produces the same file.

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'public', 'data');
const outPath = join(root, 'src', 'data', 'insight.json');

const manifest = JSON.parse(readFileSync(join(dataDir, 'manifest.json'), 'utf8'));
const dataUpdatedAt = manifest.dataUpdatedAt;

// ---- district + tehsil skeleton from the manifest (no chunk read needed) ----
const districts = new Map(); // "state--district" -> { state, slug, tehsils: [] }
const tehsilOf = new Map();  // "state--district--tehsil" -> district key
for (const d of manifest.districts) {
  districts.set(`${d.state}--${d.slug}`, { state: d.state, slug: d.slug, tehsils: [] });
}
for (const t of manifest.tehsils) {
  const key = `${t.state}--${t.district}`;
  const rec = districts.get(key);
  if (rec) rec.tehsils.push(t.slug);
  tehsilOf.set(`${t.state}--${t.district}--${t.slug}`, key);
}

// ---- village counts per district, from the tehsil chunks ----
const perDistrict = new Map(); // key -> { v, withPin }
for (const key of districts.keys()) perDistrict.set(key, { v: 0, withPin: 0, bigT: '', bigTV: 0, smallT: '', smallTV: Infinity });

const files = readdirSync(join(dataDir, 'tehsil')).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
for (const f of files) {
  const stem = f.replace(/\.json$/, '');
  const dKey = tehsilOf.get(stem);
  if (!dKey) continue;
  const chunk = JSON.parse(readFileSync(join(dataDir, 'tehsil', f), 'utf8'));
  const rows = chunk.villages || [];
  const rec = perDistrict.get(dKey);
  rec.v += rows.length;
  for (const r of rows) if (r[2]) rec.withPin += 1;
  const tSlug = stem.slice(dKey.length + 2);
  if (rows.length > rec.bigTV) { rec.bigTV = rows.length; rec.bigT = tSlug; }
  if (rows.length < rec.smallTV) { rec.smallTV = rows.length; rec.smallT = tSlug; }
}

// ---- pincode counts per district, from the state pincode chunks ----
const pincodeFiles = readdirSync(join(dataDir, 'pincode')).filter((f) => f.endsWith('.json'));
const statePin = new Map(); // state -> { p, bo, po, ho }
const districtPin = new Map(); // "state--district" -> { p, bo, po, ho }
for (const f of pincodeFiles) {
  const stateSlug = f.replace(/\.json$/, '');
  const chunk = JSON.parse(readFileSync(join(dataDir, 'pincode', f), 'utf8'));
  const s = statePin.get(stateSlug) || { p: 0, bo: 0, po: 0, ho: 0 };
  for (const r of chunk.rows || []) {
    const dSlug = r[3];
    const type = String(r[2] || '').toUpperCase();
    s.p += 1;
    if (type === 'BO') s.bo += 1; else if (type === 'HO') s.ho += 1; else if (type) s.po += 1;
    if (!dSlug) continue;
    const dKey = `${stateSlug}--${dSlug}`;
    const d = districtPin.get(dKey) || { p: 0, bo: 0, po: 0, ho: 0 };
    d.p += 1;
    if (type === 'BO') d.bo += 1; else if (type === 'HO') d.ho += 1; else if (type) d.po += 1;
    districtPin.set(dKey, d);
  }
  statePin.set(stateSlug, s);
}

// ---- assemble ----
const out = { v: 1, generated: '2026-12-11', dataUpdatedAt, source: 'public/data chunks (phase 2 D1 export)', states: {}, districts: {} };
const stateAgg = new Map(); // state -> running totals + extremes

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);

for (const [key, rec] of districts) {
  const [stateSlug, dSlug] = key.split('--');
  const pin = districtPin.get(key) || { p: 0, bo: 0, po: 0, ho: 0 };
  const t = rec.tehsils.length;
  const villages = perDistrict.get(key).v;
  const withPin = perDistrict.get(key).withPin;
  out.districts[key] = {
    t,
    v: villages,
    p: pin.p,
    bo: pin.bo,
    po: pin.po,
    ho: pin.ho,
    vpt: t > 0 ? Math.round(villages / t) : 0,
    vp: pct(withPin, villages),
    bt: perDistrict.get(key).bigT,
    btv: perDistrict.get(key).bigTV,
    st: perDistrict.get(key).smallT,
    stv: perDistrict.get(key).smallTV === Infinity ? 0 : perDistrict.get(key).smallTV,
  };

  const s = stateAgg.get(stateSlug) || { d: 0, t: 0, v: 0, withPin: 0, p: 0, bo: 0, po: 0, ho: 0, bigD: '', bigDV: -1, mostTD: '', mostTDN: -1, emptyD: 0 };
  s.d += 1;
  s.t += t;
  s.v += villages;
  s.withPin += withPin;
  s.p += pin.p;
  s.bo += pin.bo; s.po += pin.po; s.ho += pin.ho;
  if (villages > s.bigDV) { s.bigDV = villages; s.bigD = dSlug; }
  if (t > s.mostTDN) { s.mostTDN = t; s.mostTD = dSlug; }
  if (villages === 0) s.emptyD += 1;
  stateAgg.set(stateSlug, s);
}

for (const [stateSlug, s] of stateAgg) {
  out.states[stateSlug] = {
    d: s.d,
    t: s.t,
    v: s.v,
    p: s.p,
    bo: s.bo, po: s.po, ho: s.ho,
    vpt: s.t > 0 ? Math.round(s.v / s.t) : 0,
    tpd: s.d > 0 ? Math.round((s.t / s.d) * 10) / 10 : 0,
    vp: pct(s.withPin, s.v),
    bd: s.bigD,
    bdv: Math.max(s.bigDV, 0),
    bdp: pct(Math.max(s.bigDV, 0), s.v),
    mtd: s.mostTD,
    mtdn: Math.max(s.mostTDN, 0),
    empty: s.emptyD,
  };
}

writeFileSync(outPath, JSON.stringify(out) + '\n');

const ds = Object.keys(out.districts).length;
const ss = Object.keys(out.states).length;
const totalV = Object.values(out.districts).reduce((a, d) => a + d.v, 0);
const totalP = Object.values(out.districts).reduce((a, d) => a + d.p, 0);
console.log(`insight.json written: ${ss} states, ${ds} districts, ${totalV} villages, ${totalP} pincodes`);
console.log(`sample: ${JSON.stringify(out.states.maharashtra)}`);
console.log(`sample: ${JSON.stringify(out.districts['maharashtra--pune'])}`);
