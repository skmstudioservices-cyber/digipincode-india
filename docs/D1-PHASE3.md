# Phase 3 — D1 as an indexed fallback, one read per search

Decision record · written 9 Dec 2026, 12:00 IST · owner: network cron
Checklist: 🧭 digipincode D1 → JSON Migration (phase 3)

## The one read path left after phase 2

| Route | Function | Query | Plan | Rows read |
|---|---|---|---|---|
| `/search?q=<name>` | `searchVillages` | `SELECT … FROM villages WHERE name LIKE '%q%' LIMIT 25` | `SCAN v` | **≈384,479 per search** |

A leading `%` defeats every B-tree index, so the query could not be indexed as
written — it had to be answered from a scan or replaced. Three routes were costed.

## Route A — B-tree index on `villages(name)`

- `CREATE INDEX` on a 384,479-row table writes about one row per table row
  (DDL counts against the same quota as data writes — see Cloudflare Free-Tier Ops).
- 384,479 writes = **3.8× the account's 100,000 write/day cap.** It cannot run in
  one statement; it would take four days of the entire account's write budget.
- Even then it would not serve `LIKE '%q%'`. It only helps `LIKE 'q%'` and keyset
  ranges, i.e. prefix queries, which the static index already answers for free.

**Rejected** — expensive, slow to land, and still the wrong shape for the query.

## Route B — Sarvam `embeddinggemma-2` vector index (evaluated as instructed)

Serverless since 7 Dec 2026: 768-dimension embeddings, ₹2 per 1M input tokens, no
output charge, OpenAI-compatible `/v2/embeddings`.

| Item | Number |
|---|---|
| One-off embedding cost | 384,479 names × ~5 tokens ≈ 1.9M tokens ≈ **₹4** |
| Index size (float32) | 384,479 × 768 × 4 B = **1.18 GB** (≈590 MB at int8) |
| Per-query cost | one embed call + a nearest-neighbour scan |
| Per-query latency | +1 network round-trip before any comparison, ~200–400 ms p50 from India |
| Serving | cannot live in a Worker bundle or a browser; needs Vectorize (paid) or ~233 KB per shard across 5,064 shards |
| New failure mode | endpoint down or key rotated ⇒ search down |

**Rejected** — the price is trivial but storage, latency and a new external
dependency are all worse than a 1–3 KB static file. The ₹4 figure is real; it is
simply not the binding constraint. Revisit only if semantic (typo-tolerant) search
becomes a product requirement — that is the one thing this route does better.

## Route C — static word-prefix shards (chosen)

The phase-2 index already held all 384,479 villages, but only keyed on the **first**
word of each name. A query carrying a later word ("ludhiana" → "New Ludhiana")
missed its shard and fell through to the scan.

`ops/build-search-index.mjs` now also writes `w-<xy>.json`: every village keyed by
the first two characters of **each later word** in its name. The page merges the
`v-` and `w-` matches, ranks prefix matches first, de-duplicates by slug and caps at
25. Buckets over 3,000 rows split deeper exactly like the `v-` shards, and the depth
per bucket is published in `index.json` → `wordDepth`.

| | Before (phase 2) | After (phase 3) |
|---|---|---|
| Village name query | 384,479 D1 rows | **0 D1 rows** |
| Files fetched per query | 1–3 small JSON | 2–4 small JSON (~1–3 KB gzipped each) |
| Index files | 4,777 v- + 208 places + 70 p- + 8 prefixes | + **1,524 w-** |
| Added weight | — | 7.0 MB raw · **2.29 MB gzipped**, all static |

### The one D1 read that remains

`probePincode` in `src/lib/db.ts` — a primary-key equality lookup with a hard
`LIMIT 1`:

```sql
SELECT pincode, office_name FROM pincodes WHERE pincode = ? LIMIT 1
```

