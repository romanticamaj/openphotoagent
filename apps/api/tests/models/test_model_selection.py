"""Exercise the desktop queue, registration and UI contract together without a real model or GPU."""

import hashlib
from datetime import timedelta
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_api.permissions import can, required
from opagent_db.schema import event, installation, job, worker, worker_task
from opagent_registry.loader import load_registry
from opagent_worker import backends
from opagent_worker.agent import WorkerAgent
from opagent_worker.desktop_models import DesktopModels
from sqlalchemy import delete, insert, select, update

UI = {"X-OPA-UI": "1"}
PATH = "/api/v1/workers/w1/model-selection"
SMALL = "qwen3-vl-2b-instruct@q4_k_m"
BIG = "qwen3-vl-8b-instruct@q4_k_m"


@pytest.fixture
def env(embedded_pg, tmp_path, monkeypatch):
    app = create_app(dsn=embedded_pg.dsn)
    client = TestClient(app)
    st = app.state.opa
    reg = load_registry()
    monkeypatch.setattr(st, "registry", lambda: reg)
    monkeypatch.setattr("opagent_worker.desktop_models.load_registry", lambda: reg)
    w = WorkerAgent(client, [], tmp_path, worker_id="w1", hw_profile="rtx5070ti-win11")
    monkeypatch.setattr(w, "doctor_report", lambda: {})
    exe = tmp_path / backends.LLAMA
    exe.touch()
    monkeypatch.setenv("OPAGENT_LLAMA_SERVER", str(exe))
    monkeypatch.setenv("OPAGENT_LLAMA_CPU", "1")
    w.backend_factory = DesktopModels(w.models_root, w.home)
    for key in (SMALL, BIG):
        mid, _, vid = key.partition("@")
        model = reg.models[mid]
        for f in model.pinned_files(vid):
            path = backends.snapshot_path(w.models_root, f.repo, model.revision(vid), f.path)
            path.parent.mkdir(parents=True, exist_ok=True)
            data = key.encode()
            path.write_bytes(data)
            files = model.pins[vid]["files"]
            files[f.path] = files[f.path].model_copy(
                update={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
            )
    w.refresh_backends()
    assert w.backend.describe().model_fingerprint.startswith(BIG + ":")
    with st.engine.begin() as c:
        for key in (SMALL, BIG):
            c.execute(
                insert(installation).values(
                    id=key, worker_id=w.worker_id, kind="model", key=key, status="installed", size_bytes=1, files=[]
                )
            )
    yield SimpleNamespace(
        st=st, client=client, w=w, body={"expected": w.backend_factory.revision, "variant": SMALL, "mode": "cpu"}
    )
    w.close()


def _read(env, **params):
    r = env.client.get(PATH, headers=UI, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _send(env, **changes):
    return env.client.post(PATH, headers=UI, json={**env.body, **changes})


def _job(env):
    with env.st.engine.begin() as c:
        c.execute(insert(job).values(id="job1", workspace_id="default", kind="analyze", status="paused", params={}))


def _caps(env, **changes):
    with env.st.engine.begin() as c:
        before = c.execute(select(worker.c.capabilities).where(worker.c.id == "w1")).scalar_one()
        c.execute(update(worker).where(worker.c.id == "w1").values(capabilities={**before, **changes}))
    return before


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-004")
def test_selection_rejects_nonlocal_remote_pat_and_readonly(env, monkeypatch):
    assert env.client.post(PATH, json=env.body).status_code == 403
    pat = {**UI, "Authorization": "Bearer opagent_pat_test"}
    assert env.client.post(PATH, headers=pat, json=env.body).status_code == 403
    assert env.client.get(PATH, headers=pat).status_code == 403
    other = TestClient(env.client.app, client=("192.0.2.100", 50000))
    assert other.post(PATH, headers=UI, json=env.body).status_code == 403
    for method in ("GET", "POST"):
        perm = required(method, "/api/v1/workers/{worker_id}/model-selection")
        assert perm and not can("ws_viewer", perm)
    with monkeypatch.context() as m:
        m.setattr(env.st, "multi_user", True)
        assert _send(env).status_code == 403
    _caps(env, deployment="remote")
    assert _send(env).status_code == 403
    with env.st.engine.begin() as c:
        assert c.execute(select(worker_task)).first() is None


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-004")
def test_requires_installed_verified_builtin_vlm_and_supported_mode(env):
    assert _send(env, mode="GPU").status_code == 422
    assert _send(env, command="run").status_code == 422
    for variant in ("other", "qwen3-vl-8b-instruct@q5_k_m", "siglip2-so400m-384@onnx-fp16", "https://example.invalid"):
        assert _send(env, variant=variant).status_code == 409
    first = _caps(env, model_state={})
    assert _send(env).status_code == 409
    _caps(env, model_state={SMALL: {"verification": "corrupt"}})
    assert _send(env).status_code == 409
    _caps(env, **first)
    with env.st.engine.begin() as c:
        c.execute(delete(installation).where(installation.c.key == SMALL))
    assert _send(env).status_code == 409
    with env.st.engine.begin() as c:
        assert c.execute(select(worker_task)).first() is None


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-005")
def test_blocks_active_jobs_vlm_tasks_and_overlapping_requests_until_expiry(env):
    _job(env)
    assert _read(env)["busy"]
    assert _send(env).status_code == 409
    with env.st.engine.begin() as c:
        c.execute(update(job).values(status="completed"))
        c.execute(insert(worker_task).values(id="vlm", worker_id="w1", kind="vlm_ask", status="leased", payload={}))
    assert _send(env).status_code == 409
    with env.st.engine.begin() as c:
        c.execute(update(worker_task).values(status="done"))
    assert _send(env, expected="stale").status_code == 409
    first = _send(env)
    assert first.status_code == 202
    rid = first.json()["request_id"]
    assert _send(env).status_code == 409
    assert _read(env, request_id=rid)["request"]["status"] == "pending"
    assert env.client.get(PATH, headers=UI, params={"request_id": "vlm"}).status_code == 404
    with env.st.engine.begin() as c:
        row = c.execute(select(worker_task).where(worker_task.c.id == rid)).one()
        past = (env.st.clock.now() - timedelta(seconds=1)).isoformat()
        c.execute(
            update(worker_task).where(worker_task.c.id == rid).values(payload={**row.payload, "expires_at": past})
        )
    assert _read(env, request_id=rid)["request"]["code"] == "MODEL_SELECTION_STALE"
    assert _send(env).status_code == 202
    assert _read(env, request_id=rid)["request"]["status"] == "failed"


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-006")
def test_real_main_loop_registers_new_assignment_once_and_rejects_stale_response(env):
    state = _read(env)
    assert state["revision"] == env.body["expected"] and not state["busy"]
    response = _send(env)
    assert response.status_code == 202, response.text
    rid = response.json()["request_id"]
    assert env.w.run_once()
    state = _read(env, request_id=rid)
    assert state["request"]["status"] == "selected" and state["revision"] == rid
    assert not state["busy"] and _send(env).status_code == 409
    assert env.w.backend.describe().model_fingerprint.startswith(SMALL + ":")
    rows = env.client.get("/api/v1/models", params={"worker_id": "w1"}).json()["items"]
    vs = {v["key"]: v for m in rows for v in m["variants"]}
    assert vs[BIG]["assignment"] is None
    assert vs[SMALL]["assignment"]["mode"] == "cpu" and vs[SMALL]["assignment"]["device"] == "CPU"
    assert set(vs[SMALL]["selection_modes"]) == {"auto", "cpu"}
    assert not vs["siglip2-so400m-384@onnx-fp16"]["selection_modes"]
    assert (
        env.client.post(f"/worker-api/v1/tasks/{rid}/complete", json={"ok": False, "result": {}}).json()["status"]
        == "ignored"
    )
    assert _read(env, request_id=rid)["request"]["status"] == "selected"


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-006")
def test_deferred_registration_revalidates_idle_before_changing_any_assignment(env):
    old = env.w.backend
    sent = _send(env)
    assert sent.status_code == 202
    _job(env)
    assert env.w.run_once()
    assert env.w.backend is old
    with env.st.engine.begin() as c:
        result = c.execute(
            select(worker_task.c.result).where(worker_task.c.id == sent.json()["request_id"])
        ).scalar_one()
    assert result == {"status": "failed", "code": "MODEL_SELECTION_BUSY"}
    state = _read(env, request_id=sent.json()["request_id"])
    assert state["request"]["status"] == "failed" and state["revision"] == env.body["expected"]
    assert state["request"]["code"] == "MODEL_SELECTION_BUSY"


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-006")
def test_lost_registration_response_restores_previous_caps_and_disk_preference(env, monkeypatch):
    sent = _send(env)
    previous = env.w.backend
    original = env.client.post

    def lose_ack(path, *args, **kw):
        response = original(path, *args, **kw)
        if path.endswith("/register") and kw["json"].get("selection_request"):
            assert response.status_code == 200
            raise httpx.ReadTimeout("response lost after commit")
        return response

    monkeypatch.setattr(env.client, "post", lose_ack)
    assert env.w.run_once() and env.w.backend is previous
    status = _read(env, request_id=sent.json()["request_id"])
    assert status["request"]["status"] == "failed" and status["revision"] == env.body["expected"]
    assert DesktopModels(env.w.models_root, env.w.home).key == BIG
    assert _caps(env)["models"]["caption"].startswith(BIG + ":")


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-009")
@pytest.mark.parametrize("failure", ["before", "after", "http", "twice_after"])
def test_selection_receipt_can_be_retried_without_replacing_another_choice(env, monkeypatch, failure):
    rid = _send(env).json()["request_id"]
    endpoint = f"/worker-api/v1/tasks/{rid}/complete"
    original = env.client.post
    calls, registrations = [], []
    with env.st.engine.begin() as c:
        before = c.execute(select(event.c.id).where(event.c.kind == "model.assignment")).all()

    def lose_ack(path, *args, **kw):
        if path.endswith("/register") and kw["json"].get("selection_request"):
            registrations.append(kw["json"]["selection_request"])
        if path == endpoint:
            calls.append(kw["json"])
            if len(calls) == 1 and failure == "before":
                raise httpx.ConnectError("no delivery")
            if len(calls) == 1 and failure == "http":
                return httpx.Response(503)
            if failure in ("after", "twice_after") and len(calls) <= (2 if failure == "twice_after" else 1):
                assert original(path, *args, **kw).is_success
                raise httpx.ReadTimeout("response lost")
        return original(path, *args, **kw)

    monkeypatch.setattr(env.client, "post", lose_ack)
    assert env.w.run_once()
    assert len(calls) == (3 if failure == "twice_after" else 2) and registrations == [rid]
    assert calls[0] == calls[1]
    assert _read(env, request_id=rid)["request"]["status"] == "selected"
    assert _read(env)["revision"] == rid == env.w.backend_factory.revision
    assert DesktopModels(env.w.models_root, env.w.home).key == SMALL
    with env.st.engine.begin() as c:
        after = c.execute(select(event.c.id).where(event.c.kind == "model.assignment")).all()
    assert len(after) == len(before) + 1
    other = _send(env, expected=rid, variant=BIG)
    assert other.status_code == 202 and env.w.run_once()
    assert original(endpoint, json=calls[0]).json()["status"] == "ignored"
    assert _read(env)["revision"] == other.json()["request_id"]
    assert _caps(env)["models"]["caption"].startswith(BIG + ":")


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-009")
@pytest.mark.parametrize("condition", ["busy", "late", "lease_expired", "no_delivery"])
def test_selection_cannot_commit_if_idle_check_or_delivery_failed(env, monkeypatch, condition):
    rid = _send(env).json()["request_id"]
    old = env.w.backend
    original = env.client.post
    calls = []

    def interrupt(path, *args, **kw):
        if path.endswith(f"/{rid}/complete"):
            calls.append(kw["json"])
            if condition == "busy" and len(calls) == 1:
                _job(env)
            if condition == "lease_expired" and len(calls) == 1:
                with env.st.engine.begin() as c:
                    c.execute(
                        update(worker_task)
                        .where(worker_task.c.id == rid)
                        .values(lease_expires_at=env.st.clock.now() - timedelta(seconds=1))
                    )
            if condition == "late" and len(calls) == 1:
                with env.st.engine.begin() as c:
                    row = c.execute(select(worker_task).where(worker_task.c.id == rid)).one()
                    past = (env.st.clock.now() - timedelta(seconds=1)).isoformat()
                    c.execute(
                        update(worker_task)
                        .where(worker_task.c.id == rid)
                        .values(payload={**row.payload, "expires_at": past})
                    )
            if condition == "no_delivery" and len(calls) <= 2:
                raise httpx.ConnectError("unreachable")
        return original(path, *args, **kw)

    monkeypatch.setattr(env.client, "post", interrupt)
    assert env.w.run_once()
    assert len(calls) == (3 if condition == "no_delivery" else 1)
    assert env.w.backend is old
    assert _caps(env)["models"]["caption"].startswith(BIG + ":")
    assert DesktopModels(env.w.models_root, env.w.home).key == BIG
    state = _read(env, request_id=rid)
    assert state["revision"] == env.body["expected"] == env.w.backend_factory.revision
    assert state["request"]["status"] == "failed"
    assert (
        state["request"]["code"]
        == {
            "busy": "MODEL_SELECTION_BUSY",
            "late": "MODEL_SELECTION_STALE",
            "lease_expired": "MODEL_SELECTION_STALE",
            "no_delivery": "MODEL_SELECTION_FAILED",
        }[condition]
    )


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-009")
def test_foreign_receipt_cannot_publish_a_staged_assignment(env, monkeypatch):
    rid = _send(env).json()["request_id"]
    original = env.client.post
    attempts = []

    def check_foreign(path, *args, **kw):
        if path.endswith(f"/{rid}/complete"):
            for change in ({"selection_worker": "another-worker"}, {"selection_boot": "obsolete-boot"}):
                result = {**kw["json"]["result"], **change}
                assert original(path, json={"result": result}).json()["status"] == "ignored"
                attempts.append(change)
            assert original(path, json={"result": {"status": "selected"}}).json()["status"] == "ignored"
            assert _read(env, request_id=rid)["request"]["status"] == "pending"
            assert _caps(env)["models"]["caption"].startswith(BIG + ":")
        return original(path, *args, **kw)

    monkeypatch.setattr(env.client, "post", check_foreign)
    assert env.w.run_once() and len(attempts) == 2
    assert _read(env, request_id=rid)["request"]["status"] == "selected"


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-009")
@pytest.mark.parametrize("delivered", [False, True])
def test_unknown_selection_receipt_blocks_jobs_until_reconciled(env, monkeypatch, delivered):
    rid = _send(env).json()["request_id"]
    old = env.w.backend
    original = env.client.post
    calls = []

    def offline(path, *args, **kw):
        if path.endswith(f"/{rid}/complete"):
            calls.append(kw["json"])
            if delivered and len(calls) == 1:
                assert original(path, *args, **kw).is_success
            raise httpx.ReadTimeout("disconnected")
        return original(path, *args, **kw)

    with monkeypatch.context() as m:
        m.setattr(env.client, "post", offline)
        assert env.w.run_once()
        assert len(calls) == 3 and env.w.backend is old
        assert DesktopModels(env.w.models_root, env.w.home).key == BIG  # even a restart must not guess success
        m.setattr(env.w, "process_items_once", lambda: pytest.fail("must wait for the receipt"))
        env.w._loop_once(SimpleNamespace(wait=lambda _: None))
    assert env.w.run_once()
    state = _read(env, request_id=rid)
    assert state["request"]["status"] == ("selected" if delivered else "failed")
    assert state["revision"] == env.w.backend_factory.revision
    assert (env.w.backend is old) != delivered
    assert DesktopModels(env.w.models_root, env.w.home).key == (SMALL if delivered else BIG)


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-006")
def test_delayed_old_registration_and_unconfirmed_completion_cannot_apply(env, monkeypatch):
    sent = _send(env)
    rid = sent.json()["request_id"]
    lease = env.client.post("/worker-api/v1/lease", json={"worker_id": "w1", "boot_id": env.w.boot_id})
    assert lease.json()["id"] == rid
    env.client.post(f"/worker-api/v1/tasks/{rid}/complete", json={"result": {"status": "selected"}})
    assert _read(env, request_id=rid)["request"]["status"] == "failed"
    previous = _caps(env)
    sent = _send(env)
    assert sent.status_code == 202 and env.w.run_once()
    rid = sent.json()["request_id"]
    late = env.client.post("/worker-api/v1/register", json={"worker_id": "w1", "roots": [], **previous})
    assert late.status_code == 409
    assert _read(env)["revision"] == rid


@pytest.mark.integration
@pytest.mark.tc("MDL-ASSIGN-001")
def test_missing_previous_version_is_repairable_and_refreshes_the_models_view(env):
    old = env.st.registry().models[BIG.partition("@")[0]]
    for part in old.pinned_files("q4_k_m"):
        path = backends.snapshot_path(env.w.models_root, part.repo, old.revision("q4_k_m"), part.path)
        path.unlink()
    env.w.boot_id = "new-desktop-boot"
    env.w.backend_factory = DesktopModels(env.w.models_root, env.w.home)
    env.w.refresh_backends()
    assert env.w.backend is None
    rows = env.client.get("/api/v1/models", params={"worker_id": "w1"}).json()["items"]
    vs = {v["key"]: v for m in rows for v in m["variants"]}
    assert vs[BIG]["verification"] == vs[BIG]["installation"]["status"] == "corrupt"
    assert _read(env)["issue"] == "MODEL_VERIFICATION_FAILED"
    with env.st.engine.begin() as c:
        updates = c.execute(select(event.c.payload).where(event.c.kind == "model.assignment")).scalars().all()
    assert updates and updates[-1] == {"worker_id": "w1"}
