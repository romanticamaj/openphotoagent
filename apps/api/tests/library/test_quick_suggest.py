"""Local classification suggestions never create formal results, reviews or filesystem plans."""

from threading import Thread
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_db.schema import (
    asset,
    asset_location,
    engine_for,
    job,
    output_plan,
    result,
    review,
    search_doc,
    source,
    worker,
    worker_task,
)
from opagent_inference.fake import FakeBackend
from opagent_worker.agent import WorkerAgent
from PIL import Image
from sqlalchemy import func, insert, select, update

pytestmark = pytest.mark.integration
PATH = "/api/v1/quick-suggestions"
UI = {"X-OPA-UI": "1"}


@pytest.fixture
def env(embedded_pg, sandbox_tree, tmp_path):
    eng = engine_for(embedded_pg.dsn)
    with TestClient(create_app(dsn=embedded_pg.dsn)) as client:
        w = WorkerAgent(
            client,
            roots=sandbox_tree.roots,
            home=tmp_path / "quick",
            worker_id="local",
            backend=None,
            embedder=FakeBackend(scores="high"),
        )
        w.register()
        yield SimpleNamespace(client=client, w=w, tree=sandbox_tree, eng=eng)
        w.close()
    eng.dispose()


@pytest.mark.tc("QUICK-004")
def test_quick_task_only_leased_to_the_authorized_process(env):
    with env.eng.begin() as c:
        c.execute(
            insert(worker_task).values(
                id="stale",
                worker_id=env.w.worker_id,
                kind="quick_suggest",
                payload={"boot_id": "old-process", "local_only": True},
            )
        )
    for boot in ("old-process", env.w.boot_id):
        res = env.client.post("/worker-api/v1/lease", json={"worker_id": env.w.worker_id, "boot_id": boot})
        assert res.status_code == 204


def _scan(env):
    for i in range(2):
        Image.new("RGB", (20, 20), (50, i * 100, 10)).save(env.tree.photos / f"{i}.jpg")
    sid = env.client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": ""}).json()["id"]
    assert env.client.post(f"/api/v1/sources/{sid}/scan").is_success
    while env.w.run_once():
        pass
    with env.eng.begin() as c:
        ids = c.execute(select(asset.c.id).order_by(asset.c.id)).scalars().all()
    assert len(ids) == 2
    return ids


def _snapshot(env):
    with env.eng.begin() as c:
        counts = [c.scalar(select(func.count()).select_from(t)) for t in (result, review, output_plan, job, search_doc)]
        assert not c.scalar(select(worker_task.c.id).where(worker_task.c.kind == "quick_suggest"))
        return counts


def _run(env, ids):
    t = Thread(target=env.w.run_once, kwargs={"wait_s": 3})
    t.start()
    try:
        return env.client.post(PATH, json={"asset_ids": ids}, headers=UI)
    finally:
        t.join(timeout=5)


@pytest.mark.tc("QUICK-001")
def test_opt_in_only_for_local_ui_and_ready_worker(env):
    ids = _scan(env)
    before = _snapshot(env)
    assert env.client.get(PATH, headers=UI).json() == {"available": True}
    for headers in ({}, {**UI, "Authorization": "Bearer opagent_pat_test"}):
        assert env.client.post(PATH, json={"asset_ids": ids}, headers=headers).status_code == 403
    with env.eng.begin() as c:
        caps = c.scalar(select(worker.c.capabilities))
        assert "classify" not in caps["models"]
    for patch in ({"quick_suggest": False}, {"deployment": "remote"}, {"models": {}}):
        with env.eng.begin() as c:
            c.execute(update(worker).values(capabilities={**caps, **patch}))
        assert env.client.get(PATH, headers=UI).json() == {"available": False}
        assert env.client.post(PATH, json={"asset_ids": ids}, headers=UI).status_code in (403, 409)
    assert _snapshot(env) == before


