# D1 → JSON chunk map (phase 2.2 decision)

Decided 8 Dec 2026. Chunk key: **state → district → tehsil**, one JSON file per
tehsil for villages, one file per state for pincodes. Hierarchy tables live in a
single manifest so the client can resolve a URL without touching D1.

## Layout

```
public/data/
  manifest.json                          ~300 KB raw / ~50 KB gzip
  tehsil/<state>--<district>--<tehsil>.json     one per sub_district (4,203)
  tehsil/_orphans.json                   only when a village's parent chain is broken
  pincode/<state>.json                   one per state (37)
```

`--` separates slug levels because a hyphen is legal inside a slug.

## File shapes

Village chunk — rows as arrays, field order fixed by `fields`:

```json
{
  "v": 1,
  "state":    { "slug": "punjab", "name": "Punjab", "code": "PB" },
  "district": { "slug": "ludhiana", "name": "Ludhiana" },
  "tehsil":   { "slug": "ludhiana-east", "name": "Ludhiana East", "id": 100 },
  "fields":   ["name", "slug", "pincode", "population", "lat", "lon"],
  "count": 312,
  "villages": [["Alamgir", "alamgir", "141001", 1204, 30.91, 75.84]]
}
```

Pincode chunk — `fields: ["pincode","office","type","district","taluk","lat","lon"]`.

Manifest — counts, field orders, all 37 states, all 805 districts, all 4,203 tehsil
chunk paths, all 37 pincode chunk paths.

## Why arrays, not objects

A village object costs ~110 bytes; the array form costs ~55. On 384,479 rows that is
~21 MB instead of ~42 MB, and the largest single tehsil chunk stays under 40 KB — one
small fetch on a 3G phone instead of a D1 round trip.

## Budget rule (learned the hard way, 8 Dec 2026)

The free-tier **5,000,000 rows read/day is an account-wide cap**, not per database.
On 8 Dec 2026 at 14:35 UTC the account had already read 4,286,037 rows (85.7%),
of which `seo-keywords-db` was 3,528,336 — the export could not run that day
without taking the live site dark.

So the export workflow (`d1-export-chunks.yml`):

1. Reads today's account total from the GraphQL analytics endpoint first.
2. **Aborts if the account is already past 40%** (2,000,000 rows).
3. Runs at 00:10 UTC (05:40 IST), minutes after the counter resets.
4. Costs ≈ 813,000 rows: 404,000 for the before-count + 409,000 for the export
   (every row read exactly once, keyset-paged at 1,000 rows per request).

**Probe, 8 Dec 2026 17:37 UTC:** account had read 4,703,724 of 5,000,000 rows
(94.1%) — 3,528,336 of it `seo-keywords-db`. The export was therefore not run by
hand; it stays on its 00:10 UTC schedule. The 40% guard in the workflow is what
enforces this, not discipline.

**Determinism (8 Dec 2026):** `manifest.json` now carries `dataUpdatedAt` (the max
`pincodes.updated_at` in the export, currently `2026-09-17 05:12:18`) instead of a
wall-clock `generatedAt`. Two exports of unchanged data are byte-identical, so a
re-run produces no commit and no deploy. `ops/last-export.json` keeps the wall
clock but is no longer committed.

## Verification (2.7)

Two independent methods, both in `ops/verify-chunks.mjs`:

| Method | Proves |
|---|---|
| D1 `COUNT(*)` before the export vs the exporter's paged row count | every row D1 holds was visited |
| Re-reading the written chunk files and summing `count` / array lengths | every visited row landed in a file |

Any mismatch exits non-zero and the workflow stops before committing. Orphan
villages (broken parent chain) are written to `_orphans.json` and counted, never
dropped — rows in = rows out still holds.

## What this does not do yet

Phase 2.5 (client-side search over a loaded chunk) and 2.6 (D1 as fallback only) are
code changes to `/search` and the hierarchy router. They land after the chunks are
published and verified live, so the fallback has something real to fall back to.

