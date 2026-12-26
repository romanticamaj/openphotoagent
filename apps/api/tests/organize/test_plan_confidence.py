"""The thresholds chosen in 整理 belong to that plan: its folders and its questions (ADR-0092)."""

import pytest
from opagent_api.db import write_setting
from sqlalchemy import text

from .test_by_content import CONTENT, _drain, _job, _plan, _reviews, _src, _unsure

LOOSE = {"accept": 0.55, "review": 0.55}


def _folders(client, job):
    return {a["asset_id"]: a["dst_rel"].split("/")[0] for a in _plan(client, job)["actions"]}


def _preview(client, w, src):
    pv = client.post("/api/v1/previews", json={**CONTENT, "source_id": src, "k": 10}).json()
    _drain(w)
    return client.get(f"/api/v1/previews/{pv['id']}").json()


def _apply(client, accept):
    """What 「套用」 on a benchmark stores (BENCH-003)."""
    with client.app.state.opa.engine.begin() as c:
        write_setting(c, "default", "thresholds", {"default": {"accept": accept}}, merge=True)


@pytest.mark.integration
@pytest.mark.tc("ORG-055")
@pytest.mark.parametrize("analysed_before", [False, True])
def test_org_055_the_chosen_thresholds_decide_the_plan(embedded_pg, sandbox_tree, tmp_path, analysed_before):
    """The same for photos analysed now and for those analysed by an earlier plan."""
    client, w = _unsure(embedded_pg, sandbox_tree, tmp_path, 6)
    src = _src(client)
    if analysed_before:
        first = _job(client, w, src)
        assert _reviews(client, first["id"])["count"] == 6  # at 0.80 every one is a question
        client.post(f"/api/v1/output-plans/{first['plan_id']}/discard", json={})
    job = _job(client, w, src, thresholds=LOOSE)
    assert "其他" not in _folders(client, job).values()
    assert _reviews(client, job["id"])["count"] == 0
    # the rest of the library is judged as before: this choice was for one plan
    after = _job(client, w, src)
    assert _reviews(client, after["id"])["count"] == 6


@pytest.mark.integration
@pytest.mark.tc("ORG-055")
def test_org_055_a_stricter_choice_asks_more(embedded_pg, sandbox_tree, tmp_path):
    from opagent_inference.fake import FakeBackend

    client, w = _unsure(embedded_pg, sandbox_tree, tmp_path, 6)
    w.backend = FakeBackend(vlm_p=0.9)
    src = _src(client)
    usual = _job(client, w, src)
    assert _reviews(client, usual["id"])["count"] == 0
    client.post(f"/api/v1/output-plans/{usual['plan_id']}/discard", json={})
    strict = _job(client, w, src, thresholds={"accept": 1.0, "review": 0.55})
    asked = _reviews(client, strict["id"])["items"]
    assert len(asked) == 6 and all(r["suggested"]["category"] not in (None, "other") for r in asked)
    assert set(_folders(client, strict).values()) == {"其他"}  # until they are answered


@pytest.mark.integration
@pytest.mark.tc("ORG-056")
@pytest.mark.parametrize(
    "bad",
    [
        {"accept": 0.54, "review": 0.5},
        {"accept": 1.01, "review": 0.55},
        {"accept": 0.6, "review": 0.7},
        {"accept": "NaN", "review": 0.55},
        {"accept": 0.8},
        {"accept": 0.8, "review": 0.55, "min_confidence": 0.0},
    ],
)
def test_org_056_values_that_mean_nothing_are_refused(embedded_pg, sandbox_tree, tmp_path, bad):
    client, _ = _unsure(embedded_pg, sandbox_tree, tmp_path, 1)
    r = client.post("/api/v1/jobs", json={**CONTENT, "source_id": _src(client), "thresholds": bad})
    assert r.status_code == 422, r.text


@pytest.mark.integration
@pytest.mark.tc("ORG-057")
def test_org_057_preview_questions_and_plan_use_the_applied_threshold(embedded_pg, sandbox_tree, tmp_path):
    """回歸：套用基準測試的門檻後，預覽仍用 0.80；計畫把照片放進「其他」，卻沒有問。"""
    from opagent_inference.fake import FakeBackend

    client, w = _unsure(embedded_pg, sandbox_tree, tmp_path, 6)
    w.backend = FakeBackend(vlm_p=0.9)
    _apply(client, 1.0)
    src = _src(client)
    seen = _preview(client, w, src)
    assert seen.get("thresholds") == {"accept": 1.0, "review": 0.5}
    assert {i["decision"] for i in seen["items"]} == {"needs_review"}
    assert client.get("/api/v1/settings/thresholds").json()["default"] == {"accept": 1.0, "review": 0.5}
    with client.app.state.opa.engine.begin() as c:  # analysed by the plan itself, not by the preview before it
        c.execute(text("delete from job_item"))
        c.execute(text("delete from result"))
    job = _job(client, w, src)
    assert set(_folders(client, job).values()) == {"其他"}
    asked = _reviews(client, job["id"])["items"]
    assert len(asked) == 6
    # applied while someone answers: the draft keeps the values it was made with
    _apply(client, 0.55)
    client.post(f"/api/v1/reviews/{asked[0]['id']}", json={"action": "accept"})
    now = client.get(f"/api/v1/jobs/{job['id']}").json()
    where = _folders(client, now)
    assert where.pop(asked[0]["asset_id"]) != "其他"
    assert set(where.values()) == {"其他"}
    plan = _plan(client, now)
    assert plan.get("thresholds") == {"accept": 1.0, "review": 0.5, "from": "settings"}
    assert plan["reviews_pending"] == 5


