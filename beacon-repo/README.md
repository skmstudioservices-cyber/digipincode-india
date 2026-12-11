# beacon

One file. Every SKM site loads it. Fix it here and every site gets the fix on its next page load — no per-site copy, no rebuild.

## Install (one line, in the `<head>` of every site)

```html
<script src="https://skm-analytics.india-in.workers.dev/beacon.js?v=1" defer></script>
```

Bump `?v=` in the same commit that changes `VERSION`. The edge caches the file for a year, so the query string is what makes a new version visible.

## Fallback (4 lines, only if the file fails to load)

```html
<script>
  setTimeout(function(){ if(!window.__skmBeacon){ try{ navigator.sendBeacon('https://skm-analytics.india-in.workers.dev/collect',
    new Blob([JSON.stringify({site:location.hostname,path:location.pathname,event:'view',v:0})],{type:'application/json'})); }catch(e){} } }, 3000);
</script>
```

## What it sends

| Field | Meaning |
|---|---|
| `site` | hostname — the only identifier of *which* site |
| `path` | page path, no query string |
| `ref` | referrer, as the browser reports it |
| `event` | `view` · `leave` · `search` |
| `dwell` | seconds on the page |
| `scroll` | max scroll depth 0–100 |
| `kw` | on-site search words, capped at 120 chars |
| `sid` | random per-session id, never linked to a person |
| `v` | beacon version |

Never sent: name, email, phone, address, precise location, cookies, form contents.

## Rules

- ⛔ Never rename a payload field. The collector reads exact names.
- ⛔ Never add a third-party script here.
- ✅ One commit = one version bump = one `?v=` change.
- ✅ The file must stay under 4 KB uncompressed.
