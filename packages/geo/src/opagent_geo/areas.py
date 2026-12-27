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

DATA = Path(__file__).with_name("data")
EARTH_KM = 6371.0
FAR_KM = 100.0  # farther than this from every town: at sea, or nowhere we can name
MAX_RADIUS_KM = 25.0  # of the circle a town's name covers
SHORE_KM = 3.0  # the drawn borders are simplified; a beach or a pier may lie outside them
_TW_ENDS = re.compile(r"(?:縣|市|區|鄉|鎮|\s(?:county|city|district|township))$")
_ENDS = re.compile(r"(?<=..)(?:都|道|府|縣|県|省|州|市|區|\s(?:prefecture|province|city))$")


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
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], axis=-1).astype(np.float32)


def _km(chord2: Any) -> Any:
    """Distance from the squared chord: from the cosine, 32 bits cannot tell points 2 km apart."""
    return 2 * EARTH_KM * np.arcsin(np.clip(np.sqrt(np.maximum(chord2, 0)) / 2, 0, 1))


def _radius_km(population: int) -> float:
    return float(min(MAX_RADIUS_KM, max(3.0, 0.015 * math.sqrt(max(population, 1)))))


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
        for i, (_cc, _a1, _pop, names) in enumerate(self._towns):
            for n in names:
                add(n, "near", i, _ENDS)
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
                if edge_km[n] <= SHORE_KM and edge_km[n] <= km[n] + SHORE_KM:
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
        cells = {(round(la, 2), round(lo, 2)) for (la, lo), a in zip(points, where, strict=True) if a is not None}
        if not cells:
            return frozenset(out)
        v = _unit(*np.array(sorted(cells)).T)
        # first the towns within the largest circle of any point, roughly; then those few exactly
        rough = np.zeros(len(self._towns), dtype=bool)
        far = math.cos((MAX_RADIUS_KM + 5) / EARTH_KM)
        for start in range(0, len(v), 256):
            rough |= (v[start : start + 256] @ self._xyz.T).max(axis=0) > far
        near = []
        for i in np.flatnonzero(rough).tolist():
            if _km(((v - self._xyz[i]) ** 2).sum(axis=1).min()) <= _radius_km(self._towns[i][2]):
                near.append(i)
        for i in near:  # its circle holds one of the points, and counts unless borders say where the name is
            out |= {n for n in self._named.get(i, ()) if self._towns[i][0] not in self._bordered(self._index[n])}
        return frozenset(out)

    @staticmethod
    def _bordered(means: dict[str, list[Any]]) -> set[str]:
        """The countries whose borders say where this name is: 「台北」 is not 淡水, though that is near."""
        keys = [*means.get("region", ()), *means.get("town", ())]
        return {k.replace(":", ".").split(".")[0] for k in keys} | set(means.get("country", ()))

    def contains(self, name: str, lat: float, lon: float) -> bool:
        return self.inside(name, [(lat, lon)])[0]

    def inside(
        self, name: str, points: Sequence[tuple[float, float]], where: Sequence[At | None] | None = None
    ) -> list[bool]:
        """Which points are in a place of this name. A name that several places share means each of them."""
        means = self._index.get(norm(name))
        if not means:
            return [False] * len(points)
        where = self.many(points) if where is None else where
        keys = {*means.get("region", ()), *means.get("town", ())}
        lands = set(means.get("country", ()))
        got = [a is not None and (a.region_key in keys or a.town_key in keys or a.country in lands) for a in where]
        p = np.array(points, dtype=float).reshape(-1, 2)
        bordered = self._bordered(means)
        for i in means.get("near", ()):
            cc, _, pop, _ = self._towns[i]
            if cc in bordered or not points:
                continue
            km = _km(((_unit(p[:, 0], p[:, 1]) - self._xyz[i]) ** 2).sum(axis=1))
            got = [g or bool(k <= _radius_km(pop)) for g, k in zip(got, km, strict=True)]
        return got
