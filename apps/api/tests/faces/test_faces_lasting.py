"""What a search for someone leaves behind (09b FACE-FIND-038..043, FACE-MGT-016..018): the photos found become a
person, the next search starts from them, and every step can be taken back."""

from datetime import UTC, datetime

import numpy as np
import pytest
import sqlalchemy
from opagent_inference.fake_faces import FaceSpec
from opagent_testing.clock import FakeClock

from .test_faces_api import Faces, _library, _small
from .test_faces_scale import Statements, stored


@pytest.fixture
def f(embedded_pg, tmp_path):
    x = Faces(embedded_pg.dsn, tmp_path, clock=FakeClock(datetime(2026, 11, 2, tzinfo=UTC)))
    yield x
    x.eng.dispose()


def owner(f, fid):
    return tuple(f.sql("select person_id, state from face where id=:i", i=fid).one())


def history(f):
    """Every live assignment and every face's owner: what an undo has to bring back."""
    live = f.sql(
        "select face_id, person_id, kind, method from face_assignment where superseded_at is null order by 1, 2, 3"
    ).all()
    return live, f.sql("select id, person_id, state, confidence from face order by id").all()


def photos(f, fids):
    return {r[0] for r in f.sql("select asset_id from face where id = any(:i)", i=list(fids))}


