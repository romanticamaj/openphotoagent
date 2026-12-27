"""Coordinates → where that is, offline (05 §1.2 `place`).

Taiwan by the borders of its 368 townships: with the nearest town instead, 阿里山 was in 南投 and 合歡山 in 花蓮.
Elsewhere by the nearest of 70,000 towns, which gives the country and the region; a town's own name covers a circle
around it that grows with its population. Sources and licences: ``data/README.md``.
"""

from __future__ import annotations

import functools
import gzip
import json
import math
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from .gazetteer import COUNTRIES

DATA = Path(__file__).with_name("data")
EARTH_KM = 6371.0
FAR_KM = 100.0  # farther than this from every town: at sea, or nowhere we can name
MAX_RADIUS_KM = 25.0  # of the circle a town's name covers
OFF_TAIWAN_KM = 20.0  # a boat off the coast belongs to its county
SHORE_KM = 3.0  # the drawn borders are simplified; a beach or a pier may lie outside them
_TW_ENDS = re.compile(r"(?:縣|市|區|鄉|鎮|\s(?:county|city|district|township))$")
_ENDS = re.compile(r"(?<=..)(?:都|道|府|縣|県|省|州|市|區|\s(?:prefecture|province|city))$")


# how Taiwan writes a few places that GeoNames has only in another spelling
SAME = {
    "峇里島": "巴厘島",
    "峇里": "巴厘島",
    "橫濱": "横浜",
    "橫濱市": "横浜",
    "america": "usa",
    "u.s.a.": "usa",
    "us": "usa",
} | {
    "nyc": "new york city",
    "華盛頓": "washington",
    "雪梨": "悉尼",
    "佛羅倫斯": "佛羅倫薩",
    "輕井澤": "軽井沢",
    "胡志明市": "Ho Chi Minh City",
}


def norm(name: str) -> str:
    return unicodedata.normalize("NFKC", name).strip().lower().replace("臺", "台")


@dataclass(frozen=True)
class At:
    country: str  # ISO 3166-1 alpha-2
    region: str  # 縣市 in Taiwan, the first-level region elsewhere
    town: str
    region_key: str  # "TW:台南市", "JP.26"
    town_key: str


def _names(own: str, more: str) -> list[str]:
    return [own, *(n for n in more.split(",") if n)]


def _chinese(names: list[str]) -> str:
    """The name to show: the first one in Chinese characters, else the first."""
    return next(
        (n for n in names if re.search(r"[\u4e00-\u9fff]", n) and not re.search(r"[\u3040-\u30ff]", n)), names[0]
    )


def _unit(lat: Any, lon: Any) -> Any:
    la, lo = np.radians(lat), np.radians(lon)
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], axis=-1)


def _km(chord2: Any) -> Any:
    """Distance from the squared chord: from the cosine, 32 bits cannot tell points 2 km apart."""
    return 2 * EARTH_KM * np.arcsin(np.clip(np.sqrt(np.maximum(chord2, 0)) / 2, 0, 1))


def _radius_km(population: int) -> float:
    return float(min(MAX_RADIUS_KM, max(3.0, 0.012 * math.sqrt(max(population, 1)))))


class _Township:
    def __init__(self, county: str, county_en: str, town: str, town_en: str, polygons: list[list[Any]]) -> None:
        self.at = At("TW", county, town, f"TW:{county}", f"TW:{county}/{town}")
        self.county_names, self.town_names = (county, county_en), (town, town_en)
        self.points = np.vstack([ring for p in polygons for ring in p])
        self.low, self.high = self.points.min(0), self.points.max(0)
        # even-odd over every ring at once: holes and islands come out right
        self.a = np.vstack([ring[:-1] for p in polygons for ring in p])
        self.b = np.vstack([ring[1:] for p in polygons for ring in p])

    def holds(self, xy: Any) -> Any:
        x, y = xy[:, 0:1], xy[:, 1:2]
        ax, ay, bx, by = self.a[:, 0], self.a[:, 1], self.b[:, 0], self.b[:, 1]
        crosses = (ay > y) != (by > y)
        with np.errstate(divide="ignore", invalid="ignore"):
            left = x < (bx - ax) * (y - ay) / (by - ay) + ax
        return (np.sum(crosses & left, axis=1) % 2) == 1


