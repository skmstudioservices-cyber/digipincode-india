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
import { cf, ctxFor } from './lib/cf';

// 30 Oct 2026 (D1 read incident): this is now the ONLY cache-bust control.
// Previously the key used CF_VERSION_METADATA.id, so EVERY deploy wiped the whole
// HTML cache -> every URL became a cold render -> a D1 read storm on each release
// (3 deploys on 29 Oct = 3 full recrawls). Bump this constant by hand when the
// page template changes and you need a global purge.
const CACHE_VERSION = 'v31' // 22 Dec 2026: refresh cached HTML after the homepage and shared header/footer UI redesign; prior v28 HTML remains isolated and expires naturally. // bumped 18 Dec 2026 (health pass, 23:15 IST): phase 8.5 removed the three past-dated festival blocks (Karva Chauth 29 Oct, Diwali 8 Nov, Chhath 13-16 Nov) and the old '6 lakh villages / 1.5 lakh+ pincodes' chips from src/pages/index.astro AFTER the v26 bump on 11 Dec, so the /v26/ homepage entry kept serving the pre-removal HTML and the live page still showed all three festival blocks on 18 Dec. Same lesson as v10: make every page edit BEFORE the bump, never between two bumps. Purge plan: the bump IS the purge - the edge key moves to /v27/<path>, every v26 entry expires on PAGE_TTL (7 days) and is never read again. Cost: one cold render pass over whatever gets requested; pincode-india-db read 1,731,764 rows today = 34.6% of the 5M/day cap, traffic is 0 clicks over 27 days, so the pass is affordable. No D1 statement added, no schema change, no row dropped. // previous: 'v26' // bumped 11 Dec 2026 (phase 10.4, test matrix: meta description 70-165 characters everywhere): Base.astro now clamps every description at render time and the state/district/tehsil/village/pincode templates were rewritten, so the HTML of every page changed. Without a bump the v25 entry keeps serving the old, over-long description for up to PAGE_TTL (7 days) - the live homepage was still serving a 180-character description last-modified 16:55:12 UTC while main had carried the 163-character frozen copy since 17:01:50 UTC. Purge plan: the bump IS the purge - the edge key moves to /v26/<path>, every v25 entry expires on PAGE_TTL and is never read again. Cost: one cold render pass over whatever gets requested; traffic is 0 clicks over 27 days, so only the URLs that are actually fetched re-render. No D1 statement added, no schema change, no row dropped. // previous: 'v25' // bumped 11 Dec 2026 (phase 10.3, test matrix: every canonical page has an inbound link): the district template gained a "Pincodes in {district}" block that links every post office pincode in the district (11,747 office-only pincode pages had no inbound link without it), and the homepage//states state list gained a static fallback. Both land inside the page HTML, so a v24 district entry would serve the linkless version for up to 7 days. Purge plan: the bump IS the purge — the edge key moves to /v25/<path>; entries still expire on PAGE_TTL. Cost: one cold render pass over whatever gets requested. Measured before bumping: pincode-india-db read 3.0M rows today (60% of the 5M/day cap, nearly all of it from today's own phase gates) with traffic at 0 clicks/27 days, so the pass is affordable. No D1 statement added, no schema change, no row dropped. // previous: 'v24' // bumped 11 Dec 2026 (phase 10.1, test matrix: canonical on /status/): the
// /status/ page is rendered from its own head and had no canonical, so it now declares one;
// that HTML is cached under the v23 key and would keep serving the headless version for up to
// PAGE_TTL (7 days). Purge plan: the bump IS the purge — the edge key moves to /v24/<path>,
// every v23 entry expires on PAGE_TTL and is never read again. Cost: one cold render pass over
// whatever gets requested. No D1 statement added, no schema change, no row dropped.
// Previous value: 'v23' // bumped 11 Dec 2026 (phase 9.4, 2nd pass, design: tap targets at 360/768/1280): the first 9.4 gate measured eight templates at three widths and found the header logo (24-28px), the middleware table-of-contents summary (23px), the guide/panchayat FAQ summaries (35px) and the feedback button (33-36px) under the 44px tap rule, so Base.astro, digipin.astro and FeedbackWidget.ts all changed — Base's rules are inlined in the HTML, so a v22 entry would serve the old CSS for up to 7 days. Purge plan: the bump IS the purge — the edge key moves to /v23/<path>, every v22 entry expires on PAGE_TTL (7 days) and is never read again. Cost: one cold render pass over whatever gets requested; D1 reads were 365,636 rows on 11 Dec up to 11:55 UTC (7.3% of the 5M/day cap). No D1 statement added, no schema change, no row dropped. // bumped 11 Dec 2026 (phase 9.4, design: 360px layout): src/pages/digipin.astro gained the small-screen block (header wraps, table padding drops, CTA stays 44px) and Base.astro gained a 44px min-height for the homepage search box — the digipin CSS is a linked asset but the Base rule lands inside the page HTML, so a v21 entry would keep serving the 360px-overflowing layout for up to 7 days. Purge plan: the bump IS the purge — the edge key moves to /v22/<path>, every v21 entry expires on PAGE_TTL (7 days) and is never read again. Cost: one cold render pass over whatever gets requested; D1 reads were 365,636 rows on 11 Dec up to 11:55 UTC (7.3% of the 5M/day cap), so the pass is affordable. No D1 statement added, no schema change, no row dropped. // bumped 11 Dec 2026 (phase 9.3, design: prefers-reduced-motion): Base.astro's global <style> gained the reduced-motion catch-all and the reveal script gained a live media-query listener — both are inlined in the HTML, so a v20 entry would keep serving the old CSS and the old script for up to 7 days. Purge plan: the bump IS the purge — the edge key moves to /v21/<path>, every v20 entry expires on PAGE_TTL (7 days) and is never read again. No D1 statement added, no schema change, no row dropped. // bumped 11 Dec 2026 (phase 9.2, design: reveal on scroll): Base.astro's global <style> lost the on-load fade-up keyframes and gained the .reveal / .reveal-ready rules, and every page's HTML now carries the reveal script — both are inlined in the HTML, so a v19 entry would keep serving the old animation and the old script for up to 7 days. Purge plan: the bump IS the purge — the edge key moves to /v20/<path>, every v19 entry expires on PAGE_TTL (7 days) and is never read again. Cost check before bumping: pincode-india-db read 365,636 rows on 11 Dec up to 11:55 UTC = 7.3% of the 5M/day cap (account-wide fine), so one cold render pass is affordable. No D1 statement added, no schema change, no row dropped. // bumped 11 Dec 2026 (phase 9.1, design, 2nd pass): the card pattern and the 44px tap-target rules changed in Base.astro's global <style>, which is inlined in the HTML — a v17 entry would keep serving the old CSS for up to 7 days. Purge plan: the bump IS the purge — the edge key moves to /v19/<path>, every v17 entry expires on PAGE_TTL (7 days) and is never read again. Cost: one cold render pass over whatever gets requested. No D1 statement added, no schema change. // bumped 11 Dec 2026 (phase 9.1): the layout beacon now sends a real 'leave' row (true dwell + max scroll) beside the 5s 'view' heartbeat, the collector normalises every path to one shape, and the homepage title, description, chips and FAQ schema changed. Purge plan: the bump IS the purge — the edge key moves to /v17/<path>, every v16 entry expires on PAGE_TTL (7 days) and is never read again. Cost: one cold render pass over whatever gets requested. No D1 statement added.
// v10 -> v11 because the /digipin/ head fix (canonical + og:url onto the serving host) landed AFTER v10 had
// already cached that page, so the gate kept reading v10 HTML. Lesson logged: make every page edit of a phase
// BEFORE the single cache bump, never between two bumps.
// Same trap as v8->v9: the edge HTML key is /{CACHE_VERSION}{pathname} and ignores query strings, so a ?cb= fetch
// kept returning pre-OG HTML and the new post-deploy OG gate failed on its first run (route=/ og:image:width=0).
// Cost check before bumping: pincode-india-db read 3,446 rows on 11 Dec up to 07:05 IST against the 5M/day cap
// (2.07M on 10 Dec = 41%); the bot/geo guards from phase 5 still hold the two AI-crawler bursts off.
// Previous bump: v8 -> v9, PWA head block.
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
  // 10 Dec 2026 (phase 5.3): duckduckbot added — it was in BOT_ALLOW since 8 Nov but
  // NOT in this geo-guard regex, so every non-IN DuckDuckBot fetch was 403'd before
  // the allowlist was ever consulted. Same dead-code defect as the 8 Nov Bingbot allow.
  const _isGoogleIndexer = /googlebot|google-inspectiontool|adsbot-google|mediapartners-google|apis-google|googleother|storebot-google|bingbot|msnbot|adidxbot|duckduckbot|claude-user|claude-searchbot|chatgpt-user|oai-searchbot|perplexity-user|amzn-searchbot|digipincode-indexnow|google-site-verification|examstatusauditbot|skm-site-monitor|skm-network-audit|ahrefsbot|ahrefssiteaudit|semrushbot|dataforseobot/i.test(_uaGeo);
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
  // 10 Dec 2026 (phase 5.3): 'claudebot' -> 'claudebot/' so the block matches the
  // TRAINING crawler's token (ClaudeBot/1.0) and not the contact address that
  // Anthropic puts in the Claude-SearchBot string (+claudebot@anthropic.com).
  // Plain substring matching 403'd Claude-SearchBot on every request — a bot that
  // was already allowed by BOT_ALLOW and by robots.txt. Verified live in run
  // 48558799827: claude-search 403 while the other five returned 200.
  const BOT_BLOCK = ['reflectionbot','exasearchbot','exauser','ccbot','bytespider','petalbot','mj12bot','dotbot','baiduspider','yandexbot','sogou','scrapy','diffbot','omgili','timpibot','gptbot','chatgpt agent','claudebot/','claude-web','anthropic-ai','perplexitybot','google-extended','meta-externalagent','meta-externalfetcher','cohere-ai','youbot','iaskspider','webzio','linespider','aihitbot','velenpublicwebcrawler','img2dataset','icc-crawler','amazonbot','applebot-extended','tlm-scanner','l9scan','leakix','cms-checker'];  // 16 Oct 2026 SKM audit: enforce robots Amzn-SearchBot block in middleware + close AhrefsSiteAudit/tlm-scanner/l9scan gaps (top non-blocked read burners)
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
    // 10 Dec 2026 (phase 5.3): human-initiated AI agents + AI-search indexers.
    // OAI-SearchBot, Claude-SearchBot and Amzn-SearchBot carry the token 'bot',
    // so the crawler-token guard below 403'd them even though BOT_BLOCK never
    // listed them. The *-User agents are listed for the same reason: they must
    // pass on their own name, never on a token match.
    'claude-user', 'claude-searchbot', 'chatgpt-user',
    'oai-searchbot', 'perplexity-user', 'amzn-searchbot',
    // 11 Dec 2026 (phase 7.6): SEO audit crawlers. Ahrefs reported a weekly
    // 'Broken redirect: 1 URL' on digipincode because the pages.dev 301 lands on
    // the geo guard's 403 — a redirect whose target answers 4XX. They obey
    // robots.txt (which still disallows them, unchanged), so the crawl cost is
    // one homepage fetch; the benefit is that audits finally see the truth.
    'ahrefsbot', 'ahrefssiteaudit', 'semrushbot', 'dataforseobot',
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
  // 22 Dec 2026 health pass: the guard only matched `/v<N>/…`, but PAGE_KEY_VERSION
  // builds per-path keys as `/v<N>-h<M>/…` (`/v28-h1/` = homepage, `/v28-h3/states`).
  // Those suffixes fell through to the Astro catch-all, so every hit was a cache MISS
  // -> full render + D1 reads. Measured 22 Dec 00:00-10:45 UTC: 365 requests to
  // synthetic cache-key shapes, `/v27-h1/` 45, `/v28-h1/` 14, `/v27-h3/states` 15,
  // `/v28-h3/states` 10, several answering 200 or 504. The optional `-h\d+` group
  // closes that hole; the Cache API keys themselves are internal and never routed
  // through this handler, so the guard cannot break cache reads or writes.
  if (/^\/v\d+(-h\d+)?(\/|$)/i.test(_path0)) {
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

  // --- Retired seasonal pages (phase 8.5, 11 Dec 2026) ---
  // Diwali 2026 (8 Nov), Chhath Puja 2026 (13-16 Nov) and Karva Chauth 2026
  // (29 Oct) have all concluded. A page whose only value was a date that has
  // passed is thin content and a stale landing page in search, so the 87 routes
  // (3 hubs + 39 Chhath cities + 45 Diwali cities) were deleted. These 301s
  // keep the old URLs out of the 404 pool and pass whatever link value they
  // earned to the homepage directory, which is what a visitor can actually use
  // now. Matched on the prefix so every /chhath/<city> and /diwali/<city> URL is
  // covered by one entry. Static array, no D1 read, no render.
  const RETIRED_SEASONAL = ['/chhath/', '/diwali/', '/karva-chauth/'];
  if (RETIRED_SEASONAL.some((p) => _path0 === p.slice(0, -1) || _path0.startsWith(p))) {
    return new Response(null, {
      status: 301,
      headers: {
        location: '/',
        'cache-control': 'public, max-age=86400',
      },
    });
  }

  // --- D1 read-replication session ---
  // Astro 6+: locals.runtime is gone. The binding comes from cloudflare:workers
  // and the per-request session is attached to locals.DB (see src/lib/cf.ts).
  const db = cf()?.DB;
  if (db && typeof db.withSession === 'function') {
    try {
      (context.locals as any).DB = db.withSession();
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
  // Phase 10.8 (12 Dec 2026) — D1-off test request (?__rung=d1off). It must never
  // read or write the edge cache: a cache HIT would answer the request for it, and a
  // cache WRITE could store a degraded render under a real URL. Computed here because
  // `cacheable` needs it; the locals flag is set further down, next to the other rungs.
  const d1offTest = (url.searchParams.get('__rung') || '').toLowerCase() === 'd1off'
    && /skm-site-monitor|skm-network-audit|googlebot/i.test(_uaGeo);
  const cacheable =
    req.method === 'GET' &&
    !d1offTest &&
    !url.pathname.includes('.') &&
    !SKIP.some((p) => url.pathname === p || url.pathname.startsWith(p));
  const cache = (globalThis as any).caches?.default;
  // Auto cache-bust: Cloudflare's version_metadata.id changes on EVERY deploy,
  // so the HTML cache key changes with each release and stale pages never persist.
  const CV = CACHE_VERSION; // stable across deploys — see CACHE_VERSION note above
  // Phase 10.3 (11 Dec 2026): a PER-PATH key version. The homepage and /states were
  // cached while D1 was refusing reads, so the edge has held a render with zero state
  // links — and every one of the 37 state pages had no inbound internal link because of
  // it. Bumping CACHE_VERSION would fix that, but it also throws away the whole warm
  // cache and forces a cold render of every URL (the 30 Oct read-storm trap). This map
  // moves only the two poisoned keys; bump a value here when a single page's cached
  // copy must be replaced. Entries expire on PAGE_TTL like everything else.
  const PAGE_KEY_VERSION: Record<string, string> = {
    '/': 'h1',
    // Phase 10.5 (12 Dec 2026): /states/ gained its first page-level JSON-LD
    // (CollectionPage + BreadcrumbList + the 37-state ItemList) and /digipin/ gained
    // the WebSite/Organization nodes plus canonical-host URLs. Both pages are cached,
    // so without a per-path key change the edge would serve the schema-less copy for
    // up to PAGE_TTL. Deliberately NOT a CACHE_VERSION bump: that is frozen and it
    // discards the whole warm cache — the exact D1 read storm the map exists to avoid.
    '/states': 'h3', '/states/': 'h3',
    '/digipin': 'h1', '/digipin/': 'h1',
  };
  const cacheKey = () => new Request(`${url.origin}/${CV}${PAGE_KEY_VERSION[url.pathname] ? '-' + PAGE_KEY_VERSION[url.pathname] : ''}${url.pathname}`, { method: 'GET' });


  // =====================================================================
  // PHASE 4 — NEVER GO DARK: the degradation ladder (9 Dec 2026)
  // =====================================================================
  // Order, best to worst. Every rung answers 200 with real content — the
  // checklist rule is "never a 5xx", because a 503 on a quota block is what
  // teaches Google to drop URLs.
  //   1  static chunk        /search is answered from /data/search/*.json (page level)
  //   2  edge cache          the exact URL, served from Cloudflare's cache
  //   3  stale-if-error      the CDN header contract below (survives an origin error)
  //   4  D1 fallback         one indexed primary-key read (page level, /search)
  //   5  last-known-good     cached copy of the URL, else a built-in shell
  // The banner is the honesty marker: a visitor (and a crawler) can see that the
  // copy is saved, not live.
  const BANNER_HTML =
    '<div id="dpc-fallback-banner" role="status" style="font:14px/1.5 system-ui,sans-serif;'
    + 'background:#fef3c7;color:#78350f;border-bottom:1px solid #fcd34d;padding:10px 16px;'
    + 'text-align:center">Showing a saved copy — live data is briefly unavailable. '
    + '<a href="" style="color:#92400e;font-weight:600">Reload</a></div>';
  const withBanner = (html: string) =>
    html.includes('</body>') ? html.replace('</body>', BANNER_HTML + '</body>') : BANNER_HTML + html;

  // Pressure flag: set for 5 minutes the first time D1 reports a quota/limit
  // error, so later requests serve the ladder instead of walking into the same
  // wall. This is the "detect pressure before it is hit" half of 4.1 — the cron
  // (d1-usage-check.yml) is the other half.
  const PRESSURE_KEY = new Request(`${url.origin}/__dpc_pressure`, { method: 'GET' });
  const markPressure = async () => {
    try { await cache?.put(PRESSURE_KEY, new Response('1', { headers: { 'cache-control': 'max-age=300' } })); } catch {}
  };
  const underPressure = async () => {
    try { return !!(cache && (await cache.match(PRESSURE_KEY))); } catch { return false; }
  };

  // Rung 5a — the saved copy of THIS url, with a banner. 200, never a 5xx.
  const serveSaved = async (reason: string): Promise<Response | null> => {
    if (!cache) return null;
    try {
      const hit = await cache.match(cacheKey());
      if (!hit) return null;
      const h = new Headers(hit.headers);
      h.set('Content-Type', 'text/html; charset=utf-8');
      h.set('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400, stale-if-error=86400');
      h.set('X-Digipincode-Fallback', reason);
      h.set('X-DPC-Cache', 'SAVED'); // phase 6.6 — proves the ladder served a saved copy
      return new Response(withBanner(await hit.text()), { status: 200, headers: h });
    } catch { return null; }
  };

  // Rung 5b — nothing cached: a real shell with working navigation, 200.
  // noindex here is deliberate and narrow: this URL is not the content that was
  // asked for, so it must never be indexed in place of the real page.
  const SHELL = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="google-site-verification" content="GlkDu5ZL-CyyKjwPSj9d9X3Y2qsHUj_qAwRwxiLr7nI" />
<meta name="google-site-verification" content="Y_eKs_NNxezM-xRutg7oqy5Ga7qwl1W_ZbIPLGmn3pI" />
<title>Digipincode India — briefly busy</title>
<meta name="robots" content="noindex, follow">
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:0 20px 48px;color:#0f172a}
.b{background:#fef3c7;color:#78350f;border-bottom:1px solid #fcd34d;padding:10px 16px;text-align:center;margin:0 -20px 32px}
h1{font-size:1.6rem}a{color:#2563eb}</style></head><body>
<div id="dpc-fallback-banner" class="b" role="status">Showing a saved copy — live data is briefly unavailable. <a href="">Reload</a></div>
<h1>Digipincode India</h1>
<p>Our pincode directory is catching up on a burst of traffic. This page will be back in a moment.</p>
<p>Everything below still works right now:</p>
<ul>
<li><a href="/">Home</a> — browse states, districts and pincodes</li>
<li><a href="/states">All India states</a> — the full A–Z list</li>
<li><a href="/search">Search</a> — pincode, village, district or tehsil</li>
<li><a href="/digipin/">DIGIPIN tool</a> — find a DIGIPIN for any location</li>
</ul>
</body></html>`;
  const serveShell = (reason: string) =>
    new Response(SHELL, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': '120',
        'X-Digipincode-Fallback': reason,
      },
    });

  // The whole ladder in one place, so the catch block and the forced-rung tests
  // exercise the SAME code path.
  const ladder = async (reason: string): Promise<Response> =>
    (await serveSaved(`${reason}-cache`)) || serveShell(`${reason}-shell`);

  const isQuotaError = (e: unknown) =>
    /exceeded|quota|daily limit|too many (reads|requests)|D1_ERROR.*(limit|quota)/i.test(String((e as any)?.message || e));

  // --- 4.4 forced-rung hook (test only) --------------------------------
  // Only our own monitors and Googlebot may ask for a rung. Googlebot never
  // sends this parameter, so production crawling is unaffected; the parameter
  // changes only the requester's own response and is never cached.
  const rungTest = (url.searchParams.get('__rung') || '').toLowerCase();
  // Read-only rungs may be exercised as Googlebot too (4.5 wants that proof).
  // The two STATE-CHANGING rungs (quota sets the pressure flag, clear unsets it)
  // are limited to our own monitors, so a spoofed Googlebot UA cannot flip the
  // site into fallback mode for five minutes.
  const rungAllowed = !!rungTest && /skm-site-monitor|skm-network-audit|googlebot/i.test(_uaGeo);
  const rungWriteAllowed = !!rungTest && /skm-site-monitor|skm-network-audit/i.test(_uaGeo);
  if (rungAllowed) {
    if (rungTest === 'quota' && rungWriteAllowed) { await markPressure(); return ladder('test-quota'); }
    if (rungTest === 'clear' && rungWriteAllowed) { try { await cache?.delete(PRESSURE_KEY); } catch {} return new Response('pressure cleared', { status: 200, headers: { 'cache-control': 'no-store' } }); }
    if (rungTest === 'error') return ladder('test-error');
    if (rungTest === 'cache') return (await serveSaved('test-cache')) || serveShell('test-cache-miss');
    if (rungTest === 'shell') return serveShell('test-shell');
  }

  // --- 10.8 forced D1-off (test only) ---------------------------------
  // Deliberately NOT a rung that returns a response: it takes the binding away and
  // lets the page render for real, so the gate exercises the production path and
  // whatever the ladder does with a genuine failure. Only our own monitors (or
  // Googlebot, read-only) can ask for it, and the response is tagged so the gate can
  // tell an honest D1-off render from a normal one.
  if (d1offTest) (context.locals as any).D1_OFF = true;
  const tagD1Off = (r: Response): Response => {
    // `ladder()` is async, so a caller that forgets `await` hands this a Promise.
    // `new Headers(undefined)` is legal and yields empty headers, and
    // `new Response(undefined)` is a 200 with no body — i.e. a silent blank page.
    // That is exactly what run 2 of the 10.8 gate measured (200, 0 bytes, no
    // content-type). Refuse anything that is not a Response.
    if (!d1offTest || !(r instanceof Response)) return r as Response;
    try {
      const h = new Headers(r.headers);
      h.set('X-DPC-D1', 'OFF');
      return new Response(r.body, { status: r.status, headers: h });
    } catch { return r; }
  };

  // Pressure already on: do not walk into D1 again for a page we can serve
  // from cache. This is what keeps a quota block from becoming an outage.
  if (cacheable && (await underPressure())) {
    const saved = await serveSaved('pressure-cache');
    if (saved) return saved;
  }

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
        // Phase 6.6 (11 Dec 2026): one observable header, so the post-deploy gate
        // and the health run can PROVE a second request never touched D1. Set on
        // every return path, never trusted from the stored copy.
        hh.set('X-DPC-Cache', 'HIT');
        return new Response(hit.body, { status: hit.status, headers: hh });
      }
    } catch {}
  }

  // --- 30 Dec 2026 — D1 read cap control (owner: control D1 reads, act without approval) ---
  // AI search crawlers re-crawl cold URLs after every cache-key bump, and each cold
  // render costs ~90-250 D1 rows. 29 Dec 2026: pincode-india-db read 14,104,895 rows
  // = 282% of the 5,000,000/day cap and the whole account was blocked until 00:00 UTC.
  // Rule: an AI crawler is served from the edge cache only. A cache HIT is free and
  // still gets the page; a MISS gets 429 + Retry-After — no render, no D1 read.
  // Googlebot, Bingbot and our own monitors are NOT in this list.
  // Rollback: delete this block.
  const AI_CRAWLER = ['claude-searchbot', 'claude-user', 'chatgpt-user', 'oai-searchbot', 'perplexity-user', 'amzn-searchbot'];
  const isAiCrawler = AI_CRAWLER.some((a) => _ua.includes(a));
  if (cacheable && cache && isAiCrawler) {
    return new Response('This URL is not cached yet. Retry later.', {
      status: 429,
      headers: {
        'retry-after': '3600',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex',
        'x-dpc-ai-throttle': 'cache-only',
      },
    });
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
    // Phase 4: a failed or blocked query renders the saved page with a banner,
    // never a 5xx. A quota error also raises the pressure flag so the next
    // requests skip D1 entirely for five minutes.
    if (isQuotaError(e)) await markPressure();
    const out = tagD1Off(await ladder(isQuotaError(e) ? 'quota' : 'error'));
    // Phase 10.8 (12 Dec 2026): a D1-off request that throws reports WHY in a
    // header. Only the monitor UA can ask for this mode, so nothing internal is
    // exposed to a visitor or a crawler — and without it the gate can only say
    // "empty response" without naming the cause.
    if (d1offTest) {
      try {
        const h = new Headers(out.headers);
        h.set('X-DPC-Err', String((e as any)?.name || 'Error') + ': ' + String((e as any)?.message || e).slice(0, 120));
        return new Response(out.body, { status: out.status, headers: h });
      } catch { /* fall through to the untagged response */ }
    }
    return out;
  }

  if (cacheable && cache && res.status === 200 && (res.headers.get('content-type') || '').includes('text/html')
      && !res.headers.get('x-skm-degraded')) {
    // Phase 10.3 (11 Dec 2026): a page that rendered from a degraded data path (empty
    // list fallback, quota ladder) must never be cached — a cached empty render is how
    // the homepage lost every state link for days. Pages opt out by setting
    // `x-skm-degraded: 1` on the response.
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
    headers.set('X-DPC-Cache', 'MISS'); // phase 6.6 — this render paid for the D1 reads
    const fresh = new Response(html, { status: res.status, headers });
    try {
      const ctx = ctxFor(context.locals);
      const put = cache.put(cacheKey(), fresh.clone());
      if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
    } catch {
      /* caching must never break the page */
    }
    return tagD1Off(fresh);
  }
  return tagD1Off(res);
});
