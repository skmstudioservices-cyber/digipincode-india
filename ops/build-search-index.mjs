#!/usr/bin/env node
// ops/build-search-index.mjs — phase 2.5
//
// Builds the /search index from the committed JSON chunks in public/data.
// NO network, NO D1. Input: public/data/manifest.json, public/data/tehsil/*.json,
// public/data/pincode/*.json. Output: public/data/search/*.json.
//
// Why: /search ran `LIKE '%q%'` over villages + pincodes — ≈404,000 D1 rows per
// search (docs/D1-READ-PATHS.md row 7), the single largest read path on the site.
// Every query this index answers costs ZERO D1 rows.
//
// Layout
//   places-<xy>.json   37 states + 805 districts + 4,203 tehsils, sharded on the
//                      first 2 characters of the name (~1-2 KB each)
//   p-<xy>.json        19,586 pincodes, sharded on the first 2 digits
//   v-<xy>.json        384,479 villages, sharded on the first 2 characters of the
//                      name; any bucket over SPLIT_ABOVE rows is re-split to 3
//   prefixes.json      the tehsil URL prefixes + display labels, stored ONCE.
//                      Inlining them per shard cost 25 MB of duplication.
//
// Deterministic: same chunks in -> byte-identical files out, so a re-run on
// unchanged data produces no commit and no deploy.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.argv[2] || '.';
const DATA = join(ROOT, 'public/data');
const OUT = join(DATA, 'search');
const P = 'india-IN';
const SPLIT_ABOVE = 3000;

const stateUrl = (s) => `/${P}-state-${s}/`;
const districtUrl = (s, d) => `/${P}-state-${s}-district-${d}/`;
const subUrl = (s, d, t) => `/${P}-state-${s}-district-${d}-subdistrict-${t}-tehsil-${t}/`;

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const k2 = (s) => { const n = norm(s); return n.length >= 2 ? n.slice(0, 2) : n.padEnd(2, '_'); };
const kn = (s, n) => { const t = norm(s); return t.length >= n ? t.slice(0, n) : t.padEnd(n, '_'); };

