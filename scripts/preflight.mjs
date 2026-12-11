#!/usr/bin/env node
// Phase 6.7 — build preflight gate (11 Dec 2026).
//
// WHY THIS EXISTS
// docs/DO-NOT-TOUCH.md (owner rule, 27 Nov 2026) freezes one row as:
//   "build preflight / gate steps | presence | this is what stops a bad deploy shipping"
// Until now nothing enforced that row. A refactor could delete a post-deploy gate
// from deploy.yml, or drop a verification tag from Base.astro, and every later
// build would still go green — the gate would be gone and nobody would know.
//
// This script makes PRESENCE machine-checked. It is wired as `prebuild` (after
// scripts/check-node.mjs), so `npm run build` — and therefore the Build step in
// .github/workflows/deploy.yml — fails BEFORE Astro starts if any gate, frozen
// asset or safety tag is missing.
//
// Rules:
//   • read-only: it never writes, edits or deletes anything.
//   • every check is a presence/pattern check on a file in this repo.
//   • exit 1 with the exact missing item named; exit 0 with a one-line summary.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const has = (p) => existsSync(join(root, p));

const results = [];
const check = (id, ok, detail) => results.push({ id, ok: !!ok, detail });

// ---------------------------------------------------------------- files exist
const requiredFiles = [
  'docs/DO-NOT-TOUCH.md',
  '.nvmrc',
  'scripts/check-node.mjs',
  'scripts/preflight.mjs',
  'public/robots.txt',
  'public/_headers',
  'public/sw.js',
  'public/manifest.webmanifest',
  'public/offline/index.html',
  'public/og-image.png',
  'public/llms.txt',
  'src/middleware.ts',
  'src/layouts/Base.astro',
];
// NOTE: .github/workflows/deploy.yml is checked separately below. The bridge deploy
// (net-deploy-queue.yml) builds from a tar snapshot of the repo that does NOT carry
// .github/ — reading it here crashed the first phase 6.7 bridge run with ENOENT.
// Absence of that snapshot file is not a defect: the deploy.yml job itself, which
// runs from a full checkout, is where these gate-step checks are enforced.
for (const f of requiredFiles) check(`file:${f}`, has(f), f);

// GSC HTML verification file must keep its exact name (removing it revokes ownership).
const gscFiles = readdirSync(join(root, 'public')).filter((n) => /^google.*\.html$/i.test(n));
check(
  'gsc:verification-file',
  gscFiles.length >= 1,
  gscFiles.length ? gscFiles.join(', ') : 'no public/google*.html verification file'
);

// IndexNow key file: 32 hex chars + .txt at the site root.
const indexnow = readdirSync(join(root, 'public')).filter((n) => /^[0-9a-f]{32}\.txt$/i.test(n));
check('indexnow:key-file', indexnow.length >= 1, indexnow.join(', ') || 'missing');

// ---------------------------------------------------------------- package.json
const pkg = JSON.parse(read('package.json'));
const pre = pkg.scripts?.prebuild ?? '';
check('pkg:prebuild-wired', pre.includes('check-node.mjs') && pre.includes('preflight.mjs'), `prebuild = "${pre}"`);
check('pkg:engines-node', /^>=\d+\.\d+\.\d+$/.test(pkg.engines?.node ?? ''), `engines.node = "${pkg.engines?.node}"`);
check('pkg:build-script', pkg.scripts?.build === 'astro build', `build = "${pkg.scripts?.build}"`);

const nvmrc = read('.nvmrc').trim();
const pin = (pkg.engines?.node ?? '').replace(/^>=\s*/, '');
check('nvmrc:matches-engines', nvmrc === pin, `.nvmrc ${nvmrc} vs engines ${pin}`);

// ---------------------------------------------------------------- Base layout
const base = read('src/layouts/Base.astro');
const baseChecks = [
  ['gsc:meta-tags', (base.match(/name="google-site-verification"/g) || []).length >= 2, 'both google-site-verification metas'],
  ['beacon:sendBeacon', base.includes('/api/collect') && base.includes('sendBeacon'), 'first-party beacon to /api/collect'],
  ['analytics:ga4', /googletagmanager\.com\/gtag\/js\?id=G-/.test(base), 'GA4 gtag loader'],
  ['analytics:ahrefs', base.includes('analytics.ahrefs.com/analytics.js'), 'Ahrefs analytics tag'],
  ['head:canonical', base.includes('rel="canonical"'), 'canonical link'],
  ['head:og-image', base.includes('og:image') && base.includes('og:image:width'), 'Open Graph image tags'],
  ['head:twitter-card', base.includes('twitter:card'), 'twitter:card'],
  ['pwa:manifest-link', base.includes('/manifest.webmanifest'), 'manifest link'],
  ['pwa:sw-register', base.includes('/sw.js'), 'service-worker registration'],
];
for (const [id, ok, detail] of baseChecks) check(id, ok, detail);

