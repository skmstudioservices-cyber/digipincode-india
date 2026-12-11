import { dbFor, ctxFor } from '../../lib/cf';
// src/pages/sitemap/[part].xml.ts — Chunked child sitemaps (15k URLs each, keyset pagination, 24h edge cached)
export const prerender = false;
const CHUNK = 15000;
const MAX_HOPS = 3;
// Phase 10.2 (11 Dec 2026): url_index holds three URL generations — the current
// single-segment flat slug ("india-IN-…"), an old slug scheme ("indapur-…-pin-codes-…")
// and a broken two-segment form ("/india-IN/state-…"). Only the first resolves; the
// other 49,270 rows answer 404 (measured 11 Dec 2026). A sitemap may list final URLs
// only, so every query below is restricted to the flat scheme. The range uses
// idx_url_index_path and instr() rejects a value with an inner slash.
// url_index stores the same flat slug in TWO forms: with a leading slash
// ("/india-IN-…", the majority) and without ("india-IN-…"). Both are valid and the
// resolver now matches either. The two ranges below cover both, and the trailing
// instr() rejects the two-segment "/india-IN/state-…" form, which cannot resolve.
const VALID = "((url_path >= '/india-IN-' AND url_path < '/india-IN.')"
            + " OR (url_path >= 'india-IN-' AND url_path < 'india-IN.'))"
            + " AND instr(url_path,'/') <= 1";

const EMPTY_URLSET =
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>';

function xmlResponse(body: string, maxAge: number) {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': `public, max-age=${maxAge}, s-maxage=${maxAge}`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function GET({ request, params, locals }) {
  try {
    return await buildPart({ request, params, locals });
  } catch {
    return xmlResponse(EMPTY_URLSET, 300);
  }
}

