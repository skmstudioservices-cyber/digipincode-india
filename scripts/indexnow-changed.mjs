#!/usr/bin/env node
// scripts/indexnow-changed.mjs — CHANGED-ONLY IndexNow submission (WORK-7).
//
// Why: the old daily job picked a sitemap part by day-of-year and submitted its
// first 500 URLs without checking whether anything changed, and the Sunday bulk
// job submitted every sitemap URL. The owner's rule is changed-only.
//
// How "changed" is decided: the sitemap <lastmod> is "today" for every URL (so it
// cannot be used), and url_index has no timestamp. So we keep a snapshot of the
// URL set — 8-byte sha256 fingerprints, sorted — in the existing D1 `meta` table
// under two keys (no schema change, 2 rows read + 2 rows written per run):
//   indexnow_state_v1        -> JSON {schema, generated_at, count, digest, pending}
//   indexnow_state_v1_hashes -> base64 of the sorted 8-byte fingerprints
// A URL is "new" when its fingerprint is not in the previous snapshot. Removed
// URLs are logged as tombstones (IndexNow has no delete call). Nothing is ever
// submitted on the first run: that run only writes the baseline.
//
// Env: SLICE (max URLs submitted per run, default 200), DRY_RUN=1 (plan only,
// no submit, no state write), CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID (D1),
// D1_DATABASE_ID (optional override).
//
// Self-test (no network): node scripts/indexnow-changed.mjs --selftest

import crypto from 'node:crypto';

const KEY = 'e26fc0fb7d7041ab8426b5cb01418673';
const HOST_URL = 'https://digipincode.india-in.workers.dev';
const HOST = 'digipincode.india-in.workers.dev';
const UA = 'digipincode-indexnow/1.0 (+https://digipincode.india-in.workers.dev/)';
const SLICE = Math.max(1, parseInt(process.env.SLICE || '200', 10));
const DRY = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const CF_TOKEN = process.env.CLOUDFLARE_API_TOKEN || '';
const CF_ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID || '';
const D1_ID = process.env.D1_DATABASE_ID || '74274a3f-9fca-42ec-9fbf-c707ffbc56a4';
const STATE_KEY = 'indexnow_state_v1';
const HASHES_KEY = 'indexnow_state_v1_hashes';
const MAX_PENDING = 5000;

export function fp(url) {
  return crypto.createHash('sha256').update(url).digest().subarray(0, 8);
}

// Pure: given the current URL list and the previous fingerprint blob, say what is new.
export function diffUrls(urls, prevBlobB64) {
  const prev = new Set();
  if (prevBlobB64) {
    const buf = Buffer.from(prevBlobB64, 'base64');
    for (let i = 0; i + 8 <= buf.length; i += 8) prev.add(buf.subarray(i, i + 8).toString('hex'));
  }
  const fresh = [];
  const nowHex = new Set();
  for (const u of urls) {
    const h = fp(u).toString('hex');
    nowHex.add(h);
    if (!prev.has(h)) fresh.push(u);
  }
  let removed = 0;
  for (const h of prev) if (!nowHex.has(h)) removed++;
  const blob = Buffer.concat([...nowHex].sort().map((h) => Buffer.from(h, 'hex')));
  const digest = crypto.createHash('sha256').update([...urls].sort().join('\n')).digest('hex');
  return { fresh, removed, blobB64: blob.toString('base64'), digest, count: urls.length };
}

async function get(u, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(u, { headers: { 'User-Agent': UA } });
      if (res.ok) return await res.text();
      last = new Error(`${u} -> HTTP ${res.status}`);
    } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
  throw last;
}

