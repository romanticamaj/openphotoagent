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
