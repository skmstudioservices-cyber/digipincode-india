# ⛔ DO NOT TOUCH — beacon

| Target | Why |
|---|---|
| payload field names (`site`, `path`, `ref`, `event`, `dwell`, `scroll`, `kw`, `sid`, `v`) | the collector binds these exact names; a rename drops a column silently |
| `VERSION` + the `?v=` query string | they must move together or the edge serves a year-old file |
| the endpoint host `skm-analytics.india-in.workers.dev` | moving it needs the collector moved first |
| the DNT check | privacy rule, not a nicety |

Change any of these only with an owner instruction in the same conversation, and bump `VERSION` in that same commit.
