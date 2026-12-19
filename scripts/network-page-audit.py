#!/usr/bin/env python3
"""Network page audit - fetches every live SKM site's homepage and one deep page.
Reads the rendered HTML (not just the status) and reports words, title, h1,
canonical, GSC verification tag, sitemap loc count and the deep-page status.
Run by .github/workflows/network-page-audit.yml. Never writes to any site."""
import concurrent.futures, re, urllib.request, urllib.error
from html.parser import HTMLParser

class Head(HTMLParser):
    """Reads only the real <head><title> and the meta/link tags in it."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title = ""
        self.canonical = False
        self.gsc = False
        self._in_title = False
        self._done = False
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "title" and not self._done:
            self._in_title = True
        elif tag == "link" and "canonical" in (a.get("rel") or "").lower():
            self.canonical = True
        elif tag == "meta" and "google-site-verification" in (a.get("name") or "").lower():
            self.gsc = True
        elif tag in ("body", "svg"):
            self._done = True
    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
            self._done = True
    def handle_data(self, data):
        if self._in_title:
            self.title += data

SITES = [
    "https://mapsnearme.pages.dev/",
    "https://churchesnearme.pages.dev/",
    "https://policestationsnearme.pages.dev/",
    "https://skmtools.pages.dev/",
    "https://laundrynearme.pages.dev/",
    "https://erickshawstandnearme.pages.dev/",
    "https://sweetsshopnearme.pages.dev/",
    "https://lodgenearme.pages.dev/",
    "https://busstationnearme.pages.dev/",
    "https://parksnearme.pages.dev/",
    "https://hotelnearme.pages.dev/",
    "https://railwaystationnearme.pages.dev/",
    "https://electricityofficenearme.pages.dev/",
    "https://paintshopnearme.pages.dev/",
    "https://aadhaarcenternearme.pages.dev/",
    "https://petrolpumpsnearme.pages.dev/",
    "https://banksnearme.pages.dev/",
    "https://cngpumpsnearme.pages.dev/",
    "https://atmsnearme.pages.dev/",
    "https://bloodbanksnearme.pages.dev/",
    "https://courtnearme.pages.dev/",
    "https://salonnearme.pages.dev/",
    "https://karvachauth.india-in.workers.dev/",
    "https://mobilerepairnearme.pages.dev/",
    "https://tailorshopnearme.pages.dev/",
    "https://mosquesnearme.pages.dev/",
    "https://carrepairsnearme.pages.dev/",
    "https://hospitalsnearme-9cp.pages.dev/",
    "https://bikestandnearme.pages.dev/",
    "https://karvachauth.pages.dev/",
    "https://digipincode.pages.dev/",
    "https://floodsnearme.pages.dev/",
    "https://thananearme.pages.dev/",
    "https://postofficenearme.pages.dev/",
    "https://busstopnearme.pages.dev/",
    "https://mechanicnearme.pages.dev/",
    "https://hardwareshopnearme.pages.dev/",
    "https://rationcardofficernearme.pages.dev/",
    "https://digipincode.india-in.workers.dev/",
    "https://restareanearme.pages.dev/",
    "https://sitemaps.india-in.workers.dev/",
    "https://bikerepairsnearme.pages.dev/",
    "https://washroomsnearme.pages.dev/",
    "https://bakerynearme.pages.dev/",
    "https://airqualitynearme.pages.dev/",
    "https://cafenearme.pages.dev/",
    "https://tirenearme.pages.dev/",
    "https://rtoofficenearme.pages.dev/",
    "https://isrotracker.pages.dev/",
    "https://tollplazanearme.pages.dev/",
    "https://medicalshopnearme.pages.dev/",
    "https://earthquakenearme.pages.dev/",
    "https://autostandnearme.pages.dev/",
    "https://aadhaar-seva-kendra-near-me.pages.dev/",
    "https://bharatlive.pages.dev/",
    "https://gymnearme.pages.dev/",
    "https://templesnearme.pages.dev/",
    "https://asiangamesmedaltally2026.pages.dev/",
    "https://dentistsnearme.pages.dev/",
    "https://evchargersnearme.pages.dev/",
    "https://restaurantsnearme.pages.dev/",
    "https://issspotter.pages.dev/",
    "https://examstatus.india-in.workers.dev/",
    "https://dhabanearme.pages.dev/",
    "https://protestsnearme.pages.dev/",
    "https://carparkingnearme.pages.dev/",
    "https://safealleys.pages.dev/",
    "https://toiletsnearme.pages.dev/",
    "https://bicyclestandnearme.pages.dev/"
]

UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/124.0.0.0 Safari/537.36")

def get(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception:
        return 0, ""

def words(html):
    html = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", html)
    txt = re.sub(r"(?s)<[^>]+>", " ", html)
    return len(re.findall(r"[A-Za-z0-9\u0900-\u097F]+", txt))

def audit(site):
    base = site if site.endswith("/") else site + "/"
    code, home = get(base)
    hp = Head()
    try: hp.feed(home)
    except Exception: pass
    title = re.sub(r"\s+", " ", hp.title).strip()
    h = re.search(r"(?is)<h1[^>]*>(.*?)</h1>", home)
    h1 = re.sub(r"<[^>]+>", "", h.group(1)).strip()[:60] if h else ""
    canon = "yes" if hp.canonical else "no"
    ver = "yes" if hp.gsc else "no"
    sm_code, sm = get(base + "sitemap.xml")
    locs = len(re.findall(r"<loc>", sm))
    deep_code, deep = 0, ""
    m = [u for u in re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", sm) if u.rstrip("/") != base.rstrip("/")]
    deep_url = m[1] if len(m) > 1 else (m[0] if m else "")
    if deep_url:
        deep_code, deep = get(deep_url)
    return dict(site=base, home=code, words=words(home), title_len=len(title), title=title, h1=h1,
                idx=("yes" if "<sitemapindex" in sm else "no"),
                canonical=canon, gsc_tag=ver, sitemap=sm_code, locs=locs,
                deep_url=deep_url, deep=deep_code, deep_words=words(deep))

def main():
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        rows = list(ex.map(audit, SITES))
    rows.sort(key=lambda r: (r["home"] != 200, r["words"] < 150, r["site"]))
    lines = ["| site | home | words | title | h1 | canon | gsc | sitemap | locs | deep | dwords |",
             "|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        lines.append("| %s | %s | %d | %d | %s | %s | %s | %s | %d | %s | %d |" % (
            r["site"], r["home"], r["words"], r["title_len"], (r["h1"] or "-")[:40],
            r["canonical"], r["gsc_tag"], r["sitemap"], r["locs"], r["deep"], r["deep_words"]))
    dead = [r["site"] for r in rows if r["home"] != 200]
    longs = [(r["site"], r["title_len"], r["title"][:200]) for r in rows if r["title_len"] > 200]
    idxs = [r["site"] for r in rows if r["idx"] == "yes"]
    thin = [r["site"] for r in rows if r["home"] == 200 and r["words"] < 150]
    notag = [r["site"] for r in rows if r["gsc_tag"] != "yes"]
    noloc = [r["site"] for r in rows if r["locs"] < 5]
    deepbad = [r["site"] for r in rows if r["deep"] != 200]
    head = ["## Network page audit", "",
            "- sites checked: **%d**" % len(rows),
            "- homepage not 200: **%d** %s" % (len(dead), ", ".join(dead[:12])),
            "- homepage thin (<150 words): **%d** %s" % (len(thin), ", ".join(thin[:12])),
            "- no GSC verification tag in HTML: **%d** %s" % (len(notag), ", ".join(notag[:12])),
            "- sitemap under 5 loc: **%d** %s" % (len(noloc), ", ".join(noloc[:12])),
            "- deep page not 200: **%d** %s" % (len(deepbad), ", ".join(deepbad[:12])),
            "- sitemap is an index: **%d**" % len(idxs),
            "- titles over 200 chars: **%d**" % len(longs),
            ""] + ["  - %s (%d): %s" % (a, b, c) for a, b, c in longs[:12]] + [""]
    out = "\n".join(head) + "\n" + "\n".join(lines)
    print(out)
    open("audit.md", "w").write(out)

if __name__ == "__main__":
    main()
