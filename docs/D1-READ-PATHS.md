# D1 read paths — digipincode (phase 2.1 inventory)

Snapshot: 8 Dec 2026, 20:15 IST. Source of truth: `src/lib/db.ts` + `src/pages/**` at
commit `453f493`. Baseline row counts read live from `pincode-india-db`
(`74274a3f-9fca-42ec-9fbf-c707ffbc56a4`) the same day.

## Table sizes (D1 COUNT(*), 8 Dec 2026)

| Table | Rows |
|---|---|
| states | 37 |
| districts | 805 |
| sub_districts | 4,203 |
| villages | 384,479 |
| pincodes | 19,586 |
| lgd_panchayats | 0 |
| digipin | 0 |

## Indexes that exist today (`schema.sql`)

`idx_villages_pincode` · `idx_villages_slug` · `idx_districts_state` ·
`idx_subdistricts_district` · `idx_pincodes_state` · `idx_events_path` ·
`idx_url_index_path` · `idx_meta_k`

Not indexed: `villages.name`, `villages.sub_district_id`, `pincodes.office_name`.

## Every read path

| # | Route | Function (`src/lib/db.ts`) | Query shape | Index used | Est. rows read |
|---|---|---|---|---|---|
| 1 | `/` | `getStates` | `SELECT * FROM states` | none needed (37 rows) | 37 |
| 2 | `/states` | `getStates` | same | — | 37 |
| 3 | `/sitemap.xml` | `getStates` | same | — | 37 |
| 4 | `/pincode/{pincode}` | `getPincode` | join states + districts on PK | PK + FKs | 1–3 |
| 5 | `/village/{slug}` | `getVillageBySlug` | 3 LEFT JOINs on `v.slug` | `idx_villages_slug` | 1–4 |
| 6 | `/panchayat/{lgd}` | `getPanchayatByCode`, `getVillagesByPanchayat` | table is empty, guarded by `_panchayatTableEmpty` probe | — | 0 |
| 7 | `/search?q=` | `searchAll` | 3 queries: `villages.name LIKE '%q%'`, `pincodes.pincode/office_name LIKE '%q%'`, `lgd_panchayats.local_body_name LIKE` | **none** — leading `%` defeats every index | **≈404,000 per search** (384,479 + 19,586) |
| 8 | `/{state}/` | `getStateBySlug`, `getDistrictsByState`, `getSubdistrictCountsByState` | slug lookup + districts of state + `GROUP BY district_id` over the state's sub_districts | slug, `idx_districts_state` | ~40 |
| 9 | `/{state}/district-{d}/` | + `getDistrictVillageStats`, `getTopVillagesByDistrict` | `COUNT/SUM` and `ORDER BY population DESC` over the district's villages | `idx_subdistricts_district` only — the village scan is not indexed on `sub_district_id` | ~500–5,000 |
| 10 | `/{state}/district-{d}/{tehsil}/` | + `getVillages(subDistrictId)`, `getSubdistrictVillageStats` | all villages of one tehsil, plus a COUNT of the same set | **none on `sub_district_id`** | 2× the tehsil's villages |
| 11 | `/{state}/district-{d}/{tehsil}/village-{v}/` | + `getSiblingVillages`, `getSubdistrictVillageStats`, `getPincode`, `getPanchayatByVillage` | sibling scan of the tehsil, ordered by population | none on `sub_district_id` | 2× tehsil villages |
| 12 | `/{state}/district-{d}/pincode-{p}/` | `getVillagesByPincode`, `getPanchayatsByPincode`, `getPincode` | villages of a pincode | `idx_villages_pincode` | ~1–50 |
| 13 | `/api/feedback` | write only (`events`, `feedback`) | INSERT | — | 0 |

## What this tells us

1. **`/search` is the single largest read path** — one search reads both big tables
   end to end (≈404k rows). Ten searches exhaust 80% of the 5M/day account budget.
   It is the first path the JSON chunks must replace (phase 2.5).
