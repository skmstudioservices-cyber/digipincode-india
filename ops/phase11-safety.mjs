#!/usr/bin/env node
// Phase 11 gate — Safety (checklist 11.1 – 11.4, 12 Dec 2026).
//
// WHY THIS EXISTS
// Phase 11 is the last section of the D1 -> JSON migration checklist, and it is the
// one that can silently rot: a credential pasted into a page, a DROP added to a
// script, a frozen file edited, or a second change riding along in one deploy.
// None of those break a build. They only show up when it is too late.
//
// So this gate is the machine that answers the four rows:
//   11.1  no email content, credential or token in any page or log
//   11.2  no D1 drop, no overwrite — additive export only
//   11.3  frozen files honoured (docs/DO-NOT-TOUCH.md)
//   11.4  one change per deploy
//
// HARD RULE: a matched value is NEVER printed. Only the pattern name, the file and
// the line. Printing the secret to prove it is not leaked is the leak.
//
// Read-only: this script never writes, never queries D1, never deploys.
//
// Usage: node ops/phase11-safety.mjs [origin]

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, extname, relative } from 'node:path';

const origin = (process.argv[2] || 'https://digipincode.india-in.workers.dev').replace(/\/$/, '');
const UA = 'skm-site-monitor/1.0 (+https://skmstudio.pages.dev)';
const TS = Date.now();

let failures = 0;
const pass = (m) => console.log(`PASS  ${m}`);
const fail = (m) => { failures++; console.log(`FAIL  ${m}`); };
const note = (m) => console.log(`NOTE  ${m}`);
const info = (m) => console.log(`      ${m}`);

// ---------------------------------------------------------------------------
// The pattern set. High signal only: a loose 40-char rule matches every asset
// content hash, which turns a gate into noise nobody reads.
// ---------------------------------------------------------------------------
const PATTERNS = [
  ['github_pat', /github_pat_[A-Za-z0-9_]{20,}/],
  ['gh_token', /gh[pousr]_[A-Za-z0-9]{30,}/],
  ['aws_key_id', /AKIA[0-9A-Z]{16}/],
  ['google_api_key', /AIza[0-9A-Za-z_\-]{30,}/],
  ['slack_token', /xox[baprs]-[A-Za-z0-9\-]{10,}/],
  ['jwt', /eyJ[A-Za-z0-9_\-]{8,}\.eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}/],
  ['supabase_secret', /sb_secret_[A-Za-z0-9_\-]{10,}/],
  ['service_role_key', /service_role["']?\s*[:=]\s*["'][A-Za-z0-9_\-.]{20,}["']/],
  ['private_key_block', /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['bearer_literal', /[Bb]earer\s+[A-Za-z0-9_\-.]{25,}/],
  ['cf_token_assign', /(?:cf_token|cloudflare_api_token|CLOUDFLARE_API_TOKEN)\s*[:=]\s*["'][^"'${\s][^"']{15,}["']/i],
  // Email BODY markers: the shape a pasted Gmail message leaves behind. A site
  // page has no business carrying a message header.
  ['email_body_header', /(?:^|\n)\s*(?:From|To|Subject|Cc|Bcc):\s*\S+@\S+/m],
];

const EMAIL_RX = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Published on /contact on purpose (owner's own business address). Anything else
// appearing on a live page is a leak until the owner says otherwise.
const ALLOWED_EMAILS = new Set(['skmstudio.services@gmail.com']);

// =========================================================== Leg 1 — repo tree
console.log('\n== Leg 1 (11.1) — no credential or token in the repo ==');

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.astro', '.wrangler']);
const SCAN_DIRS = ['src', 'public', 'ops', 'scripts', 'docs', 'migrations', 'sql',
  '.github', 'analytics-worker', 'beacon-repo', 'sitemaps-worker', 'skm-ai-worker'];
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ico', '.woff', '.woff2',
  '.ttf', '.gz', '.zip', '.pdf', '.map']);

const walk = (dir, out = []) => {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { if (!SKIP_DIRS.has(name)) walk(p, out); }
    else if (st.size < 2_000_000 && !SKIP_EXT.has(extname(name))) out.push(p);
  }
  return out;
};

let scanned = 0;
const hits = [];
for (const dir of SCAN_DIRS) {
  for (const file of walk(dir)) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    scanned++;
    for (const [name, rx] of PATTERNS) {
      const m = rx.exec(text);
      if (m) hits.push({ pattern: name, file: relative('.', file), line: text.slice(0, m.index).split('\n').length });
    }
  }
}
info(`${scanned} files scanned across ${SCAN_DIRS.length} directories`);
if (hits.length === 0) pass('repo tree — zero credential-shaped strings (value never printed, by design)');
else for (const h of hits) fail(`repo tree — ${h.pattern} at ${h.file}:${h.line}`);

