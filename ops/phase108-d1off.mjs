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
// touches the edge cache (read or write), so nothing is measured through a saved
// copy and nothing degraded can be stored under a real URL.
//
//   leg 1  code     the hook is wired, and no page reaches D1 except through dbFor
//                   (one allow-listed exception: the /search fallback probe)
//   leg 2  D1 off   ten live URLs answer 200, never 5xx, with an <h1>, no error
//                   text, and the X-DPC-D1: OFF tag — either a real render or the
//                   banner-marked saved copy / shell
//   leg 3  control  the same URLs WITHOUT the parameter still answer 200 and carry
//                   no banner — the hook cannot leak into production
//   leg 4  frozen   the verification tokens, beacon, GA4 and Ahrefs tags survive
//
// Usage: node ops/phase108-d1off.mjs [origin]
// Exit 0 only when all four legs pass.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const origin = (process.argv[2] || 'https://digipincode.india-in.workers.dev').replace(/\/$/, '');
const UA = 'skm-site-monitor/1.0 (+https://skmstudio.pages.dev)';
const TS = Date.now();

let failures = 0;
const pass = (m) => console.log(`PASS  ${m}`);
const fail = (m) => { failures++; console.log(`FAIL  ${m}`); };
const info = (m) => console.log(`      ${m}`);

// Canonical (flat) URLs — the form url_index stores and the sitemap publishes.
const URLS = [
  '/',
  '/states/',
  '/india-IN-state-andaman-and-nicobar-islands/',
  '/india-IN-state-andaman-and-nicobar-islands-district-nicobars/',
  '/india-IN-state-andaman-and-nicobar-islands-district-nicobars-subdistrict-car-nicobar-tehsil-car-nicobar/',
  '/india-IN-state-andaman-and-nicobar-islands-district-nicobars-subdistrict-car-nicobar-tehsil-car-nicobar-village-arong-pincode-744301/',
  '/india-IN-state-andaman-and-nicobar-islands-district-nicobars-pincode-744301/',
  '/search?q=744301',
  '/digipin/',
  '/about/',
];

// Pages that must keep working with NO database at all, and the marker that
// proves they did: a homepage with no state link is the "blank 200" failure.
const CONTENT_MARK = {
  '/': 'href="/india-IN-state-',
  '/states/': 'href="/india-IN-state-',
  '/search?q=744301': '744301',
  '/digipin/': 'DIGIPIN',
};

const ERROR_TEXT = [
  'Internal Server Error',
  'TypeError:',
  'Cannot read properties of undefined',
  'D1_ERROR',
  'no such table',
];

// ---------------------------------------------------------------- leg 1: code
console.log('\n== Leg 1 — the D1-off hook is wired and nothing bypasses it ==');

const cfSrc = readFileSync('src/lib/cf.ts', 'utf8');
const mwSrc = readFileSync('src/middleware.ts', 'utf8');

if (/if \(locals\?\.D1_OFF\) return undefined;/.test(cfSrc)) pass('cf.ts: dbFor() returns undefined when locals.D1_OFF is set');
else fail('cf.ts: the D1_OFF guard in dbFor() is missing');

if (/d1offTest/.test(mwSrc) && /locals as any\)\.D1_OFF = true/.test(mwSrc)) pass('middleware: ?__rung=d1off sets locals.D1_OFF');
else fail('middleware: the d1off rung does not set locals.D1_OFF');

if (/!d1offTest &&/.test(mwSrc)) pass('middleware: a d1off request is excluded from the edge cache');
else fail('middleware: a d1off request could still read or write the edge cache');

if (/h\.set\('X-DPC-D1', 'OFF'\)/.test(mwSrc)) pass('middleware: d1off responses are tagged X-DPC-D1: OFF');
else fail('middleware: the X-DPC-D1 tag is missing, so the gate cannot tell a D1-off render apart');

// Every D1 read must arrive through dbFor(). The one allow-listed exception is the
// /search fallback probe (phase 10.7: one PK row, only when a shard is missing).
const bypasses = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(astro|ts|mjs)$/.test(name)) {
      const body = readFileSync(p, 'utf8');
      const hits = body.match(/env\.DB|cf\(\)\?\.DB|cf\(\)\.DB/g) || [];
      for (const h of hits) bypasses.push(`${p} -> ${h}`);
    }
  }
};
walk('src');
const allowed = bypasses.filter((b) => b.startsWith('src/pages/search.astro'));
const rogue = bypasses.filter((b) => !b.startsWith('src/pages/search.astro'));
info(`direct D1 binding references: ${bypasses.length} (allow-listed: ${allowed.length} in search.astro)`);
if (rogue.length === 0) pass('no page reaches the D1 binding except the allow-listed /search probe');
else fail(`pages reach D1 without dbFor(): ${rogue.join(', ')}`);