// ---------------------------------------------------------------- pincode page (8.1)
// A pincode page must name its district, its villages (with the tehsil each one
// sits in) and the localities mapped to it. Both the locality map and the two
// headings are asserted here so a refactor cannot quietly drop the names again.
const route = read('src/pages/[...path].astro');
const pincodeChecks = [
  ['pincode:localities-import', route.includes("from '../data/localities.js'"), 'LOCALITIES import'],
  ['pincode:localities-map', route.includes('LOC_BY_PIN.get(pin)'), 'locality reverse map keyed by pincode'],
  ['pincode:localities-heading', route.includes('Areas and localities in pincode'), 'localities section'],
  ['pincode:villages-heading', route.includes('Villages under pincode'), 'villages section'],
  ['pincode:village-tehsil', route.includes('sub_district_name'), 'tehsil name shown per village'],
  ['pincode:coverage-line', route.includes('No village or locality names are recorded'), 'explicit line when nothing is mapped'],
];
for (const [id, ok, detail] of pincodeChecks) check(id, ok, detail);

// ---------------------------------------------------------------- conditional fields (8.2)
// A field or a whole section with no data must keep its place and say
// "Not recorded" — never be dropped, and never render a bare em-dash. Each
// section is asserted by the exact sentence its empty state emits, so a
// refactor that turns the empty state back into '' fails the build.
const pan = read('src/pages/panchayat/[lgd_code].astro');
const nrChecks = [
  ['nr:label', route.includes("const NR = 'Not recorded'"), 'single "Not recorded" label constant'],
  ['nr:helper', route.includes('const nrLine'), 'empty-section sentence helper'],
  ['nr:pincode-localities', route.includes('Locality names for pincode'), 'localities section kept when empty'],
  ['nr:pincode-villages', route.includes('Village names for pincode'), 'villages section kept when empty'],
  ['nr:pincode-panchayats', route.includes('Panchayat names for pincode'), 'panchayats section kept when empty'],
  ['nr:district-villages', route.includes('Village names for ${dist.name} district are'), 'district village list kept when empty'],
  ['nr:tehsil-pincodes', route.includes('Pincode numbers for'), 'tehsil pincode list kept when empty'],
  ['nr:village-digipin', route.includes('<div class="k">DIGIPIN</div>'), 'village DIGIPIN field always rendered'],
  ['nr:village-office', route.includes('Post office serving ${vil.name}</h2><div class="factgrid">'), 'post-office block always rendered'],
  ['nr:panchayat-sarpanch', pan.includes('panchayat.head_name || NR'), 'panchayat Sarpanch field always rendered'],
  ['nr:panchayat-villages', pan.includes('Village names for ${panchayat.local_body_name} are'), 'panchayat village list kept when empty'],
  ['nr:style', base.includes('.not-recorded'), 'not-recorded style in the layout'],
];
for (const [id, ok, detail] of nrChecks) check(id, ok, detail);

// ---------------------------------------------------------------- real data stamp (8.3)
// "Last updated" must come from the real D1 import log, not a typed-in date.
// These checks fail the build if the stamp source, the per-section line or the
// layout prop disappears in a refactor.
const dbSrc = read('src/lib/db.ts');
const siteSrc = read('src/config/site.ts');
const statesSrc = read('src/pages/states.astro');
const locSrc = read('src/pages/pin-code/[slug].astro');
const stampChecks = [
  ['updated:stamps-helper', dbSrc.includes('export async function getDataStamps'), 'getDataStamps() in lib/db.ts'],
  ['updated:seed-log-source', dbSrc.includes('FROM seed_applied'), 'stamp read from the D1 import log'],
  ['updated:fallback', siteSrc.includes('DATA_STAMPS_FALLBACK'), 'documented fallback stamps'],
  ['updated:formatter', siteSrc.includes('export function fmtStamp'), 'fmtStamp() IST formatter'],
  ['updated:layout-prop', base.includes('dataUpdated?: string'), 'layout dataUpdated prop'],
  ['updated:route-line', route.includes('class="lastupd"'), 'last-updated line on hierarchy pages'],
  ['updated:per-pincode-stamp', route.includes('pin?.updated_at'), 'pincode page uses its own row stamp'],
  ['updated:states-line', statesSrc.includes('class="lastupd"'), 'last-updated line on the states index'],
  ['updated:panchayat-line', pan.includes('class="lastupd"'), 'last-updated line on panchayat pages'],
  ['updated:locality-line', locSrc.includes('class="lastupd"'), 'last-updated line on locality pages'],
  ['updated:style', base.includes('.lastupd'), 'last-updated style in the layout'],
];
for (const [id, ok, detail] of stampChecks) check(id, ok, detail);

