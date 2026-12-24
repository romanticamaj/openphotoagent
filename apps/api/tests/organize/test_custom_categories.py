"""Custom categories with a description and example photos (03 §3.3, 04 §3.2 ④; backs E2E-B-003)."""

import pytest
from opagent_inference.fake import FakeBackend

from .test_by_content import _drain, _photos, _setup, _src


def _preview(client, w, src, categories):
    pv = client.post(
        "/api/v1/previews", json={"source_id": src, "preset": "custom", "categories": categories, "k": 10}
    ).json()
    _drain(w)
    return client.get(f"/api/v1/previews/{pv['id']}").json(), pv["id"]


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-010")
def test_custom_category_with_examples_estimates_library_hits(embedded_pg, sandbox_tree, tmp_path):
    _photos(sandbox_tree.photos, "", 20)
    client, w = _setup(
        embedded_pg.dsn,
        sandbox_tree.roots,
        tmp_path / "w",
        FakeBackend(scores="mixed", vectors="semantic"),
        FakeBackend(vlm_p=0.9, vectors="semantic"),
    )
    src = _src(client)
    first, _ = _preview(client, w, src, [{"key": "cats", "name": "貓咪", "description": "家裡的貓"}])
    assert first["status"] == "ready" and len(first["items"]) == 10
    examples = [it["asset_id"] for it in first["items"][:3]]
    pv, pid = _preview(
        client, w, src, [{"key": "cats", "name": "貓咪", "description": "家裡的貓", "examples": examples}]
    )
    from opagent_db.schema import engine_for, job
    from sqlalchemy import select

    with engine_for(embedded_pg.dsn).connect() as c:
        tc = c.execute(select(job.c.params).where(job.c.id == pid)).scalar()["task_config"]
    cats = next(x for x in tc["classes"] if x["id"] == "cats")
    assert len(cats["examples"]) == 3 and all({"root_alias", "rel"} <= set(e) for e in cats["examples"])
    assert {x["id"] for x in tc["classes"]} == {"cats", "other"}
    est = pv["estimate"]
    assert est is not None and set(est["distribution"]) <= {"cats", "other"}
    assert est["distribution"].get("cats", 0) >= 3  # the example photos themselves land in their category
    assert {it["asset_id"] for it in pv["items"] if it["category_key"] == "cats"} >= set(examples)


@pytest.fixture
def labeled_library(embedded_pg, sandbox_tree, tmp_path):
    from .test_by_content import _job

    _photos(sandbox_tree.photos, "", 2)
    client, w = _setup(embedded_pg.dsn, sandbox_tree.roots, tmp_path / "w", FakeBackend(scores="high"), FakeBackend())
    src = _src(client)
    first = _job(client, w, src)
    photo = client.post("/api/v1/search", json={}).json()["items"][0]
    return client, w, src, first["id"], photo


def _category(name, description=""):
    return [{"key": "c1", "name": name, "description": description}]


@pytest.mark.integration
@pytest.mark.tc("LABEL-008")
def test_custom_preview_never_replaces_the_library_class_or_model_tags(labeled_library):
    client, w, src, _, before = labeled_library
    _preview(client, w, src, _category("校慶"))
    after = client.post("/api/v1/search", json={}).json()["items"]
    same = next(x for x in after if x["asset_id"] == before["asset_id"])
    assert (same["category"], same["tags"], same["caption"]) == (before["category"], before["tags"], before["caption"])


