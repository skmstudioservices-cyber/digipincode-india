// middleware.ts — three jobs:
// 1) D1 read-replication session: wrap the D1 binding so reads route to the
//    nearest replica (D1 Sessions API). Never mutates shared env.
// 2) Edge caching for GET HTML pages (Q43b): served from Cloudflare's edge
//    cache for 7 days before D1 is touched again. Excludes /search, /saved,
//    /api/*, anything with a query string or file extension, and non-200s.
//    CACHE_VERSION: bump after big template changes to serve fresh HTML.
// 3) Table of Contents (user request): WordPress-style "On this page" box,
//    injected SERVER-SIDE into the raw HTML so it works for visitors AND
//    appears in the HTML that AI crawlers fetch (no JS needed to see it).
import { defineMiddleware } from 'astro:middleware';

// 30 Oct 2026 (D1 read incident): this is now the ONLY cache-bust control.
// Previously the key used CF_VERSION_METADATA.id, so EVERY deploy wiped the whole
// HTML cache -> every URL became a cold render -> a D1 read storm on each release
// (3 deploys on 29 Oct = 3 full recrawls). Bump this constant by hand when the
// page template changes and you need a global purge.
const CACHE_VERSION = 'v7' // bumped 30 Oct 2026: one-time purge of HTML cached by the per-deploy key
const PAGE_TTL = 60 * 60 * 24 * 7; // 7 days
const SKIP = ['/api/', '/search', '/saved', '/sitemap', '/404'];

// --- Table of Contents injection -------------------------------------------
// Finds every <h2>Heading</h2> in the page, gives each an id, and inserts a
// clickable TOC box right after the update banner (or before the first h2).
// Only pages with 3+ sections get a TOC (search/saved pages auto-skip).
function withToc(html: string): string {
  const re = /<h([23])>([^<]+)<\/h\1>/g;
  const items: { id: string; lvl: number; title: string }[] = [];
  let n = 0;
  const out = html.replace(re, (_full, lvl, txt) => {
    const id = `toc-${n++}`;
    items.push({ id, lvl: Number(lvl), title: String(txt).trim() });
    return `<h${lvl} id="${id}">${txt}</h${lvl}>`;
  });
  if (items.filter((x) => x.lvl === 2).length < 3) return out;

  let list = '';
  let openSub = false;
  for (const it of items) {
    if (it.lvl === 2) {
      if (openSub) { list += '</ul></li>'; openSub = false; }
      else if (list) { list += '</li>'; }
      list += `<li><a href="#${it.id}">${it.title}</a>`;
    } else {
      if (!openSub) { list += '<ul>'; openSub = true; }
      list += `<li><a href="#${it.id}">${it.title}</a></li>`;
    }
  }
  if (openSub) list += '</ul></li>'; else if (list) list += '</li>';
  const inner = `<ol>${list}</ol>`;

  const style =
    '<style>.toc{background:#fff;border:1px solid #e3e8f0;border-radius:12px;padding:.5rem 1.1rem;margin:1rem 0}.toc summary{cursor:pointer;font-weight:700;color:#12263f;font-size:1rem;padding:.3rem 0;list-style:none}.toc summary::-webkit-details-marker{display:none}.toc summary::after{content:" ▾";color:#1a5fb4}.toc[open] summary::after{content:" ▴"}.toc ol{margin:.5rem 0 .6rem;padding-left:1.3rem}.toc ul{margin:.2rem 0;padding-left:1rem}.toc li{margin:.25rem 0}.toc a{font-size:.92rem}html{scroll-behavior:smooth}@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}h2[id],h3[id]{scroll-margin-top:84px}</style>';
  const nav =
    `<details class="toc" aria-label="Table of contents">${style}` +
    '<summary>📑 On this page</summary>' + inner + '</details>';
  if (out.includes('class="update-banner"')) {
    return out.replace(/(<div class="update-banner"[\s\S]*?<\/div>)/, (m) => m + nav);
  }
  return out.replace('<h2 id="toc-0">', nav + '<h2 id="toc-0">');
}

