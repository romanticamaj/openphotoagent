"""「一類一類看」 (REV-094..): many suggestions of one category confirmed at once, only those that were on screen."""

import pytest
from opagent_inference.fake import FakeBackend
from sqlalchemy import text

from .test_by_content import _job, _photos, _plan, _setup, _src


def _asked(embedded_pg, sandbox_tree, tmp_path, n=12):
    """A job whose photos all wait: 2 of 3 are suggested as food, the others as pets."""
    _photos(sandbox_tree.photos, "lib", n)
    client, w = _setup(embedded_pg.dsn, sandbox_tree.roots, tmp_path / "w", FakeBackend(), FakeBackend(vlm_p=0.9))
    j = _job(client, w, _src(client))
    from opagent_db.schema import engine_for

    eng = engine_for(embedded_pg.dsn)
    with eng.begin() as c:
        c.execute(text("DELETE FROM review"))
        ids = c.execute(text("SELECT DISTINCT asset_id FROM job_item WHERE job_id=:j ORDER BY 1"), {"j": j["id"]})
        for i, (a,) in enumerate(ids.all()):
            sug = '{"category": "%s", "confidence": 0.9, "candidates": []}' % ("pets" if i % 3 == 0 else "food")
            c.execute(
                text(
                    "INSERT INTO review(id, asset_id, job_id, status, reason, suggested, created_at)"
                    " VALUES (:r, :a, :j, 'pending', 'low_confidence', CAST(:s AS jsonb), now())"
                ),
                {"r": f"rv{i:02d}", "a": a, "j": j["id"], "s": sug},
            )
    return client, j, eng


@pytest.mark.integration
@pytest.mark.tc("REV-094")
def test_rev_094_the_queue_is_told_by_category(embedded_pg, sandbox_tree, tmp_path):
    client, j, _ = _asked(embedded_pg, sandbox_tree, tmp_path)
    out = client.get(f"/api/v1/reviews?job_id={j['id']}&groups=true").json()
    assert out["groups"] == [{"category": "food", "count": 8}, {"category": "pets", "count": 4}]
    pets = client.get(f"/api/v1/reviews?job_id={j['id']}&category=pets&limit=3").json()
    assert pets["count"] == 4 and len(pets["items"]) == 3
    assert {r["suggested"]["category"] for r in pets["items"]} == {"pets"}
    assert "groups" not in client.get(f"/api/v1/reviews?job_id={j['id']}").json()


@pytest.mark.integration
@pytest.mark.tc("REV-095")
def test_rev_095_only_the_listed_ones_are_confirmed_and_can_be_taken_back(embedded_pg, sandbox_tree, tmp_path):
    client, j, _ = _asked(embedded_pg, sandbox_tree, tmp_path)
    food = [r["id"] for r in client.get(f"/api/v1/reviews?category=food&job_id={j['id']}").json()["items"]]
    pets = [r["id"] for r in client.get(f"/api/v1/reviews?category=pets&job_id={j['id']}").json()["items"]]
    client.post(f"/api/v1/reviews/{food[0]}", json={"action": "correct", "category": "people"})  # answered meanwhile
    # one of another category and one unknown are left alone: only what was seen as food is said to be food
    body = {"category": "food", "review_ids": [*food[:5], pets[0], "nope", food[1]]}
    out = client.post("/api/v1/reviews/confirm", json=body).json()
    assert out["confirmed"] == food[1:5]
    left = client.get(f"/api/v1/reviews?job_id={j['id']}&groups=true").json()
    assert left["groups"] == [{"category": "pets", "count": 4}, {"category": "food", "count": 3}]
    done = {r["id"]: r for r in client.get(f"/api/v1/reviews?job_id={j['id']}&status=approved").json()["items"]}
    assert set(done) == set(food[1:5]) and all(r["final"]["category"] == "food" for r in done.values())
    plan = _plan(client, client.get(f"/api/v1/jobs/{j['id']}").json())
    assert plan["status"] == "draft"  # nothing is moved: the plan still waits for its approval
    to = {a["asset_id"]: a["dst_rel"].split("/")[0] for a in plan["actions"] if a.get("dst_rel")}
    assert {to[r["asset_id"]] for r in done.values()} == {"美食"}

    back = client.post("/api/v1/reviews/reopen", json={"review_ids": [*out["confirmed"], food[0]]}).json()
    assert back["reopened"] == food[1:5]  # what was answered one at a time is not touched by it
    assert client.get(f"/api/v1/reviews?job_id={j['id']}&groups=true").json()["groups"][0] == {
        "category": "food",
        "count": 7,
    }


@pytest.mark.integration
@pytest.mark.tc("REV-096")
def test_rev_096_a_batch_has_a_limit_and_needs_a_category(embedded_pg, sandbox_tree, tmp_path):
    client, _j, _ = _asked(embedded_pg, sandbox_tree, tmp_path, n=3)
    for body in (
        {"category": "food", "review_ids": []},
        {"category": "", "review_ids": ["rv00"]},
        {"category": "food", "review_ids": [f"x{i}" for i in range(201)]},
    ):
        assert client.post("/api/v1/reviews/confirm", json=body).status_code == 422


