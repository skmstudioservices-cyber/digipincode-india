# IndexNow — changed-only submission (WORK-7, 29 Dec 2026)

## What changed
- `scripts/indexnow-changed.mjs` (new) — submits only URLs that are new since the last run.
- `.github/workflows/daily-indexnow.yml` — runs the new script (was `daily-indexnow.mjs`).
- `.github/workflows/indexnow.yml` — Sunday bulk schedule removed; manual runs use the new script.
- `scripts/daily-indexnow.mjs` and `scripts/indexnow-submit.mjs` are left in place, unused. Delete them later if nothing else calls them.

## How "changed" is decided
The sitemap `<lastmod>` is `today` for every URL, so it cannot be used; `url_index` has no timestamp.
So the script keeps a snapshot of the URL set in the existing D1 `meta` table:
- `indexnow_state_v1` — JSON: schema, generated_at, count, digest, pending[]
- `indexnow_state_v1_hashes` — base64 of sorted 8-byte sha256 fingerprints

A URL is new when its fingerprint is not in the previous snapshot. Removed URLs are counted as tombstones (IndexNow has no delete call, so they are only logged). No schema change: two rows in the existing `meta` (k, v) table, 2 rows read + 2 rows written per run.

## First run
Writes the baseline and submits nothing (changed-only). Later runs submit up to `SLICE` (default 200) changed URLs, and queue the rest in `pending`.

## Safety
- Fails closed: missing D1 token, sitemap unreachable, key file not served, or every endpoint failing → exit 1, state NOT updated (same URLs retry next run).
- `DRY_RUN=1` (workflow_dispatch input) prints the plan: counts + 5 sample URLs and fingerprints. No submit, no state write.
- Selftest without network: `node scripts/indexnow-changed.mjs --selftest`.

## Rollback
`git revert` the WORK-7 commit — the old scripts are untouched.
