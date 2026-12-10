#!/usr/bin/env python3
"""Phase 7.7 - check the four Ahrefs defect patterns across every public property.

Read-only: GET requests only. Never writes to a site, never touches D1.

Patterns
  1 redirect   sitemap <loc> answers 301/302/307/308 instead of 200
  2 orphan     sampled canonical page with zero inbound internal links
  3 shortmeta  meta description shorter than 70 characters
  4 4xx        sitemap <loc> answers 4XX
"""

import concurrent.futures as cf
import json
import re
import ssl
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from urllib.parse import urljoin, urlparse

HOSTS = [h.strip() for h in open("ops/phase77-hosts.txt") if h.strip() and not h.startswith("#")]
UA = "Mozilla/5.0 (compatible; SKMSweep/1.0; +https://skmstudioservices.cyber)"
GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
BINGBOT = "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)"
SAMPLE = 120         # sitemap URLs fetched per property (all, up to this cap)
WORKERS = 16
TIMEOUT = 20

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=CTX))


def fetch(url, timeout=TIMEOUT, ua=None):
    """Return (status, body_text, location_header, content_type)."""
    req = urllib.request.Request(url, headers={"User-Agent": ua or UA, "Accept": "*/*"})
    try:
        with OPENER.open(req, timeout=timeout) as r:
            raw = r.read(400000)
            return r.status, raw.decode("utf-8", "replace"), r.headers.get("Location"), r.headers.get("Content-Type", "")
    except urllib.error.HTTPError as e:
        raw = b""
        try:
            raw = e.read(400000)
        except Exception:
            pass
        return e.code, raw.decode("utf-8", "replace"), e.headers.get("Location") if e.headers else None, (
            e.headers.get("Content-Type", "") if e.headers else ""
        )
    except Exception as e:  # noqa: BLE001
        return 0, f"ERR {type(e).__name__}", None, ""


LOC_RE = re.compile(r"<loc>\s*([^<\s]+)\s*</loc>", re.I)
DESC_RE = re.compile(
    r"<meta[^>]+name=[\"']description[\"'][^>]*content=[\"'](.*?)[\"']", re.I | re.S
)
DESC_RE2 = re.compile(
    r"<meta[^>]+content=[\"'](.*?)[\"'][^>]*name=[\"']description[\"']", re.I | re.S
)
ROBOTS_RE = re.compile(r"<meta[^>]+name=[\"']robots[\"'][^>]*content=[\"']([^\"']*)[\"']", re.I)
CANON_RE = re.compile(r"<link[^>]+rel=[\"']canonical[\"'][^>]*href=[\"']([^\"']+)[\"']", re.I)
HREF_RE = re.compile(r"<a\s[^>]*href=[\"']([^\"'#]+)[\"']", re.I)


def sitemap_urls(host, ua=None):
    """Return (sitemap_status, locs, note, ua_used). Walks one level of a sitemap index."""
    ua_used = ua or UA
    status, body, loc, ctype = fetch(host + "/sitemap.xml", ua=ua_used)
    if status in (0, 403) and ua_used == UA:
        ua_used = GOOGLEBOT
        status, body, loc, ctype = fetch(host + "/sitemap.xml", ua=ua_used)
    note = ""
    if status != 200 or "<" not in body:
        return status, [], f"sitemap {status} {ctype[:30]}", ua_used
    locs = LOC_RE.findall(body)
    if "<sitemapindex" in body[:2000].lower():
        children = locs[:6]
        out = []
        for c in children:
            st, bd, _l, _c = fetch(c, ua=ua_used)
            if st == 200:
                out.extend(LOC_RE.findall(bd))
        if not out:
            note = f"index with {len(locs)} children, 0 urls read"
        locs = out
    return status, locs, note, ua_used


def pick(urls, n=SAMPLE):
    if len(urls) <= n:
        return urls
    step = len(urls) / float(n)
    return [urls[int(i * step)] for i in range(n)]


