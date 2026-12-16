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