@pytest.mark.integration
@pytest.mark.tc("REV-100")
def test_rev_100_the_next_batch_begins_after_the_last_photo_seen(embedded_pg, sandbox_tree, tmp_path):
    """回歸：點掉的照片還在排隊的最前面，每一批都先被它們佔掉，500 張時幾批之後畫面只剩 1 張。"""
    client, j, eng = _asked(embedded_pg, sandbox_tree, tmp_path)
    url = f"/api/v1/reviews?job_id={j['id']}&category=food"
    everything = [r["id"] for r in client.get(url).json()["items"]]
    first = [r["id"] for r in client.get(url + "&limit=3").json()["items"]]
    out = client.get(f"{url}&limit=3&after={first[-1]}").json()
    assert [r["id"] for r in out["items"]] == everything[3:6]
    assert out["count"] == 8  # of the category: where the page is does not change how many wait
    with eng.begin() as c:
        c.execute(text("DELETE FROM review WHERE id=:i"), {"i": first[-1]})
    assert [r["id"] for r in client.get(f"{url}&limit=2&after={first[-1]}").json()["items"]] == first[:2]


@pytest.mark.integration
@pytest.mark.tc("REV-101")
def test_rev_101_asked_again_after_a_lost_answer(embedded_pg, sandbox_tree, tmp_path):
    """回歸：確認成功但回應遺失，再按一次顯示「已確認 0 張」，那一批就沒有復原了。"""
    client, j, _ = _asked(embedded_pg, sandbox_tree, tmp_path)
    food = [r["id"] for r in client.get(f"/api/v1/reviews?category=food&job_id={j['id']}").json()["items"]]
    body = {"category": "food", "review_ids": food[:4]}
    assert client.post("/api/v1/reviews/confirm", json=body).json()["confirmed"] == food[:4]
    client.post(f"/api/v1/reviews/{food[0]}", json={"action": "correct", "category": "people"})
    assert client.post("/api/v1/reviews/confirm", json=body).json()["confirmed"] == food[1:4]


@pytest.mark.integration
@pytest.mark.tc("REV-102")
def test_rev_102_not_taken_back_once_the_files_are_copied(embedded_pg, sandbox_tree, tmp_path):
    """回歸：計畫執行完還能「復原」，照片回到待確認，檔案卻已經在資料夾裡。"""
    client, j, eng = _asked(embedded_pg, sandbox_tree, tmp_path)
    food = [r["id"] for r in client.get(f"/api/v1/reviews?category=food&job_id={j['id']}").json()["items"]]
    client.post("/api/v1/reviews/confirm", json={"category": "food", "review_ids": food})
    for status in ("applying", "completed"):
        with eng.begin() as c:
            c.execute(text("UPDATE job SET status=:s WHERE id=:j"), {"s": status, "j": j["id"]})
        r = client.post("/api/v1/reviews/reopen", json={"review_ids": food})
        assert r.status_code == 409 and r.json()["code"] == "REVIEW_ALREADY_APPLIED"
    assert client.get(f"/api/v1/reviews?job_id={j['id']}&status=approved").json()["count"] == 8


@pytest.mark.integration
@pytest.mark.tc("REV-107")
def test_rev_107_which_of_them_still_wait(embedded_pg, sandbox_tree, tmp_path):
    client, j, _ = _asked(embedded_pg, sandbox_tree, tmp_path)
    ids = [r["id"] for r in client.get(f"/api/v1/reviews?job_id={j['id']}").json()["items"]]
    client.post(f"/api/v1/reviews/{ids[0]}", json={"action": "skip"})
    out = client.post("/api/v1/reviews/waiting", json={"review_ids": [*ids[:3], "nope"]}).json()
    assert out == {"waiting": ids[1:3]}
    assert client.post("/api/v1/reviews/waiting", json={"review_ids": []}).json() == {"waiting": []}


