"""Finding people in a very large library (09b FACE-PERF): fewer passes over the vectors, the same answers. Nothing
here is timed; what is pinned is the result, against the plain rule, and how the work grows (scans, statements)."""

import json
import math
import re
from datetime import UTC, datetime

import numpy as np
import opagent_api.faces as faces_mod
import pytest
import sqlalchemy
from opagent_core import faces as F
from opagent_inference.fake_faces import FaceSpec
from opagent_testing.clock import FakeClock

from .test_faces_api import Faces, _library, _small

D = 512


@pytest.fixture
def f(embedded_pg, tmp_path):
    x = Faces(embedded_pg.dsn, tmp_path, clock=FakeClock(datetime(2026, 11, 2, tzinfo=UTC)))
    yield x
    x.eng.dispose()


def unit(x):
    return x / np.linalg.norm(x, axis=-1, keepdims=True)


def stored(f):
    with f.eng.begin() as c:
        c.execute(sqlalchemy.text("SET LOCAL ROLE opagent_bio"))
        rows = c.execute(sqlalchemy.text("select face_id, vec::text from bio.face_embedding")).all()
    return {r[0]: np.array(json.loads(r[1])) for r in rows}


def crowd(rng, people, per, strangers, like=(0.55, 0.85)):
    """Rows of ``people`` × ``per`` faces and some strangers, and who each row is (-1: a stranger)."""
    who = np.r_[np.repeat(np.arange(people), per), np.full(strangers, -1)]
    base = unit(rng.standard_normal((people, D)))
    a = np.sqrt(rng.uniform(*like, len(who)))[:, None] * (who >= 0)[:, None]
    x = a * base[np.maximum(who, 0)] + np.sqrt(1 - a**2) * unit(rng.standard_normal((len(who), D)))
    order = rng.permutation(len(who))
    return unit(x)[order].astype(np.float32), who[order]


class Statements:
    """Every statement the API sends while open, COPY included."""

    def __init__(self, f):
        self.eng, self.sent = f.client.app.state.opa.engine, []

    def __enter__(self):
        sqlalchemy.event.listen(self.eng, "before_cursor_execute", self._on)
        return self

    def __exit__(self, *a):
        sqlalchemy.event.remove(self.eng, "before_cursor_execute", self._on)

    def _on(self, conn, cur, statement, params, ctx, many):
        self.sent += [statement] * (len(params) if many else 1)

    def scans(self):
        return [s for s in self.sent if "<=>" in s]


def alike(vecs, refs, floor):
    """The plain rule: every face at least ``floor`` alike to one of the references, by its best."""
    m = np.array([vecs[r] for r in refs])
    best = {k: float((unit(m) @ unit(v)).max()) for k, v in vecs.items()}
    return {k: s for k, s in best.items() if s >= floor}


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-001")
def test_perf_001_many_references_in_one_pass_and_nobody_missing(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=30)
    _library(f, people=(3,), per=10)
    refs = ids[1][:20] + ids[2][:4]
    with Statements(f) as s:
        out = f.post("/faces/find", {"face_ids": refs})
    assert len(s.scans()) == 1  # was one pass per reference
    want = alike(stored(f), refs, F.THRESHOLDS["find_low"])
    got = {h["face_id"]: h["score"] for h in out["sure"] + out["maybe"]}
    assert set(got) == set(want) and all(got[k] == pytest.approx(want[k], abs=1e-4) for k in got)


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-002")
def test_perf_002_hundreds_of_references_give_the_exact_answer(f, monkeypatch):
    """A person with thousands of confirmed photos: every one is a reference, none is dropped to save time."""
    f.enable()
    ids = _library(f, people=(1, 2), per=30)
    monkeypatch.setattr(faces_mod, "SQL_REFS", 8, raising=False)  # the many-reference path, on a small library
    f.sql("insert into person(id, workspace_id, origin, status, created_by) values ('p','default','user','named','u')")
    f.sql(
        "insert into face_assignment(id, face_id, person_id, kind, method, actor)"
        " select 'c'||x, x, 'p', 'confirmed', 'review', 'u' from unnest(cast(:i as text[])) x",
        i=ids[1],
    )
    with Statements(f) as s:
        out = f.post("/faces/find", {"person_id": "p"})
    assert s.scans() == []
    want = alike(stored(f), ids[1], F.THRESHOLDS["find_low"])
    got = {h["face_id"]: h["score"] for h in out["sure"] + out["maybe"]}
    assert set(got) == set(want) >= set(ids[1])
    assert all(got[k] == pytest.approx(want[k], abs=1e-4) for k in got)


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-003")
def test_perf_003_more_matches_than_a_statement_has_parameters(f, monkeypatch):
    """PostgreSQL takes 65,535 parameters; one per matching face failed on a person in more photos than that."""
    f.enable()
    ids = _library(f, people=(1,), per=3)
    real = faces_mod._alike

    def many(*a, **kw):
        rows = real(*a, **kw)
        return [*rows, *((f"none-{i}", *rows[0][1:]) for i in range(70_000))]

    monkeypatch.setattr(faces_mod, "_alike", many)
    out = f.post("/faces/find", {"face_ids": [ids[1][0]]})
    assert len(out["sure"] + out["maybe"]) == 3


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-004")
def test_perf_004_candidates_scan_once_and_load_no_library(f, monkeypatch):
    """ADR-0034's margin read every assigned vector of the library for each call: 3 GB at 200,000 faces."""
    f.enable()
    ids = _library(f, people=range(1, 6), per=8)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    more = _small(f, 1, 4, "kid")
    loaded = []
    real = faces_mod._load
    monkeypatch.setattr(faces_mod, "_load", lambda *a, **kw: (loaded.append(len(a[3])), real(*a, **kw))[1])
    with Statements(f) as s:
        out = f.get(f"/people/{p1}/candidates")
    assert out["references"] == 8 and len(s.scans()) == 1
    assert {c["face_id"] for c in out["items"]} == set(more)
    assert sum(loaded) == 8 + 4  # the references and the faces that may be shown