class Areas:
    @classmethod
    @functools.cache
    def shared(cls) -> Areas:
        return cls.load()

    @classmethod
    def load(cls, data: Path = DATA) -> Areas:
        return cls(data)

    def __init__(self, data: Path) -> None:
        def table(name: str) -> list[list[str]]:
            with gzip.open(data / name, "rt", encoding="utf-8") as fh:
                return [line.rstrip("\n").split("\t") for line in fh]

        self._region_names = {key: _names(own, more) for key, own, more in table("regions.tsv.gz")}
        rows = table("towns.tsv.gz")
        self._towns = [(r[2], r[3], int(r[4]), _names(r[5], r[6])) for r in rows]
        self._lat, self._lon = (np.array([float(r[i]) for r in rows]) for i in (0, 1))
        self._xyz = _unit(self._lat, self._lon)
        with gzip.open(data / "taiwan.json.gz", "rt", encoding="utf-8") as fh:
            topo = json.load(fh)
        scale, shift = (np.array(topo["transform"][k]) for k in ("scale", "translate"))
        arcs = [np.cumsum(np.array(a), axis=0) * scale + shift for a in topo["arcs"]]

        def ring(parts: list[int]) -> Any:
            return np.vstack([(arcs[i] if i >= 0 else arcs[~i][::-1])[1 if n else 0 :] for n, i in enumerate(parts)])

        self._townships = [
            _Township(t[0], t[1], t[2], t[3], [[ring(r) for r in p] for p in t[4]]) for t in topo["towns"]
        ]
        edge = np.vstack([t.points for t in self._townships])
        self._edge_xyz = _unit(edge[:, 1], edge[:, 0])
        self._edge_of = np.repeat(np.arange(len(self._townships)), [len(t.points) for t in self._townships])
        self._index = self._names_index()
        self._named: dict[Any, set[str]] = {}  # the other way round: a place → its names
        for name, means in self._index.items():
            for whats in means.values():
                for what in whats:
                    self._named.setdefault(what, set()).add(name)
        self.town_names = frozenset(n for n, means in self._index.items() if "town" in means)

    def _names_index(self) -> dict[str, dict[str, list[Any]]]:
        """name → the region keys, township keys, countries and town rows it can mean."""
        index: dict[str, dict[str, list[Any]]] = {}

        def add(name: str, kind: str, what: Any, ends: re.Pattern[str]) -> None:
            n = norm(name)
            short = ends.sub("", n)
            for x in {n, short if len(short) >= 2 else n}:
                got = index.setdefault(x, {}).setdefault(kind, [])
                if what not in got:
                    got.append(what)

        for t in self._townships:
            for n in t.county_names:
                add(n, "region", t.at.region_key, _TW_ENDS)
            for n in t.town_names:
                add(n, "town", t.at.town_key, _TW_ENDS)
            county, town = norm(t.at.region), norm(t.at.town)
            for a in (county, _TW_ENDS.sub("", county)):  # 台北中山區 is one of the 中山區
                for b in {town, short if len(short := _TW_ENDS.sub("", town)) >= 2 else town}:
                    index.setdefault(a + b, {}).setdefault("town", []).append(t.at.town_key)
        for key, names in self._region_names.items():
            for n in names:
                add(n, "region" if "." in key else "country", key, _ENDS)
        for n, cc in COUNTRIES.items():  # what people type: usa, 美國
            add(n, "country", cc, _ENDS)
        for i, (_cc, _a1, _pop, names) in enumerate(self._towns):
            for n in names:
                add(n, "near", i, _ENDS)
        for n, same in SAME.items():
            for kind, whats in index.get(norm(same), {}).items():
                got = index.setdefault(norm(n), {}).setdefault(kind, [])
                got += [w for w in whats if w not in got]
        return index

    # ---- coordinates → place ----
    def at(self, lat: float, lon: float) -> At | None:
        return self.many([(lat, lon)])[0]

    def many(self, points: Sequence[tuple[float, float]]) -> list[At | None]:
        out: list[At | None] = [None] * len(points)
        p = np.array(points, dtype=float).reshape(-1, 2)
        ok = np.isfinite(p).all(axis=1)
        ok &= (np.abs(np.where(ok, p[:, 0], 0)) <= 90) & (np.abs(np.where(ok, p[:, 1], 0)) <= 180)
        ok &= ~((p[:, 0] == 0) & (p[:, 1] == 0))  # a camera without a fix
        left = np.flatnonzero(ok)
        for t in self._townships:
            xy = p[left][:, ::-1]
            near = np.flatnonzero(((xy >= t.low) & (xy <= t.high)).all(axis=1))
            taken = np.zeros(len(left), dtype=bool)
            for start in range(0, len(near), 512):  # points × border lines: in parts, for memory
                part = near[start : start + 512]
                taken[part] = t.holds(xy[part])
            if taken.any():
                for i in left[taken]:
                    out[i] = t.at
                left = left[~taken]
        for start in range(0, len(left), 256):
            part = left[start : start + 256]
            v = _unit(p[part, 0], p[part, 1])
            town, km = self._nearest(v, self._xyz)
            edge, edge_km = self._nearest(v, self._edge_xyz)
            for n, i in enumerate(part):
                shore = OFF_TAIWAN_KM if self._towns[int(town[n])][0] == "TW" else SHORE_KM
                if edge_km[n] <= shore and edge_km[n] <= km[n] + shore:
                    out[i] = self._townships[self._edge_of[edge[n]]].at
                elif km[n] <= FAR_KM:
                    out[i] = self._town_at(int(town[n]))
        return out

    @staticmethod
    def _nearest(v: Any, xyz: Any) -> tuple[Any, Any]:
        best = np.argmax(v @ xyz.T, axis=1)
        return best, _km(((v - xyz[best]) ** 2).sum(axis=1))

    @functools.lru_cache(maxsize=4096)  # noqa: B019 - one Areas per process
    def _town_at(self, i: int) -> At:
        cc, a1, _pop, names = self._towns[i]
        key = f"{cc}.{a1}"
        region = _chinese(self._region_names.get(key, [""]))
        return At(cc, region, _chinese(names), key, f"town:{i}")

    # ---- names ----
    def known(self, name: str) -> bool:
        return norm(name) in self._index

    def well_known(self, name: str) -> bool:
        """A country, a region, or a town of 100,000: worth a word when the library has no photo there."""
        means = self._index.get(norm(name), {})
        big = any(self._towns[i][2] >= 100_000 for i in means.get("near", ()))
        return bool(means.get("country") or means.get("region") or big)

    def names_of(self, points: Sequence[tuple[float, float]], where: Sequence[At | None]) -> frozenset[str]:
        """Every name that has at least one of these points in it."""
        out: set[str] = set()
        for a in {a for a in where if a is not None}:
            for key in (a.region_key, a.town_key, a.country):
                out |= self._named.get(key, set())
        # one point for each square of 1 km and country: a library has many photos of few places
        one = {(round(p[0], 2), round(p[1], 2), a.country): p for p, a in zip(points, where, strict=True) if a}
        if not one:
            return frozenset(out)
        v = _unit(*np.array(list(one.values()), dtype=float).T)
        land = np.array([cell[2] for cell in one])
        # first the towns within the largest circle of any point, roughly; then those few exactly
        rough = np.zeros(len(self._towns), dtype=bool)
        far = math.cos((MAX_RADIUS_KM + 5) / EARTH_KM)
        for start in range(0, len(v), 256):
            rough |= (v[start : start + 256] @ self._xyz.T).max(axis=0) > far
        for i in np.flatnonzero(rough).tolist():
            cc, _, pop, _ = self._towns[i]
            more = {n for n in self._named.get(i, ()) if n not in out and i in self._circles(self._index[n])}
            if more and (_km(((v[land == cc] - self._xyz[i]) ** 2).sum(axis=1)) <= _radius_km(pop)).any():
                out |= more
        return frozenset(out)

    def _circles(self, means: dict[str, list[Any]]) -> list[int]:
        """The towns whose circle this name covers. None when Taiwan's borders or a country bear the name: 台東 is not
        東京's 台東区, "Usa" not 宇佐; nor for a town in the region of its name, as 京都 is
        (Washington is not in Washington)."""
        keys = [*means.get("region", ()), *means.get("town", ())]
        if means.get("country") or any(k.startswith("TW:") for k in keys):
            return []
        lands = {k.split(".")[0] for k in keys}
        out = []
        for i in means.get("near", ()):
            cc, a1, pop, _ = self._towns[i]
            if cc not in lands or (f"{cc}.{a1}" not in keys and pop >= 100_000):
                out.append(i)
        return out

    def contains(self, name: str, lat: float, lon: float) -> bool:
        return self.inside(name, [(lat, lon)])[0]

    def inside(
        self, name: str, points: Sequence[tuple[float, float]], where: Sequence[At | None] | None = None
    ) -> list[bool]:
        """Which points are in a place of this name. A name that several places share means each of them."""
        key = norm(name)
        where = self.many(points) if where is None else where
        means = self._index.get(key)
        if not means:
            return [False] * len(points)
        keys = {*means.get("region", ()), *means.get("town", ())}
        lands = set(means.get("country", ()))
        got = [a is not None and (a.region_key in keys or a.town_key in keys or a.country in lands) for a in where]
        circles = self._circles(means) if points else []
        if circles:
            v = _unit(*np.array(points, dtype=float).reshape(-1, 2).T)
            for i in circles:  # and in the town's own country: across the water from 金門 is not 金門
                near = _km(((v - self._xyz[i]) ** 2).sum(axis=1)) <= _radius_km(self._towns[i][2])
                got = [
                    g or bool(n and a is not None and a.country == self._towns[i][0])
                    for g, n, a in zip(got, near, where, strict=True)
                ]
        return got