@pytest.mark.integration
@pytest.mark.tc("REV-108")
def test_rev_108_an_analysis_that_moved_nothing_can_be_taken_back(embedded_pg, sandbox_tree, tmp_path):
    """回歸：只做分析的工作完成後，「復原」也被拒絕，雖然沒有任何檔案動過。"""
    client, j, eng = _asked(embedded_pg, sandbox_tree, tmp_path)
    food = [r["id"] for r in client.get(f"/api/v1/reviews?category=food&job_id={j['id']}").json()["items"]]

    def reopen():
        client.post("/api/v1/reviews/confirm", json={"category": "food", "review_ids": food})
        r = client.post("/api/v1/reviews/reopen", json={"review_ids": food})
        return r.status_code, r.json().get("code"), len(r.json().get("reopened") or [])

    def put(job, plan, params="{}"):
        with eng.begin() as c:
            c.execute(text("UPDATE output_plan SET status=:p WHERE job_id=:j"), {"p": plan, "j": j["id"]})
            c.execute(
                text("UPDATE job SET status=:s, params = params || CAST(:x AS jsonb) WHERE id=:j"),
                {"s": job, "x": params, "j": j["id"]},
            )

    refused = (409, "REVIEW_ALREADY_APPLIED", 0)
    for job, plan in (
        ("applying", "applying"),
        ("completed", "applied"),
        ("completed", "partially_applied"),
        ("completed", "failed"),
        ("undoing", "undoing"),
        ("undone", "undone"),
    ):
        put(job, plan)
        assert reopen() == (refused if plan != "failed" else (200, None, 8)), (job, plan)  # failed: nothing was written
    put("completed", "draft", '{"outcome": "discarded"}')
    assert reopen() == (200, None, 8)  # the plan was thrown away
    with eng.begin() as c:
        c.execute(text("DELETE FROM output_action"))
        c.execute(text("UPDATE job SET plan_id=NULL, kind='label', status='completed' WHERE id=:j"), {"j": j["id"]})
        c.execute(text("DELETE FROM output_plan"))
    assert reopen() == (200, None, 8)
    assert client.get(f"/api/v1/reviews?job_id={j['id']}&category=food").json()["count"] == 8


@pytest.mark.integration
@pytest.mark.tc("REV-116")
def test_rev_116_one_answer_can_be_taken_back(embedded_pg, sandbox_tree, tmp_path):
    client, j, eng = _asked(embedded_pg, sandbox_tree, tmp_path)
    url = "/api/v1/reviews/"

    def one(rid):
        return next(
            r for r in client.get(f"/api/v1/reviews?job_id={j['id']}&status=all").json()["items"] if r["id"] == rid
        )

    def folder(asset_id):
        plan = _plan(client, client.get(f"/api/v1/jobs/{j['id']}").json())
        return next(a["dst_rel"].split("/")[0] for a in plan["actions"] if a["asset_id"] == asset_id)

    before = one("rv01")
    where = folder(before["asset_id"])
    client.post(url + "rv01", json={"action": "correct", "category": "people"})
    assert folder(before["asset_id"]) == "人物" != where
    for body in ({"action": "correct", "category": "people"}, {"action": "accept"}, {"action": "skip"}):
        assert client.post(url + "rv01", json=body).json()["status"] != "pending"
        back = client.post(url + "rv01", json={"action": "undo"})
        assert back.status_code == 200 and one("rv01") == before  # nothing of the answer stays
    assert client.post(url + "rv01", json={"action": "undo"}).json()["status"] == "pending"  # asked twice: the same
    assert folder(before["asset_id"]) == where  # the draft plan goes back with it
    # what was confirmed as a batch is the batch's to take back
    client.post("/api/v1/reviews/confirm", json={"category": "food", "review_ids": ["rv01"]})
    assert client.post(url + "rv01", json={"action": "undo"}).json()["status"] == "approved"
    # and nothing once the files are where the answer sent them
    client.post(url + "rv02", json={"action": "accept"})
    with eng.begin() as c:
        c.execute(text("UPDATE output_plan SET status='applied' WHERE job_id=:j"), {"j": j["id"]})
    late = client.post(url + "rv02", json={"action": "undo"})
    assert late.status_code == 409 and late.json()["code"] == "REVIEW_ALREADY_APPLIED"
    assert one("rv02")["status"] == "approved"
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("REV-120")
def test_rev_120_an_answer_does_not_ask_the_database_about_every_photo(embedded_pg, sandbox_tree, tmp_path):
    """Each answer renders the draft again: two queries a photo made one answer take 4.6 s in a library of 3,000."""
    from opagent_api import labels
    from sqlalchemy import event

    client, j, eng = _asked(embedded_pg, sandbox_tree, tmp_path, n=24)
    ids = [r["id"] for r in client.get(f"/api/v1/reviews?job_id={j['id']}").json()["items"]]
    client.post(f"/api/v1/reviews/{ids[0]}", json={"action": "correct", "category": "people"})
    client.post(f"/api/v1/reviews/{ids[1]}", json={"action": "accept"})
    client.post(f"/api/v1/reviews/{ids[2]}", json={"action": "skip"})
    asked: list[str] = []
    event.listen(eng, "before_cursor_execute", lambda _c, _cur, sql, *_: asked.append(sql))
    with eng.begin() as c:
        got = labels.labels_for(c, j["id"])
        n = len(asked)
        one_by_one = {a: labels.human_label(c, a, j["id"]) for a in got}
    assert len(got) == 24 and n <= 6
    # and the same answers as asking one at a time
    assert sum(h is not None for h in one_by_one.values()) == 3
    for a, human in one_by_one.items():
        if human:
            assert (got[a]["category_key"], got[a]["source"]) == (human["category"], human["source"])
        else:
            assert "suggested" in got[a]
    eng.dispose()
