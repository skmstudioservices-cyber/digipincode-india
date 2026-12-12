// Phase 10.8 gate — "Site renders with D1 forcibly disabled".
//
// WHY: the whole D1 -> JSON migration exists so the site survives the day D1
// refuses to answer (the 5,000,000 rows/day free cap was hit on 8 Dec 2026 and the
// site went dark). Phase 4 built the ladder; phase 4.4 proved each rung can be
// forced. Neither answers the actual question: with the DB BINDING GONE, does a
// real request still come back 200 with something a human can read?
//
// The hook: `?__rung=d1off` on a request from our own monitor UA makes middleware
// set locals.D1_OFF, so src/lib/cf.ts dbFor() returns undefined — every read path
// then behaves exactly as it would with no binding at all. The request never
// touches the edge cache on the way IN (so nothing is measured through a saved
// copy it did not deserve), but the ladder is allowed to serve the saved copy that
// a normal visit left behind — that is rung 5a, and it is the rung that keeps a
// real outage from becoming a blank page.
//
//   leg 1  code     the hook is wired, and no PAGE reaches D1 except through dbFor
//   leg 0  discover the URLs the site itself publishes (sitemap), never a guess
//   leg 3  control  those URLs answer 200 as a normal visitor, and warm the edge
//                   cache — this is what a real outage would find already there
//   leg 2  D1 off   every URL answers 200, text/html, never 5xx, never blank:
//                   real render, saved copy (rung 5a) or the documented shell
//                   (rung 5b). The shell count is reported, not hidden.
//   leg 4  frozen   verification tokens, beacon, GA4, Ahrefs and canonical survive
//
// Every leg prints its evidence. A gate that only says FAIL cannot be acted on.
//
// Usage: node ops/phase108-d1off.mjs [origin]

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const origin = (process.argv[2] || 'https://digipincode.india-in.workers.dev').replace(/\/$/, '');
const UA = 'skm-site-monitor/1.0 (+https://skmstudio.pages.dev)';
const TS = Date.now();

let failures = 0;
let shells = 0;
const pass = (m) => console.log(`PASS  ${m}`);
const fail = (m) => { failures++; console.log(`FAIL  ${m}`); };
const note = (m) => console.log(`NOTE  ${m}`);
const info = (m) => console.log(`      ${m}`);

const get = async (path, withHook) => {
  const url = new URL(origin + path);
  if (withHook) url.searchParams.set('__rung', 'd1off');
  url.searchParams.set('cb', TS);
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html' }, redirect: 'manual' });
  const body = await res.text();
  return { res, body };
};

const excerpt = (s) => s.replace(/\s+/g, ' ').slice(0, 200);
const evid = (res, body) => `${res.status} · ${body.length} B · tag ${res.headers.get('x-dpc-d1') || '-'}`
  + ` · rung ${res.headers.get('x-digipincode-fallback') || '-'}`
  + ` · cache ${res.headers.get('x-dpc-cache') || '-'}`
  + ` · ct ${(res.headers.get('content-type') || '-').split(';')[0]}`
  + (res.headers.get('x-dpc-err') ? ` · ERR ${res.headers.get('x-dpc-err')}` : '');

// ---------------------------------------------------------------- leg 1: code
console.log('\n== Leg 1 — the D1-off hook is wired and no page bypasses it ==');

const cfSrc = readFileSync('src/lib/cf.ts', 'utf8');
const mwSrc = readFileSync('src/middleware.ts', 'utf8');

if (/if \(locals\?\.D1_OFF\) return undefined;/.test(cfSrc)) pass('cf.ts: dbFor() returns undefined when locals.D1_OFF is set');
else fail('cf.ts: the D1_OFF guard in dbFor() is missing');

if (/locals as any\)\.D1_OFF = true/.test(mwSrc)) pass('middleware: ?__rung=d1off sets locals.D1_OFF');
else fail('middleware: the d1off rung does not set locals.D1_OFF');

if (/!d1offTest &&/.test(mwSrc)) pass('middleware: a d1off request never reads or writes the edge cache on the way in');
else fail('middleware: a d1off request could still read or write the edge cache');