def turned(f, fid, to, cos):
    """Give ``fid`` a vector exactly ``cos`` alike to the vector of ``to``."""
    with f.eng.begin() as c:
        c.execute(sqlalchemy.text("SET LOCAL ROLE opagent_bio"))
        q = sqlalchemy.text("select vec::text from bio.face_embedding where face_id=:i")
        a = np.array([float(x) for x in c.execute(q, {"i": to}).scalar().strip("[]").split(",")])
        away = np.random.default_rng(1).standard_normal(a.size)
        away -= (away @ a) * a
        v = cos * a + np.sqrt(1 - cos**2) * away / np.linalg.norm(away)
        c.execute(
            sqlalchemy.text("update bio.face_embedding set vec = cast(:v as vector) where face_id=:i"),
            {"v": str(v.tolist()), "i": fid},
        )


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-038")
def test_find_038_one_yes_does_not_shrink_the_search(f):
    """回歸：確認一張臉後，找這個人只拿那一張當參考，「確定」從 6 張掉到 1 張。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    odd = ids[1][0]
    turned(f, odd, ids[1][1], 0.5)  # confirmed, and not much like the other five
    before = f.post("/faces/find", {"person_id": p1})
    f.post(f"/faces/{odd}/confirm", {"person_id": p1})
    after = f.post("/faces/find", {"person_id": p1})
    assert {h["asset_id"] for h in after["sure"]} == photos(f, ids[1]) >= {h["asset_id"] for h in before["sure"]}
    more = f.photo("2026/new/IMG_p1.jpg")  # and someone new is still found through the group
    f.sql("update face set person_id=null, state='unassigned' where id=:i", i=more[1][0])
    f.sql("delete from face_assignment where face_id=:i", i=more[1][0])
    assert more[0] in {h["asset_id"] for h in f.post("/faces/find", {"person_id": p1})["sure"]}


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-038")
def test_find_038_more_than_24_seed_faces_are_all_references(f):
    f.enable()
    ids = _library(f, people=(1,), per=30)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    lone = _small(f, 1, 1, "x")[0]
    oldest = f.sql(
        "select face_id from face_assignment where person_id=:p order by created_at, id limit 1", p=p1
    ).scalar()
    turned(f, lone, oldest, 0.62)
    scores = {h["face_id"]: h["score"] for v in f.post("/faces/find", {"person_id": p1}).values() for h in v}
    assert scores[lone] >= 0.6199


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-038")
def test_find_038_a_photo_given_to_them_is_sure_until_someone_says_no(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    weak = _small(f, 1, 1, "weak")[0]
    turned(f, weak, ids[1][0], 0.47)
    asset = photos(f, [weak])
    f.sql("update face set person_id=null, state='unassigned' where id=:i", i=weak)
    f.sql("delete from face_assignment where face_id=:i", i=weak)
    assert asset <= {h["asset_id"] for h in f.post("/faces/find", {"person_id": p1})["maybe"]}
    assert f.post("/people/from-find", {"person_id": p1, "face_ids": [weak]})["assigned"] == 1
    assert asset <= {h["asset_id"] for h in f.post("/faces/find", {"person_id": p1})["sure"]}
    f.post(f"/faces/{weak}/reject", {"person_id": p1})
    out = f.post("/faces/find", {"person_id": p1})
    assert not asset & {h["asset_id"] for h in out["sure"] + out["maybe"]}


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-039")
def test_find_039_what_was_found_becomes_a_person_and_can_be_taken_back(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3, 4), per=6)
    f.post("/faces/cluster")
    p2, p3 = owner(f, ids[2][0])[0], owner(f, ids[3][0])[0]
    f.post(f"/people/{p2}/name", {"name": "Mei"})
    f.post(f"/people/{p3}/ignore", {})
    f.post(f"/faces/{ids[4][0]}/confirm", {"person_id": owner(f, ids[4][0])[0]})
    before = history(f)
    listed = [*ids[1][1:], ids[1][1], ids[2][0], ids[3][0], *ids[4][:2], "no-such-face"]
    with Statements(f) as s:
        out = f.post("/people/from-find", {"name": " 小明 ", "face_ids": listed, "reference_face_ids": [ids[1][0]]})
    pid = out["person_id"]
    # a named person's, an ignored one's, one confirmed as someone else, one that is gone
    assert (out["assigned"], out["skipped"]) == (7, 4)
    assert owner(f, ids[1][0]) == (pid, "confirmed") and {owner(f, i) for i in ids[1][1:]} == {(pid, "auto")}
    assert owner(f, ids[4][1]) == (pid, "auto") and owner(f, ids[2][0]) == (p2, "auto")
    assert owner(f, ids[3][0])[0] == p3 and owner(f, ids[4][0])[0] != pid
    rows = f.sql("select distinct kind, method, actor from face_assignment where person_id=:p", p=pid).all()
    assert {tuple(r) for r in rows} == {("auto", "find", "user:local"), ("confirmed", "find", "user:local")}
    writes = [q for q in s.sent if "face_assignment" in q and ("INSERT" in q or "UPDATE" in q)]
    assert len(writes) <= 4  # not some for every face
    who = next(p for p in f.get("/people")["people"] if p["id"] == pid)
    assert (who["name"], who["asset_count"]) == ("小明", 7)
    found = f.post("/search", {"q": "小明", "plan": True, "limit": 50})
    assert {h["asset_id"] for h in found["items"]} == photos(f, [*ids[1], ids[4][1]])
    assert len(f.post("/faces/find", {"person_id": pid})["sure"]) >= 7
    assert f.post(f"/people/from-find/{out['undo_token']}/undo") == {"restored": 7}
    assert history(f) == before
    assert f.sql("select count(*) from person where id=:p", p=pid).scalar() == 0
    f.post(f"/people/from-find/{out['undo_token']}/undo", status=404)


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-039")
def test_find_039_adding_to_someone_and_later_answers_stand(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    f.post(f"/faces/{ids[1][0]}/confirm", {"person_id": p1})
    more = _small(f, 1, 4, "kid")
    f.post(f"/faces/{more[0]}/reject", {"person_id": p1})
    out = f.post("/people/from-find", {"person_id": p1, "face_ids": [ids[1][0], *more]})
    assert (out["person_id"], out["assigned"], out["skipped"]) == (p1, 4, 1)
    assert owner(f, ids[1][0]) == (p1, "confirmed")  # a yes is not turned back into a guess
    assert f.get(f"/people/{p1}/candidates")["references"] == 9  # saved once from a list: they lead on (ADR-0084)
    f.post(f"/faces/{more[1]}/confirm", {"person_id": p1})
    f.post(f"/people/from-find/{out['undo_token']}/undo")
    assert owner(f, more[1]) == (p1, "confirmed")  # said after the save
    assert owner(f, more[2])[0] is None and f.sql("select 1 from person where id=:p", p=p1).scalar() == 1


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-039")
def test_find_039_refusals(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p2 = owner(f, ids[2][0])[0]
    f.post(f"/people/{p2}/name", {"name": "Mei"})
    assert f.post("/people/from-find", {"name": "mei", "face_ids": ids[1]}, status=409)["code"] == "PERSON_NAME_TAKEN"
    assert f.post("/people/from-find", {"name": "  ", "face_ids": ids[1]}, status=422)["code"] == "NAME_REQUIRED"
    f.post("/people/from-find", {"person_id": "nobody", "face_ids": ids[1]}, status=404)
    n = f.sql("select count(*) from person").scalar()
    assert f.post("/people/from-find", {"name": "A", "face_ids": ids[2]}, status=409)["code"] == "FACES_TAKEN"
    assert f.sql("select count(*) from person").scalar() == n  # nobody without a photo is made
    f.post(f"/people/{p2}/ignore", {})
    assert f.post("/people/from-find", {"person_id": p2, "face_ids": ids[1]}, status=409)["code"] == "FACE_IGNORED"
    out = f.post("/people/from-find", {"face_ids": ids[1]})  # a name can come later
    f.post("/faces/disable", {"delete": False})
    assert f.post("/people/from-find", {"face_ids": ids[1]}, status=409)["code"] == "FACES_DISABLED"
    f.post(f"/people/from-find/{out['undo_token']}/undo", status=409)


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-040")
def test_find_040_a_long_list_can_be_answered_at_once(f):
    """回歸：一頁 514 張送出時回 422。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    more = _small(f, 1, 3, "kid")
    f.sql(
        "insert into face(id, workspace_id, asset_id, bbox, det_score, quality, quality_tier) select 'm'||n, 'default',"
        " (select asset_id from face where id=:i), '{0,0,1,1}', 0.9, '{}', 1 from generate_series(1, 9000) n",
        i=more[0],
    )
    before = history(f)
    yes, no = [f"m{n}" for n in range(1, 9001)] + more[:2], [more[2], ids[1][5], ids[2][0]]
    with Statements(f) as s:
        out = f.post(f"/people/{p1}/review", {"yes": yes, "no": no})
    assert out == {"confirmed": 9002, "rejected": 3, "id": out["id"]} and len(s.sent) < 200
    assert owner(f, "m9000") == (p1, "confirmed") and owner(f, ids[1][5]) == (None, "unassigned")
    assert owner(f, ids[2][0])[0] not in (None, p1)  # not them, still who they were
    assert f.post(f"/people/{p1}/review/undo") == {"restored": 9005}
    assert history(f) == before
    f.post(f"/people/{p1}/review", {"yes": ["x"] * 10_001}, status=422)


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-041")
def test_find_041_references_say_how_alike_they_are_and_results_when(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=4)
    one = f.post("/faces/find", {"face_ids": [ids[1][0]]})
    assert one["references"] == [{"face_id": ids[1][0], "alike": None, "with_most": True}]
    a, b = ids[1][:2]
    turned(f, b, a, 0.66)
    st = f.client.app.state.opa
    st.face_queries["q"] = {
        "faces": [{"vec": f.fb.sample(2, "drop")}],
        "expires": st.clock.now().replace(year=2030),
    }
    out = f.post("/faces/find", {"face_ids": [b, a], "query": "q"})
    assert [r["face_id"] for r in out["references"]] == [b, a, None]
    assert [r["alike"] for r in out["references"][:2]] == pytest.approx([0.66, 0.66], abs=1e-3)
    assert out["references"][2]["alike"] < 0.3  # the dropped photo is of someone else
    for h in one["sure"] + one["maybe"]:
        at = f.sql("select taken_at from asset where id=:a", a=h["asset_id"]).scalar()
        assert datetime.fromisoformat(h["taken_at"]) == at
    f.sql("update asset set taken_at=null")
    assert f.post("/faces/find", {"face_ids": [a]})["sure"][0]["taken_at"] is None


