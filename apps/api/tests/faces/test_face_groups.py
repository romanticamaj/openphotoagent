"""Grouping by strict groups that are then joined (07 §2.3, ADR-0086; 09b FACE-CLU-015..020). The people here are made
to the numbers measured on a real family: two siblings 0.40 alike, each 0.46 to 0.50 alike to themselves from one
occasion to the next, and beside each other in some seventy photos."""

import tracemalloc
from datetime import UTC, datetime

import numpy as np
import pytest
import sqlalchemy
from opagent_api import face_math
from opagent_core.faces import THRESHOLDS
from opagent_testing.clock import FakeClock

from .test_faces_api import Faces, _library

D = 512
FLOOR, JOIN = THRESHOLDS["group_floor"], THRESHOLDS["group_join"]


def unit(x):
    return x / np.linalg.norm(x, axis=-1, keepdims=True)


@pytest.fixture
def f(embedded_pg, tmp_path):
    x = Faces(embedded_pg.dsn, tmp_path, clock=FakeClock(datetime(2026, 12, 22, tzinfo=UTC)))
    yield x
    x.eng.dispose()


def person(rng, base, days, per, own=0.48, day=0.72):
    """``days`` occasions of ``per`` faces: two faces of one occasion are ``day`` alike, of two occasions ``own``."""
    n = days * per
    occasion = np.repeat(unit(rng.standard_normal((days, D))), per, axis=0)
    noise = unit(rng.standard_normal((n, D)))
    return unit(np.sqrt(own) * base + np.sqrt(day - own) * occasion + np.sqrt(1 - day) * noise)


def siblings(rng, together=70, days=40, per=5):
    """(rows, photos, who): two children, ``together`` photos showing both, each alone in the others."""
    a = unit(rng.standard_normal(D))
    b = unit(rng.standard_normal(D))
    like = 0.40 / 0.48
    b = like * a + np.sqrt(1 - like**2) * unit(b - (b @ a) * a)
    x = np.r_[person(rng, a, days, per), person(rng, b, days, per)]
    n = days * per
    photo = np.arange(2 * n)
    photo[n : n + together] = photo[:together]
    return x, photo, np.repeat([0, 1], n)


def strangers(rng, n, first):
    return unit(rng.standard_normal((n, D))), np.arange(first, first + n), np.full(n, -1)


def group(x, photo, order=None, **kw):
    """The groups, as sets of the rows' original numbers."""
    order = np.arange(len(x)) if order is None else order
    kw = {"floor": FLOOR, "join": JOIN, **kw}
    parts, out = face_math.group_people(x[order].astype(np.float32), photo[order], **kw)
    assert sorted([i for p in parts for i in p] + out) == list(range(len(x)))
    return sorted((sorted(order[p].tolist()) for p in parts), key=lambda g: (-len(g), g))


def whole(groups, who, person):
    """How many of a person's faces are in their largest group, and how many of anyone else's are in it with them."""
    mine = [sum(who[i] == person for i in g) for g in groups]
    g = groups[int(np.argmax(mine))]
    return max(mine), sum(who[i] != person for i in g)


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-015")
def test_clu_015_siblings_who_meet_in_photos_stay_two_people():
    """回歸：HDBSCAN 把兩個長得像的手足併成一組 366 張；加入更多照片後，其中 264 張又不在任何組裡。"""
    rng = np.random.default_rng(1)
    x, photo, who = siblings(rng)
    between = np.median(x[who == 0] @ x[who == 1].T)
    assert 0.37 < between < 0.43  # as measured, and far over the 0.30 that joins groups
    found = group(x, photo)
    assert len(found) == 2 and [whole(found, who, p) for p in (0, 1)] == [(200, 0), (200, 0)]
    # and with a library around them: nobody drops out, nobody comes in
    y, p2, w2 = strangers(rng, 3000, 10_000)
    found = group(np.r_[x, y], np.r_[photo, p2])
    who = np.r_[who, w2]
    assert [whole(found, who, p) for p in (0, 1)] == [(200, 0), (200, 0)] and len(found) == 2


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-015")
def test_clu_015_it_is_the_photos_that_keep_them_apart():
    rng = np.random.default_rng(1)
    x, photo, who = siblings(rng, together=0)
    assert len(group(x, photo)) == 1  # nothing says they are two: one may be the other some years on
    x, photo, who = siblings(np.random.default_rng(1), together=3)  # a mirror, a wrong box: 1.5% of 200 photos
    (joined,) = group(x, photo)
    assert len(joined) == 397  # one person now, once in each photo


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-016")
def test_clu_016_someone_growing_up_stays_one_person():
    rng = np.random.default_rng(3)
    at, away = np.eye(D)[0], np.eye(D)[1]
    years = []
    for y in range(16):  # the first year and the last are 0.35 alike before any other difference
        turn = np.arccos(0.35) * y / 15
        years.append(person(rng, np.cos(turn) * at + np.sin(turn) * away, days=6, per=4, own=0.6, day=0.78))
    x = np.concatenate(years)
    assert np.median(x[:24] @ x[-24:].T) < THRESHOLDS["find_low"]  # a child and the adult are not alike
    y, p2, _w = strangers(rng, 500, 10_000)
    found = group(np.r_[x, y], np.r_[np.arange(len(x)), p2])
    assert found == [list(range(len(x)))]