def audit_site(host):
    t0 = time.time()
    sm_status, locs, note, ua_used = sitemap_urls(host)
    locs = [u for u in dict.fromkeys(locs)]
    sample = pick(locs)
    res = {
        "host": host,
        "sitemap_status": sm_status,
        "sitemap_locs": len(locs),
        "sampled": len(sample),
        "redirect": [],
        "4xx": [],
        "short_meta": [],
        "no_meta": [],
        "throttled": [],
        "ua_probe": {},
        "page_ua": "",
        "meta_total": 0,
        "orphans": [],
        "orphan_checked": 0,
        "note": note,
        "secs": 0,
    }
    res["page_ua"] = ua_used
    g = fetch(host + "/", ua=GOOGLEBOT)[0]
    b = fetch(host + "/", ua=BINGBOT)[0]
    res["ua_probe"] = {"googlebot": g, "bingbot": b}
    if not sample:
        res["secs"] = round(time.time() - t0, 1)
        return res

    pages = {}

    def grab(u):
        st, bd, lc, _ct = fetch(u, ua=ua_used)
        return u, st, bd, lc

    with cf.ThreadPoolExecutor(max_workers=8) as ex:
        for u, st, bd, lc in ex.map(grab, sample + [host + "/"]):
            pages[u] = (st, bd, lc)

    inbound = Counter()
    for u, (st, bd, lc) in pages.items():
        if st != 200 or "html" not in bd[:400].lower():
            continue
        base_host = urlparse(u).netloc
        for h in HREF_RE.findall(bd):
            if h.startswith("mailto:") or h.startswith("tel:"):
                continue
            full = urljoin(u, h).split("?")[0].split("#")[0]
            if urlparse(full).netloc == base_host:
                inbound[full.rstrip("/")] += 1

    for u in sample:
        st, bd, lc = pages[u]
        if st in (301, 302, 307, 308):
            if "google.com/sorry" in (lc or ""):
                res["throttled"].append(u)
            else:
                res["redirect"].append({"url": u, "status": st, "to": (lc or "")[:120]})
            continue
        if 400 <= st < 500:
            res["4xx"].append({"url": u, "status": st})
            continue
        if st != 200:
            res["4xx"].append({"url": u, "status": st, "note": "non-200"})
            continue
        if "html" not in bd[:400].lower():
            continue
        m = DESC_RE.search(bd) or DESC_RE2.search(bd)
        desc = m.group(1).strip() if m else ""
        if desc:
            res["meta_total"] += 1
            if len(desc) < 70:
                res["short_meta"].append({"url": u, "len": len(desc)})
        else:
            res["no_meta"].append(u)
        rob = ROBOTS_RE.search(bd)
        noindex = bool(rob and "noindex" in rob.group(1).lower())
        if not noindex and u.rstrip("/") != host.rstrip("/"):
            res["orphan_checked"] += 1
            if inbound.get(u.rstrip("/"), 0) == 0:
                res["orphans"].append(u)

    res["secs"] = round(time.time() - t0, 1)
    return res


def main():
    print(f"hosts: {len(HOSTS)}")
    out = []
    with cf.ThreadPoolExecutor(max_workers=WORKERS) as ex:
        for r in ex.map(audit_site, HOSTS):
            out.append(r)
            print(
                f"{r['host']:52s} sitemap={r['sitemap_status']} locs={r['sitemap_locs']:5d} "
                f"sampled={r['sampled']:3d} redirect={len(r['redirect']):3d} 4xx={len(r['4xx']):3d} "
                f"shortmeta={len(r['short_meta']):3d}/{r['meta_total']:3d} nometa={len(r['no_meta']):3d} "
                f"orphans={len(r['orphans']):3d}/{r['orphan_checked']:3d} "
                f"throttled={len(r['throttled']):2d} ua={r['ua_probe'].get('googlebot')}/{r['ua_probe'].get('bingbot')} {r['note']}",
                flush=True,
            )

    json.dump(out, open("phase77-report.json", "w"), indent=1)

    lines = ["# Phase 7.7 sweep - four patterns across every public property", ""]
    lines.append("| property | sitemap | locs | sampled | 1 redirect | 2 orphans | 3 short meta | 3b no meta | 4 4xx | Googlebot | Bingbot |")
    lines.append("|---|---|---|---|---|---|---|---|---|---|---|")
    for r in sorted(out, key=lambda x: -(len(x["redirect"]) + len(x["orphans"]) + len(x["short_meta"]) + len(x["4xx"]))):
        lines.append(
            f"| {urlparse(r['host']).netloc} | {r['sitemap_status']} | {r['sitemap_locs']} | {r['sampled']} | "
            f"{len(r['redirect'])} | {len(r['orphans'])}/{r['orphan_checked']} | "
            f"{len(r['short_meta'])}/{r['meta_total']} | {len(r['no_meta'])} | {len(r['4xx'])} | "
            f"{r['ua_probe'].get('googlebot')} | {r['ua_probe'].get('bingbot')} |"
        )
    lines.append("")
    for r in out:
        for key, label in (("redirect", "redirect"), ("4xx", "4xx"), ("short_meta", "short meta"), ("orphans", "orphan")):
            for item in r[key][:5]:
                lines.append(f"- {urlparse(r['host']).netloc} · {label} · {item}")
    open("phase77-report.md", "w").write("\n".join(lines) + "\n")

    tot = {
        "properties": len(out),
        "redirect_sites": sum(1 for r in out if r["redirect"]),
        "4xx_sites": sum(1 for r in out if r["4xx"]),
        "short_meta_sites": sum(1 for r in out if r["short_meta"]),
        "orphan_sites": sum(1 for r in out if r["orphans"]),
        "sitemap_not_200": sum(1 for r in out if r["sitemap_status"] != 200),
        "crawler_blocked": sum(1 for r in out if r["ua_probe"].get("googlebot") != 200 or r["ua_probe"].get("bingbot") != 200),
        "one_url_sitemaps": sum(1 for r in out if r["sitemap_locs"] <= 1),
    }
    print("TOTALS " + json.dumps(tot))


if __name__ == "__main__":
    main()
    sys.exit(0)