@pytest.mark.integration
@pytest.mark.tc("FACE-BKL-003")
def test_bkl_003_how_far_the_face_scan_is(f):
    def progress():
        return f.get("/faces/settings")["progress"]

    def poll(after):
        return f.client.get("/worker-api/v1/faces/backlog", params={"after": after, "limit": 2}, headers=f.ui).json()

    a = [f.add(f"x/{i}.jpg") for i in range(5)]
    f.add("y/other.jpg", source=f.inbox)
    assert progress() is None
    f.enable(sources=[f.src])
    assert progress() == {"analysed": 0, "total": 5}
    f.sql("update asset_location set missing=true where asset_id=:a", a=a[4])
    f.photo("x/IMG_p1.jpg")  # a job looked at this one before the scan came to it
    assert progress() == {"analysed": 1, "total": 5}
    after = poll("")["next"]
    poll(after)  # asking for what follows says the page before is done, faces or not
    assert progress() == {"analysed": 3, "total": 5}
    while (nxt := poll(after)["next"]) != after:
        after = nxt
    assert progress() == {"analysed": 5, "total": 5}
    f.enable()  # every folder now: the ones the scan passed over are looked at after all
    assert progress()["analysed"] < progress()["total"] == 6
    seen, cursor = set(), after
    for _ in range(6):
        page = poll(cursor)
        seen |= {i["rel"] for i in page["items"]}
        cursor = page["next"]
    assert "y/other.jpg" in seen
    f.post("/faces/disable", {"delete": False})
    assert progress() is None


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-016")
def test_mgt_016_a_named_person_is_listed_with_one_photo(f):
    f.enable()
    _a, (fid,) = f.photo("2025/a/IMG_p1.jpg")
    f.photo("2025/b/IMG_p2.jpg")
    pid = f.post(f"/faces/{fid}/name", {"name": "小明"})["person_id"]
    out = f.get("/people")
    assert [(p["id"], p["asset_count"]) for p in out["people"]] == [(pid, 1)] and out["others"] == 0


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-017")
def test_mgt_017_people_by_part_of_a_name(f):
    f.enable()
    for i, name in enumerate(("王小明", "小明", "Mei Lin", "100%")):
        f.post(f"/faces/{f.photo(f'2025/{i}/IMG_p{i}.jpg')[1][0]}/name", {"name": name})

    def names(q):
        r = f.client.get("/api/v1/people", params={"q": q}, headers=f.ui).json()
        return [p["name"] for p in r["people"]]

    assert names("小明") == ["小明", "王小明"]  # beginning with it first
    assert names("mei") == ["Mei Lin"] and names("ＬＩＮ") == ["Mei Lin"] and names("%") == ["100%"]
    assert names("nobody") == [] and len(names(" ")) == 4


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLAN-033")
def test_plan_033_find_someone_is_their_name(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=3)
    f.post(f"/people/{f.post('/people/from-find', {'face_ids': ids[1]})['person_id']}/name", {"name": "小明"})
    for q in ("小明", "找小明", "搜尋 小明"):
        assert {h["asset_id"] for h in f.post("/search", {"q": q, "plan": True, "limit": 50})["items"]} == photos(
            f, ids[1]
        ), q


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-014")
def test_perf_014_who_is_in_a_photo_is_indexed_at_once_and_as_a_full_rebuild_would(f):
    from opagent_api.labels import drain_index

    f.enable()
    ids = _library(f, people=(1, 2, 3), per=5)
    f.post("/faces/cluster")
    f.photo("2025/x/IMG_p1_p2.jpg")
    kid = _small(f, 1, 2, "kid")
    p2, p3 = owner(f, ids[2][0])[0], owner(f, ids[3][0])[0]
    unseen = f.sql("select asset_id from face where id=:i", i=ids[1][4]).scalar()
    f.sql("delete from search_doc where asset_id=:a", a=unseen)
    with Statements(f) as s:
        pid = f.post("/people/from-find", {"name": "A", "face_ids": ids[1] + kid[:1]})["person_id"]
    assert len([q for q in s.sent if "search_doc" in q and "tsv" in q]) <= 1  # only the photo that had no entry
    f.post(f"/people/{p2}/review", {"yes": ids[1][:1], "no": ids[2][:1]})
    f.post(f"/people/{p3}/ignore", {})
    f.post(f"/people/{pid}/merge", {"into": p2})
    columns = "select asset_id, person_ids, person_ids_suggested, face_count from search_doc order by 1"
    now = f.sql(columns).all()
    assert any(r.person_ids_suggested for r in now) and unseen in {r.asset_id for r in now}
    f.sql("insert into index_outbox(asset_id) select id from asset")
    with f.eng.begin() as c:
        drain_index(c)
    assert f.sql(columns).all() == now