if (/h\.set\('X-DPC-D1', 'OFF'\)/.test(mwSrc)) pass('middleware: d1off responses are tagged X-DPC-D1: OFF');
else fail('middleware: the X-DPC-D1 tag is missing, so the gate cannot tell a D1-off render apart');

// 12 Dec 2026 — the bug this row actually found: `ladder()` is async, so tagging it
// without `await` handed `new Response(undefined)` an empty body and no headers, i.e.
// a 200 that renders as a blank page. Assert the await AND the instanceof guard.
if (/tagD1Off\(await ladder\(/.test(mwSrc)) pass('middleware: the ladder is awaited before it is tagged');
else fail('middleware: tagD1Off() is handed a Promise — that is a silent empty 200');

if (/!\(r instanceof Response\)/.test(mwSrc)) pass('middleware: tagD1Off() refuses anything that is not a Response');
else fail('middleware: tagD1Off() would wrap a non-Response');

// Pages must go through dbFor(). src/lib/cf.ts IS the accessor and middleware.ts
// holds the read-replication session, so both are expected to name the binding.
// The one allow-listed page-level exception is the /search probe (phase 10.7: one
// primary-key row, only reached when a static shard is missing).
const bypasses = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(astro|ts|mjs)$/.test(name)) {
      const body = readFileSync(p, 'utf8');
      for (const h of body.match(/env\.DB|cf\(\)\?\.DB|cf\(\)\.DB/g) || []) bypasses.push(`${p} -> ${h}`);
    }
  }
};
walk('src/pages');
walk('src/components');
const allowed = bypasses.filter((b) => b.startsWith('src/pages/search.astro'));
const rogue = bypasses.filter((b) => !b.startsWith('src/pages/search.astro'));
info(`page/component D1 binding references: ${bypasses.length} (allow-listed: ${allowed.length} in search.astro)`);
if (rogue.length === 0) pass('every page and component reaches D1 through dbFor()');
else fail(`pages/components reach D1 without dbFor(): ${rogue.join(', ')}`);

// ------------------------------------------------------------ leg 0: discover
console.log('\n== Leg 0 — discover URLs the site publishes (never a hand-typed guess) ==');

const STATIC = ['/', '/states/', '/digipin/', '/about/', '/search?q=744301'];
const discovered = [];
for (const part of ['/sitemap/pages.xml', '/sitemap/part-0.xml']) {
  try {
    const { res, body } = await get(part, false);
    const locs = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    info(`${part} — ${res.status} · ${locs.length} URLs`);
    for (const loc of locs) {
      const p = new URL(loc).pathname;
      const bare = p.replace(/\/$/, '') || '/';
      if (p !== '/' && !p.includes('?') && !STATIC.some((s) => s.replace(/\/$/, '') === bare) && !discovered.includes(p)) discovered.push(p);
    }
  } catch (e) {
    fail(`${part} — could not be read: ${e.message}`);
  }
}
// Six, spread across the list so the shapes differ (state / district / village).
const picks = discovered.length
  ? [0, 1, 2, Math.floor(discovered.length / 3), Math.floor(discovered.length / 2), discovered.length - 1]
      .map((i) => discovered[i]).filter((v, i, a) => v && a.indexOf(v) === i)
  : [];
if (picks.length >= 4) pass(`six published URLs selected: ${picks.join(' , ')}`);
else fail(`only ${picks.length} published URLs found — the sitemap legs cannot be trusted`);

const TARGETS = [...STATIC, ...picks];

// -------------------------------------------------------------- leg 3: control
console.log('\n== Leg 3 — the same URLs as a normal visitor (this also warms the cache) ==');

for (const path of TARGETS) {
  const { res, body } = await get(path, false);
  if (res.status !== 200) { fail(`${path} — control answered ${evid(res, body)}`); info(`body: ${excerpt(body)}`); continue; }
  if (res.headers.get('x-dpc-d1') === 'OFF') { fail(`${path} — the D1-off tag leaked into a normal request`); continue; }
  if (body.includes('dpc-fallback-banner')) { fail(`${path} — production serves the fallback banner: a live incident, not a test result`); continue; }
  if (!/<h1[\s>]/i.test(body)) { fail(`${path} — control has no <h1>`); continue; }
  pass(`${path} — ${evid(res, body)} · no banner`);
}

