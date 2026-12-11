# DO NOT TOUCH — frozen files (digipincode)

Owner rule, 27 Nov 2026. A file listed here may be changed **only when the owner asks
for that exact change in that exact conversation**. Audits, sweeps, crons and
"improvements" may not touch it. Three places must agree: this file, an inline
`⛔ DO NOT TOUCH` comment at the line, and the site's Notion page.

| File / target | What is frozen | Why |
|---|---|---|
| `src/layouts/Base.astro` — homepage `<title>` and meta description | the exact wording | snippet churn kills rankings (toiletsnearme title rewritten 5× in 20 hours, position fell 4.1 → 8.3) |
| `public/google89ab3618a1b62b6f.html` | the verification file | removing it revokes GSC ownership (happened 26 Nov on another site) |
| any `google-site-verification` meta tag | presence and value | same |
| analytics beacon payload field names | exact names | the collector reads exact names; a rename drops data silently |
| `src/middleware.ts` — `CACHE_VERSION` | change only with a purge plan | a bump purges the whole HTML cache and causes a D1 read storm on every URL |
| build preflight / gate steps | presence | this is what stops a bad deploy shipping. **Machine-enforced since 11 Dec 2026 (phase 6.7)** by `scripts/preflight.mjs`, wired as `prebuild` — a missing gate step, frozen file or safety tag fails `npm run build` before Astro starts, so it fails the deploy |
| `public/robots.txt` bot policy | allow-list | the D1 read incident policy (2 Nov 2026) — relax one bot at a time, with a baseline row |
| ad tags and beacon script in `src/layouts/Base.astro` | presence | revenue and measurement must survive every deploy |
| the `prefers-reduced-motion` rules in `src/layouts/Base.astro` and the TOC override in `src/middleware.ts` | presence | accessibility (phase 9.3): a reader who asked for less motion must never get it back. Machine-enforced by 8 `motion:` checks in `scripts/preflight.mjs` |

## Before changing a title or meta

1. `git log -5 -- <the file>`. If it changed in the last 14 days, stop.
2. One change, then fourteen days of quiet.
3. Never remove a phrase that currently ranks — add to it.
