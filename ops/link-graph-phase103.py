#!/usr/bin/env python3
"""
Phase 10.3 gate — "every canonical page reachable by at least one internal link".

WHY (11 Dec 2026): a page can answer 200, be self-canonical and sit in the sitemap
and still be an orphan — nothing on the site links to it. Google then finds it only
through the sitemap, and a sitemap-only URL carries no internal signal at all.

HOW IT WORKS (zero D1 writes, ~60 live page reads):
  1. Read the LIVE sitemap (24h edge cached) -> the canonical URL set. This is the
     authoritative list of pages the site asks Google to index.
  2. Rebuild the internal link graph from the SAME data the pages render from
     (public/data/tehsil/*.json, public/data/pincode/*.json, src/data/localities.js,
     the phase-2 export that proved rows-in = rows-out). For every page template we
     know which child URLs it emits, so we can say exactly which canonical URLs have
     a possible inbound source.
  3. Prove the model on live HTML: sample parent pages, fetch them, and assert the
     child href really is in the bytes.
  4. For every canonical URL with NO possible inbound source, fetch it live to prove
     it is a real, live, self-canonical page (not a 404) — i.e. a real orphan.

Exit 1 if any canonical page has zero inbound internal links.
"""

import glob
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

BASE = "https://digipincode.india-in.workers.dev"
UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
P = "india-IN"