2. **Village-list pages are second** — they scan a whole tehsil twice because
   `villages.sub_district_id` has no index. Chunks remove the scan; the index is
   phase 3.1.
3. **The account cap is shared** — `seo-keywords-db` (search logging + keyword
   tables) reads far more than this database on a normal day. Any export must be
   budgeted against the account total, not this one database. See
   `docs/D1-CHUNK-MAP.md` for the export budget rule.

## Correction — live index list, 9 Dec 2026 08:30 IST (phase 2.3 pre-flight)

The table above was written from `schema.sql`. The **live** database carries more
indexes than the schema file records, read from `sqlite_master` on
`pincode-india-db` this morning (65 rows read):

| Index | Table | In `schema.sql`? |
|---|---|---|
| `idx_villages_subdistrict` | villages(`sub_district_id`) | **no — live only** |
| `idx_villages_lgd` | villages(`lgd_code`) | **no — live only** |
| `idx_lgd_panchayats_code` | lgd_panchayats(`lgd_code`) | no |
| `idx_lgd_state`, `idx_lgd_district` | lgd_panchayats | no |
| `idx_url_index_path` | url_index(`url_path`) | yes |
| `idx_meta_k` | meta(`k`) | yes |

Consequences:

- Rows 10 and 11 of the read-path table ("none on `sub_district_id`") are **wrong**.
  Village-list and village-detail pages do have an index to use; their real cost is
  the row count of the tehsil, not a table scan. Phase 3.1 has less to do than the
  table implies — re-measure before adding anything.
- `.github/workflows/db-indexes.yml` runs `CREATE INDEX IF NOT EXISTS` for all five
  indexes daily at 00:10 UTC. Since every one of them already exists, that job is a
  near-zero-read no-op and does **not** compete with the chunk export in the same
  minute on 10 Dec. Confirmed, not assumed.
- `schema.sql` should be brought in line with the live index set in phase 3, so a
  fresh database is built with the same indexes the live one actually uses.

## Verified attribution — 9 Dec 2026, 19:10 IST (phase 5 gate)

Source: Cloudflare D1 Insights, `GET /accounts/{id}/d1/insights/queries`, window
9 Dec 00:00–13:45 UTC. This replaces guesswork with the statement that actually
read the rows.

| database | rows read | top statement | runs | rows per run |
|---|---|---|---|---|
| pincode-india-db | 3,544,025 | `searchAll` villages scan — `WHERE v.name LIKE ? LIMIT 20` | 6 | 384,480 |
| seo-keywords-db | 3,483,448 | `keywords` tier aggregates | 1 | 11,299 |
| examstatus-db | 14,110 | — | — | — |
| analytics-db | 35 | — | — | — |

Total 7,041,618 = 140.8% of the 5,000,000/day cap.

What it means:

- 2,306,880 rows — 65% of `pincode-india-db` — came from **one** statement read
  **six** times, 384,480 rows each: the whole `villages` table per run. Bisected by
  window: 4 runs in 00:00–06:00 UTC, 2 runs in 06:00–06:45 UTC, **zero after
  06:45 UTC** (the phase-3 deploy at 06:40 UTC). `searchAll` has no caller in `src/`
  today; the statement survives only as dead code in `src/lib/db.ts`.
- The rest of `pincode-india-db` was one-off: `d1-export-chunks` (389 keyset runs,
  1,000 rows each) and the COUNT verification (409,110 rows).
- `seo-keywords-db`'s 3.48M was the pre-fix `gsc-keyword-sync`; its top statement
  after the fix reads 11,299 rows.

So both daily burn sources are closed in code, and the 140.8% is the tail of
statements that no longer run. The gate can only be measured on a fresh UTC day
(00:00 UTC = 05:30 IST). `.github/workflows/d1-usage-check.yml` now prints the
per-statement attribution and fails above 100,000 rows per run, so the next
regression names itself.
