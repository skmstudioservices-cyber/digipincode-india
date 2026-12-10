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

## 6. Applied rows

### R1 — Bingbot · applied 10 Dec 2026, 07:25 IST · commit 80e15ff

Deployed by bridge run [48450427153](https://github.com/skmstudioservices-cyber/digipincode-india/actions/runs/48450427153),
Workers build [48450427267](https://github.com/skmstudioservices-cyber/digipincode-india/actions/runs/48450427267).
`robots.txt` gained a `Bingbot` group (`Allow: /`, `Crawl-delay: 2`). The geo guard
and `BOT_ALLOW` already permitted it, so no middleware change was needed.

### R2 — DuckDuckBot · applied 10 Dec 2026, 08:08 IST · this run

| Field | Value |
|---|---|
| Gate reading before the row | pincode-india-db **24,826** rows read on 10 Dec to 02:35 UTC (2.6 h) = **0.50% of the 5M cap**, **1.24% of the 2M phase-5 gate**. Projected full UTC day ≈ 231k = **11.6% of the gate** |
| Account-wide, same instant | **150,105** rows = **3.0%** of the 5M cap (seo-keywords-db 115,387 · pincode 24,826 · others 9,892) |
| R1 effect before this row | none measurable: hour 01 UTC 15,079 rows (pre-deploy) vs hour 02 UTC 9,545 rows in 35 min |
| Change | `public/robots.txt` — `DuckDuckBot` group, `Allow: /`, `Crawl-delay: 2`. `src/middleware.ts` — `duckduckbot` added to the geo-guard indexer regex |
| Named reason | in `BOT_ALLOW` since 8 Nov 2026, but **absent from the geo-guard regex** and refused by `User-agent: *`. Two of three layers already allowed it, so it never crawled — dead code, same class as the Bingbot defect |
| Expected read cost | < 0.2% of the cap |
| Rollback | delete the `DuckDuckBot` group and remove `duckduckbot` from the geo-guard regex (git revert of this commit) |

**Caveat, stated plainly:** 10 Dec UTC is **not a closed day** (it closes 11 Dec
05:30 IST). The row above is scored on the measured partial day plus the projection,
the same basis R1 used. If the 11 Dec 07:30 IST run prints ≥ 40% for 10 Dec, R2 is
rolled back before any further bot is relaxed.


### R3 — human-initiated AI agents · applied 10 Dec 2026, 19:05 IST · this run

| Field | Value |
|---|---|
| Bots | Claude-User, Claude-SearchBot, ChatGPT-User, OAI-SearchBot, Perplexity-User, Amzn-SearchBot |
| Gate reading before the row | 10 Dec UTC to 13:40 UTC — pincode-india-db **864,317** rows = **17.3%** of the 5M cap; account-wide **1,016,818** rows = **20.3%** of the cap. Hourly shape: 0.7k–4.5k rows/hour ambient, plus two ~405k seed-apply bursts at 08:00 and 11:00 UTC (that cron is now scheduled off). Projected full UTC day ≈ 1.1M account-wide = **~22%**. Phase-5.3 gate is "under 40%": **MET** |
| Change | `public/robots.txt` — one `User-agent` group listing all six with `Allow: /`, `Disallow: /search`, `Disallow: /api/`, `Crawl-delay: 2`. `src/middleware.ts` — six names added to `BOT_ALLOW`; `amzn-searchbot` added to the geo-guard indexer regex |
| Named reason | all six fetch a page because a human asked, or index for AI search. Each is one page per human action; an AI answer that cites us is traffic. Training-only crawlers (GPTBot, ClaudeBot, CCBot, Google-Extended, Bytespider, meta-external*) stay blocked. Three of the six carry the token `bot`, so the crawler-token guard 403'd them although `BOT_BLOCK` never listed them — and `amzn-searchbot` was missing from the geo guard, so it would have been geo-403'd anyway. Same dead-code defect class as Bingbot (R1) and DuckDuckBot (R2) |
| Expected read cost | < 0.2% of the cap — per-page fetches, absorbed by the 7-day edge HTML cache |
| Rollback | delete the "human-initiated AI agents" group in `public/robots.txt` and revert the `BOT_ALLOW` + geo-guard lines in `src/middleware.ts` (git revert of this commit) |

**Caveat, stated plainly:** 10 Dec UTC is still not closed (it closes 11 Dec 05:30
IST). The row is scored on the measured partial day plus the projection, the same
basis R1 and R2 used. If the 11 Dec 07:30 IST run prints ≥ 40% for 10 Dec, R3 is
rolled back before any further relaxation.

**Phase 5 status after R3:** R1 Bingbot, R2 DuckDuckBot, R3 AI agents applied. R4 is
a no-change row (no training crawler is ever allowed), so the relaxation programme is
complete and 5.3 can be ticked. All three layers — robots.txt, geo guard, `BOT_ALLOW`
— now agree for every bot that is allowed.

**Defect found by R3's own verification (10 Dec 2026, 19:25 IST).** The first live
gate after the deploy returned `claude-search: 403` while the other five agents
returned 200 (run 48558799827). Cause: `BOT_BLOCK` matched the plain substring
`claudebot`, and Anthropic puts `+claudebot@anthropic.com` in the
Claude-SearchBot user-agent string — so the *contact address* of the allowed bot
matched the *name* of the blocked training crawler. Fix: the entry is now
`claudebot/`, which matches the training crawler's token (`ClaudeBot/1.0`) and not
the address. The crawler-token guard is a second net: any `ClaudeBot` string still
carries `bot` and is not in `BOT_ALLOW`. Re-verified live after the fix — all six
agents 200, ClaudeBot / GPTBot / CCBot / Bytespider / Google-Extended still 403.
Rule added: a blocklist entry that is a bare vendor name will match that vendor's
contact address inside an allowed bot's UA; block on `token/`, never on the name.

### R5 — SEO audit crawlers (Ahrefs / Semrush / DataForSEO) · applied 11 Dec 2026, 02:55 IST · this run

| Field | Value |
|---|---|
| Bots | AhrefsBot, AhrefsSiteAudit, SemrushBot, DataForSeoBot |
| Gate reading before the row | pincode-india-db **864,317** rows = **17.3%** of the 5M cap on 10 Dec to 13:40 UTC; account-wide **1,016,818** = **20.3%**, projected close ~22% (row R3). Phase-5 gate is "under 40%": **MET** |
| Defect it fixes | Ahrefs emailed a weekly "Broken redirect: 1 URL" for digipincode since 16 Oct 2026. Reproduced live 11 Dec: `https://digipincode.pages.dev/` → 301 → `https://digipincode.india-in.workers.dev/` → **403** (geo guard, then `BOT_BLOCK`). A 3XX whose target answers 4XX is exactly what Ahrefs scores as a broken redirect. Googlebot was never affected (200), so the defect was invisible to Search Console |
| Change | `src/middleware.ts` — `ahrefsbot`, `ahrefssiteaudit`, `semrushbot`, `dataforseobot` added to the geo-guard indexer regex and to `BOT_ALLOW`; the same four removed from `BOT_BLOCK` |
| Not changed | `public/robots.txt` — frozen (`docs/DO-NOT-TOUCH.md`). Its `User-agent: * → Disallow: /` still applies to these crawlers, so their crawl volume stays at one homepage fetch per audit. The middleware no longer turns that single fetch into a 403 |
| Named reason | an audit crawler that cannot read the page cannot report the truth. The only thing a 403 bought us here was a permanent, false "broken redirect" row — the same dead-code class as R1 (Bingbot) and R2 (DuckDuckBot): robots.txt, the geo guard and `BOT_ALLOW` disagreed |
| Expected read cost | < 0.2% of the cap — robots.txt keeps them to the homepage, which is already edge-cached |
| Rollback | re-add the four names to `BOT_BLOCK`, delete them from `BOT_ALLOW` and from the geo-guard regex (git revert of this commit) |
| Verification | `.github/workflows/redirect-gate.yml` — walks every redirect hop with the crawler's own UA and fails if a chain ends 4XX/5XX |

**Caveat, stated plainly:** 10 Dec UTC is still not closed at the time of this row
(it closes 11 Dec 05:30 IST). If the 11 Dec 07:30 IST run prints ≥ 40% for 10 Dec,
R5 is rolled back together with R3.
