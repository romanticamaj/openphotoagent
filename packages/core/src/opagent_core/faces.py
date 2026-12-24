"""Face decisions (07 §2.2–§2.6). Pure: no I/O, no clock; thresholds come from the embedding space.

Precision first: an assignment is automatic only when the best person is clearly ahead, has enough neighbours,
the face is of good quality and the person is not flagged as changing with age or confusable with another;
everything else is a suggestion for a person to confirm, or stays in the unassigned pool.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from .path_template import sanitize_segment, without_hidden

THRESHOLDS: dict[str, float] = {  # AuraFace's; another model brings its own (registry ``defaults.thresholds``)
    "auto": 0.60,
    "suggest": 0.45,
    "margin": 0.08,
    "margin_hard": 0.12,  # age_variation / confusable
    "merge": 0.55,
    "merge_ratio": 0.92,  # ADR-0033: cross-mean / min(intra-mean); one person split >= 0.959, two children <= 0.892
    "find_high": 0.55,
    "find_low": 0.42,
    # grouping (ADR-0086): faces this alike make a small group no two people share; such groups are one person when all
    # their faces are on average this alike and they do not meet in photos
    "group_floor": 0.55,
    "group_join": 0.30,
    "looks_like": 0.50,  # naming the group a face belongs to, for a person to confirm (ADR-0084)
    # 「可能也是他」 asks a person to look. At 0.5, two faces in one photo (always two people) pass 1.76% of the time on
    # the reference library; at find_low about 6% (FACE-FIND-014)
    "candidate": 0.50,
    "candidate_unconfirmed": 0.55,  # the group's own faces, wrong ones included, are the references (FACE-FIND-015)
    "candidate_small": 0.55,  # a 24-31 px face (ADR-0036)
    "candidate_sure": 0.60,  # 「全部都是」 only from here (FACE-FIND-020)
}
MIN_CORE = 2


def embedder_of(fingerprint: str) -> str:
    """The part of a face step's fingerprint its vectors depend on: detector ``+`` embedder."""
    return fingerprint.rsplit("+", 1)[-1]


def model_of(fingerprint: str) -> str:
    """The registry id of the embedder."""
    return embedder_of(fingerprint).partition("@")[0]


MAX_FACES = 50
MIN_GROUP = 3
SKIP_CATEGORIES = {"screenshot"}
SKIP_MEDIA = {"document"}


# ---- quality (07 §2.2) -------------------------------------------------------
SMALL_FACE_MIN = 24  # px: embedded from here (ADR-0036; 84% nearest-person right at 24 px, 94% at 32)
CLUSTER_MIN_SIDE = 32  # px: under this a face never joins grouping, centroids or merge cards (ADR-0036)


def small_face(min_side: float | None) -> bool:
    """A 24-31 px face: embedded, offered only to a person to confirm, for someone named (ADR-0036)."""
    return min_side is not None and SMALL_FACE_MIN <= min_side < CLUSTER_MIN_SIDE


def quality_tier(*, min_side: float, yaw: float, laplacian: float, fiqa: float) -> int:
    """0 reject (bbox only, no embedding) · 1 low (searchable, never automatic) · 2 ok · 3 good."""
    if min_side < SMALL_FACE_MIN or abs(yaw) > 75 or laplacian < 20:
        return 0
    if min_side < 48 or abs(yaw) > 45 or fiqa < 0.3:
        return 1
    if min_side >= 80 and abs(yaw) < 30 and fiqa >= 0.6:
        return 3
    return 2


def cap_faces(faces: list[dict[str, Any]], limit: int = MAX_FACES) -> tuple[list[dict[str, Any]], bool]:
    """At most ``limit`` faces per photo (the most certain), marking the photo ``truncated`` (FACE-DET-002)."""
    if len(faces) <= limit:
        return faces, False
    return sorted(faces, key=lambda f: -float(f["det_score"]))[:limit], True


def should_run(*, category: str | None = None, media_kind: str | None = None) -> bool:
    return category not in SKIP_CATEGORIES and media_kind not in SKIP_MEDIA


# ---- online assignment (07 §2.3) ---------------------------------------------
@dataclass(frozen=True)
class Decision:
    kind: str  # auto | suggested | unassigned
    person: str | None
    score: float
    margin: float


def person_score(cosines: Sequence[float]) -> float:
    top = sorted(cosines, reverse=True)[:3]
    return sum(top) / len(top) if top else 0.0


