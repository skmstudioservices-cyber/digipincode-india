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
// Phase 12 (13 Dec 2026): the two ranges and the instr() guard now live in RANGES /
// takeAfter() below, one statement per range instead of one OR'd statement.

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

// Phase 12 (13 Dec 2026): the single OR query cost 229,264 rows per run. SQLite could
// not keep index order across a MULTI-INDEX OR, so it built a temp B-tree and
// materialised every in-range row (114,631) twice before applying LIMIT — index +
// table per row. The D1 Usage Check gate alarms above 100,000 rows per statement per
// run, so the sitemap tripped it daily and blocked phase 5.3.
// The two ranges are disjoint and ordered ('/' = 0x2F sorts before 'i' = 0x69), so
// walking them one after the other returns the same rows in the same order, and each
// query uses idx_url_index_path for BOTH the range and the ORDER BY — so LIMIT stops
// at 15,000 instead of the whole set. Same rows, same order, ~87% fewer reads.
// Phase 13 (14 Dec 2026): the lower bound was always `url_path > cursor`, with
// cursor = '' when null. SQLite then took `url_path > ''` as the index bound and
// kept `>= 'india-IN-'` as a residual filter, so the first page of the SECOND
// range walked the whole '/'-prefixed block before it matched: measured on
// pincode-india-db, part-6 read 41,457 rows to return 15,000. Bound each range
// with its own start instead — `>= start` when the cursor is null or sorts below
// the range — and the same 15,000 rows cost 15,000 reads (identical first and
// last url_path, checked against the live DB before the change).
const RANGES = [
  { lo: '/india-IN-', hi: '/india-IN.' },
  { lo: 'india-IN-', hi: 'india-IN.' },
];
const COLS = 'url_path, kind, state_slug, district_slug, pincode';

async function takeAfter(db: any, cursor: string | null, limit: number): Promise<any[]> {
  const out: any[] = [];
  for (const range of RANGES) {
    const want = limit - out.length;
    if (want <= 0) break;
    // '/' (0x2F) sorts before 'i' (0x69), so a cursor from the first range sits
    // below the second range's start and must not be used as its lower bound.
    const useCursor = !!cursor && cursor > range.lo;
    const op = useCursor ? '>' : '>=';
    const from = useCursor ? cursor : range.lo;
    try {
      const r = await db.prepare(
        `SELECT ${COLS} FROM url_index WHERE url_path ${op} ?`
        + " AND url_path < ? AND instr(url_path,'/') <= 1 ORDER BY url_path LIMIT ?"
      ).bind(from, range.hi, want).all();
      for (const row of ((r as any).results || [])) out.push(row);
    } catch {}
  }
  return out;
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
  // Health pass 23 Dec 2026 00:20 IST (quota escalation, cache rung): the key
  // was built from request.url, so every crawler variant that carried a query
  // string (or a cache-buster) created its OWN entry and its own 15,000-row
  // read. Measured on 22 Dec: 3,784,476 rows read across 1,843 queries, and
  // this statement alone reads exactly 15,000 rows per build — ~252 builds in
  // one day, i.e. the whole 5M/day budget. The key is now origin+pathname only,
  // so all variants share one entry per colo.
  const _u = new URL(request.url);
  const key = new Request(_u.origin + _u.pathname + '?sm=103', { method: 'GET' });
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
      results = await takeAfter(db, null, CHUNK);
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
        results = await takeAfter(db, startCursor, CHUNK);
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
            const arr = await takeAfter(db, curCursor, CHUNK);
            if (!arr.length) { curCursor = null; break; }
            curCursor = arr[arr.length - 1].url_path;
            cur++;
            try { await db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?, ?)').bind(`part_start_15k_v3_${cur}`, curCursor).run(); } catch {}
          }
          if (cur === i && curCursor) {
            results = await takeAfter(db, curCursor, CHUNK);
          }
        } else {
          // No cursor anywhere yet (phase 12): walk forward from the first row and
          // store each chunk start as we pass it. Same rows as the old OFFSET, but
          // every statement is LIMIT-bounded instead of a full-range sort.
          let walkCursor: string | null = null;
          let cur = 0;
          while (cur <= i) {
            const arr = await takeAfter(db, walkCursor, CHUNK);
            if (!arr.length) break;
            if (cur === i) results = arr;
            walkCursor = arr[arr.length - 1].url_path;
            try { await db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?, ?)').bind(`part_start_15k_v3_${cur + 1}`, walkCursor).run(); } catch {}
            if (arr.length < CHUNK) break;
            cur++;
          }
          if (results.length) {
            try { await db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?, ?)').bind(cursorKey, results[0].url_path).run(); } catch {}
          }
        }
      } catch {}
    }
  }

  // Phase 13 (14 Dec 2026): the final (short) part is the only place the true total
  // is known without a full-table COUNT — i*CHUNK + rows returned. Record it so
  // /sitemap.xml can size the chunk list from one meta row instead of scanning
  // url_index (163,893 rows/run, 4 runs on 13 Dec = 655,572 rows, the statement the
  // D1 Usage Check gate failed on). ceil((i*CHUNK + n)/CHUNK) = i+1 for 1 <= n < CHUNK,
  // so the index still lists exactly these parts. Additive write to a meta key; it
  // never touches url_index and never removes a row.
  if (results && results.length && results.length < CHUNK) {
    const knownTotal = i * CHUNK + results.length;
    try { await db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('url_index_count_valid2', ?)").bind(String(knownTotal)).run(); } catch {}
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

  // Health pass 23 Dec 2026 00:20 IST: TTL left at 86400 on purpose. Sitemap &
  // Robots Hygiene Rule Zero pins the known-good header at max-age=86400, and a
  // longer TTL would serve a stale <lastmod> for days — rule 15. The read saving
  // comes from the cache KEY above, not from a longer life.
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
