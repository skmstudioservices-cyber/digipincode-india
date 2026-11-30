// /api/events-summary — PUBLIC read-only summary of first-party analytics.
//
// Why this exists (30 Nov 2026): the beacon has been writing to the `events`
// table in pincode-india-db all along, but the only way to see it was
// /admin?pw=<ADMIN_KEY>. The insights were real and invisible. This exposes
// aggregates only — no raw rows, no referrers, no paths with query strings.
//
// Privacy: the beacon never stores an IP, a cookie or a precise location. The
// only user-derived field is `kw`, the term typed into a search box, and it is
// returned here as an aggregate count, never tied to a session.
//
// Cost: D1 reads are the scarce resource (2.4M rows read in the last window),
// so this is one statement set, cached at the edge for 5 minutes.
export const prerender = false;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'cache-control': 'public, max-age=300',
  'x-robots-tag': 'noindex, nofollow',
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function GET({ locals }: any) {
  const db = locals?.runtime?.env?.DB;
  if (!db?.prepare) {
    return new Response(JSON.stringify({ ok: false, error: 'db_unavailable' }), {
      status: 503, headers: { ...CORS, 'content-type': 'application/json' },
    });
  }

  const q = (sql: string) => db.prepare(sql).all().then((r: any) => r?.results || []).catch(() => []);

  const [totals, byHost, topPaths, byEvent, keywords, byDay] = await Promise.all([
    q(`SELECT COUNT(*) AS events,
              COUNT(DISTINCT path) AS paths,
              MIN(ts) AS first_event,
              MAX(ts) AS last_event,
              SUM(CASE WHEN ts >= datetime('now','-1 day')  THEN 1 ELSE 0 END) AS last_24h,
              SUM(CASE WHEN ts >= datetime('now','-7 days') THEN 1 ELSE 0 END) AS last_7d,
              ROUND(AVG(dwell), 1) AS avg_dwell_s,
              ROUND(AVG(scroll), 1) AS avg_scroll_pct
       FROM events`),
    q(`SELECT substr(path, 1, instr(path,'/') - 1) AS host,
              COUNT(*) AS events,
              COUNT(DISTINCT path) AS paths,
              ROUND(AVG(dwell),1) AS avg_dwell_s,
              ROUND(AVG(scroll),1) AS avg_scroll_pct
       FROM events
       WHERE instr(path,'/') > 1
       GROUP BY host
       ORDER BY events DESC
       LIMIT 25`),
    q(`SELECT path, COUNT(*) AS events, ROUND(AVG(dwell),1) AS avg_dwell_s
       FROM events
       WHERE ts >= datetime('now','-7 days')
       GROUP BY path
       ORDER BY events DESC
       LIMIT 25`),
    q(`SELECT event, COUNT(*) AS n FROM events GROUP BY event ORDER BY n DESC LIMIT 10`),
    q(`SELECT kw, COUNT(*) AS n
       FROM events
       WHERE event = 'search' AND kw IS NOT NULL AND kw <> ''
       GROUP BY kw
       ORDER BY n DESC
       LIMIT 40`),
    q(`SELECT date(ts) AS day, COUNT(*) AS events
       FROM events
       WHERE ts >= datetime('now','-30 days')
       GROUP BY day
       ORDER BY day DESC
       LIMIT 30`),
  ]);

  return new Response(JSON.stringify({
    ok: true,
    source: 'pincode-india-db · events',
    generatedAt: new Date().toISOString(),
    totals: totals[0] || {},
    byHost,
    topPaths,
    byEvent,
    keywords,
    byDay,
  }), { headers: { ...CORS, 'content-type': 'application/json' } });
}
