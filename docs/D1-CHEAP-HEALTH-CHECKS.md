# Cheap health checks — never `COUNT(*)` a big table on D1

**Written 10 Dec 2026, 15:05 IST.** Applies to every cron, workflow and agent run
that reads `pincode-india-db`.

## The rule

On `villages` (384,479 rows) and `pincodes` (19,586 rows), a `COUNT(*)` reads
**every row of the table**. On a 5M-row/day account that is 8% of the whole daily
read cap for one number.

Use the rowid instead. `rowid` is the primary key, so `MAX(rowid)` is a single
index seek.

| statement | rows read |
|---|---|
| `SELECT COUNT(*) FROM villages` + `COUNT(*) FROM pincodes` | **404,067** |
| `SELECT (SELECT MAX(rowid) FROM villages), (SELECT MAX(rowid) FROM pincodes)` | **2** |

Measured on the live database 10 Dec 2026, 09:36 UTC
(`meta.rows_read` on each response).

## Copy this

```sql
-- counts, 2 rows read, same answers as COUNT(*)
SELECT (SELECT MAX(rowid) FROM villages) AS villages,
       (SELECT MAX(rowid) FROM pincodes) AS pincodes;
```

Returns `384479` and `19586` — identical to the counts published in
`/data/manifest.json` and to the phase-2 proof.

`MAX(rowid)` equals the row count only when rowids are dense (no deletes left
gaps). On this database they are dense: the rows were bulk-loaded once and never
deleted, and the two numbers above have matched `COUNT(*)` on every run since
phase 2. **If a delete ever runs on either table, this shortcut is void** — take
one `COUNT(*)` on that day, then rebuild the table to restore density.

## Never use

- **`SELECT MAX(rowid) AS maxrow, COUNT(*) AS cnt FROM (SELECT rowid FROM villages)`
  — 384,479 rows per run** (measured by the D1 Usage Check on the 15 Dec 2026 gate
  day: 2 runs, 768,958 rows, 15.4% of the whole daily cap, and it failed the gate at
  02:22 UTC on 16 Dec). This is the trap the cheap-check rule has to name
  explicitly: the statement *says* `MAX(rowid)`, so it reads as the cheap form, but
  the derived table `(SELECT rowid FROM villages)` materialises every row first and
  the extra `COUNT(*)` guarantees a full scan. `MAX(rowid)` is only a single index
  seek when it is applied **directly to the table**, never over a subquery that
  projects the rowid. The `COUNT(*)` is redundant as well — `MAX(rowid)` already
  returns the row count while rowids stay dense.

- `SELECT COUNT(*) FROM villages` — 384,479 rows
- `SELECT COUNT(*) FROM pincodes` — 19,586 rows
- `SELECT COUNT(*) AS total FROM url_index` — **163,893 rows** (4 runs on 13 Dec
  2026 = 655,572 rows, from health passes counting URLs). Use
  `SELECT MAX(rowid) FROM url_index` instead — 1 row read, same number while
  rowids stay dense.
- the combined scalar-subquery proof
  (`SELECT (SELECT MAX(id) FROM events) AS events_total, … (SELECT COUNT(*) FROM
  villages) AS villages, …`) — **404,067 rows in one execution**, run on 10 Dec
  at 07:48 UTC. This is the statement that took `pincode-india-db` from 30,533 to
  452,098 rows read in under two hours.
- `SELECT COUNT(*) FROM …` on `states` / `districts` / `sub_districts` — smaller
  (37 / ~780 / ~6,700) but the same class; use `MAX(rowid)`.

