"""Finding photos by where they were taken (ADR-0095).

A place is recognised only when the library has photos there, so a town called Nice changes no search of someone who
never went. Two things say a photo is of a place: its position, or the name in its folder or file; a caption counts
only for a photo without a position. All of it is worked out at query time from the database and data that ships with
the app: nothing is stored, and no photo is opened (invariant 1).
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

from opagent_db.schema import asset, search_doc
from opagent_geo.areas import Areas, At, norm
from sqlalchemy import ARRAY, Text, and_, cast, func, select, text

from .state import AppState

_CACHE = "library"
_NAMED = text(
    "SELECT DISTINCT l.asset_id FROM asset_location l JOIN source s ON s.id = l.source_id "
    "WHERE NOT l.missing AND replace(lower(coalesce(s.sub_path, '') || '/' || l.rel_path), '臺', '台') ~ :word"
)
_TOLD = text(
    "SELECT d.asset_id FROM search_doc d JOIN asset a ON a.id = d.asset_id "
    "WHERE a.exif->'gps'->>'lat' IS NULL AND replace(lower(coalesce(d.caption, '')), '臺', '台') ~ :word"
)
_ENDS = re.compile(r"(?<=..)[都道府縣县市區区鄉鎮]$")


@dataclass
class LibraryPlaces:
    version: tuple[Any, ...]
    ids: list[str]
    points: list[tuple[float, float]]
    where: list[At | None]
    names: frozenset[str]
    found: dict[str, list[int]] = field(default_factory=dict)

    def inside(self, name: str) -> list[int]:
        """Rows (into ``ids``) whose position is in the place."""
        key = norm(name)
        if key not in self.found:
            hits = Areas.shared().inside(key, self.points, self.where)
            self.found[key] = [i for i, h in enumerate(hits) if h]
        return self.found[key]

    def nested(self, inner: str, outer: str) -> bool:
        """Every photo of the one is in the other: 東京 in 日本."""
        a, b = self.inside(inner), self.inside(outer)
        return bool(a) and set(a) <= set(b)


@dataclass
class Found:
    name: str
    label: str
    ids: list[str]
    by_position: list[str]


def library(st: AppState, c: Any) -> LibraryPlaces:
    """The positions of the library, read again only when its photos changed."""
    version = tuple(c.execute(select(func.count(), func.max(asset.c.id)).select_from(asset)).one())
    held: LibraryPlaces | None = st.places.get(_CACHE)
    if held is not None and held.version == version:
        return held
    rows = c.execute(
        text(
            "SELECT id, (exif->'gps'->>'lat')::float AS lat, (exif->'gps'->>'lon')::float AS lon FROM asset "
            "WHERE exif->'gps'->>'lat' IS NOT NULL AND exif->'gps'->>'lon' IS NOT NULL ORDER BY id"
        )
    ).all()
    points = [(r.lat, r.lon) for r in rows]
    known: dict[tuple[float, float], At | None] = st.places.setdefault("at", {})  # by coordinates: never stale
    new = [p for p in dict.fromkeys(points) if p not in known]
    areas = Areas.shared()
    known.update(zip(new, areas.many(new), strict=True))
    where = [known[p] for p in points]
    held = LibraryPlaces(version, [r.id for r in rows], points, where, areas.names_of(points, where))
    st.places[_CACHE] = held
    return held


def find(st: AppState, c: Any, name: str) -> Found:
    """Every photo of the place. A name nobody has photos in finds those that carry the word; nothing finds nothing."""
    lib = library(st, c)
    rows = lib.inside(name)
    at = [lib.ids[i] for i in rows]
    word = _ENDS.sub("", norm(name)) if not name.isascii() else norm(name)
    pattern = rf"\m{re.escape(word)}\M" if word.isascii() else re.escape(word)
    more = [r[0] for q in (_NAMED, _TOLD) for r in c.execute(q, {"word": pattern})] if word else []
    return Found(name, _label(name, [lib.where[i] for i in rows]), list(dict.fromkeys([*at, *more])), at)


def _label(name: str, at: list[At | None]) -> str:
    """「中山區（台北市、基隆市）」 when the photos are in several places of one name."""
    regions = [r for r, _n in Counter(a.region for a in at if a is not None and a.region).most_common()]
    name = name.title() if name.isascii() else name
    if len(regions) < 2 or norm(name) not in Areas.shared().town_names:
        return name
    return f"{name}（{'、'.join(regions)}）"


def among(ids: list[str]) -> Any:
    """``asset_id`` is one of these: joined, because comparing each row with 50,000 of them took 11 s."""
    return search_doc.c.asset_id.in_(select(func.unnest(cast(ids, ARRAY(Text)))))


_NO_POSITION = text("asset.exif->'gps'->>'lat' IS NULL")


def unplaced(c: Any) -> int:
    """The photos without a position."""
    q = select(func.count()).select_from(search_doc.join(asset, asset.c.id == search_doc.c.asset_id))
    return int(c.execute(q.where(_NO_POSITION)).scalar_one())


def summary(c: Any, found: Found, base: list[Any], match: Any = None) -> dict[str, Any]:
    """How the photos on the page were found (``match``: the query's words), and how many photos that meet the other
    conditions nobody can tell, whatever the words."""

    def count(*more: Any) -> int:
        return int(c.execute(select(func.count()).select_from(search_doc).where(and_(*base, *more))).scalar_one())

    here = among(found.ids)
    words = [] if match is None else [match]
    placed = count(among(found.by_position), *words) if found.by_position else 0
    everyone = count(here, *words) if found.ids else 0
    no_position = search_doc.c.asset_id.in_(select(asset.c.id).where(_NO_POSITION))
    return {
        "name": found.name,
        "label": found.label,
        "by_position": placed,
        "by_words": everyone - placed,
        "unknown": count(no_position, ~here) if found.ids else count(no_position),
        "words_too": match is not None,
    }


def elsewhere(st: AppState, c: Any, question: str) -> frozenset[str]:
    """The well-known places a question names where the library has no photo: a condition like any other place, that
    finds nothing, instead of a word or the photos that look a little like it (ASK-RET-017)."""
    lib = library(st, c)
    if not lib.ids:
        return frozenset()
    areas, asked = Areas.shared(), question[:300].replace("臺", "台")
    here = [m.span() for n in lib.names if n in asked for m in re.finditer(re.escape(n), asked)]
    out: set[str] = set()
    for run in re.finditer(r"[\u4e00-\u9fff]+", asked):
        for a in range(run.start(), run.end()):
            for b in range(a + 2, min(a + 8, run.end()) + 1):
                name = norm(asked[a:b])
                # 南京 is not in 「台南京都」, where 台南 and 京都 have photos
                cut = any(x < b and a < y and not (a <= x and y <= b) for x, y in here)
                if name not in lib.names and not cut and areas.well_known(name):
                    out.add(name)
    words = list(re.finditer(r"[A-Za-z]+", asked))
    for i, w in enumerate(words):
        for last in words[i : i + 3]:
            name = asked[w.start() : last.end()]
            # turkey, bath: said as a word
            if name[0].isupper() and re.fullmatch(r"[A-Za-z ]+", name):
                key = norm(name)
                if key not in lib.names and areas.well_known(key):
                    out.add(key)
    return frozenset(out)


def nowhere(st: AppState, c: Any, words: str) -> str | None:
    """A well-known place that was asked for on its own, where the library has no photo."""
    w = re.sub(r"\s*(?:的?(?:照片|相片|圖片)|\bphotos?\b)\s*", "", words).strip()
    if len(w) < 2 or (w.isascii() and not w[0].isupper()):  # turkey, bath: said as a word
        return None
    lib = library(st, c)
    return w if lib.ids and norm(w) not in lib.names and Areas.shared().well_known(w) else None