// ------------------------------------------------------------- leg 2: D1 off
console.log('\n== Leg 2 — ten live URLs with the binding forcibly disabled ==');

const get = async (path, withHook) => {
  const sep = path.includes('?') ? '&' : '?';
  const url = `${origin}${path}${withHook ? `${sep}__rung=d1off&cb=${TS}` : `${path.includes('?') ? '&' : '?'}cb=${TS}`}`;
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'text/html' },
    redirect: 'manual',
  });
  const body = await res.text();
  return { res, body, url };
};

const rungOf = (res) => res.headers.get('x-digipincode-fallback') || (res.headers.get('x-dpc-cache') === 'HIT' ? 'edge-cache' : 'render');

for (const path of URLS) {
  let out;
  try {
    out = await get(path, true);
  } catch (e) {
    fail(`${path} — request threw: ${e.message}`);
    continue;
  }
  const { res, body } = out;
  const status = res.status;
  const banner = body.includes('dpc-fallback-banner');
  const rung = rungOf(res);
  const mark = CONTENT_MARK[path];
  const label = `${path} — ${status} · ${body.length} B · rung ${rung}${banner ? ' · banner' : ''}`;

  if (status >= 500) { fail(`${label} — 5xx with D1 off: the site went dark`); continue; }
  if (status === 301 || status === 302) { fail(`${label} — redirect, not a canonical URL; fix the test URL`); continue; }
  if (status !== 200) { fail(`${label} — expected 200`); continue; }
  if (res.headers.get('x-dpc-d1') !== 'OFF') { fail(`${label} — X-DPC-D1 tag missing, the hook did not engage`); continue; }
  if (!/<h1[\s>]/i.test(body)) { fail(`${label} — 200 with no <h1>: a blank page is not a render`); continue; }
  if (body.length < 2000) { fail(`${label} — body too small to be a page`); continue; }
  const err = ERROR_TEXT.find((t) => body.includes(t));
  if (err) { fail(`${label} — error text in the page: "${err}"`); continue; }
  if (mark && !body.includes(mark)) { fail(`${label} — missing content marker "${mark}"`); continue; }
  pass(label);
}

// -------------------------------------------------------------- leg 3: control
console.log('\n== Leg 3 — the same URLs without the parameter are untouched ==');

for (const path of ['/', '/states/', '/india-IN-state-andaman-and-nicobar-islands/']) {
  const { res, body } = await get(path, false);
  const tag = res.headers.get('x-dpc-d1');
  if (res.status !== 200) { fail(`${path} — control request answered ${res.status}`); continue; }
  if (tag === 'OFF') { fail(`${path} — the D1-off tag leaked into a normal request`); continue; }
  if (body.includes('dpc-fallback-banner')) { fail(`${path} — production is serving the fallback banner; that is a live incident, not a test result`); continue; }
  pass(`${path} — ${res.status} · ${body.length} B · no banner, no D1-off tag`);
}

// --------------------------------------------------------------- leg 4: frozen
console.log('\n== Leg 4 — verification tokens, beacon, GA4 and Ahrefs survive ==');

const home = await get('/', false);
const checks = [
  ['GSC verification meta (2)', (home.body.match(/name="google-site-verification"/g) || []).length === 2],
  ['beacon collector script', /\/api\/collect/.test(home.body) || /beacon/i.test(home.body)],
  ['GA4 tag', /G-[A-Z0-9]{6,}/.test(home.body) || /googletagmanager\.com\/gtag/.test(home.body)],
  ['Ahrefs analytics', /analytics\.ahrefs\.com|ahrefs/i.test(home.body)],
  ['canonical link', /rel="canonical"/.test(home.body)],
];
for (const [name, ok] of checks) ok ? pass(name) : fail(`${name} — missing from the live homepage`);

// ------------------------------------------------------------------- verdict
console.log(`\n${failures === 0 ? 'ALL LEGS PASS' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