async function buildPart({ request, params, locals }): Promise<Response> {
  const db = dbFor(locals);
  if (!db) return xmlResponse(EMPTY_URLSET, 300);
  const base = new URL(request.url).origin;
  const m = String((params as any).part || '').match(/^part-(\d+)$/);
  if (!m) return new Response('Not Found', { status: 404 });
  const i = parseInt(m[1], 10);

  const cache = (globalThis as any).caches?.default;
  // Phase 10.3 (11 Dec 2026): version in the cache key — see sitemap.xml.ts.
  const key = new Request(request.url + (request.url.includes('?') ? '&' : '?') + 'sm=103', { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit && hit.status === 200) return hit;
    } catch {}
  }

  let results: any[] = [];
  // Phase 10.2 (11 Dec 2026): cursors are namespaced v2 because every cursor
  // written before this fix points into the malformed region (all of it sorts
  // before the first valid row), which would make part-1 repeat part-0 once.
  const cursorKey = `part_start_15k_v3_${i}`;

  if (i === 0) {
    try {
      const r = await db.prepare('SELECT url_path, kind, state_slug, district_slug, pincode FROM url_index WHERE ' + VALID + ' ORDER BY url_path LIMIT ?').bind(CHUNK).all();
      results = (r as any).results || [];
      if (results.length === CHUNK) {
        const nextStart = results[results.length - 1].url_path;
        try { await db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('part_start_15k_v3_1', ?)").bind(nextStart).run(); } catch {}
      }
    } catch {}
  } else {
    // Check if cursor for part i is already cached
    let startCursor: string | null = null;
    try {
      const m1 = await db.prepare('SELECT v FROM meta WHERE k = ?').bind(cursorKey).first();
      startCursor = (m1 as any)?.v || null;
    } catch {}

    if (startCursor) {
      try {
        const r = await db.prepare('SELECT url_path, kind, state_slug, district_slug, pincode FROM url_index WHERE url_path > ? AND ' + VALID + ' ORDER BY url_path LIMIT ?').bind(startCursor, CHUNK).all();
        results = (r as any).results || [];
        if (results.length === CHUNK) {
          const nextStart = results[results.length - 1].url_path;
          try { await db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?, ?)').bind(`part_start_15k_v3_${i + 1}`, nextStart).run(); } catch {}
        }
      } catch {}
    } else {
      // Keyset walk forward from nearest known cursor
      try {
        let nearestIdx = -1;
        let nearestCursor: string | null = null;
        for (let k = i - 1; k >= 0 && k >= i - MAX_HOPS; k--) {
          const pm = await db.prepare('SELECT v FROM meta WHERE k = ?').bind(`part_start_15k_v3_${k}`).first();
          if ((pm as any)?.v) {
            nearestIdx = k;
            nearestCursor = (pm as any).v;
            break;
          }
        }

        if (nearestIdx >= 0 && nearestCursor) {
          let cur = nearestIdx;
          let curCursor = nearestCursor;
          while (cur < i && curCursor) {
            const nx = await db.prepare('SELECT url_path, kind, state_slug, district_slug, pincode FROM url_index WHERE url_path > ? AND ' + VALID + ' ORDER BY url_path LIMIT ?').bind(curCursor, CHUNK).all();
            const arr = (nx as any).results || [];
            if (!arr.length) { curCursor = null; break; }
            curCursor = arr[arr.length - 1].url_path;
            cur++;
            try { await db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?, ?)').bind(`part_start_15k_v3_${cur}`, curCursor).run(); } catch {}
          }
          if (cur === i && curCursor) {
            const r4 = await db.prepare('SELECT url_path, kind, state_slug, district_slug, pincode FROM url_index WHERE url_path > ? AND ' + VALID + ' ORDER BY url_path LIMIT ?').bind(curCursor, CHUNK).all();
            results = (r4 as any).results || [];
          }
        } else {
          // Bounded OFFSET fallback if no cursor exists
          const offset = i * CHUNK;
          const r5 = await db.prepare('SELECT url_path, kind, state_slug, district_slug, pincode FROM url_index WHERE ' + VALID + ' ORDER BY url_path LIMIT ? OFFSET ?').bind(CHUNK, offset).all();
          results = (r5 as any).results || [];
          if (results.length) {
            try {
              const prevStart = results[0].url_path;
              await db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?, ?)').bind(cursorKey, prevStart).run();
              if (results.length === CHUNK) {
                await db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?, ?)').bind(`part_start_15k_v3_${i + 1}`, results[results.length - 1].url_path).run();
              }
            } catch {}
          }
        }
      } catch {}
    }
  }

  if (!results || !results.length) return xmlResponse(EMPTY_URLSET, 300);

  const today = new Date().toISOString().slice(0, 10);
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n';
  for (const r of results as any[]) {
    let p = String(r.url_path || '').trim().replace(/^\/+|\/+$/g, '');
    if (!p) continue;
    // Phase 10.3 (11 Dec 2026): the canonical pincode URL is the PLAIN form
    // (…-district-{d}-pincode-{p}), because that is what every internal link on the
    // site points at. url_index stores the older …-city-{office}-… form, which the
    // link gate measured as 19,572 sitemap URLs with zero inbound internal links.
    // Emit the plain form here; the router 301s the city form to it. The keyset
    // cursor still uses r.url_path, so pagination is unchanged.
    if (r.kind === 'pincode' && r.pincode && r.state_slug && r.district_slug) {
      p = `india-IN-state-${r.state_slug}-district-${r.district_slug}-pincode-${r.pincode}`;
    }
    xml += `  <url>\n    <loc>${base}/${p}/</loc>\n    <lastmod>${today}</lastmod>\n  </url>\n`;
  }
  xml += '</urlset>';

  const res = xmlResponse(xml, 86400);
  if (cache) {
    try {
      const ctx = ctxFor(locals);
      const put = cache.put(key, res.clone());
      if (ctx?.waitUntil) ctx.waitUntil(put);
      else await put;
    } catch {}
  }
  return res;
}