// ------------------------------------------------------------- leg 2: D1 off
console.log('\n== Leg 2 — the same URLs with the binding forcibly disabled ==');

const CONTENT_MARK = {
  '/': 'href="/india-IN-state-',
  '/states/': 'href="/india-IN-state-',
  '/digipin/': 'DIGIPIN',
  '/search?q=744301': '744301',
};
const SHELL_MARK = ['href="/states"', 'href="/search"'];
const ERROR_TEXT = ['Internal Server Error', 'TypeError:', 'Cannot read properties of undefined', 'D1_ERROR', 'no such table'];

for (const path of TARGETS) {
  let out;
  try { out = await get(path, true); }
  catch (e) { fail(`${path} — request threw: ${e.message}`); continue; }
  const { res, body } = out;
  const rung = res.headers.get('x-digipincode-fallback') || '';
  const banner = body.includes('dpc-fallback-banner');
  const label = `${path} — ${evid(res, body)}${banner ? ' · banner' : ''}`;

  if (res.status >= 500) { fail(`${label} — 5xx with D1 off: the site went dark`); info(`body: ${excerpt(body)}`); continue; }
  if (res.status === 301 || res.status === 302) { fail(`${label} — redirect, not a published URL`); info(`location: ${res.headers.get('location')}`); continue; }
  if (res.status !== 200) { fail(`${label} — expected 200`); info(`body: ${excerpt(body)}`); continue; }
  if (res.headers.get('x-dpc-d1') !== 'OFF') { fail(`${label} — the hook did not engage`); continue; }
  if (!(res.headers.get('content-type') || '').includes('text/html')) { fail(`${label} — not served as HTML`); continue; }
  if (!/<h1[\s>]/i.test(body)) { fail(`${label} — no <h1>: a blank page is not a render`); info(`body: ${excerpt(body)}`); continue; }
  const err = ERROR_TEXT.find((t) => body.includes(t));
  if (err) { fail(`${label} — error text in the page: "${err}"`); continue; }

  if (rung.endsWith('-shell')) {
    // Rung 5b: the documented last resort — a real page with working navigation and
    // an honest banner. Pass, but count it: a shell is not the requested content.
    if (!banner) { fail(`${label} — shell without the honesty banner`); continue; }
    if (!SHELL_MARK.every((m) => body.includes(m))) { fail(`${label} — shell is missing its navigation`); continue; }
    shells++;
    pass(`${label} — rung 5b shell (cold cache for this URL)`);
    continue;
  }
  if (body.length < 2000) { fail(`${label} — body too small to be a page`); info(`body: ${excerpt(body)}`); continue; }
  const mark = CONTENT_MARK[path];
  if (mark && !body.includes(mark)) { fail(`${label} — missing content marker "${mark}"`); continue; }
  if (rung.endsWith('-cache')) pass(`${label} — rung 5a saved copy of this URL`);
  else pass(`${label} — real render with no database`);
}

// --------------------------------------------------------------- leg 4: frozen
console.log('\n== Leg 4 — verification tokens, beacon, GA4 and Ahrefs survive ==');

const home = await get('/', false);
const checks = [
  ['GSC verification meta ×2', (home.body.match(/name="google-site-verification"/g) || []).length === 2],
  ['beacon collector (/api/collect)', /\/api\/collect/.test(home.body)],
  ['GA4 tag', /G-[A-Z0-9]{6,}/.test(home.body)],
  ['Ahrefs analytics', /analytics\.ahrefs\.com/.test(home.body)],
  ['canonical link', /rel="canonical"/.test(home.body)],
];
for (const [name, ok] of checks) ok ? pass(name) : fail(`${name} — missing from the live homepage`);

// ------------------------------------------------------------------- verdict
if (shells) note(`${shells} of ${TARGETS.length} URLs answered with the rung-5b shell: no database AND no saved copy yet. Recorded, not hidden — chunk-backed hierarchy rendering is the remaining migration work.`);
console.log(`\n${failures === 0 ? 'ALL LEGS PASS' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