export const onRequest = defineMiddleware(async (context, next) => {
  // --- Canonical host (B11): pages.dev 301 -> workers.dev so Google indexes ONE host ---
  const _cu = new URL(context.request.url);
  if (_cu.hostname.endsWith('.pages.dev') && context.request.method === 'GET') {
    return Response.redirect(`https://digipincode.india-in.workers.dev${_cu.pathname}${_cu.search}`, 301);
  }
  // --- Geo guard (3 Nov 2026, user rule): India-only traffic ---
  // Every request from outside India is refused, EXCEPT Googlebot and the other
  // Google indexing crawlers (they crawl from US IPs and must stay allowed or
  // the site can never be indexed). Measured 2 Nov: 48,204 UA-less requests from
  // US were burning CPU and D1 on cold renders — this blocks that entire class
  // at the cheapest possible point (before any URL parse or render).
  // Cached for a year so repeat offenders cost zero CPU.
  const _cf = (context.request as any).cf || {};
  const _country = String(_cf.country || '');
  const _uaGeo = (context.request.headers.get('user-agent') || '');
  // Allowed regardless of country: search-index crawlers (Google + Bing) and the
  // chat-retrieval agents (they fetch one page per human action, so volume is low).
  // 22 Nov 2026 SKM audit: our OWN automation was being geo-refused. GitHub Actions
  // runners sit in the US, so daily-indexnow.mjs (UA digipincode-indexnow/1.0) got
  // 403 "Not available in your region" on /sitemap.xml and silently exited 0 —
  // 24 requests/24h, 100% 403 (CF trace). Same for Google-Site-Verification and the
  // examstatus self-audit bot. Added to the non-IN allowlist; the bot BLOCK list is untouched.
  // 25 Nov 2026 SKM audit: our OWN monitors were geo-refused too. Site Monitor and
  // Health Check run from US GitHub runners, so every run returned 403 and the
  // monitor logged 6 false "site DOWN" failures each cycle (03:55 IST run: all
  // six 403). Added the two monitor UAs below so a health check measures the site,
  // not the geo guard. They are matched before any render, so no D1 cost.
  const _isGoogleIndexer = /googlebot|google-inspectiontool|adsbot-google|mediapartners-google|apis-google|googleother|storebot-google|bingbot|msnbot|adidxbot|claude-user|claude-searchbot|chatgpt-user|oai-searchbot|perplexity-user|digipincode-indexnow|google-site-verification|examstatusauditbot|skm-site-monitor|skm-network-audit/i.test(_uaGeo);
  if (_country && _country !== 'IN' && !_isGoogleIndexer) {
    return new Response('Not available in your region', {
      status: 403,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'public, max-age=31536000, immutable',
        'x-robots-tag': 'noindex',
      },
    });
  }

  // --- Bot guard (D1 read protection, 14 Oct 2026) ---
  // Known AI / heavy crawlers that ignore robots.txt and burn D1 reads on
  // cold (uncached) unique URLs. Googlebot/Bingbot and real search engines
  // are never matched here. Mirrors the robots.txt AI-block list.
  const _ua = (context.request.headers.get('user-agent') || '').toLowerCase();
  // Amzn-SearchBot deliberately NOT blocked (15 Oct 2026): it powers Alexa/Rufus AI-search
  // and does NOT train AI models — blocking it forfeits AI-search eligibility. Edge cache absorbs it.
  // 26 Oct 2026 SKM audit: 'oai-searchbot' removed from BOT_BLOCK - repo robots.txt
  // (24 Oct, rule 434) ALLOWS OAI-SearchBot for AI-search visibility, so the
  // middleware 403 was silently contradicting robots.txt. Edge cache absorbs it.
  // 30 Oct 2026 POLICY (mirrors robots.txt):
  //   ALLOWED through this middleware = search engines + AI agents that fetch a page
  //   because a HUMAN asked (Claude-User, ChatGPT-User, Perplexity-User) + AI search
  //   index crawlers (OAI-SearchBot, Claude-SearchBot, Amzn-SearchBot). An AI answer
  //   that cites us is traffic; a training run is not.
  //   BLOCKED = training-only crawlers (GPTBot, ClaudeBot, CCBot, Google-Extended,
  //   Bytespider, meta-external*, cohere-ai...) and bulk SEO/data scrapers.
  //   Deliberately NOT in BOT_BLOCK: claude-user, claude-searchbot, chatgpt-user,
  //   perplexity-user, amzn-searchbot, oai-searchbot.
  const BOT_BLOCK = ['reflectionbot','exasearchbot','exauser','ccbot','bytespider','petalbot','mj12bot','dotbot','dataforseobot','semrushbot','ahrefsbot','baiduspider','yandexbot','sogou','scrapy','diffbot','omgili','timpibot','gptbot','chatgpt agent','claudebot','claude-web','anthropic-ai','perplexitybot','google-extended','meta-externalagent','meta-externalfetcher','cohere-ai','youbot','iaskspider','webzio','linespider','aihitbot','velenpublicwebcrawler','img2dataset','icc-crawler','amazonbot','applebot-extended','ahrefssiteaudit','tlm-scanner','l9scan','leakix','cms-checker'];  // 16 Oct 2026 SKM audit: enforce robots Amzn-SearchBot block in middleware + close AhrefsSiteAudit/tlm-scanner/l9scan gaps (top non-blocked read burners)
  if (_ua && BOT_BLOCK.some((b) => _ua.includes(b))) {
    return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
  }

  // --- Bot ALLOWLIST (2 Nov 2026, owner directive: Googlebot only) ---
  // Previous policy was a blocklist, which only stopped named crawlers. It left
  // every unnamed scraper and every spoofed-browser farm free to render cold
  // URLs and burn D1 reads. This inverts the rule: if the UA looks like a
  // crawler at all, it must prove it is Googlebot or it is refused.
  // Mirrors robots.txt (which is advisory only).
  const BOT_ALLOW = ['googlebot', 'google-inspectiontool', 'adsbot-google',
    'mediapartners-google', 'apis-google', 'feedfetcher-google',
    'bingbot', 'msnbot', 'adidxbot', 'duckduckbot',
    'skm-site-monitor', 'skm-network-audit']; // our own monitors must keep working
  // 8 Nov 2026 SKM audit: bingbot/msnbot/adidxbot/duckduckbot added. The geo-guard
  // above already allows Bing indexers and robots.txt allows them, but this
  // allowlist was blocking them -> 69 bingbot 403s on 1-8 Nov (indexing loss).
  const BOT_TOKENS = ['bot', 'crawler', 'spider', 'scrape', 'slurp', 'archiver',
    'fetcher', 'curl', 'wget', 'python', 'go-http-client', 'headless', 'phantom',
    'exabot', 'ia_archiver', 'facebookexternalhit', 'monitor', 'audit', 'scan',
    'probe', 'checker', 'validator', 'lighthouse'];
  const _isBot = BOT_TOKENS.some((t) => _ua.includes(t));
  const _isAllowedBot = BOT_ALLOW.some((a) => _ua.includes(a));
  if (_ua && _isBot && !_isAllowedBot) {
    return new Response('Forbidden', {
      status: 403,
      headers: {
        'cache-control': 'public, max-age=31536000, immutable',
        'x-robots-tag': 'noindex',
      },
    });
  }

  // --- Empty-UA guard (D1 read protection, 15 Oct 2026) ---
  // CF analytics show the single biggest D1 read drain is UA-less traffic:
  // ~13.7k req/day to this worker (more than every named bot combined), hitting
  // the hierarchy catch-all and timing out (504). Every real browser and every
  // legitimate crawler sends a User-Agent, so we refuse UA-less requests.
  // /api/* is exempt so the first-party /api/collect beacon keeps working.
  const _path0 = new URL(context.request.url).pathname;
  // 3 Nov 2026: the block was `no-store`, so every repeat hit re-invoked the
  // Worker (48,204 UA-less US hits/day -> 504 + CPU exhaustion). Cache the
  // block at the edge for a year: repeat offenders then cost zero CPU, zero D1.
  if (!_ua && !_path0.startsWith('/api/')) {
    return new Response('Forbidden', {
      status: 403,
      headers: {
        'cache-control': 'public, max-age=31536000, immutable',
        'x-robots-tag': 'noindex',
      },
    });
  }

  // --- Spoofed-browser scraper guard (1 Nov 2026 SKM D1 read audit) ---
  // CF analytics 1 Nov: 13.3k req/day arrive as
  // "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:151.0) Gecko/20100101 Firefox/151.0"
  // plus ~34k UA-less hits from the same actor. Firefox dropped macOS 10.15 long ago,
  // so that fingerprint is a scraper replaying our pincode dataset, not a browser.
  // Each hit is a cache miss -> full Astro render -> ~2.4 D1 queries (~900k rows/day).
  if (_ua.includes('firefox/151.0') && _ua.includes('mac os x 10.15')) {
    return new Response('Forbidden', {
      status: 403,
      headers: { 'cache-control': 'public, max-age=31536000, immutable', 'x-robots-tag': 'noindex' },
    });
  }

  // --- Bogus cache-key prefix guard (29 Oct 2026, D1 read incident) ---
  // Requests shaped /<uuid>/... are Workers Cache API keys, never real pages.
  // A UA-less crawler landed on one (it answered 200 because the Astro
  // catch-all matched), followed that page's RELATIVE links, and generated
  // thousands of unique URLs -> every one a cache miss -> 18.6M D1 rows read
  // in 11h (373% of the 5M/day free cap) plus ~29k 504s from retry storms.
  // 410 Gone kills the whole subtree instantly at zero D1 cost.
  if (/^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/|$)/i.test(_path0)) {
    return new Response('Gone', {
      status: 410,
      headers: { 'cache-control': 'public, max-age=86400', 'x-robots-tag': 'noindex' },
    });
  }

  // --- Cache-key prefix leak guard (30 Oct 2026, D1 read + 504 incident) ---
  // The HTML edge-cache key is built as `/${CACHE_VERSION}${pathname}`, so every
  // cache entry is stored under a synthetic `/v7/<path>` URL. A crawler found
  // that shape and started requesting `/v7/<path>` directly. Those requests are
  // cache MISSES by definition (their own key becomes `/v7/v7/<path>`), so each
  // one forced a full Astro render + D1 read, and ~half of them timed out (504).
  // Measured 30 Oct 09:00-17:30 UTC: 16.5k 504s and 17.1M D1 rows read (341% of
  // the 5M/day free cap). `/v7/` is not a real route and is not in any sitemap,
  // so 410 Gone kills the subtree at zero D1 cost.
  // RULE: the cache-key prefix must never be reachable as a page. If CACHE_VERSION
  // is bumped, add the new value here (and keep the old one for a week).
  if (/^\/v\d+(\/|$)/i.test(_path0)) {
    return new Response('Gone', {
      status: 410,
      headers: { 'cache-control': 'public, max-age=86400', 'x-robots-tag': 'noindex' },
    });
  }

  // Protect the expensive /search endpoint: crawlers and empty-UA agents hammering
  // it burn D1 reads (the top read drain). Real browsers always send a user-agent.
  if (new URL(context.request.url).pathname.startsWith('/search') && (!_ua || BOT_BLOCK.some((b) => _ua.includes(b)))) {
    return new Response('Forbidden', {
      status: 403,
      headers: { 'cache-control': 'public, max-age=31536000, immutable', 'x-robots-tag': 'noindex' },
    });
  }

  // --- D1 read-replication session ---
  const rt = (context.locals as any).runtime;
  const db = rt?.env?.DB;
  if (db && typeof db.withSession === 'function') {
    try {
      const session = db.withSession();
      (context.locals as any).runtime = { ...rt, env: { ...rt.env, DB: session } };
    } catch {
      // replication not available (e.g. local dev) — fall through to primary
    }
  }

  // --- edge cache for cacheable HTML pages ---
  const req = context.request;
  const url = new URL(req.url);
  // Query strings are intentionally NOT excluded: the cache key below already
  // ignores them, so ?utm=/?fbclid= bot hits share the cached entry instead of
  // bypassing the cache and burning a D1 read on every request.
  const cacheable =
    req.method === 'GET' &&
    !url.pathname.includes('.') &&
    !SKIP.some((p) => url.pathname === p || url.pathname.startsWith(p));
  const cache = (globalThis as any).caches?.default;
  // Auto cache-bust: Cloudflare's version_metadata.id changes on EVERY deploy,
  // so the HTML cache key changes with each release and stale pages never persist.
  const CV = CACHE_VERSION; // stable across deploys — see CACHE_VERSION note above
  const cacheKey = () => new Request(`${url.origin}/${CV}${url.pathname}`, { method: 'GET' });

  if (cacheable && cache) {
    try {
      const hit = await cache.match(cacheKey());
      if (hit) {
        // FIX (23 Sep 2026): the Workers Cache API returns a Response with
        // IMMUTABLE headers. Returning it raw made Astro's RenderContext
        // throw "TypeError: Can't modify immutable headers" -> 500 on every
        // cache HIT. Re-wrap with a mutable Headers copy.
        //
        // 8 Dec 2026 (phase 1.2/1.3 of the D1 -> JSON checklist): re-assert the
        // Cache-Control contract on every HIT. A stored copy keeps the header it
        // was cached with for up to PAGE_TTL (7 days), so after a header change
        // the edge kept serving the OLD contract — live check at 22:06 IST showed
        // `public, max-age=3600, s-maxage=604800` with the stale-* rungs missing.
        // Setting it here fixes every hit immediately, with NO cache purge (a
        // purge is the D1 read storm this whole migration exists to avoid).
        const hh = new Headers(hit.headers);
        hh.set('Cache-Control', `public, max-age=3600, s-maxage=${PAGE_TTL}, stale-while-revalidate=86400, stale-if-error=86400`);
        return new Response(hit.body, { status: hit.status, headers: hh });
      }
    } catch {}
  }

  // D1-resilience. Rewritten 8 Dec 2026.
  //
  // The old behaviour served a 200 "we're busy" page with noindex. That is the
  // worst of both worlds: the searcher gets nothing useful AND noindex tells
  // Google to drop the URL. On a quota block that would quietly de-index the
  // whole site over a few crawls.
  //
  // New order, best to worst:
  //   1. the last good copy of THIS page from the edge cache  -> 200
  //   2. a 503 with Retry-After                              -> Google keeps the
  //      URL, retries later, and does not treat it as a removal
  // A 503 is the correct signal for "temporarily unavailable". A 200 with
  // noindex is not.
  let res: Response;
  try {
    res = await next();
  } catch (e) {
    // 1. last-known-good for this exact URL
    try {
      if (cache) {
        const cached = await cache.match(cacheKey());
        if (cached) {
          const h = new Headers(cached.headers);
          h.set('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400, stale-if-error=86400');
          h.set('X-Digipincode-Fallback', 'stale-cache');
          return new Response(cached.body, { status: 200, headers: h });
        }
      }
    } catch {
      /* fall through to the 503 */
    }

    // 2. nothing cached: tell Google this is temporary, do not tell it to drop the page
    const fallback = `<!doctype html><html lang="en"><head><meta charset="utf-8">`
      + `<meta name="viewport" content="width=device-width, initial-scale=1">`
      + `<meta name="google-site-verification" content="GlkDu5ZL-CyyKjwPSj9d9X3Y2qsHUj_qAwRwxiLr7nI" />`
      + `<meta name="google-site-verification" content="Y_eKs_NNxezM-xRutg7oqy5Ga7qwl1W_ZbIPLGmn3pI" />`
      + `<title>Digipincode — briefly busy</title>`
      + `<meta name="robots" content="noindex, follow"></head><body style="font-family:system-ui;max-width:640px;margin:60px auto;padding:0 20px">`
      + `<h1>Briefly busy</h1><p>Our data service is catching up. Refresh in a moment, or browse by state.</p>`
      + `<p><a href="/">← Home</a> · <a href="/states">All states</a></p></body></html>`;
    return new Response(fallback, {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': '120',
        'X-Digipincode-Fallback': 'busy-503',
      },
    });
  }

  if (cacheable && cache && res.status === 200 && (res.headers.get('content-type') || '').includes('text/html')) {
    // Read the body ONCE — a second res.text() would throw (body already used).
    let raw: string;
    try {
      raw = await res.text();
    } catch {
      return res;
    }
    const html = withToc(raw);
    // FIX (23 Sep 2026): passing res.headers straight into new Response() makes
    // the new response's headers IMMUTABLE (guard is inherited), so the
    // headers.set() below threw "TypeError: Can't modify immutable headers" and
    // every cache-MISS HTML page returned a 500. Copy into a fresh Headers.
    const headers = new Headers(res.headers);
    // stale-while-revalidate keeps serving instantly while a fresh copy builds;
    // stale-if-error keeps the page up if the origin starts failing.
    headers.set('Cache-Control', `public, max-age=3600, s-maxage=${PAGE_TTL}, stale-while-revalidate=86400, stale-if-error=86400`);
    const fresh = new Response(html, { status: res.status, headers });
    try {
      const ctx = (context.locals as any).runtime?.ctx;
      const put = cache.put(cacheKey(), fresh.clone());
      if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
    } catch {
      /* caching must never break the page */
    }
    return fresh;
  }
  return res;
});