def margin_for(person: str, *, age_variation: Iterable[str] = (), t: dict[str, float] = THRESHOLDS) -> float:
    return t["margin_hard"] if person in set(age_variation) else t["margin"]


def decide_assignment(
    scores: Mapping[str, Sequence[float]],
    *,
    neighbours_of_p1: int,
    tier: int,
    rejected: Iterable[str] = (),
    age_variation: Iterable[str] = (),
    confusable: Iterable[frozenset[str]] = (),
    t: dict[str, float] = THRESHOLDS,
) -> Decision:
    """``scores``: candidate person → cosines of its nearest faces/prototypes. Rejected persons (cannot-link) are
    never candidates."""
    banned = set(rejected)
    ranked = sorted(
        ((p, person_score(c)) for p, c in scores.items() if p not in banned and c), key=lambda x: (-x[1], x[0])
    )
    if not ranked:
        return Decision("unassigned", None, 0.0, 0.0)
    p1, s1 = ranked[0]
    s2 = ranked[1][1] if len(ranked) > 1 else 0.0
    margin = s1 - s2
    if s1 < t["suggest"]:
        return Decision("unassigned", None, s1, margin)
    aged = set(age_variation)
    pairs = set(confusable)
    close_twin = len(ranked) > 1 and frozenset({p1, ranked[1][0]}) in pairs and margin < t["margin_hard"]
    automatic = (
        s1 >= t["auto"]
        and margin >= margin_for(p1, age_variation=aged, t=t)
        and neighbours_of_p1 >= MIN_CORE
        and tier >= 2
        and p1 not in aged  # children / changing appearance: always a person's call (07 §2.6)
        and not close_twin
    )
    return Decision("auto" if automatic else "suggested", p1, s1, margin)


# ---- clusters and persons (07 §2.3–§2.4) --------------------------------------
def stable_ids(
    old: dict[str, set[str]], new: list[set[str]], new_id: Callable[[], str], min_jaccard: float = 0.5
) -> list[str]:
    """An id per new group: the old group's id when they share ≥ ``min_jaccard`` of their faces (each old id used
    once, best overlap first), else a fresh one — so unnamed groups keep their id across re-clustering."""
    was: dict[str, list[str]] = {}
    for oid, og in old.items():
        for f in og:
            was.setdefault(f, []).append(oid)
    pairs = []
    for i, g in enumerate(new):
        shared: dict[str, int] = {}  # only old groups with a face in common: groups × groups is slow with thousands
        for f in g:
            for oid in was.get(f, ()):
                shared[oid] = shared.get(oid, 0) + 1
        for oid, both in shared.items():
            j = both / (len(g) + len(old[oid]) - both)
            if j >= min_jaccard:
                pairs.append((j, i, oid))
    out: list[str | None] = [None] * len(new)
    used: set[str] = set()
    for _j, i, oid in sorted(pairs, key=lambda x: (-x[0], x[1], x[2])):
        if out[i] is None and oid not in used:
            out[i] = oid
            used.add(oid)
    return [x if x is not None else new_id() for x in out]


def fold_small(counts: dict[str, int], minimum: int = MIN_GROUP) -> tuple[list[str], list[str]]:
    """Groups with fewer than ``minimum`` faces go to 「其他臉孔」 (FACE-CLU-004)."""
    shown = [k for k, n in counts.items() if n >= minimum]
    return shown, [k for k, n in counts.items() if n < minimum]


def _cos(a: Sequence[float], b: Sequence[float]) -> float:
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(x * x for x in b))
    return sum(x * y for x, y in zip(a, b, strict=True)) / (na * nb) if na and nb else 0.0


def merge_suggestions(
    protos: Mapping[str, Sequence[Sequence[float]]], tau: float = THRESHOLDS["merge"]
) -> list[tuple[str, str, float]]:
    """Person pairs whose prototypes come within ``tau`` — listed for a person, never merged (FACE-MGT-003)."""
    ids = sorted(protos)
    out = []
    for i, a in enumerate(ids):
        for b in ids[i + 1 :]:
            best = max((_cos(x, y) for x in protos[a] for y in protos[b]), default=0.0)
            if best >= tau:
                out.append((a, b, round(best, 6)))
    return out


HARD_MIN_SIDE = 60.0  # px: ADR-0035, 68 candidates judged on the reference library
HARD_BLUR = 50.0  # variance of the Laplacian of the aligned crop (40 -> 50: FACE-FIND-021)
CANDIDATE_SURE = THRESHOLDS["candidate_sure"]


