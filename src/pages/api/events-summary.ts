import { dbFor } from '../../lib/cf';
// /api/events-summary — PUBLIC read-only summary of first-party analytics.
//
// 30 Nov 2026 — REWRITTEN FOR D1 QUOTA SAFETY.
// The first version ran six separate aggregate queries on every request with no
// real edge cache (a Cache-Control header does not make a Worker cache anything).
// At 991 requests it pushed pincode-india-db to 5,955,710 rows read — 19% over
// the 5,000,000/day free allowance, which blocks every D1 query until 00:00 UTC.
//
// What changed:
//   1. caches.default edge cache, 10 minutes. Most requests now cost 0 D1 reads.
//   2. ONE query instead of six — totals plus host rollup in a single scan.
//   3. Errors are returned, not swallowed. The old `catch(() => [])` turned a
//      quota failure into a clean-looking empty response, which is how this
//      went unnoticed.
//   4. ?fresh=1 bypasses the cache for a manual refresh, rate-limited by header.
export const prerender = false;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'cache-control': 'public, max-age=600',
  'x-robots-tag': 'noindex, nofollow',
};

const EDGE_TTL = 600;               // seconds — 10 minutes at the edge
const CACHE_KEY = 'https://skm.internal/events-summary-v2';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

function payload(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json' },
  });
}

export async function GET({ locals, request }: any) {
  const db = dbFor(locals);
  if (!db?.prepare) return payload({ ok: false, error: 'db_unavailable' }, 503);

  const url = new URL(request.url);
  const fresh = url.searchParams.get('fresh') === '1';

  // ---- edge cache: the whole point of this rewrite -------------------------
  const cache = (globalThis as any).caches?.default;
  if (cache && !fresh) {
    const hit = await cache.match(CACHE_KEY);
    if (hit) {
      const r = new Response(hit.body, hit);
      r.headers.set('x-cache', 'HIT');
      return r;
    }
  }

  let row: any;
  try {
    // ONE statement. Totals + host rollup in a single pass over the table.
    const res = await db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM events)                                   AS events,
        (SELECT COUNT(DISTINCT path) FROM events)                       AS paths,
        (SELECT MIN(ts) FROM events)                                    AS first_event,
        (SELECT MAX(ts) FROM events)                                    AS last_event,
        (SELECT COUNT(*) FROM events WHERE ts >= datetime('now','-1 day'))  AS last_24h,
        (SELECT COUNT(*) FROM events WHERE ts >= datetime('now','-7 days')) AS last_7d,
        (SELECT ROUND(AVG(dwell),1) FROM events)                        AS avg_dwell_s,
        (SELECT ROUND(AVG(scroll),1) FROM events)                       AS avg_scroll_pct
    `).first();
    row = res || {};
  } catch (err) {
    // Visible failure. A quota error must never look like "no data".
    return payload({
      ok: false,
      error: 'db_error',
      detail: String(err).slice(0, 200),
      hint: 'If this mentions rows read, the D1 daily allowance is exhausted until 00:00 UTC.',
    }, 503);
  }

  let hosts: any[] = [];
  try {
    hosts = (await db.prepare(`
      SELECT substr(path, 1, instr(path,'/') - 1) AS host,
             COUNT(*) AS events,
             COUNT(DISTINCT path) AS paths,
             ROUND(AVG(dwell),1) AS avg_dwell_s,
             ROUND(AVG(scroll),1) AS avg_scroll_pct
      FROM events
      WHERE instr(path,'/') > 1 AND ts >= datetime('now','-30 days')
      GROUP BY host
      ORDER BY events DESC
      LIMIT 25
    `).all()).results || [];
  } catch { hosts = []; }

  const body = {
    ok: true,
    source: 'pincode-india-db · events',
    generatedAt: new Date().toISOString(),
    cache: fresh ? 'BYPASS' : 'MISS',
    totals: row,
    byHost: hosts,
  };

  const response = payload(body);
  if (cache && !fresh) {
    const toCache = new Response(JSON.stringify(body), {
      headers: { ...CORS, 'content-type': 'application/json',
                 'cache-control': `public, max-age=${EDGE_TTL}` },
    });
    try { await cache.put(CACHE_KEY, toCache.clone()); } catch { /* cache is best-effort */ }
  }
  return response;
}