- **the integrity-proof family, measured 22 Dec 2026** — **2,029,595 rows in one
  day = 40.6% of the 5M cap**, from six executions of three statements, none of
  them in this repo:
  - `SELECT COUNT(*) AS total, COUNT(population) …, SUM(CASE WHEN population>0 …) FROM villages`
    — 2 runs, 768,958 rows
  - `… SUM(CASE WHEN lat IS NOT NULL AND lon IS NOT NULL …) FROM villages`
    — 1 run, 384,479 rows
  - `SELECT COUNT(*) AS villages, COUNT(census_code) …, COUNT(lgd_code) …, COUNT(digipin) … FROM villages`
    — 1 run, 384,479 rows
  - `SELECT COUNT(*) AS rows | AS total | AS url_index_total FROM url_index`
    — 3 runs, 163,893 rows each

  Every number these return is already published and already proven: `villages`
  384,479 and `url_index` 163,893. All four are answered in **9 rows read** by the
  `MAX(rowid)` block at the top of this file. Measured from D1 Insights
  (`/d1/insights/queries`) on 22 Dec 2026, 14:40 UTC.

## Why this is written down

🟢 **Corrected 10 Dec 2026, 17:20 IST — this section was wrong.** It said the
statement was "not in any workflow in this repo — issued by hand, by a cron run or
by an agent health check". It *is* in a workflow: `scripts/apply-populate.mjs`, line
30, called by `.github/workflows/d1-apply.yml` on its daily `50 23 * * *` schedule.
Five `SELECT COUNT(*)` calls over `states`, `districts`, `sub_districts`, `pincodes`
and `villages` = **409,110 rows**, printed as a one-line `Current rows:` log.

The 10 Dec 11:36 UTC run proves it: the seed had finished long ago, the run wrote
**0** rows, and it still spent **409,165** rows read. `pincode-india-db` went
452,742 → 861,907 on the day in that one run.

Fixed in the same commit: the script now exits before counting when every manifest
file is already in `seed_applied`, `count()` uses `MAX(rowid)` (5 rows instead of
409,110) unless `VERIFY_COUNTS=1` is set deliberately, and the daily schedule is
commented out (restore by uncommenting two lines).

`.github/workflows/d1-usage-check.yml` allow-lists this statement as
`is_maintenance`, so it does **not** trip the per-run alarm — by design, because
a proof query should not fail the gate. That allow-list is a tolerance, not a
permission. The read cost is real and it counts against the phase-5 gate.

## If a health check genuinely needs an exact count

Compare the cheap number against the published one and fail on a difference:

```sql
SELECT (SELECT MAX(rowid) FROM villages) AS v, (SELECT MAX(rowid) FROM pincodes) AS p;
-- expected 384479 / 19586 (phase 2 proof, /data/manifest.json)
```

A drift means rows were added or removed — which is the thing worth alerting on.
The absolute number was already proven in phase 2; re-proving it daily buys
nothing and costs 8% of the day.

## The 15 Dec 2026 bill, statement by statement

Measured 16 Dec 2026, 09:10 IST from the D1 Insights endpoint
(`/accounts/<acct>/d1/insights/queries`, window 15 Dec 00:00Z – 16 Dec 00:00Z).
`pincode-india-db` read **2,287,624 rows = 45.8% of the 5M/day cap** that day.
Six statements account for essentially all of it, and **every one is a
"how many rows are there" question**, not site traffic:

| statement | rows read | runs |
|---|---|---|
| `SELECT MAX(rowid) AS maxrow, COUNT(*) AS cnt FROM (SELECT rowid FROM villages)` | 768,958 | 2 |
| `SELECT 'villages' t, COUNT(*) n FROM villages UNION ALL SELECT 'pincodes', COUNT(*) FROM pincodes …` | 409,110 | — |
| `SELECT 'villages' t, COUNT(*) n FROM villages` | 384,479 | — |
| `SELECT (SELECT COUNT(*) FROM events) AS events_rows, (SELECT COUNT(*) FROM feedback) …` | 329,570 | — |
| `SELECT COUNT(*) AS url_index_rows FROM url_index` | 327,786 | — |
| `SELECT MAX(rowid) AS maxrow, COUNT(*) AS cnt FROM (SELECT rowid FROM url_index)` | 163,893 | — |

None of these six exists in any workflow in this repo — they are ad-hoc health
probes. That is the point: **the cost is the habit, not the code.** A health pass
that wants six integers should spend six rows, not 2.3 million.

### Copy this instead — every row count the health pass needs, 4 rows total