@pytest.mark.property
@pytest.mark.tc("FACE-CLU-017")
@pytest.mark.parametrize("seed", range(3))
def test_clu_017_the_order_of_the_rows_does_not_matter(seed):
    rng = np.random.default_rng(seed)
    x, photo, _who = siblings(rng, together=20, days=15, per=4)
    y, p2, _w = strangers(rng, 200, 10_000)
    # and faces that change little by little with nowhere to cut: where the vote starts decides where the groups end
    turn = np.linspace(0, 2 * np.pi, 240, endpoint=False)
    ring = np.zeros((240, D))
    ring[:, 0], ring[:, 1] = np.cos(turn), np.sin(turn)
    x, photo = np.r_[x, y, ring], np.r_[photo, p2, np.arange(20_000, 20_240)]
    first = group(x, photo)
    for _ in range(3):
        assert group(x, photo, order=rng.permutation(len(x))) == first


class Rounded(np.ndarray):
    """A processor whose products differ in the last bits by where in the matrix a row is, as they really do: which
    kernel a row falls to depends on its place and on the CPU. It took a Windows runner of another make to show it."""

    def __matmul__(self, other):
        out = np.asarray(self) @ np.asarray(other)
        if out.ndim == 2 and out.dtype == np.float32:
            r, c = np.indices(out.shape)
            out = out + ((r * 7 + c * 3) % 5 - 2).astype(np.float32) * np.float32(6e-8)
        return out


@pytest.mark.property
@pytest.mark.tc("FACE-CLU-021")
@pytest.mark.parametrize("seed", range(3))
def test_clu_021_nor_does_the_processor_s_rounding(seed):
    """回歸：相似度相同的臉，因排在第幾列、用哪種 CPU 而分到不同的人（FACE-CLU-017 在 CI 失敗）。"""
    rng = np.random.default_rng(seed)
    y, p2, _w = strangers(rng, 60, 10_000)
    turn = np.linspace(0, 2 * np.pi, 240, endpoint=False)
    ring = np.zeros((240, D))
    ring[:, 0], ring[:, 1] = np.cos(turn), np.sin(turn)
    x, photo = np.r_[y, ring].astype(np.float32).view(Rounded), np.r_[p2, np.arange(20_000, 20_240)]
    first = group(x, photo)
    for _ in range(3):
        assert group(x, photo, order=rng.permutation(len(x))) == first


def slowly(sums, sizes, seen, floor, apart=()):
    """The rule itself: every pair weighed again after every join."""
    groups = [[i] for i in range(len(sizes))]
    s, n = [v.copy() for v in sums], list(sizes)
    photos = [int(r.sum()) for r in seen]
    meet = (seen.astype(int) @ seen.astype(int).T).tolist()
    while True:
        best = None
        for i in range(len(groups)):
            for j in range(i + 1, len(groups)):
                mean = float(s[i] @ s[j]) / (n[i] * n[j])
                if any((a in groups[i] and b in groups[j]) or (b in groups[i] and a in groups[j]) for a, b in apart):
                    continue
                if mean >= floor and meet[i][j] * 50 <= min(photos[i], photos[j]) and (best is None or mean > best[0]):
                    best = (mean, i, j)
        if best is None:
            return sorted(sorted(g) for g in groups)
        _m, i, j = best
        s[i], n[i], photos[i] = s[i] + s[j], n[i] + n[j], photos[i] + photos[j]
        groups[i] += groups[j]
        for k in range(len(groups)):
            meet[i][k] += meet[j][k]
            meet[k][i] = meet[i][k]
        for a in (groups, s, n, photos, meet):
            del a[j]
        for row in meet:
            del row[j]


