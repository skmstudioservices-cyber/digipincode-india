# Bot blocklist — baseline, reason and rollback (phase 5.4)

Written 10 Dec 2026, 01:20 IST. This is the precondition phase 5.4 demands before
**any** bot is relaxed: a baseline row, a named reason and a rollback value per bot.

Nothing in this document has been applied. `public/robots.txt` and `src/middleware.ts`
are unchanged. Phase 5's own gate ("reads stay under 40% of the 5M/day cap") is not
met, so no bot is relaxed.

## 1. The three layers that decide who gets in

| Layer | File | What it does | Status |
|---|---|---|---|
| robots.txt | `public/robots.txt` | advisory allow-list: Googlebot, Googlebot-Image, Google-InspectionTool; `User-agent: * → Disallow: /` | **frozen** (`docs/DO-NOT-TOUCH.md`) |
| Geo guard | `src/middleware.ts` | non-IN requests → 403 unless the UA matches the indexer regex (googlebot, bingbot, claude-user, chatgpt-user, oai-searchbot, perplexity-user, monitors) | active |
| Bot guard | `src/middleware.ts` | `BOT_BLOCK` 403s named training/scraper UAs; then any UA containing a crawler token that is not in `BOT_ALLOW` → 403; UA-less → 403 | active |

`BOT_ALLOW` (middleware) = googlebot, google-inspectiontool, adsbot-google,
mediapartners-google, apis-google, feedfetcher-google, **bingbot, msnbot, adidxbot,
duckduckbot**, skm-site-monitor, skm-network-audit.

`BOT_BLOCK` (middleware) = reflectionbot, exasearchbot, exauser, ccbot, bytespider,
petalbot, mj12bot, dotbot, dataforseobot, semrushbot, ahrefsbot, baiduspider,
yandexbot, sogou, scrapy, diffbot, omgili, timpibot, gptbot, chatgpt agent,
claudebot, claude-web, anthropic-ai, perplexitybot, google-extended,
meta-externalagent, meta-externalfetcher, cohere-ai, youbot, iaskspider, webzio,
linespider, aihitbot, velenpublicwebcrawler, img2dataset, icc-crawler, amazonbot,
applebot-extended, ahrefssiteaudit, tlm-scanner, l9scan, leakix, cms-checker.

## 2. Defect found while writing this baseline — the layers disagree

🟠 **robots.txt is stricter than the middleware.** Bingbot, msnbot, adidxbot and
duckduckbot are allowed by the middleware (added 8 Nov 2026 after 69 bingbot 403s)
and by the geo guard, but `public/robots.txt` still says `User-agent: * → Disallow: /`,
which disallows all four at the robots level. The middleware allow has no effect
while robots.txt refuses them, because a compliant crawler never requests a
disallowed path.

The same divergence applies to the human-initiated AI agents the middleware and geo
guard deliberately allow: claude-user, claude-searchbot, chatgpt-user, oai-searchbot,
perplexity-user, amzn-searchbot.

Consequence: the site is effectively **Google-only**, which matches the 0 clicks /
0 impressions the Worker host has shown over 27 days. This is the first thing phase
5.3 should fix — not by adding a bot, but by making robots.txt agree with the
middleware that was already relaxed on 8 Nov 2026.

## 3. Baseline rows (measured, not assumed)

| Measure | Value | Source |
|---|---|---|
| rows read, 8 Dec 2026 (last complete UTC day at 10 Dec 01:20 IST) | 4,809,449 = **96.2%** of 5M | CF GraphQL `d1AnalyticsAdaptiveGroups` |
| rows read, 9 Dec 2026 so far (to 19:38 UTC) | 7,044,212 = **140.9%** | same |
| pincode-india-db, 9 Dec | 3,544,842 | same |
| seo-keywords-db, 9 Dec | 3,485,174 | same |
| post-phase-3 pincode read rate, 07:00–18:38 UTC 9 Dec | 8,063 rows in 11.6 h ≈ 17k/day = **0.3%** | hourly split, 10 Dec 00:25 IST note |
| Googlebot | 200 | Search Index Verify 48377167845, 18:43 UTC 9 Dec |
| GPTBot | 403 | resilience gate 48245658039 |
| plain fetcher (no Google UA) | 403 | same |

## 4. Planned relaxations, one bot at a time

Each row is a single deploy. Order is cheapest-first. **None may run until a
complete UTC day prints under 40%**, and each needs the owner's go because
`public/robots.txt` is frozen.

| # | Bot | Change | Named reason | Rollback value | Expected read cost |
|---|---|---|---|---|---|
| R1 | bingbot / msnbot | robots.txt: add `User-agent: Bingbot / Allow: /` | middleware already allows it; Bing is a second index and the only other engine with real users in India | delete the two User-agent blocks → back to `* Disallow: /` | ~92k cold URLs once, then 7-day edge cache ≈ 1.8% of cap |
| R2 | duckduckbot | robots.txt allow | DDG surfaces Bing results; trivial crawl volume | delete its User-agent block | < 0.2% |
| R3 | oai-searchbot, chatgpt-user, perplexity-user, claude-user, claude-searchbot, amzn-searchbot | robots.txt allow | human-initiated fetches only — an AI answer that cites us is traffic; each is one page per human action | delete those User-agent blocks | < 0.2% |
| R4 | — | no training crawler is ever allowed | GPTBot, ClaudeBot, CCBot, Google-Extended stay blocked: training runs return no traffic and burn the cap | n/a | n/a |

Guard for every row: `d1-usage-check.yml` fails above 100,000 rows per single
statement, and the phase-5 gate fails at ≥85% of the daily cap. If a relaxation
moves either number, that row is rolled back before the next one starts.

## 5. What this document does not do

- It does not change robots.txt, the middleware, or any bot's access.
- It does not tick phase 5.1–5.4. The gate is unmet (140.9% on 9 Dec, 96.2% on
  8 Dec). The first clean candidate day is 10 Dec UTC, measured by the 11 Dec
  07:30 IST run.
- It records a defect (section 2) that will block 5.3 from producing any traffic
  even after the gate clears, unless robots.txt is brought back in line with the
  middleware.
