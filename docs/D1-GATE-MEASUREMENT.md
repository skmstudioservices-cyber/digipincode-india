# Reading the D1 rows-read gate — the working method

Purpose: the phase-5 gate ("digipincode's D1 rows-read stays under 40% of the
5,000,000 daily cap") must be readable **at any hour**, not only when the 02:00 UTC
`d1-usage-check` run happens to print it. For several runs the agent reported the
number as unmeasurable. That was wrong — the GraphQL dataset is readable. This file
records the method that works and the two that do not.

## What works

`POST /graphql` with the `d1AnalyticsAdaptiveGroups` dataset, authenticated with the
Cloudflare connection (OAuth user session), **not** the repo's Actions API token.

```graphql
query ($acct: String!) {
  viewer {
    accounts(filter: { accountTag: $acct }) {
      d1AnalyticsAdaptiveGroups(
        limit: 1000
        filter: { date_geq: "2026-12-09", date_leq: "2026-12-10" }
        orderBy: [date_ASC]
      ) {
        sum { rowsRead rowsWritten }
        count
        dimensions { date databaseId }
      }
    }
  }
}
```

Add `datetimeHour` to `dimensions` and filter `databaseId` to bisect an hour.
`queryType` is **not** a valid dimension on this dataset — a query using it fails with
`unknown field "queryType"`.

Per-statement attribution (which statement burned the rows) comes from
`GET /accounts/{account_id}/d1/insights/queries`, which is what `d1-usage-check.yml`
already reads. The two together are the full picture: GraphQL gives the day total,
Insights gives the statement.

## What does not work

| Path | Result | Note |
|---|---|---|
| The repo's `CLOUDFLARE_API_TOKEN` in Actions | `not authorized for that account` | the token has no analytics scope by design; this is not a fault to fix |
| `curl` to `digipincode.india-in.workers.dev` from the build sandbox | connection refused (code 000) | `workers.dev` is not on the sandbox egress allowlist |
| The web-page extractor on the live site | HTTP 403 | the bot guard working as designed — its user agent is not an allowlisted crawler |

A 403 from the extractor is **not** a site fault and must not be reported as one.
Content proof comes from `search-verify.yml` / `resilience-verify.yml` run logs, not
from an HTTP fetch by an agent.

## The gate arithmetic

- Cap: 5,000,000 rows read per UTC day, account-wide.
- Gate: **pincode-india-db** (digipincode's database) under **2,000,000** = 40%.
- Day boundary: 00:00 UTC = 05:30 IST. A day cannot be scored before it closes.
- The daily `d1-export-chunks` integrity proof runs inside the gate day and reads
  ~409k + five full-table `COUNT(*)`. Those five statements are classified as
  `known maintenance` by `d1-usage-check.yml` and are excluded from the per-run
  alarm, but they still count against the cap total.

## Baseline observed, Dec 2026

| UTC day | pincode-india-db rows read | % of cap | note |
|---|---|---|---|
| 7 Dec | 974,581 | 19.5% | clean |
| 8 Dec | 1,168,768 | 23.4% | clean |
| 9 Dec | 3,544,910 | 70.9% | dead `searchAll` village scan, 6 runs x 384,480 |

A clean day sits near 20–25%, i.e. roughly 1.0–1.2M rows, with the sitemap index
holding ~92k URLs. Anything above 2M has a named cause — find it in Insights before
blaming traffic.

## Standing warning

`seo-keywords-db` is a separate database that shares the same 5M account cap and has
been reading 3.4–3.5M/day. digipincode can pass its own 40% gate while the **account**
is still over 100%. Report both numbers, always.

## Proofs, not visitors, set this number (17 Dec 2026)

The gate was breached on two consecutive UTC days while the site served almost no
traffic — the beacon's highest event rowid was 893 on 16 Dec:

| UTC day | pincode-india-db rows read | % of cap | gate (40% = 2M) |
|---|---|---|---|
| 14 Dec | 1,940,693 | 38.8% | pass |
| 15 Dec | 2,287,624 | 45.8% | **fail** |
| 16 Dec (to 22:35 UTC) | 2,809,519 | 56.2% | **fail** |

D1 Insights for 16 Dec names the cause — full-table integrity proofs, run several
times in one day by gates and ad-hoc health checks, not by page requests:

| statement | runs | rows read |
|---|---|---|
| `SELECT COUNT(*) c FROM villages` | 2 | 768,958 |
| 8-table scalar `COUNT(*)` proof | 1 | 593,913 |
| `pincodes/villages/states/districts` proof | 1 | 404,907 |
| `SELECT COUNT(*) AS n FROM villages` | 1 | 384,479 |
| `SELECT kind, COUNT(*) n FROM url_index GROUP BY kind` | 1 | 327,791 |
| `url_index` range scans (sitemap build) | 24 | 253,902 |

Hourly, the day was flat at 1–20k except four bursts: 571k (06:00), 1.10M (07:00),
412k (10:00), 501k (13:00) UTC. Those hours are proof runs, not traffic.

### The rule

1. **A row count is a proof, not a health check.** Use `MAX(rowid)` (one index seek,
   ~1 row read per table). Reserve a true `COUNT(*)` for two cases only: the weekly
   `d1-export-chunks` rows-in = rows-out proof, and the day after any `DELETE`.
2. `MAX(rowid)` equals `COUNT(*)` only while nothing has been deleted. After a
   delete, take the true count once and rebuild the table to restore density.
3. D1 refuses a compound `SELECT` with more than 5 terms. Write the watermarks as one
   statement of scalar subqueries, not a 7-way `UNION ALL`.
4. `d1-usage-check.yml` flags any single run reading over 100,000 rows that is not
   one of the five named export proofs. When it goes red on a proof, the fix is the
   query, not the alarm.