def sure_candidate(score: float, t: Mapping[str, float] = THRESHOLDS) -> bool:
    return score >= t["candidate_sure"]


def faint_candidate(score: float, t: Mapping[str, float] = THRESHOLDS) -> bool:
    """Under 0.55: shown as 「不太像」, after the likelier ones (FACE-FIND-028)."""
    return score < t["candidate_unconfirmed"]


def candidate_order(rows: Iterable[tuple[str, float, bool]], t: Mapping[str, float] = THRESHOLDS) -> list[str]:
    """(face, score, clear) → the order the candidates are shown: likely, then faint, then hard to judge; best first."""
    return [f for f, s, clear in sorted(rows, key=lambda r: (not r[2], faint_candidate(r[1], t), -r[1], r[0]))]


def hard_to_judge(min_side: float | None, blur: float | None) -> bool:
    """Too small or too soft for a person to say who it is (ADR-0035). The tier says nothing here: it also drops
    turned heads, which people recognise fine."""
    return (min_side is not None and min_side < HARD_MIN_SIDE) or (blur is not None and blur < HARD_BLUR)


TYPICAL_SHORTLIST = 5


def typical_face(
    vecs: Mapping[str, Sequence[float]], clear: Mapping[str, bool], sharp: Mapping[str, float] | None = None
) -> str | None:
    """The face that looks most like the group: of the clear ones closest to the centroid (FACE-UI-017), the
    sharpest of the first five (FACE-UI-018); when none is clear, the closest of all."""
    if not vecs:
        return None
    n = len(next(iter(vecs.values())))
    cen = [sum(v[i] for v in vecs.values()) for i in range(n)]

    def cos(v: Sequence[float]) -> float:
        nv = math.sqrt(sum(x * x for x in v)) or 1.0
        return sum(a * b for a, b in zip(v, cen, strict=True)) / nv

    return typical_of({f: cos(v) for f, v in vecs.items()}, clear, sharp)


def typical_of(
    cos: Mapping[str, float], clear: Mapping[str, bool], sharp: Mapping[str, float] | None = None
) -> str | None:
    """``typical_face`` from each face's cosine to the centroid of its group."""
    if not cos:
        return None
    pool = [f for f in cos if clear.get(f)] or list(cos)
    near = sorted(sorted(pool), key=lambda f: -cos[f])[:TYPICAL_SHORTLIST]
    if not sharp:
        return near[0]
    return max(near, key=lambda f: sharp.get(f, 0.0))


MERGE_MIN_GROUP = 3


def cohesive_merges(
    groups: Mapping[str, Sequence[Sequence[float]]],
    tau: float = THRESHOLDS["merge"],
    ratio: float = THRESHOLDS["merge_ratio"],
    min_group: int = MERGE_MIN_GROUP,
) -> list[tuple[str, str, float]]:
    """Pairs of groups worth a 「可能是同一人？」 card (ADR-0033): centroids within ``tau`` and the two groups about
    as alike across as each is inside. Vectors are unit length; only per-group sums and counts are needed:
    cross-mean = Σa·Σb / (na·nb), intra-mean = (|Σa|² - na) / (na(na-1)). Best ratio first; never merges."""
    stats = {}
    for g, vs in groups.items():
        n = len(vs)
        if n < min_group:
            continue
        s = [sum(col) for col in zip(*vs, strict=True)]
        sq = sum(x * x for x in s)
        stats[g] = (s, n, math.sqrt(sq), (sq - n) / (n * (n - 1)))
    out = []
    ids = sorted(stats)
    for i, a in enumerate(ids):
        sa, na, la, ia = stats[a]
        for b in ids[i + 1 :]:
            sb, nb, lb, ib = stats[b]
            dot = sum(x * y for x, y in zip(sa, sb, strict=True))
            if not la or not lb or dot / (la * lb) < tau:
                continue
            inner = min(ia, ib)
            r = (dot / (na * nb)) / inner if inner > 0 else 0.0
            if r >= ratio:
                out.append((a, b, round(r, 6)))
    return sorted(out, key=lambda x: (-x[2], x[0], x[1]))


def folder_name(name: str) -> str:
    """A person's name as one safe path segment for ``{person}`` (FACE-MGT-005; CORE-TPL rules)."""
    # put into a template: every character is one a template may hold, and none of it is a variable
    seg = sanitize_segment(without_hidden(name).replace("{", "（").replace("}", "）"))
    return seg if seg not in ("", ".", "..") else "_"


