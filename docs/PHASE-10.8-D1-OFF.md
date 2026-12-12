# Phase 10.8 — site renders with D1 forcibly disabled

12 Dec 2026. Checklist row: **10.8 Site renders with D1 forcibly disabled** (test
matrix, section 10).

## Why this row exists

The whole D1 → JSON migration was triggered by a real outage: on 8 Dec 2026 the
account spent its free-tier 5,000,000 rows/day read cap and the site went dark.
Phase 4 built the never-go-dark ladder, and 4.4 proved each rung can be forced. Both
are still indirect: neither answers the question this row asks — **with the DB binding
gone, does a real request still come back 200 with something a human can read?**

## How D1 is disabled (and why not a second Worker)

The test does **not** deploy a second Worker with the binding stripped. That would
create a new Cloudflare resource (needs an owner go) and would test a *copy* of the
site, not the site. Instead middleware grew a fourth forced-rung value:

| Piece | What it does |
|---|---|
| `?__rung=d1off` on a request | only honoured for `skm-site-monitor` / `skm-network-audit` / Googlebot UAs |
| `middleware.ts` | sets `locals.D1_OFF = true`, and excludes that request from the edge cache **read and write** |
| `src/lib/cf.ts` `dbFor()` | returns `undefined` when `locals.D1_OFF` is set — the exact value every page gets when the binding is absent |
| response header | `X-DPC-D1: OFF`, so a gate can tell a D1-off render from a normal one |

Two properties make this honest:

1. **No cache.** A D1-off request can neither be answered by a saved copy nor store
   a degraded render under a real URL. `cacheable` is false for it.
2. **The production code path runs.** The hook removes the binding and lets the page
   render; it does not return a canned response. Whatever the page and the ladder do
   with a genuine failure is what the gate sees.

## What each page does with no DB

| Page | Behaviour with `DB === undefined` | Outcome |
|---|---|---|
| `/` | `getStates()` throws, caught → `STATES_STATIC` (37 states) | real render, no banner |
| `/states/` | same static fallback | real render, no banner |
| `/digipin/`, `/about/`, `/contact/` | static content | real render, no banner |
| `/search?q=` | answered from `/data/search/*.json` chunks; the SEO log write is already in `try` | real render, no banner |
| flat hierarchy URLs (`/india-IN-state-…`) | `url_index` lookup throws (caught) → parse fallback throws (uncaught) → middleware catch | ladder: saved copy with banner, else the built-in shell — **200, never 5xx** |
| `/pincode/{p}`, `/village/{slug}` | `getPincode` / `getVillageBySlug` throw → middleware catch | ladder, 200 |

The honest reading: **nothing goes dark, and the static pages stay fully real.** The
hierarchy pages fall to the ladder rather than rendering from chunks. Making the
hierarchy read `/data/tehsil/*.json` instead of D1 is the remaining migration work —
it is not part of this row, which only asserts the site survives.

## The gate

`.github/workflows/phase108-verify.yml` → `ops/phase108-d1off.mjs`, triggered by
`ops/phase108-verify.txt`, daily at 00:40 UTC, or by hand.

| Leg | Asserts |
|---|---|
| 1 code | the hook is wired; no page reaches the D1 binding except through `dbFor()` (one allow-listed exception: the `/search` probe, 1 row) |
| 2 D1 off | ten live URLs → 200, `X-DPC-D1: OFF`, an `<h1>`, >2 KB, no error text, content marker where one is expected |
| 3 control | the same URLs without the parameter → 200, no banner, no D1-off tag |
| 4 frozen | both `google-site-verification` metas, the `/api/collect` beacon, GA4, Ahrefs and the canonical link survive |

## Result — 🟢 12 Dec 2026, 06:45 IST

Gate [run 48908318846](https://github.com/skmstudioservices-cyber/digipincode-india/actions/runs/48908318846) — **ALL LEGS PASS**. Eleven URLs, DB binding removed for each:

| URL | With D1 off | Rung |
|---|---|---|
| `/` | 200 · 49,424 B · no banner | real render (37 states from `STATES_STATIC`) |
| `/states/` | 200 · 47,754 B | real render |
| `/digipin/` | 200 · 30,749 B | real render |
| `/about/` | 200 · 34,951 B | real render |
| `/contact/` | 200 · 34,543 B | real render |
| `/privacy-policy/` | 200 · 36,083 B | real render |
| `/terms/` | 200 · 35,221 B | real render |
| `/search?q=744301` | 200 · 36,002 B | real render (static shard) |
| village page ×3 (from the sitemap) | 200 · 47,556 / 48,216 / 47,093 B · banner | **rung 5a** — saved copy of that exact URL |

Zero 5xx. Zero blank bodies. Zero error text. Control requests on the same eleven URLs: 200, no banner, no `X-DPC-D1` tag — the hook never reaches a visitor. Frozen tags all present (both verification metas, `/api/collect` beacon, GA4, Ahrefs, canonical).

### The defect this row found and fixed

Runs 2 and 3 measured a **silent blank page**: every hierarchy URL answered `200` with `0 B`, no `content-type`, no banner. Cause: `ladder()` is `async`, and the new tag wrapper was handed its Promise — `new Headers(undefined)` is legal and empty, and `new Response(undefined)` is a 200 with no body. Fixed by awaiting at the call site plus an `instanceof Response` guard in `tagD1Off`, both now asserted by leg 1 of the gate.

Without the `X-DPC-Err` diagnostic header (monitor UA only) the gate could only have said "empty"; with it, the cause was named in one run.

### Residual gap (recorded, not hidden)

Hierarchy pages survive on the **saved copy** (rung 5a) when the edge cache holds one, and on the **shell** (rung 5b) when it does not — they do not yet render from `/data/tehsil/*.json`. So with D1 off and a cold cache, a village page answers with the honest "saved copy" page, not its own content. Chunk-backed hierarchy rendering is the remaining migration work; this row only asserts that nothing goes dark, and that now holds at every level.