@pytest.mark.integration
@pytest.mark.tc("FACE-PERF-014")
def test_perf_014_nobody_is_written_to_the_index_while_faces_are_off(f):
    f.enable()
    aid, (fid,) = f.photo("2025/x/IMG_p1.jpg")
    pid = f.post(f"/faces/{fid}/name", {"name": "A"})["person_id"]
    f.index()
    f.post("/faces/disable", {"delete": False})
    f.client.post(f"/api/v1/people/{pid}/name", json={"name": "B"}, headers=f.ui)
    assert tuple(f.sql("select person_ids, face_count from search_doc where asset_id=:a", a=aid).one()) == (None, None)


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-042")
def test_find_042_answers_can_be_taken_back_one_after_another(f):
    """每按一次「是」就存一次之後，只能復原最後一次等於第二張就回不去了。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    more = _small(f, 1, 3, "kid")
    state = lambda: [f.sql("select state from face where id=:i", i=i).scalar() for i in more]
    for i in more:
        f.post(f"/people/{p1}/review", {"yes": [i], "no": []})
    for left in (2, 1, 0):
        assert f.post(f"/people/{p1}/review/undo", {}) == {"restored": 1}
        assert state().count("confirmed") == left and state()[:left] == ["confirmed"] * left
    f.post(f"/people/{p1}/review/undo", {}, status=404)


def rule(f, refs):
    """FACE-FIND-043 spelled out: per reference the mean of the 3 best cosines to a person's faces of 32 px and up in
    other photos, then the lowest over the references."""
    from opagent_core import faces as F

    vecs = stored(f)
    rows = f.sql(
        "select f.id, f.asset_id, f.person_id from face f join person p on p.id = f.person_id"
        " where p.status <> 'ignored' and p.merged_into is null and (f.quality->>'min_side_px')::float >= 32"
    ).all()
    out = {}
    for pid in {r.person_id for r in rows}:
        per = [
            F.person_score([float(vecs[r.id] @ v) for r in rows if r.person_id == pid and r.asset_id != photo])
            for v, photo in refs
        ]
        out[pid] = min(per)
    return out


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-043")
@pytest.mark.parametrize("sql_refs", [64, 0])
def test_find_043_who_this_looks_like(f, monkeypatch, sql_refs):
    import opagent_api.faces as faces_mod

    f.enable()
    ids = _library(f, people=(1, 2, 3, 4), per=6)
    f.post("/faces/cluster")
    p = {k: owner(f, ids[k][0])[0] for k in ids}
    f.post(f"/people/{p[1]}/name", {"name": "小明"})
    monkeypatch.setattr(faces_mod, "SQL_REFS", sql_refs)
    aid, (new,) = f.photo("2026/n/IMG_p1.jpg", plan=[FaceSpec(person=1, min_side=40)])
    f.sql("update face set person_id=null, state='unassigned' where id=:i", i=new)
    f.sql("delete from face_assignment where face_id=:i", i=new)
    # 1's faces: two like the reference, the rest far below what the search itself returns
    for i, cos in zip(ids[1], (0.9, 0.7, 0.3, 0.2, 0.1, 0.1), strict=True):
        turned(f, i, new, cos)
    for i, cos in zip(ids[2], (0.8, 0.41, 0.2, 0.1, 0.1, 0.1), strict=True):  # one alike face is not a person
        turned(f, i, new, cos)
    for i in ids[3]:
        turned(f, i, new, 0.6)
    f.sql("update face set quality = quality || '{\"min_side_px\": 28}' where id=:i", i=ids[3][0])
    with Statements(f) as s:
        got = f.post("/faces/find", {"face_ids": [new]})["looks_like"]
    assert len(s.scans()) == (1 if sql_refs else 0)
    want = rule(f, [(stored(f)[new], aid)])
    assert [(g["person_id"], g["name"]) for g in got] == [(p[1], "小明"), (p[3], None)]
    assert [g["score"] for g in got] == pytest.approx([want[p[1]], want[p[3]]], abs=1e-3)
    assert [g["score"] for g in got] == pytest.approx([1.9 / 3, 0.6], abs=1e-3) and want[p[2]] < 0.5
    assert got[0]["photos"] == 6 and set(got[0]["cover"]) == {"asset_id", "ch", "bbox"}
    for g in got:
        assert len(g["faces"]) == 4 and all(set(x) == {"asset_id", "ch", "bbox"} for x in g["faces"])
        mine = {r[0] for r in f.sql("select asset_id from face where person_id=:p", p=g["person_id"])}
        assert len({x["asset_id"] for x in g["faces"]} & mine) == 4  # four photos, all theirs
    two = f.post("/faces/find", {"face_ids": [new, ids[3][1]]})["looks_like"]
    v = stored(f)
    asset3 = f.sql("select asset_id from face where id=:i", i=ids[3][1]).scalar()
    want = rule(f, [(v[new], aid), (v[ids[3][1]], asset3)])
    assert two[0]["person_id"] == p[3]  # one of the references is already theirs
    assert {g["person_id"]: g["score"] for g in two} == pytest.approx(
        {k: want[k] for k in want if want[k] >= 0.5 or k == p[3]}, abs=1e-3
    )


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-043")
def test_find_043_not_the_photo_itself_nor_people_set_aside(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=4)
    f.post("/faces/cluster")
    p1, p2 = owner(f, ids[1][0])[0], owner(f, ids[2][0])[0]
    alone = f.photo("2026/a/IMG_p9.jpg")[1][0]
    pid = f.post(f"/faces/{alone}/name", {"name": "Solo"})["person_id"]
    got = f.post("/faces/find", {"face_ids": [alone]})["looks_like"]
    assert [(g["person_id"], g["score"], g["photos"]) for g in got] == [(pid, None, 1)]  # theirs; nothing to compare
    assert [g["person_id"] for g in f.post("/faces/find", {"face_ids": [ids[1][0]]})["looks_like"]] == [p1]
    st = f.client.app.state.opa
    st.face_queries["q"] = {"faces": [{"vec": f.fb.sample(2, "q")}], "expires": st.clock.now().replace(year=2030)}
    assert [g["person_id"] for g in f.post("/faces/find", {"query": "q"})["looks_like"]] == [p2]
    f.post(f"/people/{p2}/ignore", {})
    assert f.post("/faces/find", {"query": "q"})["looks_like"] == []
    f.post(f"/people/{p1}/merge", {"into": pid})
    assert {g["person_id"] for g in f.post("/faces/find", {"face_ids": [ids[1][0]]})["looks_like"]} == {pid}
    assert "looks_like" not in f.post("/faces/find", {"person_id": pid})


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-044")
def test_find_044_a_photo_and_a_person_together(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    drop = f.fb.sample(1, "dropped")
    kin, no = _small(f, 1, 2, "kid")
    f.sql("update face set person_id=null, state='unassigned' where id = any(:i)", i=[kin, no])
    f.sql("delete from face_assignment where face_id = any(:i)", i=[kin, no])
    with f.eng.begin() as c:  # both are like the dropped photo and like none of the person's own
        c.execute(sqlalchemy.text("SET LOCAL ROLE opagent_bio"))
        far = np.random.default_rng(3).standard_normal(512)
        base = np.array(drop)
        mine = np.array([v for k, v in stored(f).items() if k in ids[1]])
        away = base - mine.T @ np.linalg.lstsq(mine.T, base, rcond=None)[0]  # the part of it none of them shares
        v = away / np.linalg.norm(away) * 0.95 + far / np.linalg.norm(far) * 0.05
        for i in (kin, no):
            c.execute(
                sqlalchemy.text("update bio.face_embedding set vec = cast(:v as vector) where face_id=:i"),
                {"v": str((v / np.linalg.norm(v)).tolist()), "i": i},
            )
    f.post(f"/faces/{no}/reject", {"person_id": p1})
    st = f.client.app.state.opa
    st.face_queries["q"] = {"faces": [{"vec": drop}], "expires": st.clock.now().replace(year=2030)}

    def found(**b):
        out = f.post("/faces/find", b)
        return out, {h["face_id"] for h in out["sure"] + out["maybe"]}

    out, both = found(person_id=p1, query="q")
    _o, person_only = found(person_id=p1)
    _o, photo_only = found(query="q")
    assert kin in both and kin not in person_only and {kin, no} <= photo_only
    assert both >= person_only and no not in both  # the answer about this person stands
    assert {h["asset_id"] for h in out["sure"]} >= photos(f, ids[1])
    assert [r["face_id"] for r in out["references"]] == [None]
    _o, by_face = found(person_id=p1, face_ids=[kin])
    assert kin in by_face and no not in by_face


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-045")
def test_find_045_as_many_references_as_a_person_would_choose(f):
    f.enable()
    ids = _library(f, people=(1,), per=2)
    f.post("/faces/find", {"face_ids": ids[1] + ["x"] * 198})
    f.post("/faces/find", {"face_ids": ["x"] * 201}, status=422)


@pytest.mark.unit
@pytest.mark.tc("FACE-FIND-045")
def test_find_045_comparing_references_keeps_no_matrix_of_all_pairs():
    import tracemalloc

    from opagent_api.face_math import others_alike

    x = np.random.default_rng(0).standard_normal((5000, 32))
    tracemalloc.start()
    got = others_alike(x)
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert peak < 60_000_000  # all pairs: 200 MB
    v = x[:40] / np.linalg.norm(x[:40], axis=1, keepdims=True)
    sims = v @ v.T - 2 * np.eye(40)
    assert others_alike(x[:40]) == pytest.approx(sims.max(1).tolist(), abs=1e-4)
    assert len(got) == 5000 and others_alike(x[:1]) == [None] and others_alike(x[:0]) == []


@pytest.mark.integration
@pytest.mark.tc("FACE-CLU-014")
def test_clu_014_one_face_per_photo_in_a_group(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=8)
    _aid, (a, b) = f.photo("2025/x/IMG_p1_p1.jpg")
    hub = ids[1][0]
    turned(f, a, hub, 0.95)
    turned(f, b, hub, 0.6)
    vecs = stored(f)
    centre = sum(vecs[i] for i in [*ids[1], a, b])
    keep, drop = (a, b) if vecs[a] @ centre > vecs[b] @ centre else (b, a)
    # as an older version left it: both in one group
    f.post("/faces/cluster")
    p1 = owner(f, hub)[0]
    f.sql("update face set person_id=:p, state='auto' where id = any(:i)", p=p1, i=[a, b])
    run = f.post("/faces/cluster")
    assert run["clusters"] == 2 and owner(f, keep) == (p1, "auto") and owner(f, drop) == (None, "unassigned")
    assert (
        f.sql("select count(*) from face_assignment where face_id=:i and superseded_at is null", i=drop).scalar() == 0
    )
    twice = "select count(*) from (select 1 from face where person_id is not null group by person_id, asset_id having count(*)>1) t"
    assert f.sql(twice).scalar() == 0
    assert f.sql("select person_ids from search_doc where asset_id=:a", a=_aid).scalar() == [p1]


@pytest.mark.unit
@pytest.mark.tc("FACE-CLU-014")
def test_clu_014_the_face_most_like_the_centre_stays_and_confirmed_ones_do():
    from opagent_api.face_math import one_per_photo

    x = np.eye(8, dtype=np.float32)[[0] * 6]
    x[1] = [0.8, 0.6, 0, 0, 0, 0, 0, 0]
    x[5] = [0.6, 0.8, 0, 0, 0, 0, 0, 0]
    photo = np.array([0, 0, 1, 2, 3, 3])
    said = np.zeros(6, dtype=bool)
    assert one_per_photo(x, [[0, 1, 2, 3, 4, 5]], photo, said) == ([[0, 2, 3, 4]], [1, 5])
    said[[1, 4, 5]] = True  # a person said so: both faces of photo 3 stay, and in photo 0 the one that was said
    assert one_per_photo(x, [[0, 1, 2, 3, 4, 5]], photo, said) == ([[1, 2, 3, 4, 5]], [0])
    # the same photo in two groups is two people; a group too small afterwards is none
    assert one_per_photo(x, [[0, 2, 3], [1, 4, 5]], photo, np.zeros(6, dtype=bool)) == ([[0, 2, 3]], [1, 4, 5])


@pytest.mark.integration
@pytest.mark.tc("FACE-ASN-008")
def test_asn_008_a_new_photo_gives_a_person_one_face(f):
    """回歸：掃描新照片時，同一張照片裡長得像的兩張臉會都歸給同一個人（孩子和手足）。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=8)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    f.post(f"/people/{p1}/name", {"name": "Mei"})
    _aid, (a, b) = f.photo("2026/x/IMG_p1_p1.jpg")
    owners = [owner(f, a), owner(f, b)]
    assert owners.count((p1, "auto")) == 1
    other = a if owners[1] == (p1, "auto") else b
    assert owner(f, other)[1] != "auto"


