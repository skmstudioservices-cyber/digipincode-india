#!/usr/bin/env node
// ops/d1-export-chunks.mjs
// ---------------------------------------------------------------------------
// Phase 2 (D1 -> JSON migration): READ-ONLY export of pincode-india-db into
// static JSON chunks under public/data/.
//
// Hard rules baked into this file:
//   * SELECT only. No INSERT / UPDATE / DELETE / DDL. Nothing is dropped.
//   * Additive: it writes new files and never removes D1 rows.
//   * Keyset pagination (id > last) so each page reads only its own rows.
//   * Deterministic output: same data in = same bytes out, so a re-run that
//     finds no change produces no git diff.
//
// Run: node ops/d1-export-chunks.mjs          (needs CF creds, see README block)
//      node ops/d1-export-chunks.mjs --selftest   (no network, logic check)
//
// Env: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN
// ---------------------------------------------------------------------------
import { mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

const DB_ID = '74274a3f-9fca-42ec-9fbf-c707ffbc56a4'; // pincode-india-db
const DB_NAME = 'pincode-india-db';
const PAGE = 1000;              // rows per HTTP page
const OUT = 'public/data';      // served at /data/... as a static asset
const V = 1;                    // chunk format version

// Village tuple order (arrays, not objects — smaller payload on mobile)
const VILLAGE_FIELDS = ['name', 'slug', 'pincode', 'population', 'lat', 'lon'];
// Pincode tuple order
const PINCODE_FIELDS = ['pincode', 'office', 'type', 'district', 'taluk', 'lat', 'lon'];

// ---------------------------------------------------------------------------
// SQL layer
// ---------------------------------------------------------------------------
function makeClient(env = process.env) {
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required');
  let rowsRead = 0;
  async function q(sql, params = []) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${DB_ID}/query`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql, params }),
      }
    );
    const body = await res.json();
    if (!body.success) throw new Error(`D1 error: ${JSON.stringify(body.errors)} for ${sql.slice(0, 80)}`);
    const r = body.result[0];
    rowsRead += r?.meta?.rows_read ?? 0;
    return r.results ?? [];
  }
  return { q, rowsRead: () => rowsRead };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const slugOf = (s) => String(s ?? '').trim() || 'unknown';
const chunkName = (st, d, sd) => `${slugOf(st)}--${slugOf(d)}--${slugOf(sd)}.json`;
const nz = (v) => (v === undefined ? null : v);

// ---------------------------------------------------------------------------
// Core export (pure given a `q` function — this is what --selftest exercises)
// ---------------------------------------------------------------------------
export async function exportChunks({ q, outDir = OUT, log = () => {} }) {
  const counts = { states: 0, districts: 0, subDistricts: 0, villages: 0, pincodes: 0 };

  // 1. Hierarchy (small tables — one page each)
  const states = await q('SELECT id, code, name, slug FROM states ORDER BY id');
  const districts = await q('SELECT id, state_id, name, slug FROM districts ORDER BY id');
  const subs = await q('SELECT id, district_id, name, slug FROM sub_districts ORDER BY id');
  counts.states = states.length;
  counts.districts = districts.length;
  counts.subDistricts = subs.length;

  const stateById = new Map(states.map((s) => [s.id, s]));
  const distById = new Map(districts.map((d) => [d.id, d]));
  const subById = new Map(subs.map((s) => [s.id, s]));
  const subChain = (subId) => {
    const sd = subById.get(subId);
    const d = sd ? distById.get(sd.district_id) : null;
    const s = d ? stateById.get(d.state_id) : null;
    return { sd, d, s };
  };

  // 2. Villages — keyset pagination on the INTEGER PRIMARY KEY
  const villagesBySub = new Map(); // subId -> [tuple]
  const orphans = [];
  let lastId = 0;
  for (;;) {
    const page = await q(
      `SELECT id, sub_district_id, name, slug, pincode, population, lat, lon
         FROM villages WHERE id > ? ORDER BY id LIMIT ${PAGE}`,
      [lastId]
    );
    if (!page.length) break;
    for (const r of page) {
      const tuple = [r.name, r.slug, nz(r.pincode), nz(r.population), nz(r.lat), nz(r.lon)];
      const { sd, d, s } = subChain(r.sub_district_id);
      if (!sd || !d || !s) {
        orphans.push([r.id, r.sub_district_id, r.name, r.slug]);
        continue;
      }
      if (!villagesBySub.has(sd.id)) villagesBySub.set(sd.id, []);
      villagesBySub.get(sd.id).push(tuple);
    }
    counts.villages += page.length;
    lastId = page[page.length - 1].id;
    log(`villages: ${counts.villages}`);
  }

  // 3. Pincodes — keyset pagination on the TEXT primary key
  const pinsByState = new Map();
  let lastPin = '';
  // Data timestamp, not a wall clock: keeps manifest.json byte-identical when
  // D1 has not changed, so a re-run produces no commit and no deploy.
  let dataUpdatedAt = null;
  for (;;) {
    const page = await q(
      `SELECT p.pincode, p.office_name, p.office_type, p.state_id, p.district_id, p.taluk, p.lat, p.lon, p.updated_at
         FROM pincodes p WHERE p.pincode > ? ORDER BY p.pincode LIMIT ${PAGE}`,
      [lastPin]
    );
    if (!page.length) break;
    for (const r of page) {
      if (r.updated_at && (dataUpdatedAt === null || r.updated_at > dataUpdatedAt)) dataUpdatedAt = r.updated_at;
      const st = stateById.get(r.state_id);
      const key = st ? st.slug : 'unknown';
      if (!pinsByState.has(key)) pinsByState.set(key, { state: st ?? null, rows: [] });
      const distSlug = distById.get(r.district_id)?.slug ?? null;
      pinsByState.get(key).rows.push([
        r.pincode, nz(r.office_name), nz(r.office_type), distSlug, nz(r.taluk), nz(r.lat), nz(r.lon),
      ]);
    }
    counts.pincodes += page.length;
    lastPin = page[page.length - 1].pincode;
    log(`pincodes: ${counts.pincodes}`);
  }

  // 4. Write chunks — wipe only the generated data dir, never D1
  await rm(join(outDir, 'tehsil'), { recursive: true, force: true });
  await rm(join(outDir, 'pincode'), { recursive: true, force: true });
  await mkdir(join(outDir, 'tehsil'), { recursive: true });
  await mkdir(join(outDir, 'pincode'), { recursive: true });

  // One chunk per sub_district — INCLUDING tehsils that hold no village rows.
  // An empty chunk is what keeps a known tehsil URL off D1 (phase 2.6): the
  // client resolves tehsil/<chunk> and gets an honest "0 villages" file instead
  // of a 404 that would send the request back to the database.
  const tehsilIndex = [];
  let tehsilFiles = 0;
  const allSubIds = [...new Set([...subs.map((s) => s.id), ...villagesBySub.keys()])].sort((a, b) => a - b);
  for (const subId of allSubIds) {
    const rows = villagesBySub.get(subId) ?? [];
    const { sd, d, s } = subChain(subId);
    const name = chunkName(s.slug, d.slug, sd.slug);
    const doc = {
      v: V,
      state: { slug: s.slug, name: s.name, code: s.code },
      district: { slug: d.slug, name: d.name },
      tehsil: { slug: sd.slug, name: sd.name, id: sd.id },
      fields: VILLAGE_FIELDS,
      count: rows.length,
      villages: rows.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    };
    await writeFile(join(outDir, 'tehsil', name), JSON.stringify(doc));
    tehsilFiles++;
    tehsilIndex.push({ id: sd.id, district: d.slug, state: s.slug, slug: sd.slug, name: sd.name, chunk: `tehsil/${name}`, count: rows.length });
  }

  const pincodeIndex = [];
  for (const [stateSlug, { state, rows }] of [...pinsByState.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const name = `${stateSlug}.json`;
    const doc = {
      v: V,
      state: state ? { slug: state.slug, name: state.name, code: state.code } : { slug: 'unknown', name: 'Unknown', code: null },
      fields: PINCODE_FIELDS,
      count: rows.length,
      rows,
    };
    await writeFile(join(outDir, 'pincode', name), JSON.stringify(doc));
    pincodeIndex.push({ state: stateSlug, chunk: `pincode/${name}`, count: rows.length });
  }

  // Orphans are real D1 rows whose parent chain is broken — kept, never dropped
  if (orphans.length) {
    await writeFile(join(outDir, 'tehsil', '_orphans.json'), JSON.stringify({ v: V, fields: ['id', 'sub_district_id', 'name', 'slug'], count: orphans.length, orphans }));
  }

  // 5. Manifest — the only file the client needs up front
  const manifest = {
    v: V,
    source: `d1:${DB_NAME}`,
    databaseId: DB_ID,
    dataUpdatedAt,
    fields: { village: VILLAGE_FIELDS, pincode: PINCODE_FIELDS },
    counts: { ...counts, orphanVillages: orphans.length, tehsilChunks: tehsilFiles, pincodeChunks: pincodeIndex.length },
    states: states.map((s) => ({ slug: s.slug, name: s.name, code: s.code })),
    districts: districts.map((d) => ({ id: d.id, state: stateById.get(d.state_id)?.slug ?? null, slug: d.slug, name: d.name })),
    tehsils: tehsilIndex,
    pincodes: pincodeIndex,
  };
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest));

  return { counts, tehsilFiles, pincodeFiles: pincodeIndex.length, orphanVillages: orphans.length, manifest };
}

// ---------------------------------------------------------------------------
// Self-test: fake SQL rows, no network. Proves rows-in = rows-out + chunk math.
// ---------------------------------------------------------------------------
async function selftest() {
  const states = [{ id: 1, code: 'PB', name: 'Punjab', slug: 'punjab' }];
  const districts = [{ id: 10, state_id: 1, name: 'Ludhiana', slug: 'ludhiana' }];
  const subs = [
    { id: 100, district_id: 10, name: 'Ludhiana East', slug: 'ludhiana-east' },
    // A tehsil with zero village rows: it must still get a chunk (count 0), or the
    // client would fall back to D1 for a URL that is already fully known.
    { id: 101, district_id: 10, name: 'Ludhiana West', slug: 'ludhiana-west' },
  ];
  const villages = [];
  for (let i = 1; i <= 2500; i++) {
    villages.push({ id: i, sub_district_id: 100, name: `Village ${i}`, slug: `village-${i}`, pincode: '141001', population: i, lat: 30.9, lon: 75.8 });
  }
  villages.push({ id: 9999, sub_district_id: 555, name: 'Orphan', slug: 'orphan', pincode: null, population: null, lat: null, lon: null });
  const pins = [];
  for (let i = 0; i < 1200; i++) {
    pins.push({ pincode: String(141001 + i), office_name: `Office ${i}`, office_type: 'BO', state_id: 1, district_id: 10, taluk: 'East', lat: 30.9, lon: 75.8 });
  }
  const fakeQ = async (sql, params = []) => {
    if (/FROM states/.test(sql)) return states;
    if (/FROM districts/.test(sql)) return districts;
    if (/FROM sub_districts/.test(sql)) return subs;
    if (/FROM villages/.test(sql)) {
      const after = params[0] ?? 0;
      return villages.filter((v) => v.id > after).sort((a, b) => a.id - b.id).slice(0, PAGE);
    }
    if (/FROM pincodes/.test(sql)) {
      const after = params[0] ?? '';
      return pins.filter((p) => p.pincode > after).sort((a, b) => (a.pincode < b.pincode ? -1 : 1)).slice(0, PAGE);
    }
    throw new Error('unexpected sql: ' + sql);
  };
  const dir = 'public/data-selftest';
  await rm(dir, { recursive: true, force: true });
  const res = await exportChunks({ q: fakeQ, outDir: dir, log: () => {} });
  const okVillages = res.counts.villages === villages.length;
  const okPins = res.counts.pincodes === pins.length;
  const okOrphans = res.orphanVillages === 1;
  const written = await readdir(join(dir, 'tehsil'));
  const chunk = JSON.parse(await readFile(join(dir, 'tehsil', 'punjab--ludhiana--ludhiana-east.json'), 'utf8'));
  const okChunkRows = chunk.count === 2500;
  const empty = JSON.parse(await readFile(join(dir, 'tehsil', 'punjab--ludhiana--ludhiana-west.json'), 'utf8'));
  const okEmptyChunk = empty.count === 0 && empty.villages.length === 0;
  await rm(dir, { recursive: true, force: true });
  const pass = okVillages && okPins && okOrphans && okChunkRows && okEmptyChunk && written.length === 3;
  console.log(JSON.stringify({ selftest: pass ? 'PASS' : 'FAIL', okVillages, okPins, okOrphans, okChunkRows, okEmptyChunk, files: written }, null, 1));
  if (!pass) process.exit(1);
}

// ---------------------------------------------------------------------------
if (process.argv.includes('--selftest')) {
  await selftest();
} else {
  const client = makeClient();
  const res = await exportChunks({ q: client.q, log: (m) => process.stderr.write(m + '\n') });
  const report = {
    ok: true,
    database: DB_NAME,
    generatedAt: new Date().toISOString(),
    dataUpdatedAt: res.manifest.dataUpdatedAt,
    counts: res.counts,
    tehsilChunks: res.tehsilFiles,
    pincodeChunks: res.pincodeFiles,
    orphanVillages: res.orphanVillages,
    rowsRead: client.rowsRead(),
  };
  await writeFile('ops/last-export.json', JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report));
}