# ---- find this person (07 §2.5) ------------------------------------------------
def find_tiers(
    faces: dict[str, tuple[str, float]], t: dict[str, float] = THRESHOLDS, small: set[str] | None = None
) -> dict[str, list[tuple[str, float]]]:
    """``faces``: face → (asset, best cosine to any reference). An asset scores its best face; 「確定」 ≥ find_high,
    「可能」 ≥ find_low. A small face (ADR-0036) is never 「確定」 on its own."""
    return {k: [(a, s) for a, s, _f in v] for k, v in find_faces(faces, t, small).items()}


def find_faces(
    faces: dict[str, tuple[str, float]],
    t: dict[str, float] = THRESHOLDS,
    small: set[str] | None = None,
    yes: set[str] | None = None,
    theirs: set[str] | None = None,
    rival: set[str] | None = None,
) -> dict[str, list[tuple[str, float, str]]]:
    """``find_tiers`` with the face that gave each photo its score: (asset, score, face) (FACE-FIND-032).
    ``yes``: faces a person confirmed, 「確定」 whatever their score or size. ``theirs``: faces already assigned to
    the person, 「確定」 too from ``find_low``, else 「可能」 (FACE-FIND-036, 037, 038). ``rival``: faces more like
    another group; like a small one, never 「確定」 on their own (FACE-FIND-050)."""
    small, theirs = (small or set()) | (rival or set()), theirs or set()
    said = (yes or set()) | {f for f in theirs if f in faces and faces[f][1] >= t["find_low"]}
    ok = {faces[f][0] for f in said if f in faces}
    keep = {faces[f][0] for f in theirs if f in faces}
    best: dict[str, tuple[float, str]] = {}
    sure: dict[str, tuple[float, str]] = {}
    for fid, (asset, s) in faces.items():
        for won, counts in ((best, True), (sure, fid not in small or fid in said)):
            if counts and (asset not in won or (-s, fid) < (-won[asset][0], won[asset][1])):
                won[asset] = (s, fid)
    high = {a: w for a, w in sure.items() if w[0] >= t["find_high"] or a in ok}
    maybe = {a: w for a, w in best.items() if a not in high and (w[0] >= t["find_low"] or a in keep)}
    return {
        k: sorted(((a, s, f) for a, (s, f) in d.items()), key=lambda x: (-x[1], x[0]))
        for k, d in (("sure", high), ("maybe", maybe))
    }


REFERENCE_CAP = 24
SEEDS = ("cluster", "find")


def candidate_references(
    rows: Iterable[tuple[str, str, str | None, str | None]], cap: int | None = REFERENCE_CAP
) -> list[str]:
    """``rows``: (face, kind, method, method of the assignment it replaced), newest first. The confirmed faces, then the
    seed: what the grouping gave (``cluster``) or a person saved from a list of results (``find``, ADR-0084), also when
    a ``merge`` brought it here; at most ``cap``, None for all (ADR-0038). Online auto-assignments are never
    references: that is the snowball FACE-FIND-003 keeps out."""
    rows = list(rows)
    confirmed = [f for f, kind, _m, _p in rows if kind == "confirmed"]
    seed = [f for f, kind, m, prev in rows if kind == "auto" and (m in SEEDS or (m == "merge" and prev in SEEDS))]
    return (confirmed + seed)[:cap]


def replay(rows: Iterable[tuple[str, str | None, str, bool]]) -> tuple[str | None, dict[str, str | None]]:
    """One face's assignments, oldest first, (id, person, kind, ended), as if they had been all there ever was: the one
    that stands, and for each the one it replaced. Taking a decision back is leaving it out here, so the others keep
    their meaning in whatever order they are taken back (FACE-MGT-018). A 「不是」 (``rejected``) ends an assignment
    to that person and no other. ``ended``: closed by a grouping, not by a decision; it is not brought back."""
    now: tuple[str, str | None] | None = None
    replaced: dict[str, str | None] = {}
    for rid, person, kind, ended in rows:
        if kind == "rejected":
            hit = now is not None and now[1] == person
            replaced[rid] = now[0] if hit and now is not None else None
            now = None if hit else now
        else:
            replaced[rid] = now[0] if now is not None else None
            now = None if ended else (rid, person)
    return (now[0] if now is not None else None), replaced