```sql
SELECT (SELECT MAX(rowid) FROM villages)      AS villages,
       (SELECT MAX(rowid) FROM pincodes)      AS pincodes,
       (SELECT MAX(rowid) FROM url_index)     AS url_index,
       (SELECT MAX(rowid) FROM events)        AS events,
       (SELECT MAX(rowid) FROM feedback)      AS feedback;
```

`MAX(rowid)` = the row count while rowids stay dense (bulk-loaded, never deleted).
If a `DELETE` ever runs on one of these tables, take one `COUNT(*)` that day and
note it, then rebuild to restore density.

### The 30-second check before you run any count

```bash
curl -s -H "Authorization: Bearer $CF_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACC/d1/insights/queries?database_id=74274a3f-9fca-42ec-9fbf-c707ffbc56a4&order_by=rows_read&since=$(date -u +%Y-%m-%dT00:00:00Z)&until=$(date -u +%Y-%m-%dT%H:%M:%SZ)&limit=8" \
  | jq -r '.result[] | "\(.rows_read)\t\(.query | gsub("[\n\r\t]+";" ")[0:100])"'
```

If your own statement is about to join that list, do not run it.

🟢 **16 Dec 2026, 09:10 IST — the habit broke.** No statement above appeared in
today's insights window (top consumer: the 90,000-row sitemap range scan, which is
legitimate crawl traffic). Day total at 09:10 IST was 68,591 rows = **1.37%**.

## 16 Dec 2026, 21:05 IST — the habit came back within the same day, 2.71M rows

At 09:10 IST this file recorded the habit broken (day total 68,591 = 1.37%).
By 15:32 UTC the same day `pincode-india-db` had read **2,723,532 rows = 54.5%** of
the 5,000,000/day cap, and D1 Insights attributes **2,708,119 of them (99.4%)** to
eight hand-written probe statements. The site's own code read ~175k rows all day.

| statement (verbatim, truncated) | runs | rows read | rows/run |
|---|---|---|---|
| `SELECT COUNT(*) c FROM villages` | 2 | 768,958 | 384,479 |
| `SELECT (SELECT COUNT(*) FROM events) AS events, (SELECT COALESCE(MAX(id),0) FROM events) AS events_maxid, …` | 1 | 593,913 | 593,913 |
| `SELECT (SELECT COUNT(*) FROM pincodes) AS pincodes, (SELECT COUNT(*) FROM villages) AS villages, …` | 1 | 404,907 | 404,907 |
| `SELECT COUNT(*) AS n FROM villages` | 1 | 384,479 | 384,479 |
| `SELECT kind, COUNT(*) n FROM url_index GROUP BY kind ORDER BY n DESC LIMIT ?` | 1 | 327,791 | 327,791 |
| `SELECT url_path, kind FROM url_index WHERE url_path LIKE '%110001%' LIMIT ?` | 1 | 163,893 | 163,893 |
| `SELECT COUNT(*) c FROM pincodes` | 2 | 39,172 | 19,586 |
| `SELECT site, COUNT(*) AS n FROM places GROUP BY site ORDER BY n DESC` | 1 | 25,006 | 25,006 |

Two of these are new shapes and each has a cheap twin:

- `GROUP BY kind` over `url_index` is a full scan (327,791 rows). The kind totals are
  already in `public/data/manifest.json` and in `meta`; read those, not the table.
- `WHERE url_path LIKE '%110001%'` has a leading wildcard, so no index can help and
  the whole 163,893-row table is read. A pincode lookup is `WHERE pincode = ?` on
  `pincodes` (indexed, single-digit rows) or a prefix range on `url_index`.

The other six are the same family already documented above: a full-table count, or
a scalar-subquery proof that counts several tables in one statement. Both are
answers this file already gives for 4 rows. **A proof is not free just because it
is a proof.** If a run needs an integrity number, it takes the `MAX(rowid)` form in
the "Copy this instead" block, and if it needs several tables it issues that one
statement — never one statement per table, never `COUNT(*)`, never a `GROUP BY` over
a big table, never a leading-wildcard `LIKE`.

