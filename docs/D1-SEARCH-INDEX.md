# /search on the static index — phase 2.5 + 2.6

Built 9 Dec 2026. Replaces the largest D1 read path on the site.

## What it was

`/search?q=` ran three D1 queries. Two of them used a leading-wildcard `LIKE`,
which no index can help:

| Query | Rows read |
|---|---|
| `villages.name LIKE '%q%'` | 384,479 |
| `pincodes.pincode/office_name LIKE '%q%'` | 19,586 |
| `lgd_panchayats.local_body_name LIKE` | 0 (table empty) |
| **per search** | **≈404,000** |

Ten searches a day exhausted 80% of the account-wide 5,000,000 rows/day cap
(`docs/D1-READ-PATHS.md`, row 7).

## What it is now

`ops/build-search-index.mjs` reads the committed chunks in `public/data` and
writes a sharded index to `public/data/search/`. No network, no D1 — it derives
everything from files that are already in the repo.

| File | Contents | Rows |
|---|---|---|
| `places-<xy>.json` | states, districts, tehsils | 5,045 |
| `p-<xy>.json` | pincodes with office, district, state | 19,586 |
| `v-<xy>.json` | village names | 384,479 |
| `prefixes-<n>.json` | the 4,203 tehsil URL prefixes + display labels, stored once | 4,203 |
| `index.json` | counts, field order, per-bucket split depth | 1 |

`<xy>` is the first two characters of the query, so **one search reads one
small file**. A bucket that is still too heavy at two characters is split at a
fixed deeper depth (up to 6) and that depth is published in `index.json` under
`depth`, so the reader always knows which file a query maps to.

Measured 9 Dec 2026: 5,064 files, 24 MB on disk, **4.9 MB gzipped in total**;
median shard 2.7 KB gzipped, largest 34 KB. A search fetches one shard plus, for
village hits, one 11 KB prefix shard.

## Two decisions worth recording

**1. The village index ships; a per-search "load everything" index does not.**
The first attempt inlined the tehsil URL prefix into every village row. That
duplicated the prefix table across every shard and produced 39 MB of files with
a 168 KB gzipped shard for `bh` alone. Moving the prefix table into 8 shards of
600 entries each cut the payload to the numbers above.

**2. Village names are indexed, but the D1 fallback stays (phase 2.6).**
`searchVillages()` in `src/lib/db.ts` is one query over one table — it replaced
`searchAll`'s three queries for the fallback path. It runs only when the village
shard is missing or returns nothing, which today means a name whose bucket has
not been published yet. Phase 3 turns this into a single-digit row read; the
page does not change when it does.

## Behaviour changes a reader will notice

- Queries shorter than 2 characters no longer query anything — the page says so.
- Queries in a split bucket need the published depth (2–6 characters) before
  village names resolve; districts and tehsils still answer at 2.
- Search-result pages stay `noindex, nofollow` and are cached for 30 minutes.
- Every search is still logged to `internal_search` in `seo-keywords-db` — that
  INSERT is now often the only database work a search does.

## Verification (phase 2.7 + this phase)

| Check | Result |
|---|---|
| Rows in D1 = rows in chunks | villages 384,479 = 384,479 · pincodes 19,586 = 19,586 · orphans 0 (run 48234182632) |
| Index counts vs chunk counts | villages 384,479 · places 5,045 · pincodes 19,586 |
| Shard lookup resolves every sample query | `110001`, `400001`, `560001`, `ludhiana`, `rampur`, `punjab`, `chandigarh` |
| Pincode URL = canonical flat URL | `/india-IN-state-delhi-district-new-delhi-pincode-110001/` |
| Village URL = canonical flat URL | prefix + slug + `-pincode-<p>/` |
| D1 rows read by a pincode search | 0 (static asset only) |