It fires **only** when a static pincode shard (`/data/search/p-<xy>.json`) is
missing — a deploy or asset fault, not a search case. Cost: 1 row, by construction.
`pincode` is the table's PRIMARY KEY, so the plan is a PK search, never a scan.
(🟡 inferred from the schema — the live `EXPLAIN` could not be run on 9 Dec because
the account's daily read cap was already spent; re-run the check in "Re-verify".)

## Measured on the build (9 Dec 2026, local)

```
villages 384,479 · v- shards 4,777 · w- shards 1,524 · word postings 139,044
pincodes 19,586 · places 5,045 · tehsil prefixes 4,203
build is deterministic: re-running on unchanged chunks produces no diff
```

Coverage test — 832 sampled village-name word queries through the exact page logic:

| Metric | Result |
|---|---|
| Queries that return at least one result | **99.88%** |
| Queries that place the source village in the top 25 | 79.09% |

The 20.91% are common words ("gaon", "palem", "village") with far more than 25
matching villages — a ranking limit, not a data gap. Every village name is present
in the index under each of its words.

## Not done in this phase, on purpose

- **No index was created.** Nothing in phase 3 needs one now; route A was rejected
  above. `db-indexes.yml` is untouched.
- **No D1 data was read, written or dropped.** The export stays read-only.
- **Runtime `rows_read` (3.4) is not yet measured.** The account's 5M/day read cap
  was already exhausted when this phase ran (see the incident in the checklist
  comment), so no query could be executed. Deferred to the next run after the cap
  resets at 00:00 UTC.

## Re-verify

```bash
# 1. build is still deterministic and the shard counts are unchanged
node ops/build-search-index.mjs . && git status --porcelain   # expect no output

# 2. a later-word query returns its village, from static files only
curl -s "https://digipincode.india-in.workers.dev/search?q=yorda" | grep -o "Yorda[^<]*" | head
# expect Khoru Yorda / Paa Yorda / Talo Yorda — none of these can come from the v- shard

# 3. the residual D1 read is a primary-key lookup, not a scan (costs 0 rows)
#    run on pincode-india-db after the daily reset:
#    EXPLAIN QUERY PLAN SELECT pincode FROM pincodes WHERE pincode='110001' LIMIT 1
#    expect: SEARCH pincodes USING INDEX sqlite_autoindex_pincodes_1 (pincode=?)
```

## Fallback rate (3.5)

`source === 'd1'` is now reachable only through the missing-shard probe.

**Shipped 9 Dec 2026:** `/search` now persists the answering path in
`seo-keywords-db.internal_search.source` — `chunk` (static index), `d1` (the
`probePincode` fallback) or `none` (no result). One nullable column, added by
`migrations/2026-12-09-internal-search-source.sql`; the insert keeps a 3-column
fallback so a missing column can never stop search logging.

```sql
-- fallback rate, last 7 days
SELECT count(*) AS searches,
       sum(source = 'chunk') AS answered_static,
       sum(source = 'd1')    AS answered_fallback,
       sum(source = 'none')  AS no_result,
       round(100.0 * sum(source = 'd1') / count(*), 2) AS fallback_rate_pct
FROM internal_search
WHERE site = 'digipincode' AND searched_at >= date('now', '-7 days');
```

Read it this way: **under 1% fallback = the shards are doing their job.** Over 5%
means a shard is missing from the deploy and the D1 probe is carrying traffic —
check `/data/search/p-<xx>.json` for the failing prefix before anything else.

`.github/workflows/seo-db-migrate.yml` runs on a push that touches the SEO schema,
applies the ALTER (tolerating "duplicate column"), asserts the column with
`PRAGMA table_info` — which costs 0 rows read — and prints the rate query.


### 3.5 — the rate is now measured daily, not asserted

`.github/workflows/search-fallback-rate.yml` runs the query above once a day at
01:20 UTC (06:50 IST — 80 minutes after the free-tier read quota resets at 00:00
UTC), publishes the distribution on the run page, and fails only when the
fallback rate is over 5% on a sample of at least 20 searches.

- Refused with error 7500 (daily row-read cap) → the job prints `DEFERRED` and
  exits 0, so a quota day never looks like a regression; the next scheduled run
  measures it.
- `unlabelled` counts rows written before the column existed or by the
  three-column fallback insert. A non-zero, growing `unlabelled` means the
  four-column insert is not reaching the table.
- Read-only: one SELECT over a small table, no DDL, no write, no drop.

Measured 9 Dec 2026: **deferred** — the account hit its 5M/day row-read cap
before 06:30 UTC, so no row read was possible on the day the column shipped.