@pytest.mark.integration
@pytest.mark.tc("LABEL-009")
def test_two_c1_categories_cannot_reinterpret_a_previous_personal_decision(labeled_library):
    from opagent_api import labels
    from opagent_db.schema import review
    from sqlalchemy import insert

    client, w, src, regular, photo = labeled_library
    aid = photo["asset_id"]
    _, old = _preview(client, w, src, _category("寵物"))
    with client.app.state.opa.engine.begin() as c:
        c.execute(
            insert(review).values(
                id="human-c1", asset_id=aid, job_id=old, corrected={"category": "c1"}, status="corrected"
            )
        )
    preview, different = _preview(client, w, src, _category("合約"))
    _, new_description = _preview(client, w, src, _category("寵物", "只要貓"))
    _, same = _preview(client, w, src, _category("寵物"))
    with client.app.state.opa.engine.begin() as c:
        assert labels.human_label(c, aid, old)["category"] == "c1"
        assert labels.human_label(c, aid, same)["category"] == "c1"
        for target in (different, new_description, regular, None):
            assert labels.human_label(c, aid, target) is None
        assert labels.labels_for(c, different)[aid]["source"] != "review"
    assert next(x for x in preview["items"] if x["asset_id"] == aid)["source"] != "review"


@pytest.mark.integration
@pytest.mark.tc("LABEL-010")
def test_library_feedback_does_not_dismiss_unrelated_custom_questions(labeled_library):
    from opagent_api import labels
    from opagent_db.schema import review
    from sqlalchemy import select

    client, w, src, regular, photo = labeled_library
    st, aid = client.app.state.opa, photo["asset_id"]
    _, custom = _preview(client, w, src, _category("校慶"))
    body = {"decision": "needs_review", "category": "c1", "confidence": 0.63}
    with st.engine.begin() as c:
        labels.on_result(st, c, custom, aid, "custom-result", body)
        labels.on_result(st, c, regular, aid, "regular-result", {**body, "category": "pets"})
    assert client.patch(f"/api/v1/assets/{aid}/labels", json={"category": "food"}).is_success
    with st.engine.begin() as c:
        q = select(review.c.status).where(review.c.job_id == custom, review.c.asset_id == aid)
        assert c.execute(q).scalar() == "pending"
        assert labels.human_label(c, aid, regular)["category"] == "food"
        assert labels.human_label(c, aid, custom) is None


@pytest.mark.integration
@pytest.mark.tc("LABEL-011")
def test_an_earlier_normal_correction_does_not_suppress_a_custom_review(labeled_library):
    from opagent_api import labels
    from opagent_db.schema import review
    from sqlalchemy import select

    client, w, src, _, photo = labeled_library
    st, aid = client.app.state.opa, photo["asset_id"]
    assert client.patch(f"/api/v1/assets/{aid}/labels", json={"category": "food"}).is_success
    _, custom = _preview(client, w, src, _category("校慶"))
    with st.engine.begin() as c:
        labels.on_result(st, c, custom, aid, "new-question", {"decision": "needs_review", "category": "c1"})
        q = select(review.c.status).where(review.c.job_id == custom, review.c.asset_id == aid)
        assert c.execute(q).scalar() == "pending"


@pytest.mark.integration
@pytest.mark.tc("EXPLORE-009")
def test_library_examples_make_a_custom_copy_draft_without_changing_originals(labeled_library):
    from .test_by_content import _job, _plan

    client, w, src, _, photo = labeled_library
    aid = photo["asset_id"]
    assert client.patch(f"/api/v1/assets/{aid}/labels", json={"category": "food", "tags": ["親子"]}).is_success
    cats = [{"key": "c1", "name": "週末親子", "description": "", "examples": [aid]}]
    preview, _ = _preview(client, w, src, cats)
    assert next(x for x in preview["items"] if x["asset_id"] == aid)["dst_rel"].startswith("週末親子/")
    work = _job(client, w, src, preset="custom", categories=cats)
    assert work["status"] == "awaiting_approval"
    actions = _plan(client, work)["actions"]
    assert len(actions) == 2 and all(a["action"] == "copy" for a in actions)
    assert next(a for a in actions if a["asset_id"] == aid)["dst_rel"].startswith("週末親子/")
    hit = next(x for x in client.post("/api/v1/search", json={}).json()["items"] if x["asset_id"] == aid)
    assert hit["category"] == "food" and "親子" in hit["tags"]