@pytest.mark.tc("QUICK-002")
def test_scope_cannot_expand(env):
    ids = _scan(env)
    for body in (
        {"asset_ids": []},
        {"asset_ids": [ids[0], ids[0]]},
        {"asset_ids": [str(i) for i in range(25)]},
        {"asset_ids": ids, "query": {}},
    ):
        assert env.client.post(PATH, json=body, headers=UI).status_code == 422
    assert env.client.post(PATH, json={"asset_ids": [*ids, "gone"]}, headers=UI).status_code == 409
    with env.eng.begin() as c:
        owner = c.execute(select(worker)).one()
        c.execute(insert(worker).values(id="w2", name="elsewhere", roots=owner.roots, capabilities=owner.capabilities))
        c.execute(
            insert(source).values(
                id="s2", worker_id="w2", root_alias="photos", include=[], exclude=[], workspace_id="default"
            )
        )
        c.execute(insert(asset_location).values(id="copy", source_id="s2", asset_id=ids[0], rel_path="0.jpg"))
    assert env.client.post(PATH, json={"asset_ids": ids}, headers=UI).status_code == 409
    _snapshot(env)


@pytest.mark.tc("QUICK-004")
def test_replaced_photo_does_not_get_a_suggestion(env):
    ids = _scan(env)
    before = _snapshot(env)
    Image.new("RGB", (60, 60), "white").save(env.tree.photos / "0.jpg")
    assert _run(env, ids).status_code == 409
    assert _snapshot(env) == before


@pytest.mark.tc("QUICK-006")
def test_only_an_explicit_human_correction_changes_labels(env):
    ids = _scan(env)
    before = _snapshot(env)
    res = _run(env, ids[::-1])
    assert res.status_code == 200, res.text
    assert [r["asset_id"] for r in res.json()["items"]] == ids[::-1]
    assert "root_alias" not in res.text and ".jpg" not in res.text and "caption" not in res.text
    assert _snapshot(env) == before
    sid = env.client.post("/api/v1/selections", headers=UI, json={"asset_ids": ids[:1]}).json()["id"]
    changed = env.client.post(f"/api/v1/selections/{sid}/labels", headers=UI, json={"category": "food"})
    assert changed.json() == {"updated": 1}
    with env.eng.begin() as c:
        assert c.execute(select(review.c.asset_id, review.c.corrected)).all() == [(ids[0], {"category": "food"})]


@pytest.mark.tc("QUICK-006")
def test_repeated_preview_never_retires_pending_or_replaces_corrections(env):
    ids = _scan(env)
    with env.eng.begin() as c:
        c.execute(insert(review).values(id="pending", asset_id=ids[0], status="pending"))
        c.execute(
            insert(review).values(id="mine", asset_id=ids[1], status="corrected", corrected={"category": "plants"})
        )
    for _ in range(2):
        assert _run(env, ids).is_success
    with env.eng.begin() as c:
        assert c.scalar(select(review.c.status).where(review.c.id == "pending")) == "pending"
        assert c.scalar(select(review.c.corrected).where(review.c.id == "mine")) == {"category": "plants"}
        assert c.scalar(select(func.count()).select_from(result)) == 0


@pytest.mark.tc("QUICK-004")
def test_wrong_model_or_wrong_assets_are_never_returned(env, monkeypatch):
    ids = _scan(env)
    infer = env.w._do_quick_suggest

    def forged(p, task_id):
        rows = infer(p, task_id)
        rows["items"][0]["fingerprint"] = "wrong"
        return rows

    monkeypatch.setattr(env.w, "_do_quick_suggest", forged)
    assert _run(env, ids).status_code == 409
    _snapshot(env)


@pytest.mark.tc("QUICK-004")
def test_server_restart_drops_results_and_requests_with_no_waiting_visitor(env, embedded_pg):
    with env.eng.begin() as c:
        for kind, status in (("quick_suggest", "pending"), ("quick_suggest", "done"), ("apply", "pending")):
            c.execute(
                insert(worker_task).values(
                    id=f"{kind}-{status}",
                    kind=kind,
                    status=status,
                    worker_id=env.w.worker_id,
                    payload={"local_only": True, "boot_id": env.w.boot_id},
                )
            )
    fresh = create_app(dsn=embedded_pg.dsn)
    try:
        with env.eng.begin() as c:
            assert c.execute(select(worker_task.c.id)).scalars().all() == ["apply-pending"]
    finally:
        fresh.state.opa.engine.dispose()
