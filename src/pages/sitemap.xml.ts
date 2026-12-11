import { dbFor, ctxFor } from '../lib/cf';
// src/pages/sitemap.xml.ts — Unified root sitemap index
// Partitions all directory URLs into 15K-URL chunks under /sitemap/part-N.xml
// Auto-updates as url_index rows grow or shrink.
export const prerender = false;
const CHUNK = 15000;

function indexResponse(body: string, maxAge: number) {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': `public, max-age=${maxAge}, s-maxage=${maxAge}`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function GET({ request, locals }) {
  const base = new URL(request.url).origin;
  const today = new Date().toISOString().slice(0, 10);
  try {
    const db = dbFor(locals);
    const cache = (globalThis as any).caches?.default;
    // Phase 10.3 (11 Dec 2026): the cache key carries a version. The child sitemaps
    // are edge-cached for 24h, so without a version bump a template change to the URL
    // it emits would keep serving the old XML for a day. Bump this when the emitted
    // URL shape changes.
    const key = new Request(request.url + (request.url.includes('?') ? '&' : '?') + 'sm=103', { method: 'GET' });
    if (cache) {
      try {
        const hit = await cache.match(key);
        if (hit && hit.status === 200) return hit;
      } catch {}
    }

    // Phase 10.2 (11 Dec 2026): count only the rows the parts can actually list.
    // url_index also holds an old slug scheme and a broken two-segment form (49,270
    // rows, all 404); counting them asked Google to fetch three child sitemaps that
    // are now empty. Cached under its own key so the scan runs once.
    let total = 0;
    if (db) {
      try {
        const m = await db.prepare("SELECT v FROM meta WHERE k = 'url_index_count_valid2'").first();
        total = Number((m as any)?.v || 0);
      } catch {}
      if (!total) {
        try {
          const row = await db.prepare("SELECT COUNT(*) AS total FROM url_index WHERE "
            + "((url_path >= '/india-IN-' AND url_path < '/india-IN.') OR (url_path >= 'india-IN-' AND url_path < 'india-IN.'))"
            + " AND instr(url_path,'/') <= 1").first();
          total = Number((row as any)?.total || 0);
          try { await db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('url_index_count_valid2', ?)").bind(String(total)).run(); } catch {}
        } catch {}
      }
    }
    const parts = Math.max(1, Math.ceil(total / CHUNK));

    let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n';
    xml += `  <sitemap>\n    <loc>${base}/sitemap/pages.xml</loc>\n    <lastmod>${today}</lastmod>\n  </sitemap>\n`;
    for (let i = 0; i < parts; i++) {
      xml += `  <sitemap>\n    <loc>${base}/sitemap/part-${i}.xml</loc>\n    <lastmod>${today}</lastmod>\n  </sitemap>\n`;
    }
    xml += '</sitemapindex>';

    const res = indexResponse(xml, 86400);
    if (cache) {
      try {
        const ctx = ctxFor(locals);
        const put = cache.put(key, res.clone());
        if (ctx?.waitUntil) ctx.waitUntil(put);
        else await put;
      } catch {}
    }
    return res;
  } catch {
    const fallback = '<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
      + `  <sitemap>\n    <loc>${base}/sitemap/pages.xml</loc>\n    <lastmod>${today}</lastmod>\n  </sitemap>\n</sitemapindex>`;
    return indexResponse(fallback, 300);
  }
}