@pytest.mark.unit
@pytest.mark.tc("FACE-PERF-004")
def test_perf_004_margins_are_adr_0034s():
    from opagent_api.face_math import rival_margins

    x, who = crowd(np.random.default_rng(4), 6, 5, 6)
    x, who = np.r_[x, x[:1]], np.r_[who, [6]]  # person 6 is a group of one
    mine = unit(x[who == 0].mean(0).astype(np.float64))
    groups = [g for g in range(1, 7) if (who == g).any()]
    sums = np.array([x[who == g].astype(np.float64).sum(0) for g in groups])
    counts = np.array([(who == g).sum() for g in groups])
    own = np.array([groups.index(w) if w in groups else -1 for w in who])
    got = rival_margins(x, own, mine, sums, counts)
    for i, v in enumerate(unit(x.astype(np.float64))):
        rival = -1.0
        for g in groups:
            rest = [j for j in np.flatnonzero(who == g) if j != i]
            if rest:
                rival = max(rival, float(unit(x[rest].astype(np.float64).sum(0)) @ v))
        assert got[i] == pytest.approx(float(mine @ v) - rival, abs=1e-6)
    assert rival_margins(x, own, mine, sums[:0], counts[:0]).tolist() == [1.0] * len(x)  # nobody to compare with


@pytest.mark.property
@pytest.mark.tc("FACE-PERF-005")
@pytest.mark.parametrize("seed", range(6))
def test_perf_005_groups_are_hdbscans(seed):
    from opagent_api.face_math import density_labels
    from sklearn.cluster import HDBSCAN
    from sklearn.metrics import adjusted_rand_score

    rng = np.random.default_rng(seed)
    x, _ = crowd(rng, int(rng.integers(3, 25)), int(rng.integers(3, 25)), int(rng.integers(0, 150)))
    want = HDBSCAN(min_cluster_size=3, min_samples=2, metric="euclidean", copy=True).fit_predict(x)
    got = density_labels(x)
    assert ((got < 0) == (want < 0)).all() and adjusted_rand_score(want, got) == 1.0


