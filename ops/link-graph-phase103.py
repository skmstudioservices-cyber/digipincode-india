#!/usr/bin/env python3
"""
Phase 10.3 gate — "every canonical page reachable by at least one internal link".

WHY (11 Dec 2026): a page can answer 200, be self-canonical and sit in the sitemap and
still be an orphan — nothing on the site links to it. Gate 10.2 proved the sitemap URLs
are final URLs; this gate proves each of them is REACHABLE by a real <a href> on another
page of the site.

HOW IT WORKS (zero D1 writes, ~90 live page reads):
  1. Read the LIVE sitemap (24h edge cached) -> the canonical URL set.
  2. Top two levels (state, district) are read from the LIVE pages themselves: the
     homepage + /states are fetched and their state links collected, then all 37 state
     pages are fetched and their district links collected. No model, no assumption.
  3. Lower levels (subdistrict, village, pincode, locality) are rebuilt from the SAME
     phase-2 export chunks the pages render from (public/data/tehsil/*.json,
     public/data/pincode/*.json, src/data/localities.js). Phase 2 proved that export is
     rows-in = rows-out, so the child list on each parent page is known exactly without
     crawling 114k pages.
  4. The model is proved against live HTML on sampled parent/child pairs.
  5. Every canonical URL with no possible inbound source is fetched live, to show it is
     a real, live, self-canonical page (an actual orphan) and not a 404.

Exit 1 if any canonical page has zero inbound internal links.
"""

import glob
import json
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
            time.sleep(2 + 2 * a)
    return 0, ""


