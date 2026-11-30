# District datasets

Moved here on 1 December 2026 from `digipincode-static`, which is being retired so
there is one pincode repo instead of two.

| File | Contents |
|---|---|
| `solan.json` | 2,000 villages of Solan district, Himachal Pradesh — name, slug, tehsil, pincode — plus 31 post offices |
| `index.ts` | Typed access: `districts` array, `getDistrict(slug)` |

## Why it is here and not in D1

The 155k pincode dataset lives in D1 and is queried at runtime. District village
lists are read far less often and are stable, so they belong in the build: a
static import costs zero D1 reads. That matters — `pincode-india-db` hit
5,955,710 rows read on 30 November, 19% over the free daily allowance.

## Adding a district

Drop `<slug>.json` in this folder with the same shape, then add it to the
`districts` array in `index.ts`.

## The page template

The district page that consumes this data — A–Z jump bar, live filter, tehsil
grouping, breadcrumbs, SEO title built from the record counts — is archived at
`skm-lab.pages.dev/builds/` under `archive/digipincode-district-preview`. It had
a one-line bug (getStaticPaths hoisting) which is fixed in the archived copy.
