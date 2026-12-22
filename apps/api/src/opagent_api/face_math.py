"""Matrix forms of the face arithmetic in ``opagent_core.faces`` (07 §2.3–§2.5) for large libraries.

Pure: numpy arrays in, plain results out. No database, no file, nothing kept between calls. Each function gives the
result of the exact rule it stands in for (FACE-PERF-004, 005, 006, 008). Rows are unit vectors, one per face.
"""

from __future__ import annotations

from typing import Any

import numpy as np
from opagent_core import faces as F

CELLS = 32_000_000  # similarities held at a time: 128 MB


def _block(n: int) -> int:
    return max(1, CELLS // max(n, 1))


def unit_rows(x: Any) -> Any:
    """Each row at length 1; a zero row stays zero."""
    norm = np.linalg.norm(x, axis=-1, keepdims=True)
    return x / np.where(norm == 0, 1, norm)


def best_cosine(x: Any, refs: Any, floor: float) -> tuple[Any, Any]:
    """(rows, cosine) of the rows of ``x`` at least ``floor`` alike to their closest row of ``refs``. The float32
    product only chooses; the cosine compared with the floor is computed in float64."""
    sims = unit_rows(x) @ unit_rows(refs).T
    who = sims.argmax(1)
    rows = np.flatnonzero(sims[np.arange(len(x)), who] >= floor - 1e-4)
    a, b = unit_rows(x[rows].astype(np.float64)), unit_rows(refs[who[rows]].astype(np.float64))
    cos = np.einsum("ij,ij->i", a, b)
    keep = cos >= floor
    return rows[keep], cos[keep]


def others_alike(x: Any) -> list[float | None]:
    """For each row, the cosine to the most alike other row; None for a row alone."""
    if len(x) < 2:
        return [None] * len(x)
    v = unit_rows(np.asarray(x, dtype=np.float64))
    out: list[float | None] = []
    size = max(1, _block(len(v)) // 16)  # 16 MB of similarities at a time, not all the pairs
    for at in range(0, len(v), size):
        sims = v[at : at + size] @ v.T
        sims[np.arange(len(sims)), np.arange(at, at + len(sims))] = -1.0
        out += [round(float(s), 4) for s in sims.max(1)]
    return out


def each_cosine(x: Any, refs: Any, floor: float) -> tuple[Any, Any]:
    """(rows, their cosine to every row of ``refs``) of the rows at least ``floor`` alike to one of them. As
    ``best_cosine``: float32 chooses, float64 answers."""
    near = (unit_rows(x) @ unit_rows(refs).T).max(1)
    rows = np.flatnonzero(near >= floor - 1e-4)
    cos = unit_rows(x[rows].astype(np.float64)) @ unit_rows(refs.astype(np.float64)).T
    keep = cos.max(1) >= floor if len(rows) else np.zeros(0, dtype=bool)
    return rows[keep], cos[keep]


def one_per_photo(
    x: Any, groups: list[list[int]], photo: Any, said: Any, min_size: int = F.MIN_GROUP
) -> tuple[list[list[int]], list[int]]:
    """(the groups with one face of each photo, the rows left out). A person is in a photo once: of two faces in one
    group the one most like the group's centre stays (FACE-CLU-014), and every one a person confirmed (``said``). A
    group with fewer than ``min_size`` left is none."""
    kept: list[list[int]] = []
    out: list[int] = []
    for g in groups:
        rows = np.asarray(g)
        photos, times = np.unique(photo[rows], return_counts=True)
        if len(photos) < len(rows):
            centre = np.zeros(x.shape[1])
            for at in range(0, len(rows), 8192):
                centre += x[rows[at : at + 8192]].sum(0, dtype=np.float64)
            twice = rows[np.isin(photo[rows], photos[times > 1])]
            cos = unit_rows(x[twice].astype(np.float64)) @ centre
            order = np.lexsort((twice, -cos, ~said[twice], photo[twice]))
            twice = twice[order]
            first = np.r_[True, photo[twice][1:] != photo[twice][:-1]]
            rows = rows[~np.isin(rows, twice[~first & ~said[twice]])]
        if len(rows) >= min_size:
            kept.append(rows.tolist())
            out += np.setdiff1d(g, rows).tolist()
        else:
            out += g
    return kept, sorted(out)


def spanning_tree(x: Any) -> tuple[Any, Any]:
    """The n-1 edges of the Euclidean minimum spanning tree and their lengths (Borůvka: every round, each component
    takes its closest outside row). A row's best answer stands until that row joins the component, and is an upper
    bound afterwards, so only rows that could still beat their component's best are compared again."""
    n = len(x)
    label = np.arange(n)
    near, bound = np.full(n, -1), np.full(n, np.inf, dtype=np.float32)
    sq = np.einsum("ij,ij->i", x, x)
    edges: list[Any] = []
    while (parts := int(label.max()) + 1) > 1:
        order = np.argsort(label, kind="stable")
        start = np.searchsorted(label[order], np.arange(parts + 1))
        cols, cols_sq = x[order], sq[order]
        known = (near >= 0) & (label[near] != label)
        best = np.full(parts, -np.inf, dtype=np.float32)
        np.maximum.at(best, label[known], bound[known])
        todo = np.flatnonzero(~known)
        todo = todo[np.argsort(-bound[todo], kind="stable")]  # the likeliest first: they raise the bar for the rest
        size = _block(n)
        for at in range(0, len(todo), size):
            rows = todo[at : at + size]
            rows = rows[bound[rows] > best[label[rows]]]
            if not len(rows):
                continue
            # minus half the squared distance, less the row's own half: larger is closer
            score = x[rows] @ cols.T - cols_sq / 2
            for r, p in enumerate(label[rows]):
                score[r, start[p] : start[p + 1]] = -np.inf
            pick = score.argmax(1)
            near[rows] = order[pick]
            bound[rows] = score[np.arange(len(rows)), pick] - sq[rows] / 2
            np.maximum.at(best, label[rows], bound[rows])
        known = (near >= 0) & (label[near] != label)
        rows = np.flatnonzero(known)
        # one edge per component; ties by the pair itself, the same seen from both ends, so no cycle forms
        lo, hi = np.minimum(rows, near[rows]), np.maximum(rows, near[rows])
        rank = np.lexsort((hi, lo, -bound[rows], label[rows]))
        first = rank[np.unique(label[rows][rank], return_index=True)[1]]
        parent = np.arange(parts)

        def root(p: int, parent: Any = parent) -> int:
            while parent[p] != p:
                parent[p] = parent[parent[p]]
                p = int(parent[p])
            return p

        for a, b in zip(rows[first], near[rows[first]], strict=True):
            ra, rb = root(int(label[a])), root(int(label[b]))
            if ra != rb:
                parent[ra] = rb
                edges.append((a, b))
        label = np.unique([root(int(p)) for p in range(parts)], return_inverse=True)[1][label]
    e = np.array(edges, dtype=np.int64).reshape(-1, 2)
    return e, np.linalg.norm(x[e[:, 0]].astype(np.float64) - x[e[:, 1]], axis=1)


def density_labels(x: Any, min_size: int = F.MIN_GROUP) -> Any:
    """HDBSCAN(min_cluster_size=min_size, min_samples=2) labels, -1 for noise. With min_samples=2 the core distance is
    the distance to the closest other row, never more than any distance from that row, so mutual reachability is the
    plain distance and its minimum spanning tree is all HDBSCAN needs. scikit-learn builds that tree one row at a
    time: 136 s for 16,000 faces, four times that for twice the faces."""
    from scipy.sparse import coo_array
    from sklearn.cluster import HDBSCAN

    n = len(x)
    e, d = spanning_tree(x)
    e = e.astype(np.int32)  # the index type scikit-learn's compiled part takes
    d = np.maximum(d, 1e-9)  # a stored zero would read as "no edge"
    both = coo_array((np.r_[d, d], (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), shape=(n, n)).tocsr()
    return HDBSCAN(min_cluster_size=min_size, min_samples=1, metric="precomputed", copy=True).fit_predict(both)


def linked(x: Any, floor: float = F.THRESHOLDS["find_low"]) -> Any:
    """A label for each row; two rows share one when a chain of rows at least ``floor`` alike joins them."""
    from scipy.sparse import coo_array
    from scipy.sparse.csgraph import connected_components

    if len(x) < 2:
        return np.zeros(len(x), dtype=int)
    # joined at ``floor`` or not is the same in the spanning tree as among all pairs, millions for one person
    e, _d = spanning_tree(x)
    e = e[np.einsum("ij,ij->i", x[e[:, 0]], x[e[:, 1]]) >= floor]
    graph = coo_array((np.ones(len(e), dtype=bool), (e[:, 0], e[:, 1])), shape=(len(x), len(x)))
    return connected_components(graph, directed=False)[1]


def with_most(x: Any, floor: float = F.THRESHOLDS["find_low"]) -> list[bool]:
    """Whether each reference is of the person more than half of them are of. Without such a half, as of two unlike each
    other, none is singled out (FACE-FIND-048)."""
    label = linked(unit_rows(np.asarray(x, dtype=np.float32)), floor)
    sizes = np.bincount(label, minlength=1)
    return [True] * len(x) if sizes.max() * 2 <= len(x) else (label == sizes.argmax()).tolist()


def two_people(
    x: Any, refs: list[int], floor: float = F.THRESHOLDS["find_low"], min_size: int = F.MIN_GROUP
) -> Any | None:
    """A label for each row when these faces are clearly of more than one person, None when not (FACE-FIND-047): the
    reference rows are not all linked, and each row goes with its closest; or there are two groups of ``min_size`` and
    more with no link between them, the strays being -1."""
    v = unit_rows(np.asarray(x, dtype=np.float32))
    if len(refs) > 1 and (of := linked(v[refs], floor)).max() > 0:
        return of[np.concatenate([(v[at : at + 8192] @ v[refs].T).argmax(1) for at in range(0, len(v), 8192)])]
    label = linked(v, floor)
    large = np.flatnonzero(np.bincount(label, minlength=1) >= min_size)
    return np.where(np.isin(label, large), label, -1) if len(large) > 1 else None


def someone_else(
    x: Any, own: Any, refs: Any, floor: float = F.THRESHOLDS["find_low"], min_size: int = F.MIN_GROUP
) -> Any | None:
    """Faces about to join a person: a label for each row, 0 for the person's (``own``) and those a chain of alike ones
    joins to them, others from 1, -1 for strays; None when there is nothing to ask (FACE-FIND-049). There is when none
    of the new rows joins the person, when ``min_size`` or more alike ones do not, or a reference does not."""
    piece = linked(unit_rows(np.asarray(x, dtype=np.float32)), floor)
    far = ~np.isin(piece, piece[own])
    if own.all() or not far.any():
        return None
    parts, sizes = np.unique(piece[far], return_counts=True)
    ask = parts[(sizes >= min_size) | np.isin(parts, piece[far & refs])]
    if not len(ask):
        if not far[~own].all():
            return None
        ask = parts[np.argsort(-sizes, kind="stable")][:3]  # each like nobody: a few to look at
    out = np.where(far, -1, 0)
    for k, p in enumerate(ask.tolist(), 1):
        out[piece == p] = k
    return out


def close_groups(x: Any, labels: Any, floor: float = F.THRESHOLDS["find_low"], min_size: int = F.MIN_GROUP) -> Any:
    """Groups cut where nothing at least ``floor`` alike joins them; parts under ``min_size`` become noise (-1).
    Density is relative: with few faces it put one 0.2 alike to everybody into someone's group, and joined two people
    (FACE-CLU-013). A chain of small changes, one person ageing, stays whole."""
    out = np.full(len(x), -1)
    made = 0
    for lab in np.unique(labels[labels >= 0]):
        rows = np.flatnonzero(labels == lab)
        piece = linked(x[rows], floor)
        for k in range(int(piece.max()) + 1):
            if (own := rows[piece == k]).size >= min_size:
                out[own] = made
                made += 1
    return out


def whisper_groups(x: Any, k: int = 32, floor: float = F.THRESHOLDS["suggest"]) -> list[list[int]]:
    """Chinese Whispers on the graph of each row's ``k`` closest rows. Edges under ``floor`` carry no vote, so they
    are left out before ranking and most rows have few to rank."""
    from scipy.sparse import csr_array

    n = len(x)
    rows, cols, weights = [], [], []
    size = _block(n)
    for at in range(0, n, size):
        sims = x[at : at + size] @ x.T
        sims[np.arange(len(sims)), np.arange(at, at + len(sims))] = -1  # itself
        cells = np.flatnonzero(sims >= floor)
        r, c = np.divmod(cells, n)
        w = sims.reshape(-1)[cells]
        rank = np.lexsort((-w, r))
        r, c, w = r[rank], c[rank], w[rank]
        top = np.arange(len(r)) - np.searchsorted(r, r) < k
        rows.append((r[top] + at).astype(np.int32))
        cols.append(c[top].astype(np.int32))
        weights.append(w[top])
    g = csr_array((np.concatenate(weights), (np.concatenate(rows), np.concatenate(cols))), shape=(n, n))
    g = g.maximum(g.T).tocsr()
    g.sort_indices()

    def neighbours(i: int) -> tuple[list[int], list[float]]:
        s = slice(g.indptr[i], g.indptr[i + 1])
        return g.indices[s].tolist(), g.data[s].tolist()

    label = np.array(F.whisper(n, neighbours, seed=0))
    order = np.argsort(label, kind="stable")
    return [part.tolist() for part in np.split(order, np.flatnonzero(np.diff(label[order])) + 1)] if n else []


def cohesive_pairs(
    ids: list[str],
    sums: Any,
    counts: Any,
    tau: float = F.THRESHOLDS["merge"],
    ratio: float = F.THRESHOLDS["merge_ratio"],
    min_group: int = F.MERGE_MIN_GROUP,
) -> list[tuple[str, str, float]]:
    """``F.cohesive_merges`` from each group's vector sum and face count."""
    keep = np.flatnonzero(np.asarray(counts) >= min_group)
    if not len(keep):
        return []
    keep = keep[np.argsort(np.array(ids, dtype=object)[keep])]
    names = [ids[i] for i in keep]
    s, n = np.asarray(sums, dtype=np.float64)[keep], np.asarray(counts, dtype=np.float64)[keep]
    sq = np.einsum("ij,ij->i", s, s)
    length = np.sqrt(sq)
    intra = (sq - n) / (n * (n - 1))
    out = []
    size = _block(len(names))
    for at in range(0, len(names), size):
        b = slice(at, at + size)
        dot = s[b] @ s.T
        with np.errstate(divide="ignore", invalid="ignore"):
            inner = np.minimum(intra[b, None], intra)
            r = np.where(inner > 0, dot / (n[b, None] * n) / inner, 0.0)
            ok = (dot / (length[b, None] * length) >= tau) & (r >= ratio)
        for i, j in zip(*np.nonzero(ok), strict=True):
            if at + i < j:
                out.append((names[at + i], names[j], round(float(r[i, j]), 6)))
    return sorted(out, key=lambda x: (-x[2], x[0], x[1]))


def rival_margins(x: Any, own: Any, mine: Any, sums: Any, counts: Any) -> Any:
    """ADR-0034 for each row: cosine to ``mine`` minus cosine to the closest other group's centroid. ``own`` is the
    row's own group (-1: none), whose centroid is taken without the row; a group of one has no centroid then."""
    v = unit_rows(np.asarray(x, dtype=np.float64))
    if not len(sums):
        return np.ones(len(v))
    s = np.asarray(sums, dtype=np.float64)
    sims = v @ unit_rows(s).T
    has = np.flatnonzero(own >= 0)
    g = own[has]
    without = np.einsum("ij,ij->i", unit_rows(s[g] - v[has]), v[has])
    sims[has, g] = np.where(np.asarray(counts)[g] < 2, -1.0, without)
    return v @ mine - np.maximum(sims.max(1), -1.0)