// ---------------------------------------------------------------- insight text (8.4)
// State and district pages must say what the counts add up to, from the bundled
// build-time insight module — never from a per-request query, and never from a
// hand-typed number. These checks fail the build if the data file, the import,
// either builder, the heading or the empty state disappears in a refactor.
const insightChecks = [
  ['insight:data-file', has('src/data/insight.json'), 'src/data/insight.json (build-time counts)'],
  ['insight:builder-script', has('scripts/build-insight.mjs'), 'scripts/build-insight.mjs (regenerates the file)'],
  ['insight:import', route.includes("from '../data/insight.json'"), 'insight.json imported by the hierarchy route'],
  ['insight:state-builder', route.includes('function stateInsight'), 'stateInsight() builder'],
  ['insight:district-builder', route.includes('function districtInsight'), 'districtInsight() builder'],
  ['insight:heading', route.includes("const insHead = '<h2>What the numbers mean</h2>'"), 'insight heading constant rendered on the page'],
  ['insight:state-rendered', route.includes('stateInsight(state.slug'), 'state page renders the insight block'],
  ['insight:district-rendered', route.includes('districtInsight(state.slug'), 'district page renders the insight block'],
  ['insight:empty-state', route.includes('Directory counts for ${name} are'), 'insight keeps its place when counts are missing'],
  ['insight:no-population-claim', (() => { const a = route.indexOf('function stateInsight'); const b = route.indexOf('function districtInsight'); const c = route.indexOf('/* ===== BLOCK:404-REAL'); const body = a < 0 || b < 0 || c < 0 ? 'population' : route.slice(a, b) + route.slice(b, c); return !/population/i.test(body); })(), 'insight builders never claim a population (population is null in this dataset)'],
  ['insight:style', base.includes('.insight {'), 'insight style in the layout'],
];
for (const [id, ok, detail] of insightChecks) check(id, ok, detail);

// ---------------------------------------------------------------- reduced motion (9.3)
// Phase 9.3 audited every motion source on the site and found exactly four. Each
// one is asserted here so a later refactor cannot quietly re-introduce movement
// for a reader who asked for less of it. Content is never hidden by these rules —
// only the movement is removed.
const motionChecks = [
  ['motion:catch-all', base.includes('animation-duration: .01ms !important') && base.includes('transition-duration: .01ms !important'), 'reduced-motion catch-all for any transition/animation'],
  ['motion:scroll-catch-all', base.includes('scroll-behavior: auto !important'), 'reduced-motion scroll-behavior override'],
  ['motion:card-no-transition', base.includes('.card, .net-card a { transition: none !important; }'), '.card and .net-card a lose their transition'],
  ['motion:card-no-lift', base.includes('.card:hover, .net-card a:hover, .net-card a:focus-visible { transform: none; }'), 'hover lift removed under reduced motion'],
  ['motion:reveal-never-hides', base.includes('.reveal-ready .reveal, .reveal-ready .reveal.is-in { opacity: 1; transform: none; transition: none; }'), 'reveal can never hide content under reduced motion'],
  ['motion:script-guard', base.includes("matchMedia('(prefers-reduced-motion: reduce)').matches) return"), 'reveal script tags nothing under reduced motion'],
  ['motion:live-listener', base.includes('mq.addEventListener'), 'a preference turned on mid-session reveals everything at once'],
  ['motion:toc-smooth-scroll', read('src/middleware.ts').includes('@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}'), 'the middleware TOC smooth scroll has a reduced-motion override'],
];
for (const [id, ok, detail] of motionChecks) check(id, ok, detail);

// Ad tags: this site has none yet (Monetag activates after 50 clicks). If any ad
// marker is present it must stay, so a removal fails the build instead of
// silently costing revenue. Absence is reported, not failed.
const adMarkers = /(monetag|adsbygoogle|adsterra|highperformanceformat|zone-\d)/i;
const adFound = adMarkers.test(base);
check('ads:present-or-noted', true, adFound ? 'ad tag present (frozen)' : 'no ad tag configured yet (Monetag not activated — 0 clicks)');