@pytest.mark.unit
@pytest.mark.tc("FACE-PERF-005")
@pytest.mark.parametrize("cells", [50, 32_000_000])
def test_perf_005_the_tree_is_the_shortest_one(cells, monkeypatch):
    from opagent_api import face_math
    from scipy.sparse.csgraph import connected_components, minimum_spanning_tree
    from scipy.spatial.distance import cdist

    monkeypatch.setattr(face_math, "CELLS", cells)
    x, _ = crowd(np.random.default_rng(9), 8, 9, 40)
    x[5] = x[17]  # the same face twice
    e, d = face_math.spanning_tree(x)
    assert len(e) == len(x) - 1
    from scipy.sparse import coo_array

    assert connected_components(coo_array((np.ones(len(e)), e.T), shape=(len(x),) * 2))[0] == 1
    full = np.maximum(cdist(x, x), 1e-7)  # scipy reads a zero as no edge, and two faces here are the same
    assert d.sum() == pytest.approx(minimum_spanning_tree(full).sum(), abs=1e-5)


@pytest.mark.unit
@pytest.mark.tc("FACE-PERF-006")
@pytest.mark.parametrize("cells", [900, 32_000_000])
def test_perf_006_a_large_pool_gives_the_same_groups(cells, monkeypatch):
    from opagent_api import face_math

    monkeypatch.setattr(face_math, "CELLS", cells)
    x, _ = crowd(np.random.default_rng(6), 8, 45, 60)  # more alike faces than the 32 kept
    ids = [f"f{i:04d}" for i in range(len(x))]
    edges = {}
    for i, row in enumerate(x @ x.T):
        row[i] = -1
        for j in np.argsort(-row)[:32]:
            edges[(ids[i], ids[int(j)])] = float(row[j])
    want = F.chinese_whispers(ids, edges, seed=0)
    got = [{ids[i] for i in g} for g in face_math.whisper_groups(x)]
    assert sorted(map(sorted, got)) == sorted(map(sorted, want))


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-007")
def test_perf_007_grouping_writes_in_bulk_and_touches_only_what_changed(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=20)
    with Statements(f) as s:
        f.post("/faces/cluster")
    writes = [q for q in s.sent if re.search(r"(UPDATE|INSERT INTO) (face|person|face_assignment)\b", q)]
    assert len([q for q in writes if "INSERT INTO person" not in q]) <= 5  # was three for each face
    assert not [q for q in s.sent if re.search(r"FROM face\s+WHERE face.id = %", q)]
    rows = f.sql("select kind, method, actor, space_id, replaces, superseded_at from face_assignment").all()
    assert {tuple(r) for r in rows} == {("auto", "cluster", "system", f.get("/faces/settings")["space_id"], None, None)}
    assert len(rows) == 60 and f.sql("select count(*) from face where state='auto'").scalar() == 60
    f.sql("delete from index_outbox")
    new = [f.photo(f"2026/n/IMG_{i}_p9.jpg")[0] for i in range(3)]
    f.sql("delete from index_outbox")
    f.post("/faces/cluster")
    assert {r[0] for r in f.sql("select asset_id from index_outbox")} == set(new)  # not all 63 photos again
    assert f.sql("select count(*) from face_assignment").scalar() == 63
    assert len({f.sql("select person_id from face where id=:i", i=i).scalar() for i in ids[1]}) == 1


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-007")
def test_perf_007_a_decision_made_while_grouping_runs_stands(f, monkeypatch):
    """Grouping a large library takes minutes; whoever names or confirms someone meanwhile is not overruled."""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1, p2 = (f.sql("select person_id from face where id=:i", i=ids[p][0]).scalar() for p in (1, 2))
    real = faces_mod._load

    def meanwhile(*a, **kw):
        monkeypatch.setattr(faces_mod, "_load", real)
        f.post(f"/people/{p1}/name", {"name": "Mei"})
        f.post(f"/faces/{ids[2][0]}/confirm", {"person_id": p1})
        got, x = real(*a, **kw)
        return got[:0], x[:0]  # and this grouping finds nobody at all

    monkeypatch.setattr(faces_mod, "_load", meanwhile)
    f.post("/faces/cluster")
    assert f.sql("select display_name from person where id=:p", p=p1).scalar() == "Mei"
    assert f.sql("select count(*) from face where person_id=:p", p=p1).scalar() == 7
    assert f.sql("select count(*) from person where id=:p", p=p2).scalar() == 0


