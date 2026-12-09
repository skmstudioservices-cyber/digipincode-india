# The keyword-sync read burn: cause and fix

**Date:** 9 Dec 2026, 17:30 IST · **Phase:** 5 (unblocking work, no box ticked)
**Scope:** `.github/workflows/gsc-keyword-sync.yml` only. No DDL, no index, no data change.

## What was believed

The 8 Dec handoff, and the header of `gsc-keyword-sync.yml`, said each keyword
upsert scans ~500 rows **because `keywords` has no usable index on its conflict
target**, and proposed a Tier C `CREATE UNIQUE INDEX` on `keywords(site, keyword)`
as the durable fix.

## What is true (verified 9 Dec 2026)

| Check | Result |
|---|---|
| `PRAGMA index_list('keywords')` on `seo-keywords-db` | `sqlite_autoindex_keywords_1` **unique**, plus `idx_keywords_site_kw`, `idx_keywords_site_imp`, `idx_keywords_status`, `idx_kw_pos` |
| `PRAGMA index_info('sqlite_autoindex_keywords_1')` | `site`, `keyword` — the conflict target is fully indexed |
| `EXPLAIN QUERY PLAN` of the real upsert lookup | `SEARCH keywords USING COVERING INDEX sqlite_autoindex_keywords_1 (site=? AND keyword=?)` — 1–2 rows |

**The index was never missing.** The proposed DDL would have cost ~one row-write
per table row against a 100k/day write cap and fixed nothing.

## The actual cause

From `seo/gsc-sync-2026-12-06.sql` onward the generated SQL stopped using the
`ON CONFLICT` upsert and started emitting **two statements per keyword** — an
`INSERT … SELECT … WHERE NOT EXISTS (…)` and an `UPDATE …` — both keying on:

```sql
WHERE site = ? AND lower(trim(keyword)) = lower('…')
```

`lower(trim(keyword))` is a function of the column, so no B-tree can seek on it.
SQLite keeps the `site=?` half and reads every keyword row of that site:

```
SEARCH keywords USING COVERING INDEX idx_keywords_site_kw (site=?)
```

- 3,471 keywords × 2 statements = **6,942 statements per sync**
- × ~500 rows for the site = **~3.5M rows read per run**
- two runs a day (scheduled + the push on each new `seo/gsc-sync-*.sql`) = the 3.4M/day
  seen on `seo-keywords-db` on 6, 8 and 9 Dec

The earlier files (12-02 to 12-04) used `INSERT … ON CONFLICT(site, keyword) DO UPDATE`
and cost ~2 rows each. That is why the burn starts on 6 Dec.

## The fix

`Apply upserts in chunks` now rewrites the predicate before executing:

```python
NON_SARG = re.compile(r"lower\(trim\(keyword\)\)\s*=\s*lower\(\s*('(?:[^']|'')*')\s*\)", re.I)
raw, n = NON_SARG.subn(lambda m: "keyword=" + m.group(1), raw)
```

- The literal is kept byte-for-byte; only the wrapper is removed.
- If any `lower(trim(keyword))` survives, the step **fails before writing**.
- Every chunk runs with `--json` and the step sums `meta.rows_read`, printing the
  total and failing above **250,000** — a regression to a site scan blows through
  that on the first chunk.

Result: 6,942 statements × 1–2 rows ≈ **~10k rows per sync**, a ~350× cut, with no
schema change and no data change.

## Proof run before shipping (no D1 reads spent)

Local SQLite, schema and indexes copied from the live `PRAGMA` output, 8,000 rows
across 8 sites:

```
original   plan: SEARCH keywords USING INDEX idx_keywords_site_kw (site=?)
rewritten  plan: SEARCH keywords USING COVERING INDEX sqlite_autoindex_keywords_1 (site=? AND keyword=?)
matched ids equal: True [(3501,)]
rewrites: 1 | leftover: 0
```

Against the real files: `seo/gsc-sync-2026-12-09.sql` → 6,942 rewrites, 0 leftovers,
6,942 statements parsed.

## Equivalence caveat (honest)

`lower(trim(x)) = lower(y)` matches case- and whitespace-insensitively; `x = y` does
not. Both sides of this sync come from the same GSC export, and the row is created by
that same literal, so exact equality matches in practice — that is also what the
12-02 to 12-04 upsert form relied on. If a keyword row was seeded with different
casing, its UPDATE would match 0 rows instead of 1. Rollback: revert this commit; the
old predicate is still valid SQL, only slow.

## Still open

- Phase 5 gate is unchanged: account reads were 140.8% of the 5M/day cap on 9 Dec, so
  no bot was relaxed and 5.1–5.4 stay unticked.
- `pincode-india-db` read 3,543,562 rows on 9 Dec. Its indexes are all present
  (`idx_url_index_path` on `url_index(url_path)`, `idx_villages_pincode`,
  `idx_villages_subdistrict`, `idx_villages_lgd`), and the 11:10 UTC "D1 Add Missing
  Indexes" run was a no-op (`rows_written: 0`, `changed_db: false` for all five). That
  burn is a separate investigation — next run, on a fresh read counter.
