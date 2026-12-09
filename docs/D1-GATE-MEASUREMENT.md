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