## Readiness check — 9 Dec 2026, 03:15 IST (phase 2.3 pre-flight)

The export itself could not run in this window: the account-wide D1 read counter
was already at **4,698,993 of 5,000,000 (94%)** when the 8 Dec trigger fired at
15:39 UTC, and the UTC day only resets at 00:00 UTC (05:30 IST). The guard aborted
the run and nothing was read or changed
([run 48096159362](https://github.com/skmstudioservices-cyber/digipincode-india/actions/runs/48096159362)).
The first export is therefore the scheduled **00:10 UTC = 05:40 IST, 9 Dec 2026** run.

What was proven instead, without spending read budget:

| Check | Result |
|---|---|
| `node ops/d1-export-chunks.mjs --selftest` | PASS (rows in = rows out, orphan kept, empty chunk written) |
| Every column the exporter selects exists in live `pincode-india-db` | 🟢 verified on one row per table (2 rows read) |
| Keyset columns are unique (no page-boundary row loss) | 🟢 `villages.id` INTEGER PK, `pincodes.pincode` TEXT PRIMARY KEY, read from live `sqlite_master` |
| Slug columns cannot be NULL (no `unknown--unknown--unknown` collision) | 🟢 `states.slug`, `districts.slug`, `sub_districts.slug` all NOT NULL |

**Fix shipped with this check:** the exporter used to write a chunk only for tehsils
that held villages, so a tehsil with zero village rows had no file and its URL would
have fallen back to D1 — the exact read phase 2.6 exists to remove. It now writes one
chunk per `sub_districts` row (4,203 files), `count: 0` where empty. The self-test
covers that case.

## Blocked — 9 Dec 2026, 05:56 IST (phase 2.3, second attempt)

Both export attempts in the 00:10 UTC window were refused by the 40% guard. The
guard is correct; the cause is measured and it is not this site.

| Time (UTC) | Event | Account rows read today |
|---|---|---|
| 00:26:20 | hand-run trigger → guard aborts in 18s ([run 48196011078](https://github.com/skmstudioservices-cyber/digipincode-india/actions/runs/48196011078)) | 3,486,425 of 5,000,000 (69.7%) |
| 00:26 | same hour, split by database (GraphQL `datetimeHour`) | `seo-keywords-db` 3,483,257 · `pincode-india-db` 201 · third DB 2,967 |

So 3.48M rows were spent inside the **00:00 UTC hour**, by `seo-keywords-db`, before
this export had read anything. That is the daily GSC Keyword Sync
(`.github/workflows/gsc-keyword-sync.yml`), which applies a ~6,900-statement upsert
file in 300-statement wrangler batches; each upsert on `keywords` reads on the order
of 500 rows, so one sync run ≈ 3.5M rows — the same figure it read on 8 Dec
(3,528,336). The 5M cap is account-wide, so that one job permanently consumes ~70%
of the day before anything else runs.

Arithmetic for this export: 3.49M (already spent) + 0.81M (404k COUNT baseline +
409k paged export) = 4.30M (86%), leaving 0.70M for the live site, which read
1.17M on 8 Dec. Running it would take the site dark by the afternoon, so the export
stays refused. **The 00:10 schedule cannot succeed on any day while the GSC sync
runs at 00:02.** Moving the export earlier does not help — the export takes ~6 min
and the totals add up the same way.

Two ways out, neither of them inside phase 2:

1. **Cut the GSC sync's read cost** (durable). Its upserts scan because the conflict
   target on `keywords` has no usable index. Adding one is DDL on a large table —
   it writes ~1 row per table row, so it has to be budgeted across days
   (see the DDL rule in Cloudflare Free-Tier Ops), and it must be measured, not
   assumed.
2. **Skip the GSC sync for one day** (cheap, reversible). No `seo/gsc-sync-*.sql`
   push that day → the export runs at 00:10 against a near-empty counter and needs
   only 813k of 5M. The sync is idempotent and catches up the next day.

Instrumentation shipped with this note: the guard step now prints the per-database
rows-read split for the day, so the next refusal names its cause in one line of log
instead of a 40-minute forensic detour.

## Unblock shipped — 9 Dec 2026, 07:10 IST (phase 2.3, third run)

The 00:10 UTC window has been refused three times (8 Dec, 9 Dec 00:26, 9 Dec 05:40)
for the same measured cause: `seo-keywords-db` spends ~3.5M of the account-wide
5M/day read cap inside the 00:00 UTC hour, before this export reads anything.

Took the plan's own option 2 — skip the sync for one day — but without depending on
an external job's push timing:

| Change | File | Effect |
|---|---|---|
| Self-expiring pause guard | `.github/workflows/gsc-keyword-sync.yml` (new `pause-check` job; `sync` needs it) | sync exits with a warning when line 1 of the pause file equals today's UTC date |
| Pause date | `ops/gsc-sync-pause.txt` = `2026-12-10` | applies on 10 Dec 2026 UTC only, then resumes by itself — nothing to clean up |

Budget on 10 Dec 2026 UTC: export ≈ 813k of 5M (16%) instead of 813k on top of 3.5M.
The sync is idempotent and catches up on 11 Dec.

Still open (durable fix, needs an owner go because it is DDL on a large table):
a unique index on the `keywords` conflict target would cut each upsert from ~500
rows read to ~1 and drop the sync from ~3.5M to ~7k rows a day. That is phase 3
territory, not phase 2, and it must be budgeted against the 100k/day write cap.

## Corrected site-demand baseline — 9 Dec 2026, 08:20 IST

The 8 Dec note used "the live site read 1.17M on 8 Dec" as its demand figure. That
number overstates page traffic: 846,894 of 8 Dec's 1,168,768 reads were the two
hand-run `COUNT(*)` baselines (08:00 UTC 437,645 and 14:00 UTC 409,249), not requests.

| Day | Total rows read (`pincode-india-db`) | Hand-run baseline spikes | Real site demand |
|---|---|---|---|
| 6 Dec | 947,220 | 424,167 (04:00) + 163,918 (08:00) | ~359,000 |
| 7 Dec | 974,581 | 430,615 (04:00) + 170,562 (18:00) | ~373,000 |
| 8 Dec | 1,168,768 | 437,645 (08:00) + 409,249 (14:00) | ~322,000 |

The site's own demand is therefore **~320k–375k rows/day**, not 1.17M. Use this figure
in any future budget decision; the 1.17M number must not be reused.

### Why the export still waits for the 10 Dec window

Measured 9 Dec 2026, 02:32 UTC, account-wide split:

| Database | Rows read today |
|---|---|
| `seo-keywords-db` | 3,483,257 |
| `pincode-india-db` | 203 |
| third DB | 3,706 |
| **account total** | **3,487,166 of 5,000,000 (69.7%)** |

The full export costs ~818k (404k `COUNT(*)` baseline + 409k paged read). Running it
now would put the day at 4,305,386 (86.1%) with 694,614 left for 21.5 more hours of
site traffic plus ~135k from the other two databases — a 1.6× margin on a hard
account-wide cap. Not taken: the 00:10 UTC run on 10 Dec starts from a near-empty
counter (16% of the cap) because the GSC sync is paused that day by
`ops/gsc-sync-pause.txt`. The flat 40% guard stays as it is; a guard that only passes
on a fresh day is the correct design, and loosening it to a headroom rule would let
the export run at 86% on any normal day.

### Side observation for phase 4

Site reads collapsed after the phase-1 edge-cache work: 8 Dec 16:00–23:59 averaged
10.7k rows/hour (85,592 over 8 hours) and 9 Dec 00:00–02:30 read 203 rows in total,
against a ~21k/hour baseline earlier on 8 Dec. Confirm in phase 4 that Googlebot is
still being served a 200 with content at that cache hit rate — a cache that serves
crawlers stale forever would hide a real regression.
