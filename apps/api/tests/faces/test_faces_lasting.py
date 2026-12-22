"""What a search for someone leaves behind (09b FACE-FIND-038..043, FACE-MGT-016..018): the photos found become a
person, the next search starts from them, and every step can be taken back."""

from datetime import UTC, datetime

import numpy as np
import pytest
import sqlalchemy
from opagent_testing.clock import FakeClock

from .test_faces_api import Faces, _library, _small
from .test_faces_scale import Statements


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
    assert out == {"confirmed": 9002, "rejected": 3} and len(s.sent) < 200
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
    assert one["references"] == [{"face_id": ids[1][0], "alike": None}]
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