def undo_item(f, pid, item, status=200):
    return f.post(f"/people/{pid}/history/{item}/undo", status=status)


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-018")
def test_mgt_018_everything_said_about_a_person_is_listed_and_can_be_undone(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    p1, p2 = owner(f, ids[1][0])[0], owner(f, ids[2][0])[0]
    kid = _small(f, 1, 4, "kid")
    f.post(f"/people/{p1}/name", {"name": "小明"})
    before = history(f)
    assert f.get(f"/people/{p1}/history") == {"items": []}
    f.post(f"/people/{p1}/review", {"yes": kid[:2], "no": kid[2:3]})
    f.post(
        "/people/from-find",
        {"person_id": p1, "face_ids": ids[3][:4], "reference_face_ids": ids[3][:1], "confirm_mixed": True},
    )
    f.post(f"/people/{p2}/merge", {"into": p1})  # a second group of the same person
    f.post(f"/people/{p1}/review", {"yes": [], "no": ids[1][:2]})
    f.post(f"/faces/{kid[3]}/confirm", {"person_id": p1})
    f.post(f"/faces/{ids[1][2]}/reject", {"person_id": p1})
    items = f.get(f"/people/{p1}/history")["items"]
    assert [(i["kind"], i["yes"], i["no"], i["assigned"]) for i in items] == [
        ("removed", 0, 1, 0),
        ("review", 1, 0, 0),
        ("removed", 0, 2, 0),
        ("merged", 0, 0, 6),
        ("saved", 1, 0, 3),
        ("review", 2, 1, 0),
    ]
    assert all(i["undoable"] and datetime.fromisoformat(i["at"]) for i in items)
    merged = items[3]["id"]
    assert undo_item(f, p1, merged) == {"restored": 6}
    assert {owner(f, i)[0] for i in ids[2]} == {p2} and p2 in {p["id"] for p in f.get("/people")["people"]}
    undo_item(f, p1, merged, status=404)
    undo_item(f, p1, "999999", status=404)
    undo_item(f, p2, items[0]["id"], status=404)  # someone else's
    undo_item(f, p1, "x", status=404)
    now = f.get(f"/people/{p1}/history")["items"]
    assert [i["undoable"] for i in now] == [True, True, True, False, True, True] and now[3]["assigned"] == 6
    for i in (4, 0, 5, 2, 1):  # in any order
        undo_item(f, p1, items[i]["id"])
    assert history(f) == before
    assert not any(i["undoable"] for i in f.get(f"/people/{p1}/history")["items"])
    assert f.client.get("/api/v1/people/nobody/history", headers=f.ui).status_code == 404


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-018")
def test_mgt_018_later_decisions_stand_whatever_is_undone(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    p1, p2, p3 = (owner(f, ids[k][0])[0] for k in (1, 2, 3))
    a, b, c = ids[1][:3]
    first = lambda pid: f.get(f"/people/{pid}/history")["items"][0]["id"]
    f.post(f"/people/{p2}/review", {"yes": [a, b, c], "no": []})
    to2 = first(p2)
    f.post(f"/people/{p3}/review", {"yes": [a], "no": []})
    to3 = first(p3)
    f.post(f"/people/{p2}/review", {"yes": [], "no": [b]})
    not2 = first(p2)
    undo_item(f, p2, to2)
    assert owner(f, a) == (p3, "confirmed")  # said later
    assert owner(f, b) == (p1, "auto") and owner(f, c) == (p1, "auto")
    undo_item(f, p3, to3)
    assert owner(f, a) == (p1, "auto")  # not back to the answer already taken back
    f.post(f"/people/{p1}/review", {"yes": [], "no": [c]})
    f.post(f"/people/{p3}/review", {"yes": [c], "no": []})
    undo_item(f, p1, first(p1))
    assert owner(f, c) == (p3, "confirmed")  # the "no" is gone, the later yes is not
    undo_item(f, p3, first(p3))
    assert owner(f, c) == (p1, "auto")
    undo_item(f, p2, not2)
    twice = "select 1 from face_assignment where superseded_at is null and kind<>'rejected' group by face_id having count(*)>1"
    assert f.sql(twice).all() == []


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-018")
def test_mgt_018_the_older_undo_routes_mark_the_same_items(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    p1, p2 = owner(f, ids[1][0])[0], owner(f, ids[2][0])[0]
    kid = _small(f, 1, 1, "kid")
    state = lambda pid: [i["undoable"] for i in f.get(f"/people/{pid}/history")["items"]]
    f.post(f"/people/{p1}/review", {"yes": kid, "no": []})
    m = f.post(f"/people/{p2}/merge", {"into": p1})["undo_token"]
    assert state(p1) == [True, True]
    f.post(f"/people/merges/{m}/undo")
    assert state(p1) == [False, True]
    f.post(f"/people/merges/{m}/undo", status=404)
    f.post(f"/people/{p1}/review/undo")
    assert state(p1) == [False, False]
    saved = f.post("/people/from-find", {"name": "A", "face_ids": ids[3]})
    pid = saved["person_id"]
    f.post(f"/people/{pid}/review", {"yes": kid, "no": []})
    undo_item(f, pid, f.get(f"/people/{pid}/history")["items"][1]["id"])
    f.post(f"/people/from-find/{saved['undo_token']}/undo", status=404)
    assert owner(f, kid[0]) == (pid, "confirmed") and state(pid) == [True, False]
    # taken from one person into a new one: both know, and either can take it back
    new = f.post(f"/people/{p1}/split", {"face_ids": ids[1][:2]})["person_id"]
    old = f.get(f"/people/{p1}/history")["items"][0]
    assert (old["kind"], old["assigned"]) == ("split", 2)  # FACE-MGT-027: said as what it was, no longer as a "no"
    assert f.get(f"/people/{new}/history")["items"][0]["assigned"] == 2
    undo_item(f, p1, old["id"])
    assert owner(f, ids[1][0]) == (p1, "auto") and f.sql("select 1 from person where id=:p", p=new).first() is None
    solo = f.post(f"/faces/{kid[0]}/name", {"name": "B"})["person_id"]
    undo_item(f, solo, f.get(f"/people/{solo}/history")["items"][0]["id"])
    assert owner(f, kid[0]) == (pid, "confirmed") and f.sql("select 1 from person where id=:p", p=solo).first() is None
    f.post("/faces/disable", {"delete": False})
    undo_item(f, pid, "1", status=409)


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-018")
def test_mgt_018_a_face_does_not_come_back_to_someone_who_was_merged_away(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    p1, p2, p3 = (owner(f, ids[k][0])[0] for k in (1, 2, 3))
    before = history(f)
    face = ids[1][0]
    f.post(f"/people/{p2}/review", {"yes": [face], "no": []})
    f.post(f"/people/{p1}/merge", {"into": p3})
    undo_item(f, p2, f.get(f"/people/{p2}/history")["items"][0]["id"])
    assert owner(f, face) == (p3, "auto")  # with the rest of its group
    undo_item(f, p3, f.get(f"/people/{p3}/history")["items"][0]["id"])
    assert history(f) == before


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-018")
def test_mgt_018_a_name_taken_since_is_said_not_a_crash(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    p1, p2, p3 = (owner(f, ids[k][0])[0] for k in (1, 2, 3))
    f.post(f"/people/{p1}/name", {"name": "Mei"})
    f.post(f"/people/{p1}/merge", {"into": p2})
    f.post(f"/people/{p3}/name", {"name": "mei"})
    item = f.get(f"/people/{p2}/history")["items"][0]["id"]
    out = undo_item(f, p2, item, status=409)
    assert (out["code"], out["person_id"]) == ("PERSON_NAME_TAKEN", p3)
    f.post(f"/people/{p3}/name", {"name": "Lin"})
    assert undo_item(f, p2, item) == {"restored": 6}


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-046")
def test_find_046_photos_taken_out_of_a_person_stay_out(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=10)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    f.post(f"/people/{p1}/name", {"name": "小明"})
    extra = _small(f, 1, 1, "found")
    f.sql("update face set person_id=null, state='unassigned' where id=:i", i=extra[0])
    f.sql("delete from face_assignment where face_id=:i", i=extra[0])
    f.post("/people/from-find", {"person_id": p1, "face_ids": extra})
    online = f.photo("2026/n/IMG_p1.jpg")[1][0]
    f.post(f"/faces/{ids[1][1]}/confirm", {"person_id": p1})
    out = {"cluster": ids[1][0], "confirmed": ids[1][1], "find": extra[0], "online_knn": online}
    for method, fid in out.items():
        kind, m, pid = f.sql(
            "select kind, method, person_id from face_assignment where face_id=:i and superseded_at is null", i=fid
        ).one()
        assert pid == p1 and method in (kind, m)
    f.post(f"/people/{p1}/review", {"yes": [], "no": list(out.values())})
    assert {owner(f, i) for i in out.values()} == {(None, "unassigned")}
    got = f.post("/faces/find", {"person_id": p1})
    assert {h["face_id"] for h in got["sure"] + got["maybe"]} == set(ids[1][2:])
    found = f.post("/search", {"q": "小明", "plan": True, "limit": 50})["items"]
    assert {h["asset_id"] for h in found} == photos(f, ids[1][2:])
    assert f.get(f"/people/{p1}/candidates")["references"] == 8
    f.post("/faces/cluster")
    assert not {owner(f, i)[0] for i in out.values()} & {p1}
    # nobody left: not one of the removed is searched with either
    f.post(f"/people/{p1}/review", {"yes": [], "no": ids[1][2:]})
    got = f.post("/faces/find", {"person_id": p1})
    assert got["sure"] == got["maybe"] == []


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-047")
def test_find_047_two_people_in_one_list_are_pointed_out(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=5)
    people = f.sql("select count(*) from person").scalar()
    out = f.post("/people/from-find", {"name": "A", "face_ids": ids[1] + ids[2][:4] + ids[3][:2]}, status=409)
    assert out["code"] == "FACES_DIFFER" and [g["faces"] for g in out["groups"]] == [5, 4]
    for g, k in zip(out["groups"], (1, 2), strict=True):
        assert set(g["cover"]) == {"asset_id", "ch", "bbox"} and g["cover"]["asset_id"] in photos(f, ids[k])
    # two references unlike each other, whatever else is listed
    two = {"name": "A", "face_ids": ids[1][1:], "reference_face_ids": [ids[1][0], ids[2][0]]}
    out = f.post("/people/from-find", two, status=409)
    assert out["code"] == "FACES_DIFFER" and [g["faces"] for g in out["groups"]] == [5, 1]
    assert f.sql("select count(*) from person").scalar() == people  # nothing was written
    assert f.sql("select count(*) from face_assignment").scalar() == 0
    ok = f.post("/people/from-find", {**two, "confirm_mixed": True})  # one person at two ages
    assert ok["assigned"] == 6
    # a stray or two is not another person, and the ones skipped do not count
    assert f.post("/people/from-find", {"name": "B", "face_ids": ids[3] + ids[2][1:3]})["assigned"] == 7
    assert f.post("/people/from-find", {"name": "C", "face_ids": ids[1]}, status=409)["code"] == "FACES_TAKEN"


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-048")
def test_find_048_which_reference_does_not_fit(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=3)

    def fits(*faces):
        return [r["with_most"] for r in f.post("/faces/find", {"face_ids": list(faces)})["references"]]

    assert fits(ids[1][0]) == [True] and fits(*ids[1]) == [True] * 3
    assert fits(ids[1][0], ids[2][0]) == [True, True]  # no telling which of two
    assert fits(ids[1][0], ids[2][0], ids[1][1]) == [True, False, True]
    assert fits(ids[1][0], ids[2][0], ids[1][1], ids[2][1]) == [True] * 4  # two and two
    assert fits(*ids[1], ids[2][0], ids[3][0]) == [True] * 3 + [False] * 2
    assert fits(ids[1][0], "gone", ids[1][1]) == [True] * 3


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-019")
def test_mgt_019_merges_never_go_round_in_a_circle(f):
    """回歸（安全審查）：把人併進自己會讓他消失；A 併入 B、B 又併入 A 之後，復原會永遠停不下來。"""
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    a, b, d = (owner(f, ids[p][0])[0] for p in (1, 2, 3))
    f.post(f"/people/{a}/merge", {"into": a}, status=409)
    f.post(f"/people/{a}/merge", {"into": "nobody"}, status=404)
    f.post("/people/nobody/merge", {"into": a}, status=404)
    assert len(f.get("/people")["people"]) == 3
    f.post(f"/people/{b}/review", {"yes": [], "no": [ids[2][0]]})
    f.post(f"/people/{a}/merge", {"into": b})
    f.post(f"/people/{b}/merge", {"into": a}, status=409)  # a is part of b now
    f.post(f"/people/{a}/merge", {"into": d}, status=409)
    f.post(f"/people/{b}/merge", {"into": d})  # a chain is fine
    assert owner(f, ids[1][0])[0] == d
    # a circle left by an older version does not hang the undo
    f.sql("update person set merged_into = :a where id = :b", a=a, b=b)
    f.post(f"/people/{b}/review/undo", {})


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-020")
def test_mgt_020_an_undo_takes_back_the_answer_it_was_offered_for(f):
    """回歸：兩個分頁各標一張，第一個分頁的復原收回了第二個分頁的答案。"""
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1, p2 = owner(f, ids[1][0])[0], owner(f, ids[2][0])[0]
    a, b, d = _small(f, 1, 3, "kid")
    one = f.post(f"/people/{p1}/review", {"yes": [a], "no": []})
    two = f.post(f"/people/{p1}/review", {"yes": [b], "no": []})
    assert [i["id"] for i in f.get(f"/people/{p1}/history")["items"]] == [two["id"], one["id"]]
    assert f.post(f"/people/{p1}/review/undo", {"id": one["id"]}) == {"restored": 1}
    assert owner(f, a)[1] != "confirmed" and owner(f, b) == (p1, "confirmed")
    f.post(f"/people/{p1}/review/undo", {"id": one["id"]}, status=404)
    f.post(f"/people/{p2}/review/undo", {"id": two["id"]}, status=404)
    f.post(f"/people/{p1}/review/undo", {"id": "x"}, status=404)
    assert owner(f, b) == (p1, "confirmed")
    f.post(f"/people/{p1}/review", {"yes": [d], "no": []})
    r = f.client.post(f"/api/v1/people/{p1}/review/undo", headers=f.ui)  # no body: the newest, as before
    assert r.status_code == 200 and owner(f, d)[1] != "confirmed" and owner(f, b) == (p1, "confirmed")


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-021")
def test_mgt_021_a_named_person_without_photos_is_still_there(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=4)
    f.post("/faces/cluster")
    p1, p2 = owner(f, ids[1][0])[0], owner(f, ids[2][0])[0]
    f.post(f"/people/{p1}/name", {"name": "小明"})
    gone = f.post(f"/people/{p1}/review", {"yes": [], "no": ids[1]})
    f.post(f"/people/{p2}/review", {"yes": [], "no": ids[2]})
    p = f.get(f"/people/{p1}")
    assert (p["name"], p["face_count"], p["asset_count"], p["cover"], p["faces"]) == ("小明", 0, 0, None, [])
    assert f.get("/people")["people"] == []
    got = f.client.get("/api/v1/people", params={"q": "小"}, headers=f.ui).json()["people"]
    assert [(x["id"], x["asset_count"]) for x in got] == [(p1, 0)]
    assert f.get(f"/people/{p1}/history")["items"][0]["id"] == gone["id"]
    undo_item(f, p1, gone["id"])
    assert f.get(f"/people/{p1}")["asset_count"] == 4
    assert f.client.get(f"/api/v1/people/{p2}", headers=f.ui).status_code == 404  # no name, no photos: nobody


@pytest.mark.integration
@pytest.mark.tc("FACE-FIND-049")
def test_find_049_someone_else_is_not_absorbed_without_a_question(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    p1 = owner(f, ids[1][0])[0]
    f.post(f"/people/{p1}/name", {"name": "小明"})
    before = history(f)

    def add(faces, status=200, **kw):
        return f.post("/people/from-find", {"person_id": p1, "face_ids": faces, **kw}, status=status)

    out = add(ids[2], 409)
    assert out["code"] == "FACES_DIFFER" and [g["faces"] for g in out["groups"]] == [6, 6]
    for g, k in zip(out["groups"], (1, 2), strict=True):  # the person first
        assert set(g["cover"]) == {"asset_id", "ch", "bbox"} and g["cover"]["asset_id"] in photos(f, ids[k])
    assert [g["faces"] for g in add(ids[2][:1], 409)["groups"]] == [6, 1]  # one photo of someone else, too
    more = _small(f, 1, 4, "kid")
    f.sql("update face set person_id=null, state='unassigned' where id = any(:i)", i=more)
    f.sql("delete from face_assignment where face_id = any(:i)", i=more)
    before = history(f)
    assert [g["faces"] for g in add(more + ids[2][:3] + ids[3][:4], 409)["groups"]] == [10, 4, 3]
    add([*more], 409, reference_face_ids=ids[2][:1])  # it would be confirmed
    assert history(f) == before
    assert add(ids[1])["assigned"] == 6  # theirs already
    assert add(more + ids[2][:1])["assigned"] == 5  # a stray among many alike, as in a new person's list
    assert add(ids[3], confirm_mixed=True)["assigned"] == 6  # the same person at another age
    assert add(ids[2])["assigned"] == 6  # and one of these is theirs now, so the rest are like them


@pytest.mark.integration
@pytest.mark.tc("FACE-MGT-022")
def test_mgt_022_history_shows_a_few_of_the_faces(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1, p2 = owner(f, ids[1][0])[0], owner(f, ids[2][0])[0]
    f.post(f"/people/{p1}/review", {"yes": [], "no": ids[1][:1]})
    f.post(f"/people/{p2}/merge", {"into": p1})
    merged, removed = f.get(f"/people/{p1}/history")["items"]
    assert len(merged["faces"]) == 4 and {x["asset_id"] for x in merged["faces"]} <= photos(f, ids[2])
    assert {x["asset_id"] for x in removed["faces"]} == photos(f, ids[1][:1])
    assert all(set(x) == {"asset_id", "ch", "bbox"} and len(x["bbox"]) == 4 for x in merged["faces"])
    assert (merged["undone"], merged["undoable"]) == (False, True)
    undo_item(f, p1, merged["id"])
    merged = f.get(f"/people/{p1}/history")["items"][0]
    assert (merged["undone"], merged["undoable"], merged["assigned"]) == (True, False, 6)
    f.sql("delete from face where id = any(:i)", i=ids[1][:1])  # the photo is gone: nothing to undo, not undone
    removed = f.get(f"/people/{p1}/history")["items"][1]
    assert (removed["undone"], removed["undoable"], removed["faces"]) == (False, False, [])


@pytest.mark.unit
@pytest.mark.tc("FACE-PERF-015")
def test_one_photo_to_find_someone_with_loads_no_graph_library():
    """回歸：服務啟動後第一次「找一個人」要 1.5～5 秒，之後 0.02 秒：為了一張參考照片先載入 scipy（冷啟動 2.8 秒）。"""
    import subprocess
    import sys

    code = (
        "import sys, numpy as np\nfrom opagent_api import face_math as m\n"
        "assert m.with_most(np.ones((1, 8), dtype='float32')) == [True] and m.linked(np.ones((0, 8))).tolist() == []\n"
        "assert m.others_alike(np.ones((1, 8))) == [None]\nsys.exit('scipy' in sys.modules)"
    )
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr or "scipy was loaded"