Budget rule for a health pass: **a full pass should cost under 2,000 rows.** Today's
pass cost 894 (beacon liveness) + 68 (table list) + 4 (rowid ceilings) + 52 (schema)
= 1,018 rows. If a proposed statement would read more than ~1,000 rows, it is not a
health check.

## 17 Dec 2026, 01:01 IST — 16 Dec closed at 2,805,257 rows = 56.1%

The 21:05 IST entry above caught 16 Dec at 54.5% mid-day. The day is now closed:
**2,805,257 rows read** on `pincode-india-db` against the account-wide
5,000,000/day cap. Cap not breached, but 56.1% for a day whose site code read
~175k is the same eight probe statements, not traffic.

| day (UTC) | rows read | % of 5M cap |
|---|---|---|
| 10 Dec | 2,071,599 | 41.4% |
| 11 Dec | 5,081,343 | 101.6% 🔴 |
| 12 Dec | 4,174,830 | 83.5% |
| 13 Dec | 5,633,877 | 112.7% 🔴 |
| 14 Dec | 1,940,693 | 38.8% |
| 15 Dec | 2,287,624 | 45.8% |
| 16 Dec | 2,805,257 | 56.1% |

Two of the seven days breached the cap. The 14 Dec fixes (`d1-counts.yml` →
`MAX(rowid)`, `d1-export-chunks.yml` → `MAX(rowid)` + weekly) took the workflow
share out — 14 Dec fell to 38.8% and the export now runs Sundays only. What
remains is the hand-run probe family in the 21:05 entry, which returned on 16 Dec
across four separate health passes in one day.

**Nothing in the repo issues these statements any more.** They are typed by hand.
The fix is not a commit, it is a refusal: the budget rule below is the gate, and a
pass that costs more than ~1,000 rows has failed its own check.

16 Dec health pass (this run) cost: 6 (rowid ceilings) + 52 (table list) + 52
(schema) + 4 (beacon liveness) = **114 rows**.

## 21 Dec 2026, 23:45 IST — the probe habit, from outside this repo (1.54M rows)

Day-to-date (UTC 21 Dec, read 19:40 UTC): **1,173,743 rows = 23.5%** on
`pincode-india-db` (GraphQL `d1AnalyticsAdaptiveGroups`). Under the 40% gate, but
D1 Insights attributes most of it to hand-run probes that match **no file in this
repo**:

| statement (truncated) | rows read |
|---|---|
| `SELECT 'pincodes' AS t, COUNT(*) AS c FROM pincodes UNION ALL SELECT 'post_offices', COUNT(*) …` | 868,212 |
| `SELECT 'districts' AS t, COUNT(*) AS c FROM districts UNION ALL SELECT 'sub_districts', COUNT(*) …` | 675,752 |
| `SELECT url_path, kind, … FROM url_index WHERE url_path > ? AND url_path < ? …` | 407,074 (crawl-driven, legitimate) |
| `SELECT site, COUNT(*) AS n FROM places GROUP BY site` | 25,079 (`d1-load-places.yml`, scheduled) |

Grep for `AS t, COUNT(*) AS c`, `post_offices`, `sub_districts` across
`*.mjs *.js *.yml *.sh *.sql` in `digipincode-india` returns **nothing** — the
source is a hand-typed query or another repo's script. Yesterday (20 Dec) the same
family closed at **3,156,812 rows = 63.1%**, over the gate.

Two cheap twins, both 4-7 rows:

```sql
-- what those two UNION statements were asking for
SELECT (SELECT MAX(rowid) FROM pincodes)      AS pincodes,
       (SELECT MAX(rowid) FROM post_offices)  AS post_offices,
       (SELECT MAX(rowid) FROM districts)     AS districts,
       (SELECT MAX(rowid) FROM sub_districts) AS sub_districts;
```

Rule restated: **a UNION ALL of `COUNT(*)` is the same full scan as one
`COUNT(*)`, multiplied by the tables joined.** If the prober lives outside this
repo, the fix is to name it there — not to widen this file.