function main() {
  mkdirSync(OUT, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(DATA, 'manifest.json'), 'utf8'));

  // ---- tehsil prefixes, stored once --------------------------------------
  const prefixList = [];            // [urlPrefix, "Tehsil, District, State"]
  const tehsilPlaces = [];          // { name, url, label } — the tehsil page itself
  const prefixIdx = new Map();
  const addPrefix = (url, label) => {
    if (!prefixIdx.has(url)) { prefixIdx.set(url, prefixList.length); prefixList.push([url, label]); }
    return prefixIdx.get(url);
  };

  // ---- villages ----------------------------------------------------------
  const tehsilDir = join(DATA, 'tehsil');
  const vsh = new Map();
  let vTotal = 0;
  for (const f of readdirSync(tehsilDir).sort()) {
    if (!f.endsWith('.json')) continue;
    const c = JSON.parse(readFileSync(join(tehsilDir, f), 'utf8'));
    if (!c.villages || !c.villages.length) continue;
    tehsilPlaces.push({
      name: c.tehsil.name,
      url: subUrl(c.state.slug, c.district.slug, c.tehsil.slug),
      label: `${c.tehsil.name}, ${c.district.name}, ${c.state.name}`,
    });
    const pi = addPrefix(
      `/${P}-state-${c.state.slug}-district-${c.district.slug}-subdistrict-${c.tehsil.slug}-tehsil-${c.tehsil.slug}-village-`,
      `${c.tehsil.name}, ${c.district.name}, ${c.state.name}`
    );
    const fi = (n) => c.fields.indexOf(n);
    const iName = fi('name'), iSlug = fi('slug'), iPin = fi('pincode');
    for (const row of c.villages) {
      const name = row[iName];
      if (!name) continue;
      const k = k2(name);
      if (!vsh.has(k)) vsh.set(k, []);
      // [name, slug, pincode, prefixIdx]
      vsh.get(k).push([name, row[iSlug], iPin >= 0 ? row[iPin] : null, pi]);
      vTotal++;
    }
  }

  // ---- villages: word-prefix shards (phase 3) -----------------------------
  // The v- shards are keyed on the FIRST word of a name, so a query carrying a
  // later word ("ludhiana" -> "New Ludhiana") missed the shard and fell through
  // to a `LIKE '%q%'` scan over all 384,479 villages — the last big D1 read path
  // on the site. These shards key each village by the first two characters of
  // every later word as well, so the same query is answered by one small static
  // file and the D1 fallback is never reached. Additive: no v- file changes.
  const wsh = new Map();
  let wTotal = 0;
  for (const [, rows] of vsh) {
    for (const r of rows) {
      const parts = String(r[0]).toLowerCase().split(/[^a-z0-9]+/);
      const own = k2(r[0]);
      const seen = new Set();
      // i starts at 1 on the UNFILTERED split: the first element is the name's
      // first word, which the v- shard already covers. Filtering before the
      // index would skip a real later word in names like "J.G.Khandrika".
      for (let i = 1; i < parts.length; i++) {
        const word = parts[i];
        if (word.length < 3) continue;
        const wk = word.slice(0, 2);
        if (wk === own || seen.has(wk)) continue;
        seen.add(wk);
        if (!wsh.has(wk)) wsh.set(wk, []);
        wsh.get(wk).push({ w: word, r });
        wTotal++;
      }
    }
  }

  const writeShard = (prefix, key, rows) => {
    writeFileSync(join(OUT, `${prefix}${key}.json`), JSON.stringify({ v: 1, k: `${prefix}${key}`, count: rows.length, rows }));
    return rows.length;
  };

  // A 2-char bucket that is still too heavy is split at a FIXED deeper depth,
  // chosen per bucket so that no file exceeds SPLIT_ABOVE rows. The depth is
  // published in index.json, so the reader knows exactly how many characters a
  // query must carry before a file can be picked. Splitting sub-buckets at
  // different depths would make that lookup ambiguous.
  const MAX_DEPTH = 6;
  const depth = {};
  let vFiles = 0;
  const groupsAt = (rows, d) => {
    const m = new Map();
    for (const r of rows) {
      const kk = kn(r[0], d);
      if (!m.has(kk)) m.set(kk, []);
      m.get(kk).push(r);
    }
    return m;
  };
  const pickDepth = (rows) => {
    if (rows.length <= SPLIT_ABOVE) return 2;
    for (let d = 3; d <= MAX_DEPTH; d++) {
      let mx = 0;
      for (const [, rr] of groupsAt(rows, d)) mx = Math.max(mx, rr.length);
      if (mx <= SPLIT_ABOVE) return d;
    }
    return MAX_DEPTH;
  };
  for (const [k, rows] of [...vsh.entries()].sort()) {
    const d = pickDepth(rows);
    if (d === 2) { writeShard('v-', k, rows); vFiles++; continue; }
    for (const [kk, rr] of [...groupsAt(rows, d).entries()].sort()) { writeShard('v-', kk, rr); vFiles++; }
    depth[k] = d;
  }

  // Word-prefix shards use the same split rule, but grouped on the WORD rather
  // than the whole name, so the reader gets the depth for the bucket it asked for.
  const groupsAtWord = (rows, d) => {
    const m = new Map();
    for (const x of rows) {
      const kk = kn(x.w, d);
      if (!m.has(kk)) m.set(kk, []);
      m.get(kk).push(x);
    }
    return m;
  };
  const pickDepthWord = (rows) => {
    if (rows.length <= SPLIT_ABOVE) return 2;
    for (let d = 3; d <= MAX_DEPTH; d++) {
      let mx = 0;
      for (const [, rr] of groupsAtWord(rows, d)) mx = Math.max(mx, rr.length);
      if (mx <= SPLIT_ABOVE) return d;
    }
    return MAX_DEPTH;
  };
  const wordDepth = {};
  let wFiles = 0;
  for (const [k, rows] of [...wsh.entries()].sort()) {
    const d = pickDepthWord(rows);
    if (d === 2) { writeShard('w-', k, rows.map((x) => x.r)); wFiles++; continue; }
    for (const [kk, rr] of [...groupsAtWord(rows, d).entries()].sort()) {
      writeShard('w-', kk, rr.map((x) => x.r));
      wFiles++;
    }
    wordDepth[k] = d;
  }

  // ---- places: states, districts, tehsils --------------------------------
  const psh = new Map();
  const addPlace = (kind, name, url, label) => {
    const k = k2(name);
    if (!psh.has(k)) psh.set(k, []);
    psh.get(k).push([kind, name, url, label]);
  };
  for (const st of manifest.states) addPlace('state', st.name, stateUrl(st.slug), st.name);
  for (const d of manifest.districts) {
    const sn = (manifest.states.find((s) => s.slug === d.state) || {}).name || '';
    addPlace('district', d.name, districtUrl(d.state, d.slug), `${d.name}, ${sn}`);
  }
  for (const t of tehsilPlaces) addPlace('tehsil', t.name, t.url, t.label);
  let pFiles = 0;
  for (const [k, rows] of [...psh.entries()].sort()) { writeShard('places-', k, rows); pFiles++; }

  // ---- pincodes ----------------------------------------------------------
  const pinDir = join(DATA, 'pincode');
  const pinsh = new Map();
  let pinTotal = 0;
  for (const f of readdirSync(pinDir).sort()) {
    if (!f.endsWith('.json')) continue;
    const c = JSON.parse(readFileSync(join(pinDir, f), 'utf8'));
    if (!c.rows || !c.rows.length) continue;
    const fi = (n) => c.fields.indexOf(n);
    const iPin = fi('pincode'), iOff = fi('office'), iDist = fi('district'), iTal = fi('taluk');
    for (const row of c.rows) {
      const pin = row[iPin];
      if (!pin) continue;
      const k = k2(pin);
      if (!pinsh.has(k)) pinsh.set(k, []);
      // [pincode, office, districtSlug, stateSlug, taluk]
      pinsh.get(k).push([pin, row[iOff] || '', row[iDist] || '', c.state.slug, row[iTal] || null]);
      pinTotal++;
    }
  }
  let pinFiles = 0;
  for (const [k, rows] of [...pinsh.entries()].sort()) { writeShard('p-', k, rows); pinFiles++; }

  // Prefix table, sharded by index range. A reader that has matches only needs
  // the one small shard its prefixIdx values fall into, so the Worker never
  // parses the whole 590 KB table on a request.
  const PREFIX_SHARD = 600;
  let prefixFiles = 0;
  for (let i = 0; i < prefixList.length; i += PREFIX_SHARD) {
    writeFileSync(join(OUT, `prefixes-${Math.floor(i / PREFIX_SHARD)}.json`), JSON.stringify({
      v: 1, kind: 'tehsil-prefixes', base: i, rows: prefixList.slice(i, i + PREFIX_SHARD),
    }));
    prefixFiles++;
  }

  writeFileSync(join(OUT, 'index.json'), JSON.stringify({
    v: 1,
    kind: 'search-index',
    dataUpdatedAt: manifest.dataUpdatedAt,
    counts: { villages: vTotal, villageWordPostings: wTotal, places: [...psh.values()].reduce((a, r) => a + r.length, 0), pincodes: pinTotal, tehsilPrefixes: prefixList.length },
    shards: { villages: vFiles, villageWords: wFiles, places: pFiles, pincodes: pinFiles, prefixes: prefixFiles },
    prefixShardSize: PREFIX_SHARD,
    // 2-char village buckets that need more characters before a file can be picked
    depth,
    // same rule for the word-prefix buckets (w-<xy>.json)
    wordDepth,
    shape: {
      village: ['name', 'slug', 'pincode', 'prefixIdx'],
      villageWord: ['name', 'slug', 'pincode', 'prefixIdx'],
      place: ['kind', 'name', 'url', 'label'],
      pincode: ['pincode', 'office', 'districtSlug', 'stateSlug', 'taluk'],
    },
    covers: ['state', 'district', 'tehsil', 'pincode', 'village-name', 'village-name-any-word'],
  }));

  console.log(JSON.stringify({
    ok: true, villages: vTotal, pincodes: pinTotal,
    villageShards: vFiles, villageWordShards: wFiles, placeShards: pFiles, pincodeShards: pinFiles,
    prefixShards: prefixFiles, tehsilPrefixes: prefixList.length,
  }));
}

main();