def reference_faces(assignments: Iterable[tuple[str, str]]) -> list[str]:
    """Only faces a person confirmed grow the reference set; automatic ones never do (no drift; FACE-FIND-003)."""
    return [f for f, kind in assignments if kind == "confirmed"]


def chinese_whispers(
    nodes: Sequence[str],
    edges: dict[tuple[str, str], float],
    seed: int = 0,
    iterations: int = 20,
    min_weight: float = THRESHOLDS["suggest"],
) -> list[set[str]]:
    """Graph clustering for pools too large for HDBSCAN (07 §2.3, > 50k faces): each node repeatedly takes the
    label with the highest summed edge weight among its neighbours. Edges below ``min_weight`` are ignored so weak
    bridges do not chain two people together. Deterministic for a given ``seed``."""
    nbrs: dict[str, dict[str, float]] = {n: {} for n in nodes}
    for (a, b), w in edges.items():
        if w >= min_weight and a in nbrs and b in nbrs:
            nbrs[a][b] = max(w, nbrs[a].get(b, 0.0))
            nbrs[b][a] = max(w, nbrs[b].get(a, 0.0))
    names = sorted(nbrs)
    at = {n: i for i, n in enumerate(names)}
    label = whisper(
        len(names), lambda i: ([at[m] for m in nbrs[names[i]]], list(nbrs[names[i]].values())), seed, iterations
    )
    groups: dict[int, set[str]] = {}
    for i, lab in enumerate(label):
        groups.setdefault(lab, set()).add(names[i])
    return sorted(groups.values(), key=lambda g: sorted(g)[0])


def whisper(
    n: int, neighbours: Callable[[int], tuple[list[int], list[float]]], seed: int = 0, iterations: int = 20
) -> list[int]:
    """The vote of ``chinese_whispers`` over nodes 0..n-1, a label for each; a tie goes to the smallest label."""
    import random

    label = list(range(n))
    order = list(range(n))
    rnd = random.Random(seed)  # noqa: S311 - deterministic ordering, not security
    for _ in range(iterations):
        rnd.shuffle(order)
        changed = False
        for i in order:
            near, weights = neighbours(i)
            if not near:
                continue
            votes: dict[int, float] = {}
            for m, w in zip(near, weights, strict=True):
                votes[label[m]] = votes.get(label[m], 0.0) + w
            top = max(votes.values())
            best = min(k for k, v in votes.items() if v == top)
            if best != label[i]:
                label[i], changed = best, True
        if not changed:
            break
    return label


CANDIDATE_MIN = THRESHOLDS["candidate"]
CANDIDATE_MIN_UNCONFIRMED = THRESHOLDS["candidate_unconfirmed"]
CANDIDATE_MIN_SMALL = THRESHOLDS["candidate_small"]


def candidate_floor(*, confirmed: bool, t: Mapping[str, float] = THRESHOLDS) -> float:
    return t["candidate"] if confirmed else t["candidate_unconfirmed"]


def person_candidates(
    pid: str,
    scores: dict[str, float],
    facts: dict[str, tuple[str, str | None, str]],
    rejected: set[str],
    low: float = THRESHOLDS["find_low"],
    margins: Mapping[str, float] | None = None,
    small: set[str] | None = None,
    named: bool = True,
    seed_only: set[str] | None = None,
    t: Mapping[str, float] = THRESHOLDS,
) -> list[tuple[str, float]]:
    """Faces that might be ``pid``, best first. ``facts``: face → (asset, person, state), the person's own faces
    included. Left out: faces already theirs, ones said not to be them, ones in a photo they are already in (one
    person, one face per photo), and ones someone confirmed as another person. Unnamed groups are still offered.
    ``margins``: likeness to this person minus likeness to the closest other group; a face at or under 0 looks
    more like someone else and is left out (ADR-0034)."""
    theirs = {a for a, p, s in facts.values() if p == pid and s in ("auto", "confirmed")}
    out = []
    for fid, s in scores.items():
        if fid not in facts or s < low or fid in rejected:
            continue
        asset, p, state = facts[fid]
        if p == pid or asset in theirs or (p is not None and state == "confirmed"):
            continue
        if margins is not None and margins.get(fid, 1.0) <= 0:
            continue
        if small and fid in small and (not named or s < t["candidate_small"]):  # ADR-0036
            continue
        if seed_only and fid in seed_only and s < t["candidate_unconfirmed"]:  # only through the seed (ADR-0038)
            continue
        out.append((fid, s))
    return sorted(out, key=lambda x: (-x[1], x[0]))