@pytest.mark.unit
@pytest.mark.tc("FACE-PERF-008")
def test_perf_008_merge_cards_are_the_same_from_sums():
    from opagent_api.face_math import cohesive_pairs

    x, who = crowd(np.random.default_rng(8), 14, 8, 0)
    who = who * 2 + (np.arange(len(who)) % 2)  # everyone split in two
    groups = {f"g{g:02d}": x[who == g].tolist() for g in np.unique(who)}
    want = F.cohesive_merges(groups)
    assert len(want) >= 5
    ids = list(reversed(groups))
    got = cohesive_pairs(ids, [np.sum(groups[g], axis=0) for g in ids], [len(groups[g]) for g in ids])
    assert [g[:2] for g in got] == [w[:2] for w in want]
    assert [g[2] for g in got] == pytest.approx([w[2] for w in want], abs=1e-5)


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-008")
def test_perf_008_covers_are_the_typical_faces(f):
    f.enable()
    _library(f, people=(1, 2, 3), per=9)
    f.post("/faces/cluster")
    vecs = stored(f)
    rows = f.sql("select id, person_id, quality from face").all()
    clear = {r.id: not F.hard_to_judge(**faces_mod._measures(r.quality)) for r in rows}
    sharp = {r.id: faces_mod._measures(r.quality)["blur"] or 0.0 for r in rows}
    for pid, cover in f.sql("select id, cover_face_id from person").all():
        assert cover == F.typical_face({r.id: vecs[r.id] for r in rows if r.person_id == pid}, clear, sharp)


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-009")
def test_perf_009_the_index_serves_assignment_only_and_goes_with_a_purge(f, monkeypatch):
    monkeypatch.setattr(faces_mod, "ANN_FROM", 10, raising=False)
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=12)
    index = "select count(*) from pg_indexes where schemaname='bio' and indexdef like '%hnsw%'"
    assert f.sql(index).scalar() == 0
    f.post("/faces/cluster")
    assert f.sql(index).scalar() == 1
    owner = "select pg_get_userbyid(relowner) from pg_class where relname like 'face_ann_%'"
    assert f.sql(owner).scalar() == "opagent_bio"
    st = f.client.app.state.opa
    space = f.get("/faces/settings")["space_id"]
    vecs = stored(f)
    for i in (ids[1][0], ids[3][5]):
        with Statements(f) as s:
            got = faces_mod._knn(st, "default", space, vecs[i].tolist(), faces_mod.K, exclude=i)
        assert any("halfvec" in q for q in s.scans())
        want = sorted(((k, float(v @ vecs[i])) for k, v in vecs.items() if k != i), key=lambda r: -r[1])[: faces_mod.K]
        assert [r.face_id for r in got] == [k for k, _ in want]
        assert [r.s for r in got] == pytest.approx([s for _, s in want], abs=1e-5)
    nobody = unit(np.random.default_rng(0).standard_normal(D)).tolist()
    with Statements(f) as s:  # "nobody" is never the index's word: at 200,000 faces it missed a whole person 7 in 2,776
        faces_mod._knn(st, "default", space, nobody, faces_mod.K)
    assert ["halfvec" in q for q in s.scans()] == [True, False]
    new = f.photo("2026/x/IMG_p2.jpg")[1][0]
    assert f.sql("select state from face where id=:i", i=new).scalar() == "auto"
    with Statements(f) as s:  # finding everyone never goes through it
        f.post("/faces/find", {"face_ids": [ids[1][0]]})
    assert s.scans() and not any("halfvec" in q for q in s.scans())
    name = f.get("/faces/settings")["workspace_name"]
    f.post("/faces/purge", {"confirm": name})
    assert f.sql(index).scalar() == 0
    assert f.sql("select count(*) from pg_class where relname like 'face_ann_%'").scalar() == 0


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-010")
def test_perf_010_vectors_are_stored_in_the_row(f):
    """A 512-d vector is 2,056 bytes, just over what PostgreSQL moves out of the row, so each comparison fetched it
    from the TOAST table again: a scan for 24 references read 200,000 faces 24 times over."""
    f.enable()
    _library(f, people=(1,), per=3)
    part = f.sql("select oid from pg_class where relname like 'face_embedding_w%' and relkind='r'").scalar()
    assert f.sql("select attstorage from pg_attribute where attrelid=:o and attname='vec'", o=part).scalar() in (
        "p",
        b"p",
    )
    assert f.sql("select pg_relation_size(reltoastrelid) from pg_class where oid=:o", o=part).scalar() in (0, None)


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-013")
def test_perf_013_a_photo_and_a_person_are_looked_up_by_index(f):
    """Adding one face read all of asset_location three times, and deleting a group all of face_assignment."""
    with f.eng.begin() as c:
        c.execute(sqlalchemy.text("SET LOCAL enable_seqscan = off"))
        for table, column in (("asset_location", "asset_id"), ("face_assignment", "person_id"), ("face", "person_id")):
            q = f"EXPLAIN SELECT 1 FROM {table} WHERE {column} = 'x'"
            assert "Index Cond" in " ".join(r[0] for r in c.execute(sqlalchemy.text(q)))


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-011")
def test_perf_011_grouping_waits_longer_the_larger_the_library(f, monkeypatch):
    """While the backlog runs the worker asks for a grouping every 200 new faces: on 200,000 faces that is a thousand
    runs over the whole library."""
    monkeypatch.setattr(faces_mod, "CLUSTER_BATCH", 4)
    f.enable()

    def due(n):
        return f.client.post("/worker-api/v1/faces/cluster-due", json={"min_new": n}, headers=f.ui).json()["ran"]

    _library(f, people=(1, 2), per=60)
    assert due(4) is True
    more = [f"2026/s/IMG_{i}_p{100 + i}.jpg" for i in range(6)]
    for rel in more[:5]:
        f.photo(rel)
    assert due(4) is False  # 5 new of 125: under 5%
    assert due(1) is True  # idle: the rest is always grouped
    assert faces_mod.enough_new(199, 200, 0) is False and faces_mod.enough_new(200, 200, 4000) is True
    assert faces_mod.enough_new(9_999, 200, 200_000) is False and faces_mod.enough_new(10_000, 200, 200_000) is True
    assert faces_mod.enough_new(199, 1, 200_000) is False and faces_mod.enough_new(200, 1, 200_000) is True
    assert faces_mod.enough_new(1, 1, 999) is True and faces_mod.enough_new(0, 1, 10) is False


