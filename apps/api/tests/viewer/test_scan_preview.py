"""First-run scan results must stay inside one source and its one library task."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_db.schema import asset, asset_location, duplicate_member, source, worker, worker_task
from opagent_inference.fake import FakeBackend
from opagent_testing.mcp_harness import M
from opagent_worker.agent import WorkerAgent
from PIL import Image
from sqlalchemy import insert, select, text, update

API = "/api/v1/sources"
UI = {"X-OPA-UI": "1"}
pytestmark = pytest.mark.integration


@pytest.fixture
def library(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path)
    try:
        yield m
    finally:
        m.client.close()
        m.eng.dispose()
        m.client.app.state.opa.engine.dispose()


def start(client, sid, headers=UI):
    reply = client.post(f"{API}/{sid}/scan", headers=headers)
    assert reply.status_code == 202, reply.text
    assert reply.json()["task_id"] == reply.json()["operation_id"]
    return reply.json()["task_id"]


def preview(client, sid, task, status=200, headers=UI):
    reply = client.get(f"{API}/{sid}/scan-preview", params={"task_id": task}, headers=headers)
    assert reply.status_code == status, reply.text
    return reply.json()


@pytest.mark.tc("STUDIO-SETUP-005")
def test_preview_is_scoped_deduplicated_bounded_and_stable(library):
    m = library
    with m.eng.begin() as c:
        c.execute(
            insert(asset),
            [
                {"id": f"a{i:02}", "workspace_id": "default", "content_hash": f"h{i:02}", "size_bytes": 1}
                for i in range(67)
            ],
        )
        c.execute(
            insert(asset_location),
            [
                {
                    "id": f"l{i}",
                    "source_id": m.inbox if i == 0 else m.src,
                    "asset_id": f"a{i:02}",
                    "missing": i == 1,
                    "rel_path": f"secret/{i}.jpg",
                }
                for i in range(67)
            ],
        )
        c.execute(insert(duplicate_member).values(group_id="g", asset_id="a02", is_representative=False))
        c.execute(
            insert(asset_location).values(id="copy", source_id=m.src, asset_id="a04", rel_path="secret/again.jpg")
        )
    task = start(m.client, m.src)
    snapshot = preview(m.client, m.src, task)
    assert set(snapshot) == {"status", "photo_count", "video_count", "assets"}
    assert snapshot["status"] == "running" and snapshot["video_count"] == 0
    assert snapshot["photo_count"] == 64 and len(snapshot["assets"]) == 60
    assert all(set(a) == {"id", "ch"} and a["ch"] == "h" + a["id"][1:] for a in snapshot["assets"])
    ids = {a["id"] for a in snapshot["assets"]}
    assert len(ids) == 60 and not ids & {"a00", "a01", "a02"}
    assert snapshot == preview(m.client, m.src, task)


@pytest.mark.security
@pytest.mark.tc("STUDIO-SETUP-005")
def test_preview_rejects_other_tasks_and_paths_and_never_returns_failure_details(library):
    m = library
    task = start(m.client, m.src)
    assert m.client.get(f"{API}/{m.src}/scan-preview", headers=m.ui).status_code == 422
    preview(m.client, m.src, task, 403, {})
    preview(m.client, m.src, task, 403, {**UI, "Authorization": "Bearer opagent_pat_fixture"})
    missing = preview(m.client, m.src, "absent", 404)
    assert preview(m.client, m.inbox, task, 404) == missing
    assert preview(m.client, "absent", task, 404) == missing
    with m.eng.begin() as c:
        for name, patch in (
            ("foreign", {"worker_id": "other"}),
            ("different", {"kind": "video_index"}),
            ("job", {"job_id": "job"}),
            ("wrongsid", {"payload": {"source_id": m.inbox}}),
        ):
            data = {"kind": "scan", "worker_id": "w1", "payload": {"source_id": m.src}}
            c.execute(insert(worker_task).values(id=name, **{**data, **patch}))
        c.execute(
            update(worker_task)
            .where(worker_task.c.id == task)
            .values(status="failed", result={"error": "secret/failure.jpg", "video_count": 99})
        )
    for bad in ("foreign", "different", "job", "wrongsid"):
        assert preview(m.client, m.src, bad, 404) == missing
    failed = preview(m.client, m.src, task)
    assert failed == {"status": "error", "assets": [], "photo_count": 0, "video_count": 0}


@pytest.mark.security
@pytest.mark.tc("STUDIO-SETUP-005")
def test_real_worker_distinguishes_mixed_video_only_custom_and_empty(embedded_pg, sandbox_tree, tmp_path):
    client = TestClient(create_app(dsn=embedded_pg.dsn, thumbs_dir=tmp_path / "worker" / "thumbs"))
    engine = client.app.state.opa.engine
    w = WorkerAgent(
        client, roots=sandbox_tree.roots, home=tmp_path / "worker", worker_id="w1", backend=FakeBackend(vlm_p=0.9)
    )
    try:
        w.register()
        for folder, nphoto, nvideo in (
            ("mixed", 1, 2),
            ("movies", 0, 2),
            ("custom", 0, 1),
            ("excluded", 0, 0),
            ("empty", 0, 0),
        ):
            path = sandbox_tree.photos / folder
            path.mkdir()
            if folder != "empty":
                hidden = path / "one" / "two" / "private"
                hidden.mkdir(parents=True)
                (hidden / "secret.mp4").write_bytes(b"excluded")
            if nphoto:
                Image.new("RGB", (90, 45), (12, 50, 45)).save(path / "photo.jpg")
            if nvideo:
                (path / "one" / "two" / "chosen.MOV").write_bytes(b"fixture")
                (path / "short.mp4").write_bytes(b"fixture")
                (path / "untouched.m3u8").write_bytes(b"not a supported video")
            body = {"root_alias": "photos", "sub_path": folder, "exclude": ["**/private/**"]}
            if folder == "custom":
                body["include"] = ["**/*.mov"]
            sid = client.post(API, json=body, headers=UI).json()["id"]
            task = start(client, sid)
            assert w.run_once()
            with engine.connect() as c:
                report = c.execute(select(worker_task.c.result).where(worker_task.c.id == task)).scalar_one()
            assert report.get("video_count") == nvideo, (folder, report)
            assert not any(ext in str(report).lower() for ext in (".mp4", ".mov", ".m3u8"))
            result = preview(client, sid, task)
            assert (result["status"], result["photo_count"], result["video_count"]) == ("done", nphoto, nvideo)
            assert len(result["assets"]) == nphoto
        with engine.connect() as c:
            assert c.execute(text("select count(*) from asset")).scalar_one() == 1
            assert c.execute(text("select count(*) from worker_task where kind='video_index'")).scalar_one() == 0
    finally:
        w.close()
        client.close()
        engine.dispose()


@pytest.mark.security
@pytest.mark.tc("STUDIO-SETUP-005")
def test_no_video_counts_outside_a_local_desktop_request(library):
    m = library
    # A genuine desktop scan cannot expose its count later if the worker changes deployment.
    task = start(m.client, m.src)
    with m.eng.begin() as c:
        c.execute(update(worker_task).where(worker_task.c.id == task).values(status="done", result={"video_count": 2}))
    assert preview(m.client, m.src, task)["video_count"] == 2
    lan = TestClient(m.client.app, client=("192.0.2.8", 3456))
    assert preview(lan, m.src, task)["video_count"] == 0
    with m.eng.begin() as c:
        c.execute(update(worker).where(worker.c.id == "w1").values(capabilities={"deployment": "remote"}))
    assert preview(m.client, m.src, task)["video_count"] == 0
    remote_task = start(m.client, m.src)
    assert not m.sql("select payload from worker_task where id=:t", t=remote_task).scalar_one().get("count_videos")
    lan.close()


@pytest.mark.tc("STUDIO-SETUP-006")
def test_pending_lease_retries_share_one_matching_task_then_allow_rescan(library):
    m = library
    task = start(m.client, m.src)
    assert start(m.client, m.src) == task
    for active in ("queued", "leased"):
        m.sql("update worker_task set status=:s where id=:t", s=active, t=task)
        assert start(m.client, m.src) == task
    m.sql("update worker_task set status='failed' where id=:t", t=task)
    after = start(m.client, m.src)
    assert after != task
    m.sql("update worker_task set worker_id='other',status='leased' where id=:t", t=after)
    assert start(m.client, m.src) not in (task, after)


@pytest.mark.tc("STUDIO-SETUP-006")
def test_competing_scan_requests_wait_for_the_source_then_reuse_one_task(library):
    m = library
    waiters = text("""
        SELECT count(DISTINCT pid) FROM pg_locks
        WHERE NOT granted AND pid IN (
            SELECT pid FROM pg_locks WHERE relation='source'::regclass
              AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
        )
    """)
    with ThreadPoolExecutor(2) as pool:
        with m.eng.begin() as c:
            c.execute(select(source.c.id).where(source.c.id == m.src).with_for_update()).one()
            requests = [pool.submit(start, m.client, m.src) for _ in range(2)]
            for _ in range(3000):
                if c.execute(waiters).scalar_one() >= 2 or all(r.done() for r in requests):
                    break
            # Another source is independent while both calls wait on one library.
            assert c.execute(waiters).scalar_one() >= 2
            different = start(m.client, m.inbox)
        tasks = [req.result(timeout=10) for req in requests]
    assert len(set(tasks)) == 1 and different not in tasks
    assert m.sql("select count(*) from worker_task where kind='scan' and job_id is null").scalar_one() == 2
