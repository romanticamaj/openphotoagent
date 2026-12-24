"""Matrix forms of the face arithmetic in ``opagent_core.faces`` (07 §2.3–§2.5) for large libraries.

Pure: numpy arrays in, plain results out. No database, no file, nothing kept between calls. Each function gives the
result of the exact rule it stands in for (FACE-PERF-004, 005, 006, 008). Rows are unit vectors, one per face.
"""

from __future__ import annotations

from collections.abc import Sequence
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


def linked(x: Any, floor: float = F.THRESHOLDS["find_low"]) -> Any:
    """A label for each row; two rows share one when a chain of rows at least ``floor`` alike joins them."""
    if len(x) < 2:  # the usual search, one photo: without the seconds a cold scipy takes to load (FACE-PERF-015)
        return np.zeros(len(x), dtype=int)
    from scipy.sparse import coo_array
    from scipy.sparse.csgraph import connected_components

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


def _closest(sims: Any, k: int, floor: float) -> tuple[Any, Any]:
    """The ``k`` largest of one row's similarities from ``floor`` up, equals by position."""
    at = np.flatnonzero(sims >= floor)
    w = sims[at]
    if len(at) > k:
        least = np.partition(w, len(w) - k)[len(w) - k]
        above, equal = np.flatnonzero(w > least), np.flatnonzero(w == least)
        keep = np.sort(np.r_[above, equal[: k - len(above)]])
        at, w = at[keep], w[keep]
    return at, w


def whisper_groups(
    x: Any, k: int = 32, floor: float = F.THRESHOLDS["suggest"], order: Any | None = None
) -> list[list[int]]:
    """Chinese Whispers on the graph of each row's ``k`` closest rows. Edges under ``floor`` carry no vote, so they
    are left out before ranking and most rows have few to rank. ``order``: the rows in the order they vote. They are
    compared in it as well: the last bits of a product depend on a row's place in the matrix and on the processor, and
    decided between equally alike faces (FACE-CLU-021)."""
    from scipy.sparse import csr_array

    n = len(x)
    if not n:
        return []
    turn = np.arange(n) if order is None else np.asarray(order)
    if order is not None:
        x = x[turn]
    cols, weights, count = [], [], np.zeros(n + 1, dtype=np.int64)
    size = _block(n)
    for at in range(0, n, size):
        sims = x[at : at + size] @ x.T
        sims[np.arange(len(sims)), np.arange(at, at + len(sims))] = -1  # itself
        for r, row in enumerate(sims, at):
            c, w = _closest(row, k, floor)
            cols.append(c.astype(np.int32))
            weights.append(w)
            count[r + 1] = len(c)
        del sims
    g = csr_array((np.concatenate(weights), np.concatenate(cols), np.cumsum(count)), shape=(n, n))
    g = g.maximum(g.T).tocsr()
    g.sort_indices()

    def neighbours(i: int) -> tuple[list[int], list[float]]:
        s = slice(g.indptr[i], g.indptr[i + 1])
        return g.indices[s].tolist(), g.data[s].tolist()

    label = np.array(F.whisper(n, neighbours, seed=0))
    by = np.argsort(label, kind="stable")
    return [turn[part].tolist() for part in np.split(by, np.flatnonzero(np.diff(label[by])) + 1)]


MEET = 50  # groups that share more than one photo in fifty of the smaller one's are two people