async function d1(sql, params = []) {
  if (!CF_TOKEN || !CF_ACCOUNT) {
    throw new Error('CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID missing — cannot read or write the IndexNow state (no submission made).');
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/d1/database/${D1_ID}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CF_TOKEN}` },
    body: JSON.stringify({ sql, params }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.success) {
    throw new Error(`D1 query failed (HTTP ${res.status}): ${JSON.stringify(j.errors || []).slice(0, 200)}`);
  }
  return (j.result && j.result[0] && j.result[0].results) || [];
}

async function allUrls() {
  let idx = '';
  for (const u of [`${HOST_URL}/sitemap.xml`, `${HOST_URL}/sitemap-index.xml`]) {
    try { idx = await get(u); break; } catch (e) { console.log(`  ${u} -> ${String(e).slice(0, 70)}`); }
  }
  if (!idx) throw new Error('no sitemap index reachable after retries');
  const parts = [...idx.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]).filter((u) => u.includes('/sitemap/'));
  if (!parts.length) throw new Error('sitemap index has no child parts');
  const set = new Set();
  for (const part of parts) {
    let xml;
    try { xml = await get(part); } catch (e) { console.log(`  WARN part failed: ${part} (${String(e).slice(0, 60)})`); continue; }
    for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) set.add(m[1].trim());
  }
  return [...set];
}

async function submit(urls) {
  const body = JSON.stringify({ host: HOST, key: KEY, keyLocation: `${HOST_URL}/${KEY}.txt`, urlList: urls });
  for (const endpoint of ['https://api.indexnow.org/IndexNow', 'https://www.bing.com/indexnow']) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': UA }, body });
        if (res.status >= 200 && res.status < 300) return { endpoint, status: res.status };
        console.log(`  ${endpoint} -> HTTP ${res.status} (attempt ${attempt + 1})`);
        if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 5000 * (attempt + 1))); continue; }
        break;
      } catch (e) { console.log(`  ${endpoint} -> ${String(e).slice(0, 80)}`); }
    }
  }
  return null;
}

async function main() {
  // Key validation: the key file must be served before any URL is sent.
  const keyFile = await get(`${HOST_URL}/${KEY}.txt`).catch(() => '');
  if (!keyFile.includes(KEY)) throw new Error('IndexNow key file not served at keyLocation — refusing to submit');

  const urls = await allUrls();
  if (!urls.length) throw new Error('no URLs found in the sitemap');
  console.log(`sitemap URLs: ${urls.length}`);

  const rows = await d1('SELECT k, v FROM meta WHERE k IN (?, ?)', [STATE_KEY, HASHES_KEY]);
  const map = new Map(rows.map((r) => [r.k, r.v]));
  const meta = map.get(STATE_KEY) ? JSON.parse(map.get(STATE_KEY)) : null;
  const prevBlob = map.get(HASHES_KEY) || '';

  const d = diffUrls(urls, prevBlob);
  const pending = Array.isArray(meta && meta.pending) ? meta.pending : [];

  if (!meta) {
    // First run: write the baseline, submit nothing (changed-only rule).
    if (DRY) { console.log(`DRY baseline: would store ${d.count} fingerprints (${Math.round(d.blobB64.length / 1024)} KB), submit 0`); return; }
    await d1('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', [HASHES_KEY, d.blobB64]);
    await d1('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', [STATE_KEY, JSON.stringify({ schema: 1, generated_at: new Date().toISOString(), count: d.count, digest: d.digest, pending: [], baseline: true })]);
    console.log(`BASELINE written: ${d.count} URLs fingerprinted, 0 submitted (changed-only starts next run).`);
    return;
  }

  if (meta.digest === d.digest && pending.length === 0) {
    console.log(`no change since ${meta.generated_at} — 0 submitted.`);
    return;
  }

  const candidates = [...new Set([...pending, ...d.fresh])];
  const batch = candidates.slice(0, SLICE);
  const rest = candidates.slice(SLICE, SLICE + MAX_PENDING);
  console.log(`changed: new=${d.fresh.length} removed(tombstone)=${d.removed} pending=${pending.length} → submitting ${batch.length}, queued ${rest.length}`);
  for (const u of batch.slice(0, 5)) console.log(`  sample: ${u}  fp=${fp(u).toString('hex')}`);

  if (DRY) { console.log('DRY RUN — nothing submitted, state not written.'); return; }
  if (batch.length === 0) {
    await d1('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', [HASHES_KEY, d.blobB64]);
    await d1('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', [STATE_KEY, JSON.stringify({ schema: 1, generated_at: new Date().toISOString(), count: d.count, digest: d.digest, pending: rest })]);
    console.log('state refreshed, nothing to submit.');
    return;
  }

  const r = await submit(batch);
  if (!r) throw new Error('all IndexNow endpoints failed — state NOT updated, the same URLs will retry next run');
  await d1('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', [HASHES_KEY, d.blobB64]);
  await d1('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', [STATE_KEY, JSON.stringify({
    schema: 1, generated_at: new Date().toISOString(), count: d.count, digest: d.digest,
    pending: rest, last_submitted_at: new Date().toISOString(), last_submitted_count: batch.length, last_endpoint: r.endpoint,
  })]);
  console.log(`OK submitted ${batch.length} changed URLs via ${r.endpoint} (HTTP ${r.status}); queued ${rest.length}.`);
}

function selftest() {
  const urls = ['https://x/a/', 'https://x/b/', 'https://x/c/'];
  const first = diffUrls(urls, '');
  if (first.fresh.length !== 3 || first.removed !== 0) throw new Error('selftest: baseline wrong');
  const same = diffUrls(urls, first.blobB64);
  if (same.fresh.length !== 0) throw new Error('selftest: unchanged list produced new URLs');
  const added = diffUrls([...urls, 'https://x/d/'], first.blobB64);
  if (added.fresh.length !== 1 || added.fresh[0] !== 'https://x/d/') throw new Error('selftest: added URL not detected');
  const removed = diffUrls(['https://x/a/'], first.blobB64);
  if (removed.removed !== 2 || removed.fresh.length !== 0) throw new Error('selftest: removed count wrong');
  console.log('selftest OK: baseline / unchanged / added / removed all behave');
}

if (process.argv.includes('--selftest')) {
  selftest();
} else {
  main().catch((e) => {
    console.error('INDEXNOW_CHANGED_FAILED: ' + String((e && e.message) || e).slice(0, 240));
    process.exit(1);
  });
}