def test_the_stand_is_what_it_says():
    x, who = crowd(np.random.default_rng(0), 3, 4, 2)
    assert x.shape == (14, D) and math.isclose(float(np.linalg.norm(x[0])), 1, abs_tol=1e-6) and (who == -1).sum() == 2


@pytest.mark.security
@pytest.mark.tc("FACE-GATE-006")
def test_gate_006_candidates_and_covers_read_no_vectors_once_faces_are_off(f):
    """回歸（安全審查）：關閉人臉但保留資料後，「可能也是他」與人物封面仍會讀臉部向量。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    f.sql("update person set cover_face_id = null")
    f.post("/faces/disable", {"delete": False})
    with Statements(f) as s:
        r = f.client.get(f"/api/v1/people/{p1}/candidates", headers=f.ui)
        assert f.client.get("/api/v1/people", headers=f.ui).status_code == 200
    assert r.status_code == 409 and r.json()["code"] == "FACES_DISABLED"
    assert not [q for q in s.sent if "bio." in q]


@pytest.mark.security
@pytest.mark.tc("FACE-GATE-007")
@pytest.mark.parametrize("how", ["disable", "purge", "purge and enable"])
def test_gate_007_a_grouping_under_way_writes_nothing_after_faces_are_off(f, monkeypatch, how):
    """回歸（安全審查）：大圖庫的分群要好幾分鐘；期間關閉或清除人臉，分群結束時仍會寫回人物。"""
    f.enable()
    _library(f, people=(1, 2), per=6)
    real = faces_mod._load

    def meanwhile(*a, **kw):
        got = real(*a, **kw)
        monkeypatch.setattr(faces_mod, "_load", real)
        name = f.sql("select name from workspace where id='default'").scalar()
        f.post("/faces/disable", {"delete": how != "disable", "confirm": name})
        if how == "purge and enable":
            f.enable()
        return got

    monkeypatch.setattr(faces_mod, "_load", meanwhile)
    f.post("/faces/cluster")
    assert f.sql("select count(*) from person").scalar() == 0
    assert f.sql("select count(*) from face_assignment").scalar() == 0
    assert f.sql("select count(*) from face_cluster_run").scalar() == 0


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-013")
def test_clu_013_a_group_holds_no_face_that_is_like_nobody_in_it():
    """回歸：HDBSCAN 只看相對密度，臉很少時會把相似度 0.2 的陌生人放進別人的群組。"""
    from opagent_api.face_math import close_groups

    axis = np.eye(8, dtype=np.float32)
    one = [axis[0], 0.9 * axis[0] + 0.44 * axis[1], 0.9 * axis[0] + 0.44 * axis[2]]
    stranger = 0.2 * axis[0] + 0.98 * axis[3]
    two = [axis[4], 0.9 * axis[4] + 0.44 * axis[5], 0.9 * axis[4] + 0.44 * axis[6]]
    pair = [axis[7], 0.95 * axis[7] + 0.3 * axis[3]]  # alike, but too few for a group of their own
    x = np.array([*one, stranger, *two, *pair], dtype=np.float32)
    x /= np.linalg.norm(x, axis=1, keepdims=True)
    # everyone in one group: two people, a stranger and a pair
    assert close_groups(x, np.zeros(9, dtype=int)).tolist() == [0, 0, 0, -1, 1, 1, 1, -1, -1]
    # a chain of the same person ageing stays whole: each is like the next, the ends are not alike
    turn = np.radians(np.arange(5) * 40)
    chain = np.stack([np.cos(turn), np.sin(turn)], axis=1).astype(np.float32)
    assert close_groups(chain, np.array([3] * 5)).tolist() == [0] * 5
    assert close_groups(chain, np.array([-1] * 5)).tolist() == [-1] * 5


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-036")
def test_find_036_what_was_answered_about_a_person_stands_in_the_next_search(f):
    """回歸：按過「不是」的臉在下次找同一個人時又出現；確認過的小臉又變回「可能」。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1, p2 = (f.sql("select person_id from face where id=:i", i=ids[p][0]).scalar() for p in (1, 2))
    f.post(f"/faces/{ids[1][0]}/confirm", {"person_id": p1})
    tiny = [f.photo(f"2025/s/IMG_{i}_p1.jpg", plan=[FaceSpec(person=1, min_side=28)])[1][0] for i in range(2)]
    no = f.photo("2025/s/IMG_no_p1.jpg", plan=[FaceSpec(person=1, min_side=40)])[1][0]
    theirs = f.photo("2025/s/IMG_other_p1.jpg", plan=[FaceSpec(person=1, min_side=40)])[1][0]
    f.post(f"/people/{p1}/review", {"yes": tiny[:1], "no": [no]})
    f.post(f"/faces/{theirs}/confirm", {"person_id": p2})
    out = f.post("/faces/find", {"person_id": p1})
    sure, maybe = ({h["face_id"] for h in out[k]} for k in ("sure", "maybe"))
    assert no not in sure | maybe and theirs not in sure | maybe
    assert tiny[0] in sure and tiny[1] in maybe
    assert set(ids[1]) <= sure | maybe
    hit = next(h for h in out["sure"] if h["face_id"] == ids[1][0])
    assert hit["bbox"] == list(f.sql("select bbox from face where id=:i", i=ids[1][0]).scalar())


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-037")
def test_find_037_a_photo_already_theirs_is_never_missing(f):
    """一張已歸給這個人的照片，就算和參考臉不夠像，也要列出來。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    f.post(f"/faces/{ids[1][0]}/confirm", {"person_id": p1})
    old = ids[2][5]  # someone else's likeness, as a child's is to the adult
    f.sql("update face set person_id=:p, state='auto' where id=:i", p=p1, i=old)
    out = f.post("/faces/find", {"person_id": p1})
    hit = [h for h in out["maybe"] if h["face_id"] == old]
    assert len(hit) == 1 and hit[0]["score"] < 0.42


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-013")
def test_clu_013_one_person_in_thousands_of_photos_does_not_fill_memory():
    """回歸（安全審查）：3,000 張同一人的臉有九百萬對相似，不能全部同時留在記憶體。"""
    import tracemalloc

    from opagent_api.face_math import CELLS, close_groups

    x, _who = crowd(np.random.default_rng(3), 1, 3000, 0, like=(0.8, 0.95))
    tracemalloc.start()
    out = close_groups(x, np.zeros(len(x), dtype=int))
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert set(out.tolist()) == {0}
    assert peak < CELLS * 4 * 1.5  # one block of similarities and its working copy; all the pairs took 465 MB
