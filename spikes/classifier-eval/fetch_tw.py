"""Collect an openly licensed, Taiwan-centred evaluation set (docs/research/classifier-eval-tw-2026-12.md).

    python fetch_tw.py search    # Wikimedia Commons: licence-filtered deep-category search, seeded page offsets
    python fetch_tw.py inat      # iNaturalist: research-grade CC0 / CC BY observations in Taiwan (wild animals)
    python fetch_tw.py select    # licence re-check from extmetadata, bitmap / size / title filters, caps, seeded pick
    python fetch_tw.py download  # thumbnails only (Commons 960 px wide, iNaturalist "medium"), to <work>/images
    python fetch_tw.py manifest  # manifest_tw.csv + ATTRIBUTION_tw.md next to this file (no image bytes in the repo)

Everything fetched is cached under <work> (default C:/t/clf-eval/tw), so a rerun asks the servers nothing new.

Label: the product category that the Commons category tree (or the iNaturalist taxon) was mapped to in ROOTS below.
Category membership on Commons is assigned by people, the mapping tree -> product category was fixed here before any
model result was seen. It is a topical label ("this file sits under Cuisine of Taiwan"), not a judgement of what the
picture shows, so it is noisy. Nothing is relabelled by a model. `suspect` flags items that simple pixel / file-name
heuristics say may be off topic; they are kept and reported separately.

Network etiquette: one generic User-Agent, no personal data, maxlag on every API call, Retry-After honoured, one
request at a time. Wikimedia limits this kind of client to a handful of API calls per minute, so the Commons side is
built to need few calls: 50 files with licence metadata and categories per call.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import html
import io
import json
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

UA = "photo-classifier-eval/0.1 (research script)"
SEED = 20261222
COMMONS = "https://commons.wikimedia.org/w/api.php"
INAT = "https://api.inaturalist.org/v1/observations"
THUMB_W = 960  # a standard Commons thumbnail step, <= 1024
TARGET = 200  # per product category
CAP_UPLOADER = 15
CAP_AUTHOR = 15
CAP_LEAF = 12
MIN_SIDE = 400
HERE = Path(__file__).parent

# Structured-data licence filter for the search (the licence is checked again from extmetadata in `select`):
# CC0, CC BY 4.0 / 3.0 / 2.5 / 2.0 / 1.0, or copyright status "public domain".
LICENCE_Q = ("haswbstatement:P275=Q6938433|P275=Q20007257|P275=Q14947546|P275=Q18810333|P275=Q19125117"
             "|P275=Q30942811|P6216=Q19652")

# product category -> (Commons root categories, pages of 50 to ask per root, regex over the file's own category names
# and title that drops it). All of this was written before any model output existed for these files.
COMMON_DROP = r"\b(maps?|logos?|diagrams?|locator|icons?|coats? of arms|flags?|signatures?|floor plans?|charts?|graphs?|svg|qr codes?|pdf|djvu)\b"
ROOTS: dict[str, dict[str, Any]] = {
    "food": {"roots": {"Cuisine of Taiwan": 14, "Desserts of Taiwan": 3, "Breakfast in Taiwan": 2},
             "drop": r"restaurant|market|compan|brand|chefs?\b|people|building|shops?\b|stores?\b|factor|brewer|distiller|vending|advert|packag|menus?\b|farm|plantation|agricultur|festival|museum|statue|sculpture"},
    "landscape": {"roots": {"Landscapes of Taiwan": 6, "Mountains of Taiwan": 6, "Lakes of Taiwan": 4, "Coasts of Taiwan": 4, "Waterfalls in Taiwan": 3},
                  "drop": r"building|temple|hut|lodge|station|bridge|road|sign|people|flora|fauna|bird|plant|flower|insect|animal|tunnel|\bdams?\b|village|hotel|lighthouse|\bports?\b|harbou?r|ship|boat|railway|cable car|monument|statue|panoramic map|paintings?"},
    "pets": {"roots": {"Dogs of Taiwan": 6, "Cats of Taiwan": 6},
             "drop": r"statue|sculpture|\bart\b|mural|sign|mascot|toys?\b|paintings?|stamps?|food|meat"},
    "plants": {"roots": {"Flowers of Taiwan": 6, "Trees in Taiwan": 6, "Flora of Taiwan": 8},
               "drop": r"herbari|illustration|people|festival|stamps?|insect|bird|butterfl|paintings?|specimen|museum|temple|building"},
    "documents": {"roots": {"Receipts of Taiwan": 8, "Tickets of Taiwan": 8, "Documents of Taiwan": 8, "Chinese-language screenshots": 4,
                            "Official documents of Taiwan": 4, "Ephemera of Taiwan": 4, "Food menus in Taiwan": 2, "Document forms in Taiwan": 2,
                            "Documents of Taiwan by decade": 4, "Newspapers of Taiwan": 3, "Diplomas of Taiwan": 1, "Payslips in Taiwan": 1},
                  "drop": r"identity|passport|id cards?|signature|people|building|vending|machine|station|gate|booth|office"},
    "travel": {"roots": {"Visitor attractions in Taiwan": 12, "Tourism in Taiwan": 8},
               "drop": r"logo|brochure|poster|people of|politician|food|cuisine|bus\b|buses|train|aircraft|airline|hotel rooms?"},
    "events": {"roots": {"Festivals in Taiwan": 8, "Parades in Taiwan": 4, "Ceremonies in Taiwan": 6, "Concerts in Taiwan": 4, "Weddings in Taiwan": 3},
               "drop": r"poster|venue|food|cuisine|ticket|stamps?|trophy|medal"},
    "architecture": {"roots": {"Skyscrapers in Taiwan": 5, "Houses in Taiwan": 5, "Bridges in Taiwan": 5, "Streets in Taiwan": 6, "Buildings in Taiwan": 6},
                     "drop": r"people|model\b|sign|vehicle|\bbus\b|buses|scooter|festival|food|cuisine|parade|ceremon|event|protest|construction of|fire\b|views from|skyline at night|art|sculpture|statue|mural"},
    "transport": {"roots": {"Motor scooters in Taiwan": 5, "Buses in Taiwan": 5, "Automobiles in Taiwan": 5, "Rail vehicles of Taiwan": 5, "Bicycles in Taiwan": 3, "Ships of Taiwan": 3, "Aircraft in Taiwan": 3},
                  "drop": r"station|stops?\b|route|sign|ticket|depot|museum|interior|people|accident|parking|shops?\b|dealer|factory|plates?\b|engines? \(|parts\b|tires?|dashboard|seats?\b"},
    "art": {"roots": {"Murals in Taiwan": 4, "Graffiti in Taiwan": 4, "Sculptures in Taiwan": 6, "Paintings from Taiwan": 5, "Public art in Taiwan": 5, "Statues in Taiwan": 4},
            "drop": r"artists?\b|painters?\b|sculptors?\b|people|museum buildings?|galleries in|map"},
    "people": {"roots": {"People of Taipei": 8, "Children of Taiwan": 3, "Politicians of Taiwan": 10, "Women of Taiwan": 6, "Men of Taiwan": 6},
               "drop": r"grave|tomb|signature|residence|house|memorial|statue|bust|monument|works|book|building|museum|school|stamps?|coin|calligraphy|paintings?|sculpture|cemeter|banknote|election posters?|campaign (posters?|billboards?|vehicles?)|offices? of"},
    "other": {"roots": {"Manhole covers in Taiwan": 4, "Vending machines in Taiwan": 3, "Post boxes in Taiwan": 3, "Road signs in Taiwan": 4, "Fire hydrants in Taiwan": 2, "Furniture in Taiwan": 3, "Tools in Taiwan": 3, "Toys of Taiwan": 3, "Street furniture in Taiwan": 4, "Shop signs in Taiwan": 3,
                        "Mailboxes in Taiwan": 2, "Benches in Taiwan": 2, "Waste containers in Taiwan": 2, "Clocks in Taiwan": 2, "Telephone booths in Taiwan": 2, "Street lights in Taiwan": 2},
              "drop": r"people|building|temple|vehicle|food|art\b|museum"},
}
# A stricter, still human-assigned signal: do the file's OWN categories (not an ancestor five levels up) name the
# subject of the label? Added after the first look at the set showed how far deep-category membership drifts (a
# "Flora of Taiwan" tree reaches temple courtyards and flower-show speeches). The patterns read category names only;
# no model output is involved. `direct=1` rows are the cleaner subset reported next to the full set.
DIRECT: dict[str, str] = {
    "food": r"food|cuisine|dish|noodle|soup|\brice|\btea\b|dessert|cake|bread|breakfast|drink|beverage|fruit|snack|dumpling|baozi|tofu|meat|pork|beef|chicken|seafood|bento|biandang|candy|pastr|mochi|sweets|xiaolongbao|hot pot|coffee|beer|\bwine|liquor|\begg|vegetable|\bmeal|lunch|dinner|douhua|tangyuan|sauce|jelly|pudding|cookie|biscuit|shaved ice|ice cream",
    "landscape": r"mountain|\blake|coast|beach|waterfall|landscape|river|\bsea\b|ocean|valley|\bpeak|cliff|gorge|island|\bbay\b|sunset|sunrise|cloud|\bsky|forest|national park|scenic|reservoir|wetland|\bhills?\b|\bcape\b|creek|\bpond",
    "pets": r"\bdogs?\b|\bcats?\b|kitten|pupp|animals?\b|\bpets?\b",
    "plants": r"flower|\btrees?\b|flora|plant|blossom|\bleaf|leaves|botan|orchid|cherry|sakura|lotus|\blily|fern|bamboo|grass|\bpine|banyan|camphor|maple|\brose|azalea|chrysanth|bloom|aceae\b",
    "documents": r"receipt|ticket|document|screenshot|newspaper|\bmenus?\b|\bforms?\b|certificate|diploma|letter|invoice|ephemera|notice|manuscript|\bpages?\b|leaflet|brochure|contract|licen[cs]e|permit|timetable",
    "travel": r"touris|attraction|scenic|sightseeing|old street|memorial hall|recreation area|national park|forest park|\bzoo\b|amusement|hot spring|lookout|observator|landmark|resort|theme park|night market",
    "events": r"festival|parade|ceremon|concert|wedding|celebration|lantern|procession|pilgrimage|carnival|inauguration|national day|\bpart(y|ies)\b|pride|new year|fireworks|birthday|graduation",
    "architecture": r"building|skyscraper|\bhouses?\b|bridge|street|architectur|tower|facade|interior|residence|apartment|church|villa|mansion|pavilion|high-rise|\broofs?\b|staircase",
    "transport": r"scooter|\bbus(es)?\b|automobile|\bcars?\b|vehicle|train|locomotive|\brail|\bemu\b|tram|\bmrt\b|metro|bicycle|\bbikes?\b|\bships?\b|\bboats?\b|ferr(y|ies)|aircraft|airplane|airliner|boeing|airbus|helicopter|truck|taxi|motorcycle|toyota|honda|yamaha|kymco|nissan|mitsubishi|\bford\b|volvo|hino|isuzu|scania|vessel|frigate|destroyer",
    "art": r"mural|graffiti|sculpture|painting|public art|statue|artwork|\barts?\b|installation|relief|carving|mosaic|fresco",
    "people": r"people|\bmen\b|\bwomen\b|children|portrait|politician|\bgirls?\b|\bboys?\b|famil(y|ies)|births\b|actors?|actress|singers?|presidents?|mayors?|legislat|ministers?|athletes?|models?\b|cosplay|students|workers|musicians?|humans?\b",
    "other": r"manhole|vending|mailbox|post box|sign|hydrant|furniture|bench|waste|trash|clock|telephone|street light|lamp|bollard|chair|\btables?\b|watch(es)?\b|locker|\btoys?\b|\btools?\b",
}

# iNaturalist iconic taxa for "pets" (the product's Animals category): wild animals only. Quotas of photos to keep.
INAT_TAXA = {"Aves": 30, "Mammalia": 20, "Reptilia": 12, "Amphibia": 10, "Insecta": 18}
INAT_PLACE = 7887  # Taiwan
COMMONS_PETS_TARGET = 110  # the rest of the 200 comes from iNaturalist


# ---------------------------------------------------------------- polite HTTP
class Http:
    def __init__(self, work: Path, min_gap: float) -> None:
        self.last = 0.0
        self.min_gap = min_gap
        self.log = (work / "http.log").open("a", encoding="utf-8")
        self.bytes = 0
        self.calls = 0

    def get(self, url: str, params: dict[str, Any] | None = None, tries: int = 12) -> bytes:
        if params:
            url = url + "?" + urllib.parse.urlencode(params)
        delay = 5.0
        for attempt in range(tries):
            wait = self.min_gap - (time.monotonic() - self.last)
            if wait > 0:
                time.sleep(wait)
            self.last = time.monotonic()
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
            try:
                with urllib.request.urlopen(req, timeout=90) as r:
                    data = r.read()
                self.bytes += len(data)
                self.calls += 1
                if data[:40].lstrip().startswith(b"{") and b'"code":"maxlag"' in data[:400]:
                    raise urllib.error.HTTPError(url, 503, "maxlag", r.headers, None)  # replication lag: back off
                return data
            except urllib.error.HTTPError as e:
                ra = e.headers.get("Retry-After") if e.headers else None
                pause = float(ra) + 2 if ra and ra.isdigit() else delay
                self.log.write(f"{time.strftime('%H:%M:%S')} {e.code} retry in {pause:.0f}s {url[:140]}\n")
                self.log.flush()
                if e.code in (404, 400, 403, 410):
                    raise
                time.sleep(pause)
                delay = min(delay * 2, 300)
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                self.log.write(f"{time.strftime('%H:%M:%S')} {type(e).__name__} retry in {delay:.0f}s {url[:140]}\n")
                self.log.flush()
                time.sleep(delay)
                delay = min(delay * 2, 300)
        raise RuntimeError(f"gave up: {url[:200]}")

    def json(self, url: str, params: dict[str, Any]) -> Any:
        return json.loads(self.get(url, params))


def cached_json(http: Http, path: Path, url: str, params: dict[str, Any]) -> Any:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    d = http.json(url, params)
    if isinstance(d, dict) and "error" in d:  # e.g. a deep-category search that timed out: report, do not cache
        print("API error", json.dumps(d["error"])[:200], path.name, flush=True)
        return d
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
    return d


def slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", s).strip("_")


# ---------------------------------------------------------------- Commons search
def commons_page(http: Http, work: Path, root: str, offset: int) -> Any:
    params = {
        "action": "query", "format": "json", "formatversion": 2, "maxlag": 5,
        "generator": "search", "gsrnamespace": 6, "gsrlimit": 50, "gsroffset": offset, "gsrsort": "create_timestamp_asc",
        "gsrsearch": f'deepcat:"{root}" filetype:bitmap {LICENCE_Q}', "gsrinfo": "totalhits",
        "prop": "imageinfo|categories", "iiprop": "url|size|mime|user|sha1|extmetadata", "iiurlwidth": THUMB_W,
        "iiextmetadatafilter": "LicenseShortName|LicenseUrl|License|Artist|Credit|AttributionRequired|Restrictions|UsageTerms|ImageDescription",
        "cllimit": "max", "clshow": "!hidden",
    }
    return cached_json(http, work / "cache" / "commons" / f"{slug(root)}-{offset:05d}.json", COMMONS, params)


def cmd_search(a: argparse.Namespace) -> None:
    work = Path(a.work)
    http = Http(work, a.api_gap)
    stats: dict[str, Any] = {}
    todo = [(lab, root, pages) for lab, spec in ROOTS.items() for root, pages in spec["roots"].items()]
    # round-robin over roots so an interrupted run still has something for every category
    plans: dict[str, list[int]] = {}
    for lab, root, pages in todo:
        d = commons_page(http, work, root, 0)
        total = int((d.get("query") or {}).get("searchinfo", {}).get("totalhits", 0))
        warn = json.dumps(d.get("warnings", ""))[:200] if d.get("warnings") else ""
        stats[root] = {"label": lab, "totalhits_licence_filtered": total, "warning": warn}
        reach = min(total, 10000)  # CirrusSearch does not page past 10,000
        offs = list(range(50, reach, 50))
        random.Random(f"{SEED}:{root}").shuffle(offs)
        plans[root] = offs[: max(0, pages - 1)]
        print(f"{lab:13s} {root:38s} total={total:6d} more_pages={len(plans[root])} {warn}", flush=True)
    for i in range(max((len(v) for v in plans.values()), default=0)):
        for _lab, root, _ in todo:
            if i < len(plans[root]):
                commons_page(http, work, root, plans[root][i])
        print("round", i + 1, "api calls so far", http.calls, flush=True)
    (work / "search_stats.json").write_text(json.dumps(stats, indent=1, ensure_ascii=False), encoding="utf-8")


# ---------------------------------------------------------------- iNaturalist
def cmd_inat(a: argparse.Namespace) -> None:
    work = Path(a.work)
    http = Http(work, 1.1)
    stats = {}
    for taxon, quota in INAT_TAXA.items():
        first = cached_json(http, work / "cache" / "inat" / f"{taxon}-head.json", INAT, {
            "place_id": INAT_PLACE, "quality_grade": "research", "photo_license": "cc0,cc-by", "iconic_taxa": taxon,
            "per_page": 1, "order_by": "id", "order": "desc"})
        total, max_id = first["total_results"], first["results"][0]["id"] if first["results"] else 0
        stats[taxon] = {"research_grade_cc0_or_ccby_observations": total, "quota": quota}
        rng = random.Random(f"{SEED}:{taxon}")
        # seeded random id thresholds spread over the whole id range (= over upload time), 30 observations after each
        for k in range(max(6, quota // 3)):
            above = rng.randrange(1, max_id)
            cached_json(http, work / "cache" / "inat" / f"{taxon}-{k:02d}.json", INAT, {
                "place_id": INAT_PLACE, "quality_grade": "research", "photo_license": "cc0,cc-by", "iconic_taxa": taxon,
                "per_page": 30, "order_by": "id", "order": "asc", "id_above": above})
        print(taxon, total, flush=True)
    (work / "inat_stats.json").write_text(json.dumps(stats, indent=1), encoding="utf-8")


# ---------------------------------------------------------------- selection
def strip_html(s: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


def licence_class(short: str) -> str | None:
    """Keep only CC0 / public domain / PDM / CC BY (any version). BY-SA, GFDL, NC, ND, 'attribution' templates,
    government-site templates, fair use and anything unrecognised are skipped."""
    s = (short or "").strip().lower().replace("-", " ")
    if not s:
        return None
    if any(x in s for x in ("sa", "gfdl", "nc", "nd", "fair", "fal", "gpl", "copyright")):
        return None
    if s.startswith("cc0"):
        return "CC0"
    if s.startswith("public domain") or s in ("pd", "pdm") or s.startswith("pd ") or "public domain mark" in s:
        return "PD"
    if re.fullmatch(r"cc by \d(\.\d)?( [a-z]{2,3})?", s):
        return "CC BY"
    return None


def commons_candidates(work: Path) -> tuple[list[dict[str, Any]], dict[str, Counter]]:
    out, why = [], defaultdict(Counter)
    seen: set[int] = set()
    # a file found under the trees of two product categories has no single tree-implied label: drop it from both
    labels_of: dict[int, set[str]] = defaultdict(set)
    for lab, spec in ROOTS.items():
        for root in spec["roots"]:
            for f in (work / "cache" / "commons").glob(f"{slug(root)}-*.json"):
                if re.fullmatch(re.escape(slug(root)) + r"-\d{5}\.json", f.name):
                    for p in (json.loads(f.read_text(encoding="utf-8")).get("query") or {}).get("pages", []):
                        labels_of[p["pageid"]].add(lab)
    for lab, spec in ROOTS.items():
        drop = re.compile(spec["drop"], re.I)
        common = re.compile(COMMON_DROP, re.I)
        for root in spec["roots"]:
            for f in sorted((work / "cache" / "commons").glob(f"{slug(root)}-*.json")):
                if not re.fullmatch(re.escape(slug(root)) + r"-\d{5}\.json", f.name):
                    continue
                for p in (json.loads(f.read_text(encoding="utf-8")).get("query") or {}).get("pages", []):
                    ii = (p.get("imageinfo") or [{}])[0]
                    em = {k: v.get("value", "") for k, v in (ii.get("extmetadata") or {}).items()}
                    lic = licence_class(em.get("LicenseShortName", ""))
                    cats = [c["title"].removeprefix("Category:") for c in p.get("categories", [])]
                    title = p["title"]
                    if len(labels_of[p["pageid"]]) > 1:
                        why[lab]["found under two product categories"] += 1
                    elif p["pageid"] in seen:
                        why[lab]["duplicate within the category"] += 1
                    elif lic is None:
                        why[lab][f"licence not kept: {em.get('LicenseShortName', '') or 'unknown'}"[:60]] += 1
                    elif ii.get("mime") not in ("image/jpeg", "image/png"):
                        why[lab]["not jpeg/png"] += 1
                    elif min(ii.get("width", 0), ii.get("height", 0)) < MIN_SIDE:
                        why[lab]["min side < 400"] += 1
                    elif em.get("Restrictions", "").strip() and lab != "people" and "personality" in em["Restrictions"]:
                        why[lab]["restriction: personality"] += 1
                    elif lab != "documents" and (common.search(title) or any(common.search(c) for c in cats)):
                        why[lab]["title/category says map, logo, diagram..."] += 1
                    elif lab != "documents" and ii.get("mime") == "image/png":
                        why[lab]["png outside documents"] += 1
                    elif drop.search(title) or any(drop.search(c) for c in cats):
                        why[lab]["category/title on the per-label drop list"] += 1
                    elif not ii.get("thumburl"):
                        why[lab]["no thumbnail url"] += 1
                    else:
                        seen.add(p["pageid"])
                        artist = strip_html(em.get("Artist", "")) or strip_html(em.get("Credit", "")) or ii.get("user", "")
                        out.append({
                            "id": f"c{p['pageid']}", "label": lab, "source": "commons", "source_category": root,
                            "leaf": cats[0] if cats else root, "title": title,
                            "page_url": ii.get("descriptionurl", ""), "thumb_url": ii["thumburl"],
                            "author": artist[:200], "credit": strip_html(em.get("Credit", ""))[:200],
                            "licence": em.get("LicenseShortName", ""), "licence_class": lic,
                            "licence_url": em.get("LicenseUrl", "") or ("https://creativecommons.org/publicdomain/mark/1.0/" if lic == "PD" else ""),
                            "uploader": ii.get("user", ""), "restrictions": em.get("Restrictions", ""),
                            "orig_w": ii.get("width"), "orig_h": ii.get("height")})
    return out, why


def inat_candidates(work: Path) -> list[dict[str, Any]]:
    out, seen = [], set()
    for taxon in INAT_TAXA:
        for f in sorted((work / "cache" / "inat").glob(f"{taxon}-[0-9][0-9].json")):
            for o in json.loads(f.read_text(encoding="utf-8")).get("results", []):
                ph = next((p for p in o.get("photos", []) if p.get("license_code") in ("cc0", "cc-by")), None)
                if not ph or o["id"] in seen or o.get("quality_grade") != "research":
                    continue
                dim = ph.get("original_dimensions") or {}
                if min(dim.get("width") or 0, dim.get("height") or 0) < MIN_SIDE:
                    continue
                seen.add(o["id"])
                user = (o.get("user") or {}).get("login", "")
                name = (o.get("user") or {}).get("name") or user
                tx = o.get("taxon") or {}
                lic = "CC0" if ph["license_code"] == "cc0" else "CC BY"
                out.append({
                    "id": f"i{o['id']}", "label": "pets", "source": "inaturalist", "source_category": f"iNaturalist:{taxon}",
                    "leaf": tx.get("name", taxon), "title": f"{tx.get('name', '')} ({tx.get('preferred_common_name', '')})",
                    "page_url": f"https://www.inaturalist.org/observations/{o['id']}",
                    "thumb_url": re.sub(r"/square\.", "/medium.", ph["url"]),
                    "author": name, "credit": ph.get("attribution", ""),
                    "licence": "CC0 1.0" if lic == "CC0" else "CC BY 4.0", "licence_class": lic,
                    "licence_url": "https://creativecommons.org/publicdomain/zero/1.0/" if lic == "CC0" else "https://creativecommons.org/licenses/by/4.0/",
                    "uploader": f"inat:{user}", "restrictions": "", "orig_w": dim.get("width"), "orig_h": dim.get("height"),
                    "taxon": taxon})
    return out


def is_bot(uploader: str) -> bool:
    return bool(re.search(r"\bbot\b", uploader, re.I))


def groups(rows: list[dict[str, Any]]) -> dict[str, str]:
    """The unit that must not be split between a calibration half and a held-out half: the uploader, or the author
    for files brought in by an import bot (the bot is not a photographer). A person whose photos were transferred by
    two different uploaders can still land in both halves; chaining those links into components was tried and gave
    one group holding almost half of the set."""
    names: dict[str, str] = {}
    out = {}
    for r in rows:
        key = "a:" + (r["author"] or r["uploader"]) if is_bot(r["uploader"]) else "u:" + r["uploader"]
        out[r["id"]] = names.setdefault(key, f"g{len(names):04d}")
    return out


def pick(cands: list[dict[str, Any]], target: int, seed: str, cap_uploader: int, cap_leaf: int,
         per_root: bool = True) -> list[dict[str, Any]]:
    """Seeded shuffle, then take round-robin over source categories under the uploader / author / leaf caps."""
    rng = random.Random(seed)
    by_root: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for c in sorted(cands, key=lambda x: x["id"]):
        by_root[c["source_category"] if per_root else ""].append(c)
    for v in by_root.values():
        rng.shuffle(v)
    up, au, leaf = Counter(), Counter(), Counter()
    out: list[dict[str, Any]] = []
    queues = [by_root[k] for k in sorted(by_root)]
    while len(out) < target and any(queues):
        for q in queues:
            while q:
                c = q.pop()
                # an import bot is not a photographer: for its uploads only the author cap applies
                if (not is_bot(c["uploader"]) and up[c["uploader"]] >= cap_uploader) or au[c["author"]] >= min(CAP_AUTHOR, cap_uploader) or leaf[c["leaf"]] >= cap_leaf:
                    continue
                up[c["uploader"]] += 1
                au[c["author"]] += 1
                leaf[c["leaf"]] += 1
                out.append(c)
                break
            if len(out) >= target:
                break
    return out


def cmd_select(a: argparse.Namespace) -> None:
    work = Path(a.work)
    cc, why = commons_candidates(work)
    ic = inat_candidates(work)
    chosen: list[dict[str, Any]] = []
    report: dict[str, Any] = {}
    for lab in ROOTS:
        cl = [c for c in cc if c["label"] == lab]
        tgt = COMMONS_PETS_TARGET if lab == "pets" else TARGET
        got = pick(cl, tgt, f"{SEED}:{lab}", CAP_UPLOADER, CAP_LEAF)
        if lab == "pets":
            for taxon, quota in INAT_TAXA.items():
                got += pick([c for c in ic if c["taxon"] == taxon], quota, f"{SEED}:{taxon}", 3, 2, per_root=False)
        chosen += got
        report[lab] = {"eligible_candidates": len(cl) + (len(ic) if lab == "pets" else 0), "selected": len(got),
                       "short_by": max(0, TARGET - len(got)), "dropped": dict(why[lab].most_common())}
        print(f"{lab:13s} eligible={report[lab]['eligible_candidates']:5d} selected={len(got):4d}", flush=True)
    (work / "selection.json").write_text(json.dumps(chosen, ensure_ascii=False, indent=0), encoding="utf-8")
    (work / "selection_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")


# ---------------------------------------------------------------- download
def cmd_download(a: argparse.Namespace) -> None:
    work = Path(a.work)
    img = work / "images"
    img.mkdir(parents=True, exist_ok=True)
    chosen = json.loads((work / "selection.json").read_text(encoding="utf-8"))
    http_c, http_i = Http(work, a.img_gap), Http(work, 0.4)
    failed = []
    used_path = work / f"downloaded_urls_{a.shard}.json"
    used: dict[str, str] = json.loads(used_path.read_text(encoding="utf-8")) if used_path.exists() else {}
    for n, c in enumerate(chosen):
        if (a.source and c["source"] != a.source) or n % a.shards != a.shard or (a.host and a.host not in c["thumb_url"]):
            continue
        ext = ".png" if c["thumb_url"].lower().split("?")[0].endswith(".png") else ".jpg"
        dst = img / f"{c['id']}{ext}"
        if dst.exists() and dst.stat().st_size > 0:
            continue
        url = c["thumb_url"]
        m = re.match(r"https://upload\.wikimedia\.org/(wikipedia/commons)/(\w/\w\w)/([^?]+)", url)
        if m and a.small_thumb and (c.get("orig_w") or 0) > 500:
            # the original is narrower than 960 px, and the originals host allows this client only a few files per
            # ten minutes: take the 500 px standard thumbnail from the thumbnail host instead
            url = f"https://thumb.wikimedia.org/{m[1]}/thumb/{m[2]}/{m[3]}/500px-{m[3]}"
        if "upload.wikimedia.org" in url and a.small_thumb:
            failed.append({"id": c["id"], "error": "original <= 500 px wide; originals host rate-limited, not fetched"})
            continue
        try:
            data = (http_c if c["source"] == "commons" else http_i).get(url, tries=8)
            dst.write_bytes(data)
            used[c["id"]] = url
            used_path.write_text(json.dumps(used, indent=0), encoding="utf-8")
        except Exception as e:  # noqa: BLE001
            failed.append({"id": c["id"], "error": f"{type(e).__name__}: {e}"[:200]})
        if n % 50 == 0:
            print(n, len(chosen), "bytes", http_c.bytes + http_i.bytes, "failed", len(failed), flush=True)
    (work / f"download_failed_{a.shard}{'_' + slug(a.host) if a.host else ''}.json").write_text(json.dumps(failed, indent=1), encoding="utf-8")
    used_path.write_text(json.dumps(used, indent=0), encoding="utf-8")
    total = sum(f.stat().st_size for f in img.iterdir())
    print("done; files", len(list(img.iterdir())), "bytes on disk", total, "failed", len(failed))


# ---------------------------------------------------------------- suspects + manifest
def suspect_reasons(path: Path, label: str, title: str) -> list[str]:
    """Mechanical off-topic hints. Not a label: a person has to look."""
    import numpy as np
    from PIL import Image

    r: list[str] = []
    try:
        im = Image.open(path)
        w, h = im.size
        small = np.asarray(im.convert("RGB").resize((64, 64)), dtype=np.int32)
    except Exception:  # noqa: BLE001
        return ["unreadable"]
    if max(w, h) / max(1, min(w, h)) > 2.5:
        r.append("extreme_aspect")
    if label != "documents":
        colours = len({tuple(px) for px in (small // 32).reshape(-1, 3).tolist()})  # 8 levels per channel
        mx, mn = small.max(axis=2), small.min(axis=2)
        sat = float(np.mean((mx - mn) / np.maximum(mx, 1)))
        white = float(np.mean(mn > 235))
        if colours < 24:
            r.append("few_colours")
        if sat < 0.04:
            r.append("greyscale")
        if white > 0.5:
            r.append("mostly_white")
        if re.search(r"\b(scan|scanned|poster|screenshot|drawing|illustration|plan|sign|board|plaque|stamp|book|cover|ticket|menu|text|banner|advert\w*|stele|inscription|notice)\b", title, re.I):
            r.append("title_keyword")
    return r


def cmd_manifest(a: argparse.Namespace) -> None:
    work = Path(a.work)
    chosen = json.loads((work / "selection.json").read_text(encoding="utf-8"))
    rows = []
    grp = groups(chosen)
    own: dict[str, list[str]] = {}
    for f in (work / "cache" / "commons").glob("*.json"):
        for pg in (json.loads(f.read_text(encoding="utf-8")).get("query") or {}).get("pages", []):
            own[f"c{pg['pageid']}"] = [x["title"].removeprefix("Category:") for x in pg.get("categories", [])]
    used: dict[str, str] = {}
    for f in work.glob("downloaded_urls_*.json"):
        used.update(json.loads(f.read_text(encoding="utf-8")))
    for c in chosen:
        p = next((work / "images" / f"{c['id']}{e}" for e in (".jpg", ".png") if (work / "images" / f"{c['id']}{e}").exists()), None)
        if p is None:
            continue
        raw = p.read_bytes()
        sus = suspect_reasons(p, c["label"], c["title"]) + (["marked_ai_generated"] if c["restrictions"].strip() == "ai" else [])
        cats = own.get(c["id"], [])
        direct = c["source"] == "inaturalist" or any(re.search(DIRECT[c["label"]], x, re.I) for x in cats)
        rows.append({
            "file": p.name, "label": c["label"], "suspect": ";".join(sus), "direct": int(direct), "source": c["source"],
            "source_category": c["source_category"], "own_categories": " | ".join(cats[:6]), "title": c["title"],
            "page_url": c["page_url"], "thumb_url": used.get(c["id"], c["thumb_url"]).split("?utm_")[0], "sha256_of_thumbnail": hashlib.sha256(raw).hexdigest(),
            "author": c["author"], "credit": c["credit"], "licence": c["licence"], "licence_class": c["licence_class"],
            "licence_url": c["licence_url"], "uploader": c["uploader"], "group": grp[c["id"]], "restrictions": c["restrictions"]})
    rows.sort(key=lambda r: (r["label"], r["file"]))
    with (HERE / "manifest_tw.csv").open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    by: dict[str, list[dict[str, str]]] = defaultdict(list)
    for r in rows:
        by[r["licence"]].append(r)
    L = ["# Attribution — Taiwan classifier evaluation set", "",
         "Generated by `fetch_tw.py manifest` from `manifest_tw.csv`. The images are **not** in this repository; the",
         "evaluation used resized thumbnails (Commons 960 px wide, iNaturalist \"medium\") fetched to a local cache.",
         "Each file stays under its own licence. Titles link to the source page, which carries the full licence text.",
         "Retrieved 2026-12-22. Labels in the manifest come from the Commons category tree or iNaturalist taxon the file",
         "was sampled from, mapped to a product category; they are noisy and were not checked by a person.", "",
         f"Files: {len(rows)}. " + ", ".join(f"{k}: {len(v)}" for k, v in sorted(by.items(), key=lambda kv: -len(kv[1]))), ""]
    for lic, rs in sorted(by.items(), key=lambda kv: -len(kv[1])):
        url = Counter(r["licence_url"] for r in rs).most_common(1)[0][0]
        L += [f"## {lic} ({len(rs)})", "", f"Licence: {url}" if url else "Public domain.", ""]
        for r in rs:
            t = r["title"].removeprefix("File:").replace("[", "(").replace("]", ")").replace("|", "/")
            L.append(f"- [{t}]({r['page_url']}) — {r['author'] or r['uploader']}")
        L.append("")
    (HERE / "ATTRIBUTION_tw.md").write_text("\n".join(L), encoding="utf-8")
    print("manifest rows", len(rows), Counter(r["label"] for r in rows), "suspects", sum(bool(r["suspect"]) for r in rows))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["search", "inat", "select", "download", "manifest"])
    ap.add_argument("--work", default="C:/t/clf-eval/tw")
    ap.add_argument("--api-gap", type=float, default=8.0, help="seconds between Commons API calls")
    ap.add_argument("--img-gap", type=float, default=0.5, help="seconds between Commons thumbnail downloads")
    ap.add_argument("--shards", type=int, default=1)
    ap.add_argument("--shard", type=int, default=0, help="download: take every --shards-th file starting here (two streams stay under 4 requests/s)")
    ap.add_argument("--small-thumb", action="store_true", help="download: 500 px thumbnail for originals 501-959 px wide (see --host)")
    ap.add_argument("--host", default="", help="download: only URLs on this host. Originals narrower than 960 px come from upload.wikimedia.org, which answers 429 with Retry-After 600 after a few quick requests: fetch those with --img-gap 8")
    ap.add_argument("--source", default="", help="download: only this source (commons / inaturalist)")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    {"search": cmd_search, "inat": cmd_inat, "select": cmd_select, "download": cmd_download, "manifest": cmd_manifest}[a.cmd](a)


if __name__ == "__main__":
    main()