@pytest.mark.property
@pytest.mark.tc("FACE-CLU-018")
@pytest.mark.parametrize("seed", range(12))
def test_clu_018_the_quick_way_joins_exactly_what_the_rule_joins(seed, monkeypatch):
    from scipy.sparse import csr_array

    rng = np.random.default_rng(seed)
    g = 45
    base = unit(rng.standard_normal((6, 24)))
    sizes = rng.integers(2, 90, g)
    v = unit(base[rng.integers(0, 6, g)] + 0.9 * unit(rng.standard_normal((g, 24))))
    sums = v * sizes[:, None] * rng.uniform(0.6, 0.95, (g, 1))
    seen = np.zeros((g, 400), dtype=bool)
    for i, n in enumerate(sizes):
        seen[i, rng.choice(400, n, replace=False)] = True
        if seed % 3:  # most of them never beside each other
            seen[i, rng.random(400) < 0.8] = False
    # some that would have become one person, and someone said they are not
    free = slowly(sums, sizes, seen, JOIN)
    together = [(m[0], m[-1]) for m in free if len(m) > 1]
    apart = [together[k] for k in rng.permutation(len(together))[: seed % 4]]
    said = [set() for _ in range(g)]
    for k, (a, b) in enumerate(apart):
        said[a].add(("is", k))
        said[b].add(("not", k))
    monkeypatch.setattr(face_math, "CELLS", 700)  # small blocks, and groups dropped as they go
    got = face_math.join_groups(sums, sizes, csr_array(seen), JOIN, said)
    want = slowly(sums, sizes, seen, JOIN, apart)
    assert sorted(sorted(x) for x in got) == want and 1 < len(want) < g
    assert (want != free) == bool(apart)


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-019")
def test_clu_019_what_people_said_keeps_groups_apart():
    rng = np.random.default_rng(5)
    x = person(rng, unit(rng.standard_normal(D)), days=2, per=6)
    photo = np.arange(12)
    assert len(group(x, photo)) == 1
    confirmed = np.full(12, -1)
    confirmed[0], confirmed[11] = 7, 8  # someone said who each is, and they are two people
    assert [len(g) for g in group(x, photo, confirmed=confirmed)] == [6, 6]
    confirmed[11] = 7
    assert len(group(x, photo, confirmed=confirmed)) == 1
    owner = np.where(np.arange(12) < 6, 3, -1)
    assert [len(g) for g in group(x, photo, owner=owner, rejected=[(11, 3)])] == [6, 6]  # 「不是」 this group's person
    assert len(group(x, photo, owner=owner, rejected=[(11, 4)])) == 1


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-013")
def test_clu_013_a_group_holds_no_face_that_is_like_nobody_in_it():
    """回歸：HDBSCAN 只看相對密度，臉很少時會把相似度 0.2 的陌生人放進別人的群組。"""
    axis = np.eye(8)
    one = [axis[0], 0.9 * axis[0] + 0.44 * axis[1], 0.9 * axis[0] + 0.44 * axis[2]]
    stranger = 0.2 * axis[0] + 0.98 * axis[3]
    two = [axis[4], 0.9 * axis[4] + 0.44 * axis[5], 0.9 * axis[4] + 0.44 * axis[6]]
    pair = [axis[7], 0.95 * axis[7] + 0.3 * axis[3]]  # alike, but too few for a group of their own
    x = unit(np.array([*one, stranger, *two, *pair]))
    assert group(x, np.arange(9)) == [[0, 1, 2], [4, 5, 6]]


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-013")
def test_clu_013_one_person_in_thousands_of_photos_does_not_fill_memory():
    """回歸（安全審查）：3,000 張同一人的臉有九百萬對相似，不能全部同時留在記憶體。"""
    rng = np.random.default_rng(3)
    x = person(rng, unit(rng.standard_normal(D)), days=1, per=3000, day=0.8).astype(np.float32)
    tracemalloc.start()
    parts, _out = face_math.group_people(x, np.arange(3000), floor=FLOOR, join=JOIN)
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert [len(p) for p in parts] == [3000]
    assert peak < face_math.CELLS * 4 * 2.5  # a block of similarities with its order; all pairs took 465 MB