def join_groups(
    sums: Any, sizes: Any, seen: Any, floor: float, said: list[set[tuple[str, Any]]] | None = None
) -> list[list[int]]:
    """Groups that are one person put together, the most alike first (ADR-0086): the mean cosine over all pairs of
    their faces is at least ``floor`` and they hardly ever meet: photos with both, at most 2% of the smaller group's.
    ``seen``: which photos each group is in (sparse, groups × photos). ``said``: what people decided, for each group,
    as ("is", who) and ("not", who); groups that contradict each other stay apart. After a join sums, sizes and photo
    counts add up and the rule is asked again.

    Exact without a matrix of all pairs. The mean of a joined group with a third lies between the means of its two
    parts with it, so a group with nobody at ``floor`` at the start never has one: it is left out. For the others the
    closest partner is kept; when that partner is joined away its value stays as an upper bound, and the row is weighed
    again only if it comes up as the best of all."""
    total = len(sizes)
    s, n = np.array(sums, dtype=np.float64), np.array(sizes, dtype=np.float64)
    seen = seen.astype(np.int32).tocsr()
    photos = np.asarray(seen.sum(1), dtype=np.int64).reshape(-1)
    both = (seen @ seen.T).tocsr()
    marks = [set(m) for m in said] if said else [set[tuple[str, Any]]() for _ in range(total)]
    marked = np.array([bool(m) for m in marks], dtype=bool)

    def contradict(a: set[tuple[str, Any]], b: set[tuple[str, Any]]) -> bool:
        people = {who for kind, who in a | b if kind == "one"}
        return len(people) > 1 or any(
            (kind, other) in (("is", "not"), ("not", "is")) for kind, who in a for other, w2 in b if who == w2
        )

    members = [[i] for i in range(total)]
    meet: list[dict[int, int]] = []
    for i in range(total):
        span = slice(both.indptr[i], both.indptr[i + 1])
        row = dict(zip(both.indices[span].tolist(), both.data[span].tolist(), strict=True))
        row.pop(i, None)
        meet.append(row)
    del both

    def bar(i: int, row: Any) -> None:
        """Whom group ``i`` may not join."""
        if meet[i]:
            other = np.fromiter(meet[i].keys(), dtype=np.int64, count=len(meet[i]))
            times = np.fromiter(meet[i].values(), dtype=np.int64, count=len(meet[i]))
            row[other[times * MEET > np.minimum(photos[other], photos[i])]] = -np.inf
        if marked[i]:
            for j in np.flatnonzero(marked).tolist():
                if j != i and contradict(marks[i], marks[j]):
                    row[j] = -np.inf

    def weigh(i: int) -> Any:
        row = (s @ s[i]) / (n * n[i])
        row[~alive] = -np.inf
        row[i] = -np.inf
        bar(i, row)
        return row

    done: list[list[int]] = []
    alive = np.ones(total, dtype=bool)
    best, partner = np.full(total, -np.inf), np.zeros(total, dtype=np.int64)
    size = max(1, _block(total) // 4)
    for at in range(0, total, size):
        rows = (s[at : at + size] @ s.T) / (n[at : at + size, None] * n)
        rows[np.arange(len(rows)), np.arange(at, at + len(rows))] = -np.inf
        alive[at : at + size] = rows.max(1, initial=-np.inf) >= floor
        for i in (np.flatnonzero(alive[at : at + size]) + at).tolist():
            bar(i, rows[i - at])
        partner[at : at + size] = rows.argmax(1)
        best[at : at + size] = rows[np.arange(len(rows)), partner[at : at + size]]
    fresh = np.ones(total, dtype=bool)
    best[~alive] = -np.inf
    while True:
        if alive.sum() < len(alive) * 0.7 or (not alive.all() and len(alive) < 512):  # let the finished ones go
            keep = np.flatnonzero(alive)
            to = np.full(len(alive), -1)
            to[keep] = np.arange(len(keep))
            done += [members[i] for i in np.flatnonzero(~alive).tolist() if members[i]]
            members = [members[i] for i in keep.tolist()]
            marks = [marks[i] for i in keep.tolist()]
            meet = [{int(to[j]): c for j, c in meet[i].items() if to[j] >= 0} for i in keep.tolist()]
            s, n, photos, best, fresh, marked = (v[keep] for v in (s, n, photos, best, fresh, marked))
            partner = np.maximum(to[partner[keep]], 0)
            alive = np.ones(len(keep), dtype=bool)
        if not len(best) or best[i := int(best.argmax())] < floor:
            return done + [m for m in members if m]
        if not fresh[i]:
            row = weigh(i)
            partner[i] = row.argmax()
            best[i], fresh[i] = row[partner[i]], True
            continue
        a, b = sorted((i, int(partner[i])))
        s[a] += s[b]
        n[a] += n[b]
        photos[a] += photos[b]
        members[a] += members[b]
        marks[a] |= marks[b]
        marked[a] = bool(marks[a])
        members[b], marks[b], marked[b], alive[b], best[b] = [], set(), False, False, -np.inf
        meet[a].pop(b, None)
        for j, c in meet[b].items():
            meet[j].pop(b, None)
            if j != a:
                meet[a][j] = meet[j][a] = meet[a].get(j, 0) + c
        meet[b] = {}
        row = weigh(a)
        partner[a] = row.argmax()
        best[a], fresh[a] = row[partner[a]], True
        closer = alive & (row > best)
        closer[a] = False
        gone = alive & ((partner == a) | (partner == b)) & ~closer
        gone[a] = False
        fresh[gone] = False
        best[closer], partner[closer], fresh[closer] = row[closer], a, True


def closest(x: Any, refs: Any) -> Any:
    """For each row the cosine to the closest of ``refs``, a block at a time."""
    size = _block(len(refs))
    return np.concatenate([(x[at : at + size] @ refs.T).max(1) for at in range(0, len(x), size)])


def two_or_more(x: Any, photo: Any, groups: list[list[int]], join: float) -> list[int]:
    """Which of these groups are not the same person as some other of them: on average less than ``join`` alike, or
    together in more than one photo in ``MEET`` of the smaller one's (ADR-0086)."""
    if len(groups) < 2:
        return []
    mean = np.stack([x[g].mean(0, dtype=np.float64) for g in groups])
    where = [set(np.asarray(photo)[g].tolist()) for g in groups]
    apart = [
        any(
            j != i and (mean[i] @ mean[j] < join or len(a & b) * MEET > min(len(a), len(b)))
            for j, b in enumerate(where)
        )
        for i, a in enumerate(where)
    ]
    return [i for i, yes in enumerate(apart) if yes]


def group_people(
    x: Any,
    photo: Any,
    *,
    floor: float,
    join: float,
    confirmed: Any | None = None,
    owner: Any | None = None,
    rejected: Sequence[tuple[int, int]] = (),
    asked: Any | None = None,
    min_size: int = F.MIN_GROUP,
) -> tuple[list[list[int]], list[int]]:
    """(the people in these faces, the rows that are in no group), ADR-0086. First small groups of faces so alike that
    no two people share one, then those joined that are one person: a person changes too much for one strict group, and
    siblings are too alike for a loose one, but siblings meet in photos. Then one face per photo.

    ``photo``: which photo each row is of. ``confirmed``: who a person said it is, -1 for nobody. ``owner`` and
    ``rejected``: whose group the row is in now, and the (row, person) someone said no to. ``asked``: the rows this is
    about; the others only show who is in a photo together, so a small group of them alone joins nobody.
    The result does not depend on the order of the rows: they vote in an order taken from their own values."""
    from scipy.sparse import csr_array

    n = len(x)
    if n < min_size:
        return [], list(range(n))
    order = np.lexsort(tuple(x[:, c] for c in range(min(4, x.shape[1]))))
    rank = np.empty(n, dtype=np.int64)
    rank[order] = np.arange(n)
    parts = [sorted(g, key=rank.__getitem__) for g in whisper_groups(x, floor=floor, order=order) if len(g) > 1]
    if asked is not None:
        parts = [g for g in parts if asked[g].any()]
    parts.sort(key=lambda g: rank[g[0]])
    if not parts:
        return [], list(range(n))
    size = np.array([len(g) for g in parts])
    rows, of = np.concatenate([np.asarray(g) for g in parts]), np.repeat(np.arange(len(parts)), size)
    sums = np.zeros((len(parts), x.shape[1]))
    for i, g in enumerate(parts):
        for at in range(0, len(g), 8192):
            sums[i] += x[g[at : at + 8192]].sum(0, dtype=np.float64)
    where = np.unique(photo, return_inverse=True)[1]
    seen = csr_array((np.ones(n - (n - len(rows)), dtype=bool), (of, where[rows])), shape=(len(parts), where.max() + 1))
    said: list[set[tuple[str, Any]]] = [set() for _ in parts]
    group_of = np.full(n, -1)
    group_of[rows] = of
    if confirmed is not None:
        for r in np.flatnonzero((np.asarray(confirmed) >= 0) & (group_of >= 0)).tolist():
            said[group_of[r]].add(("one", int(confirmed[r])))
    no = {p for _r, p in rejected}
    if owner is not None and no:
        for r in np.flatnonzero(np.isin(owner, list(no)) & (group_of >= 0)).tolist():
            said[group_of[r]].add(("is", int(owner[r])))
        for r, p in rejected:
            if group_of[r] >= 0:
                said[group_of[r]].add(("not", int(p)))
    joined = [[r for i in g for r in parts[i]] for g in join_groups(sums, size, seen, join, said)]
    settled = np.zeros(n, dtype=bool) if confirmed is None else np.asarray(confirmed) >= 0
    kept, _alone = one_per_photo(x, [g for g in joined if len(g) >= min_size], photo, settled, min_size)
    left = np.ones(n, dtype=bool)
    for g in kept:
        left[g] = False
    return kept, np.flatnonzero(left).tolist()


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