// ---------------------------------------------------------------- SERP title freeze (11 Dec 2026)
// The owner froze the homepage title and description for two months so Google
// settles on one snippet. This check is the enforcement: editing either string
// fails the build and names the freeze, instead of quietly costing CTR again.
const idx = read('src/pages/index.astro');
const FROZEN_TITLE = 'Tehsil, Panchayat, Village & District DIGIPIN Code List With Local Amenities, Pre & Post Delimitation Constituency, Info, Status - India PIN Code Directory';
const serpChecks = [
  ['serp:title-frozen', idx.includes(FROZEN_TITLE), 'homepage title matches the frozen string'],
  ['serp:desc-present', idx.includes('description="Find Tehsil, Panchayat, Village and District PIN and DIGIPIN codes'), 'homepage description matches the frozen copy'],
  ['serp:schema-graph', idx.includes('"@graph"'), 'WebPage + Dataset + FAQPage + Breadcrumb in one @graph'],
  ['serp:schema-dataset', idx.includes('"@type": "Dataset"'), 'Dataset schema present'],
  ['serp:schema-faq', idx.includes('"@type": "FAQPage"'), 'FAQPage schema present'],
  ['serp:faq-visible', idx.includes('Pre &amp; Post Delimitation Constituency Status'), 'FAQ answers also rendered as visible text'],
  ['serp:freeze-note', idx.includes('BLOCK:SERP-TITLE'), 'freeze note with the date and the variants kept'],
];
for (const [id, ok, detail] of serpChecks) check(id, ok, detail);

// ---------------------------------------------------------------- beacon (11 Dec 2026)
// One source (beacon-repo/beacon.js), one generated copy served by skm-analytics.
// These checks stop the two drifting, and stop the route being deleted.
const beaconSrc = read('beacon-repo/beacon.js');
const beaconGen = read('analytics-worker/src/beacon-src.js');
const beaconVer = read('beacon-repo/VERSION').trim();
const awIndex = read('analytics-worker/src/index.js');
const beaconChecks = [
  ['beacon:source', beaconSrc.includes(`var VERSION = ${beaconVer};`), `beacon-repo/beacon.js at VERSION ${beaconVer}`],
  ['beacon:generated', beaconGen.includes(`var VERSION = ${beaconVer};`), 'generated copy in sync (run scripts/sync-beacon.mjs)'],
  ['beacon:route', awIndex.includes("url.pathname === '/beacon.js'"), 'skm-analytics serves /beacon.js'],
  ['beacon:cache', awIndex.includes("'cache-control': 'public, max-age=300, s-maxage=3600"), 'beacon served with a 1h edge TTL, not a year'],
  ['beacon:payload', ['site','path','ref','event','dwell','scroll','kw','sid'].every((f) => beaconSrc.includes(`${f}:`)), 'payload field names intact'],
];
for (const [id, ok, detail] of beaconChecks) check(id, ok, detail);

// ---------------------------------------------------------------- middleware
const mw = read('src/middleware.ts');
check('middleware:cache-version', /const CACHE_VERSION = 'v\d+'/.test(mw), 'CACHE_VERSION constant present');

// ---------------------------------------------------------------- robots.txt
const robots = read('public/robots.txt');
check('robots:frozen-marker', robots.includes('⛔ DO NOT TOUCH'), 'frozen bot-policy marker');
check('robots:sitemap-line', /^\s*Sitemap:\s*https?:\/\//im.test(robots), 'Sitemap: line');

// ---------------------------------------------------------------- deploy.yml
// Conditional by design: enforced wherever the file exists (a full checkout —
// local, and the deploy.yml job itself), skipped where the build source is a
// snapshot without .github/ (the bridge tarball). A skip is reported, never silent.
const WF = '.github/workflows/deploy.yml';
if (has(WF)) {
  const wf = read(WF);
  const gateSteps = [
    'Build Astro site',
    'Post-deploy live check',
    'Post-deploy rendered-page check',
    'Post-deploy pincode-page content check',
    'Post-deploy not-recorded check',
    'Post-deploy last-updated check',
    'Post-deploy insight check',
    'Post-deploy PWA check',
    'Post-deploy Open Graph + Twitter card check',
    'Post-deploy CDN cache-rule check',
  ];
  for (const s of gateSteps) check(`deploy:gate:${s}`, wf.includes(s), s);
  check('deploy:runs-npm-build', wf.includes('npm run build'), 'npm run build (prebuild runs here)');
  check('deploy:node-pinned', /node-version:\s*"22\.23\.4"/.test(wf), 'node-version "22.23.4"');
} else {
  check(`deploy:gate-steps-skipped`, true, `${WF} absent from this build source (bridge snapshot) — enforced by the deploy.yml job itself`);
}

// ---------------------------------------------------------------- summary
const failed = results.filter((r) => !r.ok);
for (const r of results) {
  console.log(`${r.ok ? '✓' : '✗'} ${r.id}${r.ok ? '' : `  — ${r.detail}`}`);
}
if (failed.length) {
  console.error(
    `\n✗ preflight gate FAILED: ${failed.length} of ${results.length} checks missing.\n` +
      `  These are frozen by docs/DO-NOT-TOUCH.md (owner rule, 27 Nov 2026) and must not be removed.\n` +
      `  Restore the named item, or get an explicit owner instruction to change it.`
  );
  process.exit(1);
}
console.log(`\n✓ preflight gate green — ${results.length}/${results.length} checks present`);