@pytest.mark.integration
@pytest.mark.tc("FACE-CLU-020")
def test_clu_020_an_older_library_is_grouped_again_once(f):
    """升級後重新分組一次：沒有人決定過的才動。"""
    f.enable()
    rng = np.random.default_rng(1)
    x, photo, who = siblings(rng, together=12, days=6, per=5)
    ids = _library(f, people=(1, 2), per=30)
    faces = ids[1] + ids[2]
    named = _library(f, people=(9,), per=4)[9]
    pid = f.post(f"/faces/{named[0]}/name", {"name": "Mei"})["person_id"]
    f.post(f"/people/{pid}/review", {"yes": named[1:], "no": faces[:1]})
    with f.eng.begin() as c:  # two siblings, as an older version left them: one group, with a stray in it
        c.execute(
            sqlalchemy.text(
                "insert into person(id, workspace_id, origin, status, created_by) values"
                " ('old', 'default', 'cluster', 'unnamed', 'system')"
            )
        )
        c.execute(sqlalchemy.text("update face set person_id='old', state='auto' where id = any(:i)"), {"i": faces})
        for k in range(12):
            c.execute(
                sqlalchemy.text("update face set asset_id=(select asset_id from face where id=:a) where id=:b"),
                {"a": faces[k], "b": faces[30 + k]},
            )
        c.execute(
            sqlalchemy.text(
                "insert into face_cluster_run(id, workspace_id, algo, params) values"
                " ((select max(id) from face) || 'z', 'default', 'hdbscan', '{}')"
            )
        )
        c.execute(sqlalchemy.text("SET LOCAL ROLE opagent_bio"))
        stray = unit(rng.standard_normal(D))
        for k, i in enumerate(faces):
            v = stray if k == 59 else x[k]
            c.execute(
                sqlalchemy.text("update bio.face_embedding set vec=cast(:v as vector) where face_id=:i"),
                {"v": str(v.tolist()), "i": i},
            )

    def due():
        return f.client.post("/worker-api/v1/faces/cluster-due", json={"min_new": 200}, headers=f.ui).json()["ran"]

    before = f.sql("select face_id, person_id, kind from face_assignment where actor='user:local' order by 1, 3").all()
    assert due() is True and due() is False
    of = dict(f.sql("select id, person_id from face").all())
    a, b = {of[i] for i in faces[:30]}, {of[i] for i in faces[30:59]}
    assert len(a) == len(b) == 1 and a != b and None not in a | b
    assert "old" in a | b  # the larger keeps its id
    assert of[faces[59]] is None  # like nobody: in no group any more
    assert {of[i] for i in named} == {pid}
    after = f.sql("select face_id, person_id, kind from face_assignment where actor='user:local' order by 1, 3").all()
    assert after == before


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-050")
def test_find_050_a_face_more_like_someone_else_is_only_possible(f):
    """手足之間：像這個人，但更像另一組的臉，不能列為「確定」。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=8)
    f.post("/faces/cluster")
    p1, p2 = (f.sql("select person_id from face where id=:i", i=ids[k][0]).scalar() for k in (1, 2))
    f.post(f"/people/{p1}/name", {"name": "A"})
    new = [f.photo(f"2026/n/IMG_{k}_p1.jpg")[1][0] for k in range(2)]
    f.sql("update face set person_id=null, state='unassigned' where id = any(:i)", i=new)
    f.sql("delete from face_assignment where face_id = any(:i)", i=new)
    with f.eng.begin() as c:
        c.execute(sqlalchemy.text("SET LOCAL ROLE opagent_bio"))
        rows = c.execute(sqlalchemy.text("select face_id, vec::text from bio.face_embedding")).all()
        v = {r[0]: np.array([float(t) for t in r[1].strip("[]").split(",")]) for r in rows}
        one, two = (unit(sum(v[i] for i in ids[k])) for k in (1, 2))
        for i, mix in zip(new, (0.9 * one + 0.7 * two, 0.75 * one + 0.95 * two), strict=True):
            c.execute(
                sqlalchemy.text("update bio.face_embedding set vec=cast(:v as vector) where face_id=:i"),
                {"v": str(unit(mix).tolist()), "i": i},
            )
    out = f.post("/faces/find", {"person_id": p1})
    sure, maybe = ({h["face_id"]: h["score"] for h in out[k]} for k in ("sure", "maybe"))
    assert new[0] in sure and new[1] in maybe and maybe[new[1]] >= THRESHOLDS["find_high"]  # it is alike enough
    assert set(ids[1]) <= set(sure)
    f.post(f"/people/{p1}/review", {"yes": [new[1]], "no": []})
    assert new[1] in {h["face_id"] for h in f.post("/faces/find", {"person_id": p1})["sure"]}  # someone said so
    assert p2


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-051")
@pytest.mark.parametrize("meet", [True, False])
def test_find_051_a_sibling_does_not_bury_what_is_possible(f, meet):
    """實測搜尋弟妹時「可能」有 788 張，616 張是另一個孩子。常同框就是兩個人，更像對方的不列；沒同框過的可能是同一個人的另一個年紀，照樣列出。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=8)
    f.post("/faces/cluster")
    p1, p2 = (f.sql("select person_id from face where id=:i", i=ids[k][0]).scalar() for k in (1, 2))
    if meet:
        for k in range(3):
            _a, (x, y) = f.photo(f"2026/m/IMG_{k}_p1_p2.jpg")
            f.sql("update face set person_id=:p, state='auto' where id=:i", p=p1, i=x)
            f.sql("update face set person_id=:p, state='auto' where id=:i", p=p2, i=y)
    with f.eng.begin() as c:
        c.execute(sqlalchemy.text("SET LOCAL ROLE opagent_bio"))
        rows = c.execute(sqlalchemy.text("select face_id, vec::text from bio.face_embedding")).all()
        v = {r[0]: np.array([float(t) for t in r[1].strip("[]").split(",")]) for r in rows}
        one = unit(sum(v[i] for i in ids[1]))
        for i in ids[2]:  # alike enough to be possible, and still more like each other
            c.execute(
                sqlalchemy.text("update bio.face_embedding set vec=cast(:v as vector) where face_id=:i"),
                {"v": str(unit(v[i] + 0.75 * one).tolist()), "i": i},
            )
    out = f.post("/faces/find", {"person_id": p1})
    listed = {h["face_id"] for k in ("sure", "maybe") for h in out[k]}
    assert set(ids[1]) <= listed
    assert bool(listed & set(ids[2])) is not meet
    # and the page can say whose they are
    assert [(x["person_id"], x["name"], x["photos"] >= 8) for x in out["left_out"]] == (
        [(p2, None, True)] if meet else []
    )
    of = dict(f.sql("select id, asset_id from face").all())
    for x in out["left_out"]:  # exactly those photos, and which face it is in each
        assert x["filed"] is False and [of[i] for i in x["face_ids"]] == x["asset_ids"]
        assert len(set(x["asset_ids"])) == x["photos"] and set(ids[2]) <= set(x["face_ids"])
    if meet:  # said to be them: listed whoever they are like
        f.post(f"/people/{p1}/review", {"yes": [ids[2][0]], "no": []})
        assert ids[2][0] in {h["face_id"] for h in f.post("/faces/find", {"person_id": p1})["sure"]}


