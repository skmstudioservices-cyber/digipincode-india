import { dbFor } from '../../lib/cf';
// /api/collect — first-party, anonymous analytics (B8, extended 15 Oct 2026).
// One row per event in D1 `events`. No cookies, no PII, no precise location.
// D1 WRITES ONLY (never read here) so it can't burn the read budget.
// Accepts both a JSON Blob and a plain-text sendBeacon string. CORS open so our
// own sites (e.g. *.pages.dev near-me family) can beacon to this central collector.
// The `host` field is folded into `path` so events attribute to the right site
// without any schema change.
//
// v2 adds two decision signals the network audit consumes:
//   scroll : max scroll depth reached (0-100) — engagement / dwell quality
//   kw     : the search keyword typed on a /search page — keyword fuel
// Both are optional; if the columns are absent the insert degrades gracefully.
export const prerender = false;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'cache-control': 'no-store',
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function POST({ request, locals }: any) {
  try {
    const raw = await request.text().catch(() => '');
    let b: any = {};
    try { b = JSON.parse(raw); } catch { b = {}; }
    const db = dbFor(locals);
    if (!db?.prepare) return new Response('ok', { headers: CORS });

    // 19 Dec 2026 (health pass): the /search beacon in Base.astro sends no `host`,
    // so normalisation below could not prefix it and 484 of 923 events landed as a
    // bare '/search' (the events-summary host rollup read them as host ''). Fall
    // back to the request's own host, which is the host that served the page.
    let reqHost = '';
    try { reqHost = new URL(request.url).host; } catch {}
    const host = String(b.host || reqHost || '').slice(0, 100);
    let path = String(b.path || '').slice(0, 180);
    // Phase 9.1 (11 Dec 2026): ONE page must produce ONE path shape. Until now a
    // client that sent an absolute URL, a client that sent a bare hostname+path
    // and a client that sent a clean pathname all landed as different strings, so
    // the homepage was counted twice ("/" 113 rows vs "digipincode.india-in.workers.dev/"
    // 74 rows). Normalise to "<host><pathname>" on every write, from any client.
    path = path.replace(/^https?:\/\/[^/]+/i, '');        // absolute URL -> pathname
    if (host && path.indexOf(host) === 0) path = path.slice(host.length); // already prefixed
    if (path && path.charAt(0) !== '/') path = '/' + path;
    if (host && path.indexOf(host) !== 0) path = host + path;
    const ref = String(b.ref || '').slice(0, 200);
    const event = String(b.event || 'view').slice(0, 40);
    const dwell = Math.min(3600, Math.max(0, Number(b.dwell) || 0));
    const scroll = Math.min(100, Math.max(0, Number(b.scroll) || 0));
    const kw = String(b.kw || '').slice(0, 120);
    if (!path) return new Response('ok', { headers: CORS });

    const ts = new Date().toISOString();
    try {
      await db
        .prepare('INSERT INTO events (ts, path, ref, event, dwell, scroll, kw) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(ts, path, ref, event, dwell, scroll, kw)
        .run();
    } catch {
      // columns not migrated yet — fall back to the v1 shape
      await db
        .prepare('INSERT INTO events (ts, path, ref, event, dwell) VALUES (?, ?, ?, ?, ?)')
        .bind(ts, path, ref, event, dwell)
        .run();
    }
  } catch {
    /* analytics must never break anything */
  }
  return new Response('ok', { headers: CORS });
}
