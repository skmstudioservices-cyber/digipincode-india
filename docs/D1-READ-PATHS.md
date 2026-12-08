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