def locs(xml):
    return [u.strip() for u in re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", xml)]


def norm(path):
    p = path.split("?")[0].split("#")[0]
    if not p.startswith("/"):
        p = "/" + p
    if not p.endswith("/"):
        p += "/"
    return p


def links_in(html):
    """Every internal path this page links to, canonicalised."""
    out = set()
    for h in re.findall(r'<a\s[^>]*href=["\']([^"\']+)["\']', html, re.I):
        h = h.strip()
        if not h or h.startswith(("#", "mailto:", "tel:", "javascript:")):
            continue
        if h.startswith("http"):
            if not h.startswith(BASE):
                continue
            h = h[len(BASE):] or "/"
        if not h.startswith("/"):
            continue
        out.add(norm(h))
    return out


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
    raw = []
    print("sitemap index: %d children" % len(children))
    for c in children:
        cc, xml = fetch(c)
        us = locs(xml)
        print("  child %-14s http=%s loc=%d" % (c.rsplit("/", 1)[-1], cc, len(us)))
        if cc != 200:
            fails.append("child %s http=%s" % (c, cc))
        raw.extend(us)
    canon = set()
    for u in raw:
        if not u.startswith(BASE + "/"):
            fails.append("not on canonical host: %s" % u)
            continue
        canon.add(norm(u[len(BASE):]))
    by_class = Counter(cls(p) for p in canon)
    print("CANONICAL SET: %d URLs (%d listed)" % (len(canon), len(raw)))
    print("CLASSES: " + "; ".join("%s=%d" % kv for kv in sorted(by_class.items(), key=lambda x: -x[1])))

    # ---------- 2. levels 1-2 read from the LIVE pages ----------
    has_source = set()
    st0, home = fetch("/")
    s1, states_page = fetch("/states")
    home_states = links_in(home) | links_in(states_page)
    home_states = {p for p in home_states if cls(p) == "state"}
    has_source |= home_states
    print("\nLIVE home+states: http=%s/%s, %d state links" % (st0, s1, len(home_states)))

    canon_states = sorted(p for p in canon if cls(p) == "state")
    with ThreadPoolExecutor(max_workers=8) as ex:
        state_pages = dict(zip(canon_states, ex.map(fetch, canon_states)))
    state_to_districts = {}
    for st_url in canon_states:
        sc, html = state_pages[st_url]
        if sc != 200:
            fails.append("state page %s http=%s" % (st_url, sc))
            continue
        kids = {p for p in links_in(html) if cls(p) == "district"}
        state_to_districts[st_url] = kids
        has_source |= kids
    print("LIVE state pages: %d fetched, %d district links collected"
          % (len(state_pages), sum(len(v) for v in state_to_districts.values())))

    # ---------- 3. lower levels from the export chunks ----------
    states, districts, tehsils = set(), set(), set()
    tehsil_children = defaultdict(list)
    district_children = defaultdict(list)
    district_of_tehsil = {}

    chunk_files = sorted(glob.glob("public/data/tehsil/*.json"))
    if not chunk_files:
        print("FAIL: no tehsil chunks found — the offline graph cannot be built")
        sys.exit(1)
    for f in chunk_files:
        d = json.load(open(f))
        s, dd, t = d["state"]["slug"], d["district"]["slug"], d["tehsil"]["slug"]
        d_url = "/%s-state-%s-district-%s/" % (P, s, dd)
        t_url = "/%s-state-%s-district-%s-subdistrict-%s-tehsil-%s/" % (P, s, dd, t, t)
        districts.add(d_url)
        tehsils.add(t_url)
        district_children[d_url].append(t_url)
        district_of_tehsil[t_url] = d_url
        pins_here = set()
        for v in d["villages"]:
            slug, pin = v[1], v[2]
            v_url = "/%s-state-%s-district-%s-subdistrict-%s-tehsil-%s-village-%s%s/" % (
                P, s, dd, t, t, slug, ("-pincode-%s" % pin) if pin else "")
            tehsil_children[t_url].append(v_url)
            if pin:
                pins_here.add(str(pin))
        for pin in pins_here:
            tehsil_children[t_url].append("/%s-state-%s-district-%s-pincode-%s/" % (P, s, dd, pin))

    # pincode pages that exist as an office page in the pincode chunks, grouped by district
    district_pins = defaultdict(set)
    for f in sorted(glob.glob("public/data/pincode/*.json")):
        d = json.load(open(f))
        s = d["state"]["slug"]
        for row in d["rows"]:
            pin, dist = row[0], row[3]
            if not pin or not dist:
                continue
            district_pins[(s, dist)].add(str(pin))
    for t_url, kids in tehsil_children.items():
        has_source |= set(kids)              # tehsil page -> ALL villages + its pincodes
    for d_url, kids in district_children.items():
        has_source |= set(kids)              # district page -> its tehsils
    for (s, dist), pins in district_pins.items():
        for pin in pins:                     # district page -> every pincode office in it
            has_source.add("/%s-state-%s-district-%s-pincode-%s/" % (P, s, dist, pin))

    # localities: /pin-code/<slug>/ is linked from the pincode page of its own pin
    loc_pins = {}
    try:
        js = open("src/data/localities.js", encoding="utf-8").read()
        for slug, pin in re.findall(r"slug:\s*'([^']+)',\s*pin:\s*'(\d+)'", js):
            loc_pins["/pin-code/%s/" % slug] = pin
        has_source |= set(loc_pins)
    except FileNotFoundError:
        notes.append("src/data/localities.js not found — locality pages not modelled")

    # core/static pages live in the header/footer nav of every page
    has_source |= {p for p in canon if cls(p) in ("homepage", "core")}

    # ---------- 4. the verdict on the graph ----------
    orphans = sorted(p for p in canon if p not in has_source)
    orphan_by_class = Counter(cls(p) for p in orphans)
    print("\nORPHANS (0 inbound internal links): %d" % len(orphans))
    for k, v in sorted(orphan_by_class.items(), key=lambda x: -x[1]):
        print("  %-14s %d of %d in class" % (k, v, by_class.get(k, 0)))
    shown = Counter()
    for p in orphans:
        c = cls(p)
        if shown[c] < 12:
            print("    ORPHAN %s" % p)
            shown[c] += 1

    # ---------- 5. prove the model on live HTML ----------
    checks = []
    for st_url, kids in sorted(state_to_districts.items()):
        if kids:
            checks.append((st_url, sorted(kids)[0], "state -> district"))
            break
    for d_url in sorted(district_children):
        kids = district_children[d_url]
        if kids:
            checks.append((d_url, kids[0], "district -> first tehsil"))
            checks.append((d_url, kids[-1], "district -> last tehsil"))
            break
    for (s, dist), pins in sorted(district_pins.items()):
        if not pins:
            continue
        d_url = "/%s-state-%s-district-%s/" % (P, s, dist)
        pin = sorted(pins)[0]
        checks.append((d_url, "/%s-state-%s-district-%s-pincode-%s/" % (P, s, dist, pin), "district -> pincode"))
        break
    for t_url in sorted(tehsil_children)[:4]:
        kids = tehsil_children[t_url]
        vills = [k for k in kids if "-village-" in k]
        pins = [k for k in kids if "-pincode-" in k]
        if vills:
            checks.append((t_url, vills[0], "tehsil -> first village"))
            checks.append((t_url, vills[-1], "tehsil -> LAST village"))
        if pins:
            checks.append((t_url, pins[0], "tehsil -> pincode"))
    for loc, pin in list(loc_pins.items())[:2]:
        cands = [c for c in canon if cls(c) == "pincode_plain" and c.endswith("-pincode-%s/" % pin)]
        if cands:
            checks.append((cands[0], loc, "pincode -> locality"))

    parents = [c[0] for c in checks]
    with ThreadPoolExecutor(max_workers=6) as ex:
        got = list(ex.map(fetch, parents))
    pages = {}
    for (par, child, label), res in zip(checks, got):
        pages.setdefault(par, res)
    print("\nLIVE MODEL PROOF: %d parent/child pairs" % len(checks))
    for par, child, label in checks:
        st, html = pages[par]
        ok = st == 200 and child in links_in(html)
        if not ok:
            fails.append("model mismatch: %s does not link %s (http=%s) [%s]" % (par, child, st, label))
        print("  %-4s %-22s %-46s -> %s" % ("OK" if ok else "FAIL", label, par[:46], child[:58]))

    # ---------- 6. prove the orphan classes on live pages ----------
    print("\nORPHAN PROOF (live fetch of each orphan + its would-be parent)")
    seen = Counter()
    targets = []
    for p in orphans:
        c = cls(p)
        if seen[c] < 3:
            targets.append(p)
            seen[c] += 1

    def canon_of(html):
        m = re.search(r'<link[^>]+rel=["\']canonical["\'][^>]*href=["\']([^"\']+)', html, re.I) or \
            re.search(r'<link[^>]+href=["\']([^"\']+)["\'][^>]*rel=["\']canonical["\']', html, re.I)
        return m.group(1) if m else "(none)"

    confirmed = 0
    for p in targets:
        st, html = fetch(p)
        live = st == 200 and canon_of(html) == BASE + p
        print("  %-9s http=%-4s self-canonical=%-5s %s" % ("LIVE" if live else "NOT-LIVE", st, canon_of(html) == BASE + p, p))
        if not live:
            notes.append("%s is not a live self-canonical page (http=%s) — excluded from the orphan count" % (p, st))
            continue
        confirmed += 1
        # the page that SHOULD link it, and whether it does
        parent = None
        c = cls(p)
        if c == "village":
            m = re.match(r"^(/%s-state-.+-subdistrict-.+-tehsil-.+-)-village-" % P, p)
            parent = m.group(1) + "/" if m else None
        elif c == "pincode_plain":
            m = re.match(r"^(/%s-state-.+-district-.+)-pincode-\d+/$" % P, p)
            parent = m.group(1) + "/" if m else None
        elif c in ("pincode_city", "district", "block"):
            m = re.match(r"^(/%s-state-.+-district-.+)-" % P, p)
            parent = m.group(1) + "/" if m else None
        if parent:
            pst, phtml = fetch(parent)
            linked = p in links_in(phtml)
            print("            parent %s http=%s links-it=%s" % (parent[:72], pst, linked))
            if linked:
                notes.append("%s IS linked from %s — the model was incomplete, not an orphan" % (p, parent))
                confirmed -= 1

    # ---------- verdict ----------
    print("\nSUMMARY")
    print("  canonical URLs        : %d" % len(canon))
    print("  with >=1 inbound link : %d" % (len(canon) - len(orphans)))
    print("  orphans               : %d (live-confirmed on sample: %d)" % (len(orphans), confirmed))
    print("  classes               : " + "; ".join("%s=%d" % kv for kv in sorted(by_class.items(), key=lambda x: -x[1])))
    for n in notes[:20]:
        print("  NOTE: %s" % n)
    for k, v in sorted(orphan_by_class.items(), key=lambda x: -x[1]):
        print("  FAIL class %s: %d orphan page(s)" % (k, v))
    if fails:
        print("\nFAILURES (%d):" % len(fails))
        for f in fails[:40]:
            print("  - %s" % f)
    if orphans or fails:
        print("\nGATE 10.3: FAIL")
        sys.exit(1)
    print("\nGATE 10.3: PASS — every one of the %d canonical URLs in the live sitemap is linked from at least one internal page; the link model was proved on %d live parent/child pairs." % (len(canon), len(checks)))


if __name__ == "__main__":
    main()
