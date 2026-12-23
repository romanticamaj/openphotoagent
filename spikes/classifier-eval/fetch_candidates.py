"""Fetch candidate evaluation images from Wikimedia Commons: only files whose machine-readable licence is CC0.

Anonymous HTTPS, generic User-Agent, no project or personal information. Images are stored OUTSIDE the repo.
Usage:  python fetch_candidates.py C:/t/clf-eval/candidates      (then again with a trailing 2, then 3, for the later passes)
Output: <dir>/<bucket>/<pageid>.jpg and <dir>/candidates.csv (pageid, bucket, query, title, page URL, licence, artist).
The bucket is only the search intent; the label in manifest.csv was assigned afterwards by looking at each image.
"""

from __future__ import annotations

import csv
import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image

UA = "clf-eval-script/0.1"
API = "https://commons.wikimedia.org/w/api.php"
PER_QUERY = 5
QUERIES: dict[str, list[str]] = {
    "people": ["portrait woman smiling", "selfie", "group photo friends", "child playing", "family portrait", "man portrait street"],
    "landscape": ["mountain landscape", "beach sea coast", "sunset sky field", "lake forest landscape"],
    "food": ["meal plate restaurant", "dessert cake", "cup of coffee", "noodles bowl", "fruit market stall"],
    "pets": ["cat", "dog", "bird wildlife", "person with dog", "deer wildlife", "cat held by person"],
    "documents": ["receipt", "screenshot", "scanned letter document", "whiteboard", "handwritten note", "invoice", "screenshot software"],
    "travel": ["tourists landmark", "tourists temple", "tourists sightseeing", "Eiffel Tower", "tourist taking photo"],
    "events": ["wedding ceremony", "birthday party", "concert crowd stage", "graduation ceremony", "festival parade"],
    "architecture": ["building facade", "city street buildings", "living room interior", "church interior", "skyscraper"],
    "plants": ["flower closeup", "tree", "houseplant pot", "leaves fern"],
    "transport": ["car parked street", "train station platform", "airplane airport", "motorcycle", "boat harbor", "bus"],
    "art": ["painting museum gallery", "sculpture exhibition", "pottery handicraft", "mural street art", "drawing sketch"],
    "other": ["screwdriver tool", "computer keyboard", "chair furniture", "texture wall", "toy", "shoes", "kitchen sink", "bolt nut"],
}


# Second pass (the first was cut short by HTTP 429 and several multi-word queries matched nothing).
QUERIES2: dict[str, list[str]] = {
    "people": ["group of friends", "family", "children", "baby"],
    "landscape": ["beach", "sunset", "countryside field"],
    "food": ["coffee", "breakfast", "pizza"],
    "pets": ["dog", "deer", "woman with dog", "horse"],
    "documents": ["receipt", "screenshot", "letter", "certificate", "newspaper page"],
    "travel": ["tourists", "Eiffel Tower tourists", "monument visitors"],
    "events": ["birthday", "concert", "parade", "party", "wedding"],
    "architecture": ["street", "living room", "church interior", "skyscraper", "house", "bridge"],
    "plants": ["flower", "tree", "houseplant", "fern", "cactus", "garden"],
    "transport": ["car", "train", "airplane", "motorcycle", "boat", "bus", "bicycle"],
    "art": ["painting", "sculpture", "pottery", "mural", "drawing", "art exhibition"],
    "other": ["screwdriver", "keyboard", "chair", "texture", "toy", "shoes", "sink", "bolt", "bottle", "cable"],
}

# Third pass: structured-data query (copyright licence statement = CC0) for the buckets still short of variety.
QUERIES3: dict[str, list[str]] = {
    "transport": ["train", "airplane", "motorcycle", "bicycle", "tram"],
    "other": ["screwdriver", "keyboard", "shoes", "bottle", "toy", "coins", "hammer", "mug", "lamp", "clock", "cutlery", "empty plate"],
    "plants": ["flower", "cactus", "rose"],
    "people": ["children playing", "family", "woman with dog", "man with cat"],
    "events": ["birthday cake candles", "wedding", "graduation"],
}
SEARCH_PREFIX = {"1": "incategory:CC-Zero filetype:bitmap", "2": "incategory:CC-Zero filetype:bitmap",
                 "3": "haswbstatement:P275=Q6938433 filetype:bitmap"}
PASS = "1"


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:  # noqa: S310 - fixed https hosts
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 5:
                raise
            time.sleep(45 * (attempt + 1))
    raise RuntimeError("unreachable")


def search(q: str) -> list[dict]:
    params = {
        "action": "query", "format": "json", "generator": "search", "gsrnamespace": "6", "gsrlimit": "20",
        "gsrsearch": f"{SEARCH_PREFIX[PASS]} {q}",
        "prop": "imageinfo", "iiprop": "url|extmetadata|size|mime", "iiurlwidth": "1024",
        "iiextmetadatafilter": "LicenseShortName|License|Artist|LicenseUrl",
    }
    data = json.loads(get(API + "?" + urllib.parse.urlencode(params)))
    pages = sorted((data.get("query") or {}).get("pages", {}).values(), key=lambda p: p.get("index", 0))
    return pages


def main(out: Path, which: str = "1") -> None:
    global PASS
    PASS = which
    out.mkdir(parents=True, exist_ok=True)
    seen: set[int] = {int(p.stem) for p in out.glob("*/*.jpg")}
    rows = []
    for bucket, queries in {"1": QUERIES, "2": QUERIES2, "3": QUERIES3}[which].items():
        (out / bucket).mkdir(exist_ok=True)
        for q in queries:
            try:
                pages = search(q)
            except Exception as e:  # noqa: BLE001
                print("search failed", q, e)
                continue
            taken = 0
            for p in pages:
                if taken >= PER_QUERY:
                    break
                ii = (p.get("imageinfo") or [{}])[0]
                meta = ii.get("extmetadata") or {}
                lic = (meta.get("License") or {}).get("value", "")
                if lic != "cc0" or ii.get("mime") not in ("image/jpeg", "image/png"):
                    continue
                if min(ii.get("width", 0), ii.get("height", 0)) < 500 or p["pageid"] in seen:
                    continue
                try:
                    raw = get(ii.get("thumburl") or ii["url"])
                    im = Image.open(io.BytesIO(raw)).convert("RGB")
                except Exception as e:  # noqa: BLE001
                    print("download failed", p["title"], e)
                    time.sleep(2)
                    continue
                im.thumbnail((1280, 1280))
                im.save(out / bucket / f"{p['pageid']}.jpg", "JPEG", quality=92)
                seen.add(p["pageid"])
                taken += 1
                artist = re.sub(r"<[^>]+>", "", (meta.get("Artist") or {}).get("value", "")).strip()[:80]
                rows.append([p["pageid"], bucket, q, p["title"], ii.get("descriptionurl", ""),
                             (meta.get("LicenseShortName") or {}).get("value", ""),
                             (meta.get("LicenseUrl") or {}).get("value", ""), artist])
                time.sleep(1.5)
            print(bucket, q, taken, flush=True)
            time.sleep(3)
    with (out / {"1": "candidates.csv", "2": "candidates2.csv", "3": "candidates3.csv"}[which]).open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["pageid", "bucket", "query", "title", "page_url", "licence", "licence_url", "artist"])
        w.writerows(rows)


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else "1")