// A committed .env is the classic leak; the file must not exist in the tree.
if (existsSync('.env')) fail('.env is committed — move every value to Actions secrets');
else pass('repo tree — no committed .env');

// The owner's business address may live in config, but it must not be duplicated
// into page copy or public JSON. src/config/site.ts is the single source.
const dupEmail = [];
for (const file of walk('src').concat(walk('public'))) {
  const rel = relative('.', file);
  if (rel === join('src', 'config', 'site.ts')) continue;
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(EMAIL_RX)) {
    if (ALLOWED_EMAILS.has(m[0])) dupEmail.push(`${rel}`);
  }
}
if (dupEmail.length === 0) pass('repo tree — the business address appears only in src/config/site.ts');
else fail(`repo tree — business address hardcoded outside config: ${[...new Set(dupEmail)].join(', ')}`);

// =========================================================== Leg 2 — live pages
console.log('\n== Leg 2 (11.1) — no credential, token or email body on a live page ==');

const get = async (path) => {
  const url = new URL(path.startsWith('http') ? path : origin + path);
  url.searchParams.set('cb', TS);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html' }, redirect: 'manual' });
    return { res, body: await res.text(), path };
  } catch (e) {
    // A network refusal is a FAIL, never a crash and never a silent pass.
    return { res: { status: 0, headers: new Map() }, body: '', path, error: e.message };
  }
};

const STATIC = ['/', '/contact/', '/about/', '/privacy-policy/', '/search?q=744301', '/digipin/', '/status/'];
const discovered = [];
for (const part of ['/sitemap/pages.xml']) {
  try {
    const { res, body } = await get(part);
    const locs = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    info(`${part} — ${res.status} · ${locs.length} URLs`);
    for (const loc of locs) {
      const p = new URL(loc).pathname;
      if (!discovered.includes(p) && !STATIC.some((s) => s.split('?')[0] === p) && discovered.length < 4) discovered.push(p);
    }
  } catch (e) { note(`${part} — not readable: ${e.message}`); }
}
const TARGETS = [...STATIC, ...discovered];
info(`${TARGETS.length} live URLs checked`);

const liveEmails = new Map();
for (const path of TARGETS) {
  const { res, body } = await get(path);
  if (res.status !== 200) { fail(`${path} — answered ${res.status}, cannot be cleared`); continue; }
  let clean = true;
  for (const [name, rx] of PATTERNS) {
    if (rx.test(body)) { fail(`${path} — ${name} pattern present in the served HTML`); clean = false; }
  }
  for (const m of body.matchAll(EMAIL_RX)) {
    if (!ALLOWED_EMAILS.has(m[0])) { liveEmails.set(m[0], path); clean = false; }
  }
  if (clean) pass(`${path} — ${res.status} · ${body.length} B · no token, no unexpected email, no mail header`);
}
if (liveEmails.size) for (const [e, p] of liveEmails) fail(`unexpected email address on ${p} — domain ${e.split('@')[1]}`);

// ================================================== Leg 3 — frozen tags survive
console.log('\n== Leg 3 (11.1/11.3) — the frozen head tags survive the migration ==');