def mixed(f, rng, *, together=12, per=30, like=None, stray_beside=True):
    """Someone named who holds two children, as the old grouping left them: one face of each photo. Where both are in
    a photo, the second child's face there was left out. Returns (person, first child's faces, second child's)."""
    x, _photo, _who = siblings(rng, together=0, days=per // 5, per=5)
    if like is not None:  # two people with less in common than one person ever has
        b = unit(rng.standard_normal(D))
        x[per:] = person(rng, b, per // 5, 5)
    ids = _library(f, people=(1, 2), per=per)
    beside = [f.photo(f"2025/b/IMG_{k}_p3.jpg")[1][0] for k in range(together)] if stray_beside else []
    faces = ids[1] + ids[2]
    pid = f.post(f"/faces/{faces[0]}/name", {"name": "Mei"})["person_id"]
    vec = dict(zip(faces, x, strict=True))
    more = person(rng, unit(x[per:].sum(0)), 1, max(together, 1), own=0.8, day=0.9)
    vec |= dict(zip(beside, more, strict=False))
    with f.eng.begin() as c:
        c.execute(sqlalchemy.text("delete from face_assignment"))
        c.execute(
            sqlalchemy.text("update face set person_id=:p, state='auto' where id = any(:i)"), {"p": pid, "i": faces}
        )
        c.execute(
            sqlalchemy.text("update face set person_id=null, state='unassigned' where id = any(:i)"), {"i": beside}
        )
        for k, i in enumerate(beside):
            c.execute(
                sqlalchemy.text("update face set asset_id=(select asset_id from face where id=:a) where id=:b"),
                {"a": faces[k], "b": i},
            )
        c.execute(sqlalchemy.text("SET LOCAL ROLE opagent_bio"))
        for i, v in vec.items():
            c.execute(
                sqlalchemy.text("update bio.face_embedding set vec=cast(:v as vector) where face_id=:i"),
                {"v": str(v.tolist()), "i": i},
            )
    return pid, faces[:per], faces[per:]


def everything(f):
    return [
        f.sql(q).all()
        for q in (
            "select id, person_id, state from face order by 1",
            "select id, display_name, is_frozen, status from person order by 1",
            "select id, superseded_at from face_assignment order by 1",
        )
    ]


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-023")
@pytest.mark.parametrize("seed", range(1, 5))
def test_mgt_023_two_children_under_one_name_are_pointed_out(f, seed):
    """舊的分組把兩個小孩放在同一個名字下：指出來，由人拆。"""
    f.enable()
    pid, a, b = mixed(f, np.random.default_rng(seed))
    before = everything(f)
    out = f.get(f"/people/{pid}/split-suggestion")
    assert out is not None
    assert everything(f) == before  # asking changes nothing
    listed = [set(g["face_ids"]) for g in out["groups"]]
    assert len(listed) == 2 and set.union(*listed) <= set(a + b)  # only their own
    # each child in a group of their own; one occasion of five photos without the other child may land wrongly, as
    # nothing in the photos says whose it is (two seeds in ten)
    one, two = listed if len(listed[0] & set(a)) > len(listed[0] & set(b)) else reversed(listed)
    assert len(one & set(a)) >= 25 and len(two & set(b)) >= 25
    assert len(one & set(b)) + len(two & set(a)) <= 5
    of = dict(f.sql("select id, asset_id from face").all())
    for g in out["groups"]:
        assert set(g["cover"]) == {"face_id", "asset_id", "ch", "bbox"} and 1 < len(g["faces"]) <= 4
        assert all(
            x["face_id"] in g["face_ids"] and x["asset_id"] == of[x["face_id"]] for x in [g["cover"], *g["faces"]]
        )
        assert g["photos"] == len({of[i] for i in g["face_ids"]})
    f.post(f"/people/{pid}/split", {"face_ids": out["groups"][1]["face_ids"]})
    # done: one child is left, and the other, still beside them in photos and in no group, does not make them two
    assert f.get(f"/people/{pid}/split-suggestion") is None


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-023")
def test_mgt_023_only_with_a_reason(f):
    f.enable()
    pid, a, _b = mixed(f, np.random.default_rng(1), together=0)
    assert f.get(f"/people/{pid}/split-suggestion") is None  # alike, and never in one photo: maybe years apart
    f.sql("update face set state='confirmed' where id = any(:i)", i=a[3:])  # too few left that nobody decided on
    assert f.get(f"/people/{pid}/split-suggestion") is None
    r = f.client.get("/api/v1/people/nobody/split-suggestion", headers=f.ui)
    assert r.status_code == 404
    f.client.post("/api/v1/faces/disable", json={"delete": False}, headers=f.ui)
    r = f.client.get(f"/api/v1/people/{pid}/split-suggestion", headers=f.ui)
    assert r.status_code == 409 and r.json()["code"] == "FACES_DISABLED"


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-023")
def test_mgt_023_two_people_with_nothing_in_common(f):
    f.enable()
    pid, a, b = mixed(f, np.random.default_rng(2), together=0, like=0)
    out = f.get(f"/people/{pid}/split-suggestion")
    assert sorted(sorted(g["face_ids"]) for g in out["groups"]) == sorted([sorted(a), sorted(b)])


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-023")
def test_mgt_023_the_first_group_is_who_was_confirmed(f):
    """名字跟著確認過的臉，不是跟著比較多的那一群。"""
    f.enable()
    pid, a, b = mixed(f, np.random.default_rng(1))
    for mine, other in ((a, b), (b, a)):
        f.sql("update face set state='auto' where person_id=:p", p=pid)
        f.sql("update face set state='confirmed' where id = any(:i)", i=mine[-8:])
        first, second = f.get(f"/people/{pid}/split-suggestion")["groups"]
        assert set(first["face_ids"]) <= set(mine[:-8]) and set(second["face_ids"]) == set(other)
        assert len(first["face_ids"]) < len(second["face_ids"])


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-024")
def test_mgt_024_declined_is_never_asked_again(f):
    f.enable()
    pid, _a, _b = mixed(f, np.random.default_rng(1))
    assert f.get(f"/people/{pid}/split-suggestion")
    for _ in range(2):
        f.post(f"/people/{pid}/split-suggestion/dismiss")
    assert f.get(f"/people/{pid}/split-suggestion") is None
    f.post("/faces/cluster")  # clears links about people who are gone, not this
    assert f.get(f"/people/{pid}/split-suggestion") is None
    f.post("/people/nobody/split-suggestion/dismiss", status=404)
    assert all(m["a"] != m["b"] for m in f.get("/people")["merge_suggestions"])  # it is no pair of people


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-025")
def test_mgt_025_a_suggested_split_confirms_nothing_by_itself(f):
    """建議偶爾會分錯幾張：照建議拆開的臉只算自動歸屬，不能全標成「使用者確認過」，否則錯的會一直當參考臉。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    new = f.post(f"/people/{p1}/split", {"face_ids": ids[1][:3], "suggested": True})["person_id"]
    rows = f.sql("select id, state from face where person_id=:p", p=new).all()
    assert {r.id for r in rows} == set(ids[1][:3]) and {r.state for r in rows} == {"auto"}
    # still enough to search with: they are what this person was made of
    found = f.post("/faces/find", {"person_id": new})
    assert set(ids[1][:3]) <= {h["face_id"] for h in found["sure"]}
    item = next(i for i in f.get(f"/people/{new}/history")["items"] if i["undoable"])
    f.post(f"/people/{new}/history/{item['id']}/undo")
    assert {f.sql("select person_id from face where id=:i", i=i).scalar() for i in ids[1]} == {p1}
    # faces someone picked out one by one are their word, as before
    f.post(f"/people/{p1}/split", {"face_ids": ids[1][3:5]})
    assert {f.sql("select state from face where id=:i", i=i).scalar() for i in ids[1][3:5]} == {"confirmed"}


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-052")
def test_find_052_what_was_filed_under_a_sibling_by_hand_is_told_too(f):
    """回歸：手動歸到手足名下、其實比較像這個人的照片，搜尋時一句話也沒有。"""
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=8)
    f.post("/faces/cluster")
    p1, p2, p3 = (f.sql("select person_id from face where id=:i", i=ids[k][0]).scalar() for k in (1, 2, 3))
    f.post(f"/people/{p2}/name", {"name": "Lin"})
    wrong = [f.photo(f"2026/w/IMG_{k}_p1.jpg")[1][0] for k in range(4)]
    f.post(f"/people/{p2}/review", {"yes": wrong[:3], "no": []})
    f.post(f"/people/{p3}/review", {"yes": [wrong[3]], "no": []})
    f.post(f"/people/{p1}/review", {"yes": [], "no": [wrong[3]]})  # said about this very person: no need to ask
    out = f.post("/faces/find", {"person_id": p1})
    (row,) = out["left_out"]
    assert (row["person_id"], row["name"], row["photos"], row["filed"]) == (p2, "Lin", 3, True)
    assert set(row["face_ids"]) == set(wrong[:3])
    assert not {h["face_id"] for k in ("sure", "maybe") for h in out[k]} & set(wrong)
    mine = {i for x in f.post("/faces/find", {"person_id": p2})["left_out"] for i in x["face_ids"]}
    assert not mine & {*wrong[:3], *ids[2]}  # never the ones that are this person's


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-026")
def test_mgt_026_a_stale_tab_moves_nobody(f):
    """回歸：舊分頁把已經不屬於這個人的 17 張臉搬走，另一個人就不見了。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1, p2 = (f.sql("select person_id from face where id=:i", i=ids[k][0]).scalar() for k in (1, 2))
    before = everything(f)
    out = f.post(f"/people/{p1}/split", {"face_ids": [ids[1][0], *ids[2], "gone"], "suggested": True}, status=409)
    assert (out["code"], out["moved"]) == ("FACES_MOVED", 7) and everything(f) == before
    f.post("/people/nobody/split", {"face_ids": ids[1][:1]}, status=404)
    assert everything(f) == before and p2


def newest(f, pid):
    return f.get(f"/people/{pid}/history")["items"][0]


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-027")
def test_mgt_027_a_split_is_said_as_one_on_both_sides(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1, p2 = (f.sql("select person_id from face where id=:i", i=ids[k][0]).scalar() for k in (1, 2))
    f.post(f"/people/{p1}/name", {"name": "Mei"})
    new = f.post(f"/people/{p1}/split", {"face_ids": ids[1][:3], "suggested": True})["person_id"]
    a, b = newest(f, p1), newest(f, new)
    assert a == b and a["kind"] == "split" and (a["yes"], a["no"], a["assigned"]) == (0, 0, 3)
    assert (a["from"], a["into"]) == ({"id": p1, "name": "Mei"}, {"id": new, "name": None})
    assert a["undoable"] and a["removes_person"] is True
    f.post(f"/people/{new}/review", {"yes": ids[2][:1], "no": []})  # one more of them
    assert newest(f, new)["removes_person"] is False  # those of the split stay
    assert [i["removes_person"] for i in f.get(f"/people/{new}/history")["items"]] == [False, False]
    f.post(f"/people/{new}/review", {"yes": [], "no": ids[1][:3]})
    f.post(f"/people/{p2}/review", {"yes": ids[1][:3], "no": []})
    stale = next(i for i in f.get(f"/people/{p1}/history")["items"] if i["kind"] == "split")
    assert stale["undoable"] is False  # every face of it was decided on since
    before = everything(f)
    out = f.post(f"/people/{p1}/history/{stale['id']}/undo", status=409)
    assert out["code"] == "NOTHING_TO_UNDO" and everything(f) == before


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-027")
def test_mgt_027_undoing_a_no_or_an_answer_about_known_faces_removes_nobody(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    f.post(f"/people/{p1}/review", {"yes": ids[1], "no": []})  # theirs already: they stay when it is undone
    assert newest(f, p1)["removes_person"] is False
    f.post(f"/people/{p1}/review", {"yes": [], "no": ids[1]})
    assert newest(f, p1)["removes_person"] is False  # it brings them back
    saved = f.post("/people/from-find", {"name": "B", "face_ids": ids[2]})["person_id"]
    assert newest(f, saved)["removes_person"] is True


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-029")
def test_mgt_029_a_split_whose_person_was_merged_says_where_to_begin(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    p1, p2, p3 = (f.sql("select person_id from face where id=:i", i=ids[k][0]).scalar() for k in (1, 2, 3))
    f.post(f"/people/{p2}/name", {"name": "Hua"})
    f.post(f"/people/{p3}/name", {"name": "Mei"})
    new = f.post(f"/people/{p1}/split", {"face_ids": ids[1][:3]})["person_id"]
    split = lambda: next(i for i in f.get(f"/people/{p1}/history")["items"] if i["kind"] == "split")
    assert "joined" not in split()
    f.post(f"/people/{new}/merge", {"into": p2})
    assert split()["undoable"] is False and split()["joined"] == {"id": p2, "name": "Hua"}
    f.post(f"/people/{p2}/merge", {"into": p3})  # and they into another: the last one is taken back first
    assert split()["joined"] == {"id": p3, "name": "Mei"}
    for who in (p3, p2):
        f.post(f"/people/{who}/history/{newest(f, who)['id']}/undo")
    assert split()["undoable"] and "joined" not in split()
    f.post(f"/people/{p1}/history/{split()['id']}/undo")
    assert "joined" not in split()
    assert f.sql("select count(*) from face where person_id=:p", p=p1).scalar() == 6
    assert f.sql("select count(*) from face where person_id=:p", p=p2).scalar() == 6


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-028")
def test_mgt_028_the_same_person_can_be_taken_back(f):
    f.enable()
    pid, _a, _b = mixed(f, np.random.default_rng(1))
    offered = f.get(f"/people/{pid}/split-suggestion")
    for _ in range(2):
        f.post(f"/people/{pid}/split-suggestion/dismiss")
    (item,) = (i for i in f.get(f"/people/{pid}/history")["items"] if i["kind"] == "same")  # once
    assert item["undoable"] and item["removes_person"] is False
    assert f.get(f"/people/{pid}/split-suggestion") is None
    assert f.get(f"/people/{pid}/split-suggestion?force=true") == offered  # asked for: answered
    f.post(f"/people/{pid}/history/{item['id']}/undo")
    assert f.get(f"/people/{pid}/split-suggestion") == offered
    assert next(i for i in f.get(f"/people/{pid}/history")["items"] if i["kind"] == "same")["undone"]
    f.post(f"/people/{pid}/history/{item['id']}/undo", status=404)
    f.post(f"/people/{pid}/split-suggestion/dismiss")
    assert f.get(f"/people/{pid}/split-suggestion") is None


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-028")
def test_mgt_028_taking_someone_apart_by_hand(f):
    f.enable()
    pid, a, b = mixed(f, np.random.default_rng(2), together=0, like=0)
    f.sql("update face set person_id=null, state='unassigned' where id = any(:i)", i=[*a[5:], *b[5:]])
    assert f.get(f"/people/{pid}/split-suggestion") is None  # too few to bring it up
    out = f.get(f"/people/{pid}/split-suggestion?force=true")
    assert sorted(sorted(g["face_ids"]) for g in out["groups"]) == sorted([sorted(a[:5]), sorted(b[:5])])
    # one of them confirmed: whoever is left over is still someone else, and the name stays with the confirmed
    f.sql("update face set state='confirmed' where id = any(:i)", i=b[:5])
    first, second = f.get(f"/people/{pid}/split-suggestion?force=true")["groups"]
    assert (set(first["face_ids"]), set(second["face_ids"])) == (set(b[:5]), set(a[:5]))
    f.sql("update face set person_id=null, state='unassigned' where id = any(:i)", i=a[:5])
    assert f.get(f"/people/{pid}/split-suggestion?force=true") is None  # one person


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-053")
def test_find_053_why_some_were_not_saved_and_the_same_before_as_after(f):
    """回歸：按鈕說 18 張，存了 0 張，什麼也沒說。"""
    f.enable()
    ids = _library(f, people=(1, 2, 3, 4), per=6)
    f.post("/faces/cluster")
    p1, p2, p3, p4 = (f.sql("select person_id from face where id=:i", i=ids[k][0]).scalar() for k in (1, 2, 3, 4))
    f.post(f"/people/{p1}/name", {"name": "Mei"})
    f.post(f"/people/{p2}/name", {"name": "Lin"})
    f.post(f"/people/{p2}/review", {"yes": ids[2][:2], "no": []})
    f.post(f"/people/{p4}/ignore")
    f.post(f"/people/{p1}/review", {"yes": [], "no": ids[3][:1]})
    listed = [*ids[2][:3], ids[3][0], ids[4][0], "gone"]
    why = [
        {"reason": "confirmed_elsewhere", "person_id": p2, "name": "Lin", "count": 2},
        {"reason": "gone", "person_id": None, "name": None, "count": 1},
        {"reason": "ignored", "person_id": p4, "name": None, "count": 1},
        {"reason": "named_elsewhere", "person_id": p2, "name": "Lin", "count": 1},
        {"reason": "rejected", "person_id": p1, "name": "Mei", "count": 1},
    ]
    for more, n in ((listed, 0), ([*listed, *ids[3][1:4], ids[1][0]], 4)):
        body = {"person_id": p1, "face_ids": more, "confirm_mixed": True}
        before, said = everything(f), len(f.get(f"/people/{p1}/history")["items"])
        told = f.post("/people/from-find/preview", body)
        assert everything(f) == before
        assert told == {"assigned": n, "skipped": 6, "skipped_why": why}
        out = f.post("/people/from-find", body)
        assert {k: out[k] for k in told} == told and out["person_id"] == p1
        assert len(f.get(f"/people/{p1}/history")["items"]) == said + bool(n)  # nothing happened: no entry
    # for someone new: the page asks before there is a name
    assert f.post("/people/from-find/preview", {"face_ids": ids[2]})["assigned"] == 0
    f.post("/people/from-find/preview", {"person_id": "nobody", "face_ids": ids[2]}, status=404)
    f.post("/faces/disable", {"delete": False})
    f.post("/people/from-find/preview", {"face_ids": ids[2]}, status=409)
