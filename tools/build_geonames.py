"""Build the offline place data of ``opagent_geo`` (05 §1.2 `place`, 08 §4.1).

    uv run python tools/build_geonames.py <folder with the downloads> [<out folder>]

Downloads, unchanged, in that folder:
- https://download.geonames.org/export/dump/ : cities500.zip, alternateNamesV2.zip, admin1CodesASCII.txt,
  countryInfo.txt (GeoNames, CC BY 4.0)
- towns-10t.json of the npm package taiwan-atlas 2021.9.20 (MIT), made from 鄉鎮市區界線, 內政部國土測繪中心,
  https://data.gov.tw/dataset/7441 (政府資料開放授權條款第 1 版)

Kept: every town of 5,000 people or more, from 500 in Taiwan and its neighbours, with its Chinese (made traditional),
Japanese and English names. The credits are in packages/geo/src/opagent_geo/data/README.md.
"""

from __future__ import annotations

import csv
import gzip
import io
import json
import sys
import zipfile
from collections import defaultdict
from collections.abc import Iterator
from pathlib import Path

LANGS = {"zh-TW", "zh-Hant", "zh", "ja", "en"}
NEAR = {"TW", "HK", "MO", "JP", "KR"}
OUT = Path(__file__).resolve().parents[1] / "packages/geo/src/opagent_geo/data"
csv.field_size_limit(2**31 - 1)


def _rows(zpath: Path) -> Iterator[list[str]]:
    with zipfile.ZipFile(zpath) as z, z.open(zpath.stem + ".txt") as fh:
        yield from csv.reader(io.TextIOWrapper(fh, encoding="utf-8"), delimiter="\t", quoting=csv.QUOTE_NONE)


def _write(path: Path, text: str) -> None:
    with path.open("wb") as raw, gzip.GzipFile("", "wb", 9, raw, mtime=0) as fh:  # the same bytes every time
        fh.write(text.encode("utf-8"))
    print(f"{path.name}: {path.stat().st_size / 1e6:.2f} MB")


def main(src: Path, out: Path = OUT) -> int:
    from opencc import OpenCC

    traditional = OpenCC("s2t").convert
    towns: dict[str, list[str]] = {}  # id → lat, lon, country, admin1, population, name
    for r in _rows(src / "cities500.zip"):
        if r[8] in NEAR or int(r[14] or 0) >= 5000:
            towns[r[0]] = [f"{float(r[4]):.4f}", f"{float(r[5]):.4f}", r[8], r[10], r[14] or "0", r[1]]
    regions = {}  # id → key, name
    for line in (src / "admin1CodesASCII.txt").read_text(encoding="utf-8").splitlines():
        key, name, _ascii, gid = line.split("\t")
        if not key.startswith("TW."):  # Taiwan's counties come from the borders
            regions[gid] = [key, name]
    for line in (src / "countryInfo.txt").read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#"):
            f = line.split("\t")
            regions[f[16]] = [f[0], f[4]]
    names: dict[str, list[str]] = defaultdict(list)
    for r in _rows(src / "alternateNamesV2.zip"):
        if r[2] not in LANGS or (r[1] not in towns and r[1] not in regions) or "1" in r[6:8]:
            continue  # columns 6 and 7: colloquial, historic
        for n in r[3].split(" or "):
            if n and not set(n) & set(",\t"):
                names[r[1]] += [n] if r[2] in ("en", "ja") else [traditional(n), n]

    def table(rows: dict[str, list[str]]) -> str:
        return "".join(
            "\t".join([*v, ",".join(dict.fromkeys(n for n in names[g] if n != v[-1]))]) + "\n"
            for g, v in sorted(rows.items(), key=lambda kv: int(kv[0]))
        )

    _write(out / "towns.tsv.gz", table(towns))
    _write(out / "regions.tsv.gz", table(regions))
    topo = json.loads((src / "towns-10t.json").read_text(encoding="utf-8"))
    tw = {
        "transform": topo["transform"],
        "arcs": topo["arcs"],
        "towns": [
            [
                *(g["properties"][k] for k in ("COUNTYNAME", "COUNTYENG", "TOWNNAME", "TOWNENG")),
                [g["arcs"]] if g["type"] == "Polygon" else g["arcs"],
            ]
            for g in topo["objects"]["towns"]["geometries"]
        ],
    }
    _write(out / "taiwan.json.gz", json.dumps(tw, ensure_ascii=False, separators=(",", ":")))
    print(f"{len(towns)} towns, {len(regions)} regions, {len(tw['towns'])} townships")
    return 0


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        raise SystemExit(__doc__)
    raise SystemExit(main(*(Path(a) for a in sys.argv[1:])))