const home = await get('/');
const hb = home.body;
const tagChecks = [
  ['GSC verification meta', /<meta[^>]+name="google-site-verification"[^>]+content="[^"]{20,}"/.test(hb)],
  ['GSC verification file link', /google[0-9a-f]{16}\.html/.test(hb) || existsSync('public/google89ab3618a1b62b6f.html')],
  ['analytics beacon', /navigator\.sendBeacon\('\/api\/collect'/.test(hb) || /sendBeacon\("\/api\/collect"/.test(hb)],
  ['GA4 gtag', /googletagmanager\.com\/gtag\/js\?id=G-[A-Z0-9]{6,}/.test(hb)],
  ['Ahrefs analytics', /analytics\.ahrefs\.com\/analytics\.js/.test(hb)],
  ['canonical link', /<link rel="canonical" href="https:\/\/digipincode\.india-in\.workers\.dev/.test(hb)],
];
for (const [label, ok] of tagChecks) ok ? pass(`homepage — ${label} present`) : fail(`homepage — ${label} MISSING`);

const AD_MARKER = /(monetag|adsbygoogle|adsterra|highperformanceformat|zone-\d)/i;
if (AD_MARKER.test(hb)) pass('homepage — ad tag present (frozen, must survive every deploy)');
else note('homepage — no ad tag configured yet (Monetag not activated: the site is under 50 clicks)');

// ================================================== Leg 4 (11.2) — D1 untouched
console.log('\n== Leg 4 (11.2) — no D1 drop, no overwrite: the export is additive and SELECT-only ==');

const SQL_FILES = [];
for (const dir of ['ops', 'sql', 'scripts', 'migrations', '.github/workflows']) {
  for (const f of walk(dir)) if (/\.(mjs|js|ts|sql|yml|py)$/.test(f)) SQL_FILES.push(f);
}
// The gate's own pattern literals are not SQL — scanning itself would fail on its own regex.
const SELF = relative('.', new URL(import.meta.url).pathname);
const destructive = [];
for (const f of SQL_FILES) {
  if (relative('.', f) === SELF) continue;
  const text = readFileSync(f, 'utf8');
  const rx = /\b(DROP\s+TABLE|DROP\s+INDEX|TRUNCATE|ALTER\s+TABLE\s+\w+\s+DROP)\b/gi;
  for (const m of text.matchAll(rx)) {
    destructive.push(`${relative('.', f)}:${text.slice(0, m.index).split('\n').length} ${m[0].replace(/\s+/g, ' ').toUpperCase()}`);
  }
}
if (destructive.length === 0) pass(`no DROP / TRUNCATE / ALTER-DROP in ${SQL_FILES.length} SQL-bearing files`);
else for (const d of destructive) fail(`destructive DDL — ${d}`);

const exporter = readFileSync('ops/d1-export-chunks.mjs', 'utf8');
if (!/\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/.test(exporter.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')))
  pass('ops/d1-export-chunks.mjs — code contains no write statement (comments stripped first)');
else fail('ops/d1-export-chunks.mjs — a write statement appeared in the exporter');

// A DELETE is allowed only in the analytics worker's selftest, which cleans up the
// exact row it just created. Any other DELETE against the pincode DB is a fail.
const analytics = readFileSync('analytics-worker/src/index.js', 'utf8');
const deletes = [...analytics.matchAll(/DELETE FROM (\w+) WHERE ([\w.]+) = \?/g)];
const unscoped = deletes.filter((m) => !/^(id|host)$/.test(m[2]));
if (deletes.length && unscoped.length === 0)
  pass(`analytics-worker — ${deletes.length} DELETE statements, every one scoped to a single id/host (selftest cleanup, not the pincode DB)`);
else if (unscoped.length) fail(`analytics-worker — unscoped DELETE on ${unscoped.map((m) => m[1]).join(', ')}`);

note('live counts must still match the phase 10.6 baseline — villages 384,479 · pincodes 19,586 · states 37 · districts 805 · sub_districts 4,203');
note('this script does NOT query D1: the count proof is a read-only d1_studio SELECT (MAX(rowid) + COUNT), recorded in Notion');

// ================================================== Leg 5 (11.3) — frozen files
console.log('\n== Leg 5 (11.3) — every frozen file named in docs/DO-NOT-TOUCH.md exists ==');

const dnt = readFileSync('docs/DO-NOT-TOUCH.md', 'utf8');
const frozenTargets = [...dnt.matchAll(/^\|\s*`([^`]+)`/gm)].map((m) => m[1]);
const missing = [];
for (const t of frozenTargets) {
  const p = t.split('—')[0].split('→')[0].trim().split(/\s+and\s+/)[0].trim();
  if (/^[a-z0-9/._-]+$/i.test(p) && !existsSync(p)) missing.push(p);
}
info(`${frozenTargets.length} frozen rows in the register`);
if (missing.length === 0) pass('every file path named in the register exists in the repo');
else for (const p of missing) fail(`frozen file missing: ${p}`);

// The three-places rule needs the inline marker. Presence, not wording.
const inlineMarkers = ['src/layouts/Base.astro', 'src/middleware.ts', 'public/robots.txt']
  .filter((f) => existsSync(f) && /DO NOT TOUCH/i.test(readFileSync(f, 'utf8')));
if (inlineMarkers.length >= 2) pass(`inline ⛔ DO NOT TOUCH marker present in ${inlineMarkers.join(', ')}`);
else fail('the inline DO NOT TOUCH marker is missing from the frozen files');

// ================================================== Leg 6 (11.4) — one change
console.log('\n== Leg 6 (11.4) — one change per deploy ==');

const queue = JSON.parse(readFileSync('deploy-queue.json', 'utf8'));
if (Array.isArray(queue.repos) && queue.repos.length <= 1) pass(`deploy-queue.json — ${queue.repos.length} repo queued (batched bridge, one work unit)`);
else fail(`deploy-queue.json — ${queue.repos?.length} repos queued at once`);

const deployYml = readFileSync('.github/workflows/deploy.yml', 'utf8');
const ignored = ['ops/**', 'docs/**', '.github/workflows/**'].filter((p) => deployYml.includes(`'${p}'`));
if (ignored.length === 3) pass("deploy.yml — a gate/workflow/docs push cannot trigger a site rebuild (paths-ignore covers all three)");
else fail(`deploy.yml — paths-ignore is missing ${3 - ignored.length} of ops/**, docs/**, .github/workflows/**`);

// ================================================================== verdict
console.log(`\n${failures === 0 ? 'GREEN' : 'RED'} — phase 11 gate: ${failures} failure(s)`);
if (failures) console.log('A red run means the safety row is NOT met. Never tick the checklist row.');
process.exit(failures ? 1 : 0);