def fetch(path, limit=4_000_000, tries=3):
    url = path if path.startswith("http") else BASE + path
    last = (0, "")
    for a in range(tries):
        req = urllib.request.Request(
            url, headers={"User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*;q=0.8"}
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                return r.status, r.read(limit).decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, e.read(200_000).decode("utf-8", "replace")
        except Exception:
            last = (0, "")
            time.sleep(2 + 2 * a)
    return last


def locs(xml):
    return [u.strip() for u in re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", xml)]


def norm(path):
    """Canonical path form: leading slash, single trailing slash, no query."""
    p = path.split("?")[0].split("#")[0]
    if not p.startswith("/"):
        p = "/" + p
    if not p.endswith("/"):
        p += "/"
    return p


def cls(path):
    s = path.strip("/")
    if s == "":
        return "homepage"
    if s.startswith("pin-code/"):
        return "locality"
    if not s.startswith(P + "-"):
        return "core"
    if "-village-" in s:
        return "village"
    if "-pincode-" in s:
        return "pincode_city" if "-city-" in s else "pincode_plain"
    if "-block-" in s:
        return "block"
    if "-subdistrict-" in s:
        return "subdistrict"
    if "-district-" in s:
        return "district"
    return "state"


def main():
    fails, notes = [], []

    # ---------- 1. the canonical set, from the live sitemap ----------
    code, idx = fetch(BASE + "/sitemap.xml")
    if code != 200 or "<sitemapindex" not in idx:
        print("FAIL: sitemap index http=%s" % code)
        sys.exit(1)
    children = [u for u in locs(idx) if "/sitemap/" in u]
    print("sitemap index: %d children" % len(children))
    raw_urls = []
    for c in children:
        cc, xml = fetch(c)
        us = locs(xml)
        print("  child %-14s http=%s loc=%d" % (c.rsplit("/", 1)[-1], cc, len(us)))
        if cc != 200:
            fails.append("child %s http=%s" % (c, cc))
        raw_urls.extend(us)
    canon = set()
    for u in raw_urls:
        if not u.startswith(BASE + "/"):
            fails.append("not on canonical host: %s" % u)
            continue
        canon.add(norm(u[len(BASE):]))
    print("CANONICAL SET: %d URLs (%d listed)" % (len(canon), len(raw_urls)))

    by_class = Counter(cls(p) for p in canon)
    print("CLASSES: " + "; ".join("%s=%d" % kv for kv in sorted(by_class.items(), key=lambda x: -x[1])))

    # ---------- 2. rebuild the internal link graph from the render data ----------
    states, districts, tehsils = set(), set(), set()
    village_urls, pin_plain_urls, pin_city_urls = set(), set(), set()
    tehsil_children = defaultdict(list)   # tehsil url -> child urls it renders
    district_children = defaultdict(list)  # district url -> tehsil urls
    state_children = defaultdict(list)    # state url -> district urls

    # states come from the export manifest (37 rows) — the tehsil chunks only hold
    # the 18 states that have village records, and a state page exists for all 37.
    try:
        man = json.load(open("public/data/manifest.json"))
        for s in man.get("states", []):
            states.add("/%s-state-%s/" % (P, s["slug"]))
    except FileNotFoundError:
        notes.append("public/data/manifest.json not found — state list built from tehsil chunks only")

    chunk_files = sorted(glob.glob("public/data/tehsil/*.json"))
    if not chunk_files:
        print("FAIL: no tehsil chunks found — the offline graph cannot be built")
        sys.exit(1)
    for f in chunk_files:
        d = json.load(open(f))
        s = d["state"]["slug"]
        dd = d["district"]["slug"]
        t = d["tehsil"]["slug"]
        st_url = "/%s-state-%s/" % (P, s)
        d_url = "/%s-state-%s-district-%s/" % (P, s, dd)
        t_url = "/%s-state-%s-district-%s-subdistrict-%s-tehsil-%s/" % (P, s, dd, t, t)
        states.add(st_url)
        districts.add(d_url)
        tehsils.add(t_url)
        state_children[st_url].append(d_url)
        district_children[d_url].append(t_url)
        pins_here = set()
        for v in d["villages"]:
            name, slug, pin = v[0], v[1], v[2]
            v_url = "/%s-state-%s-district-%s-subdistrict-%s-tehsil-%s-village-%s%s/" % (
                P, s, dd, t, t, slug, ("-pincode-%s" % pin) if pin else "")
            village_urls.add(v_url)
            tehsil_children[t_url].append(v_url)
            if pin:
                pins_here.add(str(pin))
        for pin in pins_here:
            p_url = "/%s-state-%s-district-%s-pincode-%s/" % (P, s, dd, pin)
            pin_plain_urls.add(p_url)
            tehsil_children[t_url].append(p_url)

    # pincode pages that exist as an office page in the pincode chunks
    for f in sorted(glob.glob("public/data/pincode/*.json")):
        d = json.load(open(f))
        s = d["state"]["slug"]
        for row in d["rows"]:
            pin, office, _typ, dist, taluk = row[0], row[1], row[2], row[3], row[4]
            if not pin or not dist:
                continue
            # a district page exists for every district the pincode data knows about,
            # including the 361 districts that have no village records yet.
            districts.add("/%s-state-%s-district-%s/" % (P, s, dist))
            state_children["/%s-state-%s/" % (P, s)].append("/%s-state-%s-district-%s/" % (P, s, dist))
            city = re.sub(r"[^a-z0-9]+", "-", str(taluk or office or "").lower()).strip("-")
            pin_plain_urls.add("/%s-state-%s-district-%s-pincode-%s/" % (P, s, dist, pin))
            if city:
                pin_city_urls.add("/%s-state-%s-district-%s-city-%s-pincode-%s/" % (P, s, dist, city, pin))

    # localities: /pin-code/<slug>/ is linked from the pincode page of its own pin
    loc_by_pin = defaultdict(list)
    try:
        js = open("src/data/localities.js", encoding="utf-8").read()
        for slug, pin in re.findall(r"slug:\s*'([^']+)',\s*pin:\s*'(\d+)'", js):
            loc_by_pin[pin].append("/pin-code/%s/" % slug)
    except FileNotFoundError:
        notes.append("src/data/localities.js not found — locality pages assumed linked from their pincode page")

    # every URL that at least one rendered page links to
    has_source = set()
    has_source |= states                              # home + /states
    for st, kids in state_children.items():
        has_source |= set(kids)                        # state page -> districts
    for d_url, kids in district_children.items():
        has_source |= set(kids)                        # district page -> tehsils
    for t_url, kids in tehsil_children.items():
        has_source |= set(kids)                        # tehsil page -> ALL its villages + its pincodes
    for pin, locs_ in loc_by_pin.items():
        has_source |= set(locs_)                       # pincode page -> localities
    # core pages are in the header/footer nav of every page
    has_source |= {p for p in canon if cls(p) in ("homepage", "core", "states")}

    orphans = sorted(p for p in canon if p not in has_source)
    orphan_by_class = Counter(cls(p) for p in orphans)
    print("\nORPHANS (0 inbound internal links): %d" % len(orphans))
    for k, v in sorted(orphan_by_class.items(), key=lambda x: -x[1]):
        print("  %-14s %d of %d in class" % (k, v, by_class.get(k, 0)))
    for p in orphans[:40]:
        print("    ORPHAN %s" % p)

    # ---------- 3. prove the offline model against live HTML ----------
    def has_link(html, target):
        return bool(re.search(r'href=["\']%s["\']' % re.escape(target), html)) or \
               bool(re.search(r'href=["\']%s\?[^"\']*["\']' % re.escape(target.rstrip('/')), html))

    checks = []
    # a state page must link its districts
    for st in sorted(states)[:2]:
        kids = state_children[st]
        if kids:
            checks.append((st, kids[0], "state -> district"))
    # a district page must link its tehsils
    for d_url in sorted(district_children)[:3]:
        kids = district_children[d_url]
        if kids:
            checks.append((d_url, kids[0], "district -> tehsil"))
    # a tehsil page must link every village and its pincodes
    for t_url in sorted(tehsil_children)[:6]:
        kids = tehsil_children[t_url]
        vills = [k for k in kids if "-village-" in k]
        pins = [k for k in kids if "-pincode-" in k]
        if vills:
            checks.append((t_url, vills[0], "tehsil -> first village"))
            checks.append((t_url, vills[-1], "tehsil -> last village"))
        if pins:
            checks.append((t_url, pins[0], "tehsil -> pincode"))

    print("\nLIVE MODEL PROOF: %d parent/child pairs" % len(checks))
    bad_model = 0
    with ThreadPoolExecutor(max_workers=6) as ex:
        pages = dict(zip([c[0] for c in checks], ex.map(lambda c: fetch(c[0]), [c[0] for c in checks])))
    for parent, child, label in checks:
        st, html = pages[parent]
        ok = st == 200 and has_link(html, child)
        if not ok:
            bad_model += 1
            fails.append("model mismatch: %s did not link %s (http=%s) [%s]" % (parent, child, st, label))
        print("  %-4s %-24s %s -> %s" % ("OK" if ok else "FAIL", label, parent[:38], child[:60]))

    # ---------- 4. prove every orphan class on live pages ----------
    print("\nORPHAN PROOF (live fetch of the orphan + its would-be parents)")
    proof_targets = []
    for k in orphan_by_class:
        for p in orphans:
            if cls(p) == k:
                proof_targets.append(p)
                if len([x for x in proof_targets if cls(x) == k]) >= 4:
                    break

    def canon_of(html):
        m = re.search(r'<link[^>]+rel=["\']canonical["\'][^>]*href=["\']([^"\']+)', html, re.I) or \
            re.search(r'<link[^>]+href=["\']([^"\']+)["\'][^>]*rel=["\']canonical["\']', html, re.I)
        return m.group(1) if m else "(none)"

    for p in proof_targets:
        st, html = fetch(p)
        c = canon_of(html)
        live = st == 200 and c == BASE + p
        print("  %-6s http=%-4s self-canonical=%-5s %s" % ("LIVE" if live else "DEAD", st, c == BASE + p, p))
        if not live:
            notes.append("orphan candidate %s is not a live self-canonical page (http=%s) — not counted as an orphan" % (p, st))
            continue
        # what SHOULD link it?
        parents = []
        if cls(p) == "pincode_city":
            m = re.match(r"^/%s-state-(.+)-district-(.+)-city-.+-pincode-(\d+)/$" % P, p)
            if m:
                parents = ["/%s-state-%s-district-%s/" % (P, m.group(1), m.group(2)),
                           "/%s-state-%s-district-%s-pincode-%s/" % (P, m.group(1), m.group(2), m.group(3))]
        elif cls(p) == "pincode_plain":
            m = re.match(r"^/%s-state-(.+)-district-(.+)-pincode-(\d+)/$" % P, p)
            if m:
                parents = ["/%s-state-%s-district-%s/" % (P, m.group(1), m.group(2))]
        elif cls(p) == "block":
            m = re.match(r"^/%s-state-(.+?)-district-(.+)-block-" % P, p)
            if m:
                parents = ["/%s-state-%s-district-%s/" % (P, m.group(1), m.group(2))]
        for par in parents[:2]:
            pst, phtml = fetch(par)
            linked = has_link(phtml, p)
            print("         parent %s http=%s links-it=%s" % (par[:70], pst, linked))
            if linked:
                notes.append("%s IS linked from %s — model was wrong, not an orphan" % (p, par))

    # ---------- verdict ----------
    print("\nSUMMARY")
    print("  canonical URLs        : %d" % len(canon))
    print("  with >=1 inbound link : %d" % (len(canon) - len(orphans)))
    print("  orphans               : %d" % len(orphans))
    print("  classes               : " + "; ".join("%s=%d" % kv for kv in sorted(by_class.items(), key=lambda x: -x[1])))
    for n in notes[:20]:
        print("  NOTE: %s" % n)
    if orphans:
        for k, v in sorted(orphan_by_class.items(), key=lambda x: -x[1]):
            print("  FAIL class %s: %d orphan page(s)" % (k, v))
    if fails:
        print("\nFAILURES (%d):" % len(fails))
        for f in fails[:60]:
            print("  - %s" % f)
    if orphans or fails:
        print("\nGATE 10.3: FAIL")
        sys.exit(1)
    print("\nGATE 10.3: PASS — every one of the %d canonical URLs in the live sitemap is linked from at least one internal page, and the link model was proven on live HTML." % len(canon))


if __name__ == "__main__":
    main()
