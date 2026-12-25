"""What the organize screen shows while a job runs: waiting reason, source online/offline, pending reviews
(04 §3.4, 06 §5; backs E2E-B-004/009, REV-005)."""

import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_worker.agent import WorkerAgent

FX = Path(__file__).resolve().parents[4] / "fixtures/photos/basic"


@pytest.mark.integration
def test_job_view_reports_an_offline_source_and_recovers(embedded_pg, sandbox_tree, tmp_path):
    (sandbox_tree.photos / "trip").mkdir()
    for f in sorted(FX.glob("*.jpg"))[:3]:
        shutil.copyfile(f, sandbox_tree.photos / "trip" / f.name)
    client = TestClient(create_app(dsn=embedded_pg.dsn))
    w = WorkerAgent(client, roots=sandbox_tree.roots, home=tmp_path / "w")
    w.register()
    src = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": "trip"}).json()["id"]
    away = sandbox_tree.photos.with_name("photos-unplugged")
    sandbox_tree.photos.rename(away)
    j = client.post(
        "/api/v1/jobs", json={"source_id": src, "preset": "by-date", "target": {"root_alias": "sorted", "sub_path": ""}}
    ).json()
    w.run_once()
    view = client.get(f"/api/v1/jobs/{j['id']}").json()
    assert view["waiting_reason"] == "SOURCE_OFFLINE" and view["source_status"] == "offline"
    assert view["reviews_pending"] == 0
    away.rename(sandbox_tree.photos)
    w.RETRY_WAITING_S = 0
    w.tick_waiting()
    while w.run_once():
        pass
    view = client.get(f"/api/v1/jobs/{j['id']}").json()
    assert view["status"] == "awaiting_approval" and view["waiting_reason"] is None
    assert view["source_status"] == "online"


@pytest.mark.integration
@pytest.mark.tc("ORG-054")
@pytest.mark.parametrize("preset", ["by-date", "by-content-12"])
def test_org_054_the_job_says_how_far_its_plan_is(embedded_pg, sandbox_tree, tmp_path, preset):
    """回歸: 整理 showed a spinner and no number for as long as a plan took, minutes on a large folder (invariant 9)."""
    from opagent_inference.fake import FakeBackend

    for f in sorted(FX.glob("*.jpg"))[:4]:
        shutil.copyfile(f, sandbox_tree.photos / f.name)
    client = TestClient(create_app(dsn=embedded_pg.dsn))
    w = WorkerAgent(
        client,
        roots=sandbox_tree.roots,
        home=tmp_path / "w",
        backend=FakeBackend(vlm_p=0.9),
        embedder=FakeBackend(scores="high"),
    )
    w.batch_size = 1  # one photo a report
    w.register()
    src = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": ""}).json()["id"]
    target = {"root_alias": "sorted", "sub_path": ""}
    j = client.post("/api/v1/jobs", json={"source_id": src, "preset": preset, "target": target}).json()

    def work():
        return client.get(f"/api/v1/jobs/{j['id']}").json().get("operation")

    begun = work()
    assert begun is not None and begun["status"] in ("pending", "queued")  # nothing has begun, and it says so
    seen = []
    post = client.post

    def watched(url, *a, **kw):
        out = post(url, *a, **kw)
        if (kw.get("json") or {}).get("progress") or "result" in str(url):
            seen.append(work())
        return out

    client.post = watched
    while w.run_once() or w.process_items_once():
        pass
    client.post = post
    going = [o for o in seen if o and o["status"] == "running"]
    assert going, seen
    assert {"id", "type", "status", "progress", "eta", "active_ms", "server_now_ms", "waiting_reason"} <= set(going[0])
    assert any(o["type"] == "scan" for o in going)
    if preset != "by-date":  # the scan is over: the analysis is what is waited for now
        last = [o for o in going if o["type"] == "job.label"][-1]
        assert last["progress"]["total"] == 4 and last["progress"]["done"] >= 1
    assert client.get(f"/api/v1/jobs/{j['id']}").json()["status"] == "awaiting_approval"
    assert work() is None  # the plan is there: nothing is running for it