@pytest.mark.integration
@pytest.mark.tc("ORG-057")
def test_org_057_a_plan_says_where_its_thresholds_came_from(embedded_pg, sandbox_tree, tmp_path):
    client, w = _unsure(embedded_pg, sandbox_tree, tmp_path, 2)
    src = _src(client)
    usual = _plan(client, _job(client, w, src))
    assert usual.get("thresholds") == {"accept": 0.8, "review": 0.5, "from": "default"}
    chosen = _plan(client, _job(client, w, src, thresholds=LOOSE))
    assert chosen["thresholds"] == {**LOOSE, "from": "chosen"} and chosen["reviews_pending"] == 0
    by_date = _plan(client, _job(client, w, src, preset="by-date"))
    assert "thresholds" not in by_date  # no model decided anything there


@pytest.mark.integration
@pytest.mark.tc("REV-113")
def test_rev_113_a_looser_plan_leaves_the_questions_of_another(embedded_pg, sandbox_tree, tmp_path):
    client, w = _unsure(embedded_pg, sandbox_tree, tmp_path, 4)
    st = client.app.state.opa
    src = _src(client)
    strict = _job(client, w, src)
    loose = _job(client, w, src, thresholds=LOOSE)
    from opagent_api import labels
    from opagent_db.schema import result
    from sqlalchemy import select

    with st.engine.begin() as c:  # a new model result reported for the looser plan
        for r in c.execute(select(result.c.asset_id, result.c.id, result.c.raw)).all():
            labels.on_result(st, c, loose["id"], r.asset_id, r.id, r.raw["output"])
    assert _reviews(client, strict["id"])["count"] == 4
    assert _reviews(client, loose["id"])["count"] == 0


@pytest.mark.integration
@pytest.mark.tc("REV-113")
def test_rev_113_a_result_another_job_stored_first_is_asked_about_too(embedded_pg, sandbox_tree, tmp_path):
    """The second report keeps the first result (Q-005); the photo went to 「其他」 and this plan did not ask."""
    from opagent_core.config_hash import config_hash
    from opagent_db.schema import asset, job, result
    from sqlalchemy import insert, select

    client, w = _unsure(embedded_pg, sandbox_tree, tmp_path, 3)
    j = client.post("/api/v1/jobs", json={**CONTENT, "source_id": _src(client)}).json()
    w.run_once()  # the scan: its photos wait for the model
    stages = {"emb": {"pets": 0.6, "food": 0.2}, "vlm": {"category": "pets", "p": 0.3}}
    out = {"category": "pets", "confidence": 0.72, "decision": "needs_review", "stages": stages}
    with client.app.state.opa.engine.begin() as c:
        params = c.execute(select(job.c.params).where(job.c.id == j["id"])).scalar_one()
        for i, aid in enumerate(c.execute(select(asset.c.id)).scalars().all()):
            c.execute(
                insert(result).values(
                    id=f"first{i}",
                    asset_id=aid,
                    task_config_hash=config_hash(params["task_config"]),
                    model_fingerprint=params["fingerprint"],
                    task_type="categorize",
                    category="pets",
                    confidence=0.72,
                    raw={"output": out},
                )
            )
    _drain(w)
    with client.app.state.opa.engine.begin() as c:
        assert c.execute(text("select count(*) from result")).scalar_one() == 3  # the first results were kept
    assert _reviews(client, j["id"])["count"] == 3


@pytest.mark.integration
@pytest.mark.tc("ACT-029")
def test_act_029_answering_does_not_fill_the_activity_list(embedded_pg, sandbox_tree, tmp_path):
    """回歸：每答一張待確認就多一列「建立整理計畫 · 完成」；等待中的計畫也不說還有幾張沒回答。"""
    client, w = _unsure(embedded_pg, sandbox_tree, tmp_path, 4)
    job = _job(client, w, _src(client))
    for r in _reviews(client, job["id"])["items"][:3]:
        client.post(f"/api/v1/reviews/{r['id']}", json={"action": "accept"})
    ops = client.get("/api/v1/operations", params={"status": "all"}).json()
    assert sum(o["type"] == "output.plan" for o in ops) == 1
    row = next(o for o in ops if o["id"] == job["id"])
    now = client.get(f"/api/v1/jobs/{job['id']}").json()
    assert row["subject"]["plan_id"] == now["plan_id"] != job["plan_id"]
    assert row["subject"]["reviews_pending"] == 1
