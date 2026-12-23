"""selection.csv (pageid, label, hard_case — the label was assigned by an AI looking at each image) -> manifest.csv.

Re-reads the licence of every selected file from the Wikimedia Commons API, refuses anything that is not CC0,
copies the already-downloaded candidate into <work>/images and records its sha256.
Usage:  python build_manifest.py C:/t/clf-eval
"""

from __future__ import annotations

import csv
import hashlib
import json
import re
import shutil
import sys
import urllib.parse
from pathlib import Path

from fetch_candidates import API, get

HERE = Path(__file__).parent


def main(work: Path) -> None:
    sel = list(csv.DictReader((HERE / "selection.csv").open(encoding="utf-8")))
    meta: dict[str, dict] = {}
    ids = [r["pageid"] for r in sel]
    for i in range(0, len(ids), 40):
        params = {"action": "query", "format": "json", "pageids": "|".join(ids[i:i + 40]), "prop": "imageinfo",
                  "iiprop": "url|extmetadata", "iiextmetadatafilter": "LicenseShortName|License|Artist|LicenseUrl"}
        data = json.loads(get(API + "?" + urllib.parse.urlencode(params)))
        meta.update(data["query"]["pages"])
    (work / "images").mkdir(exist_ok=True)
    rows = []
    for r in sel:
        p = meta[r["pageid"]]
        ii = p["imageinfo"][0]
        em = ii["extmetadata"]
        if em.get("License", {}).get("value") != "cc0":
            raise SystemExit(f"not CC0: {p['title']} -> {em.get('License')}")
        src = next((work / "candidates").glob(f"*/{r['pageid']}.jpg"))
        dst = work / "images" / f"{r['pageid']}.jpg"
        shutil.copyfile(src, dst)
        artist = re.sub(r"<[^>]+>", "", em.get("Artist", {}).get("value", "")).strip().replace("\n", " ")[:80]
        rows.append({"file": dst.name, "label": r["label"], "hard_case": r["hard_case"], "labelled_by": "AI (Claude), unreviewed",
                     "title": p["title"], "source_url": ii["descriptionurl"], "licence": em.get("LicenseShortName", {}).get("value", ""),
                     "licence_url": em.get("LicenseUrl", {}).get("value", ""), "artist": artist,
                     "sha256_of_evaluated_jpeg": hashlib.sha256(dst.read_bytes()).hexdigest()})
    with (HERE / "manifest.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    print(len(rows), "rows")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
