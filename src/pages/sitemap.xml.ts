import { dbFor, ctxFor } from '../lib/cf';
// src/pages/sitemap.xml.ts — Unified root sitemap index
// Partitions all directory URLs into 15K-URL chunks under /sitemap/part-N.xml
// Auto-updates as url_index rows grow or shrink.
export const prerender = false;
const CHUNK = 15000;
// Phase 13 (14 Dec 2026): last verified part count (13 Dec 2026 — 8 parts,
// 114,775 URLs, all 200 with no redirect). Used only when both the cached count
// and the part cursor keys are missing, so the index never falls back to a
// full-table scan on url_index.
const FALLBACK_PARTS = 8;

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
        // Phase 13 (14 Dec 2026): the fallback here was a full-table COUNT over
        // url_index — 163,893 rows read in a single run, 4 runs on 13 Dec
        // (655,572 rows, 13% of the 5,000,000/day cap) and the exact statement the
        // D1 Usage Check gate failed on every scheduled run from 13 Dec onward.
        // The number is only used to size the chunk list, and the part generator
        // already records one cursor key per non-final part, so derive the part
        // count from those keys instead: ~12 rows read, never a scan. Same output
        // for today's data (114,631 -> 8 parts), which gate 10.2 verified live on
        // 13 Dec 22:43 across all 114,775 emitted URLs.
        // If the cursor keys are also gone, fall back to the last verified part
        // count rather than to a scan: listing too many parts costs one empty
        // child sitemap, listing too few would drop ~100k URLs from Google's view.
        try {
          const r = await db.prepare(
            "SELECT k FROM meta WHERE k >= 'part_start_15k_v3_' AND k < 'part_start_15k_v3`'"
          ).all();
          let lastPart = 0;
          for (const row of ((r as any)?.results || [])) {
            const n = parseInt(String((row as any).k).slice('part_start_15k_v3_'.length), 10);
            if (Number.isFinite(n) && n > lastPart) lastPart = n;
          }
          total = lastPart > 0 ? (lastPart + 1) * CHUNK : FALLBACK_PARTS * CHUNK;
        } catch { total = FALLBACK_PARTS * CHUNK; }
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
