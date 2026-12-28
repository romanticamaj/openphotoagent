import threading
import time

import pytest


def _poll(f, timeout=10.0):
    t0 = time.monotonic()  # noqa: TID251 - waiting on a real worker thread
    while time.monotonic() - t0 < timeout:  # noqa: TID251
        v = f()
        if v:
            return v
        time.sleep(0.05)  # noqa: TID251
    raise AssertionError("condition not reached")


@pytest.mark.integration
@pytest.mark.tc("DL-023")
def test_unreachable_network_shows_waiting_with_fixes_and_cancels_fast(env):
    """06 §2.9 + §5: while backing off, the download Operation waits with NET_UNREACHABLE (「網路中斷，30 秒後重試」)
    and exposes the catalog problem with retry / mirrors / proxy fixes, instead of failing minutes later without a
    reason; cancelling during the backoff still ends within 2 s (backs E2E-A-004, ACT-003)."""
    c, w = env["client"], env["worker"]
    w.download_sources = ["http://127.0.0.1:9"]  # connection refused
    r = c.post("/api/v1/workers/w1/installs", json={"variant": "siglip2-so400m-384@onnx-fp16"})
    assert r.status_code == 202, r.text
    op_id = r.json()["operation_id"]
    th = threading.Thread(target=w.run_once, daemon=True)
    th.start()
    op = _poll(lambda: (o := c.get(f"/api/v1/operations/{op_id}").json())["status"] == "waiting" and o)
    assert op["waiting_reason"] == "NET_UNREACHABLE"
    err = op["error"]
    assert err["code"] == "NET_UNREACHABLE" and err["title_key"] == "errors.NET_UNREACHABLE.title"
    assert [(f["type"], f.get("target")) for f in err["fixes"]] == [
        ("retry", None),
        ("open_settings", "mirrors"),
        ("open_settings", "proxy"),
    ]
    t0 = time.monotonic()  # noqa: TID251
    assert c.post(f"/api/v1/operations/{op_id}/cancel").status_code in (200, 202)
    th.join(5)
    assert not th.is_alive() and time.monotonic() - t0 < 2.5  # noqa: TID251
    assert c.get(f"/api/v1/operations/{op_id}").json()["status"] == "cancelled"
    assert not (w.models_root / ".downloads" / op_id).exists()  # .part removed (DL-005 default)


@pytest.mark.integration
@pytest.mark.tc("OP-018")
@pytest.mark.parametrize("action", ["pause", "cancel"])
def test_op_018_pause_and_cancel_from_waiting(env, action):
    """Regression (ADR-0004): pausing/cancelling a waiting Operation used to be accepted and silently ignored."""
    from opagent_db.schema import engine_for, operation, worker_task
    from sqlalchemy import select, update

    c = env["client"]
    eng = engine_for(env["dsn"])

    def make_waiting(leased: bool) -> str:
        op_id = c.post("/api/v1/workers/w1/installs", json={"variant": "siglip2-so400m-384@onnx-fp16"}).json()[
            "operation_id"
        ]
        with eng.begin() as x:
            x.execute(
                update(operation)
                .where(operation.c.id == op_id)
                .values(status="waiting", waiting_reason="NET_UNREACHABLE")
            )
            x.execute(
                update(worker_task).where(worker_task.c.id == op_id).values(status="leased" if leased else "pending")
            )
        return op_id

    def status(op_id):
        with eng.connect() as x:
            r = x.execute(select(operation.c.status, operation.c.waiting_reason).where(operation.c.id == op_id)).one()
        return r.status, r.waiting_reason

    leased = make_waiting(leased=True)
    assert c.post(f"/api/v1/operations/{leased}/{action}").status_code in (200, 202)
    assert status(leased)[0] == {"pause": "pausing", "cancel": "cancelling"}[action]  # the worker must confirm

    free = make_waiting(leased=False)
    assert c.post(f"/api/v1/operations/{free}/{action}").status_code in (200, 202)
    if action == "pause":
        assert status(free) == ("paused", "PAUSED_BY_USER")
    else:
        assert status(free)[0] == "cancelled"
    eng.dispose()


@pytest.mark.integration
def test_a_running_download_does_not_block_other_worker_tasks(env):
    """04 §8.2 W6 ∥ W7: models download in the background while the user browses folders and scans; a download
    stuck in backoff must not hold up the worker's other tasks (one download at a time, 06 §2.4)."""
    c, w = env["client"], env["worker"]
    w.download_sources = ["http://127.0.0.1:9"]
    stop = threading.Event()
    th = threading.Thread(target=w.run_forever, args=(stop,), daemon=True)
    th.start()
    try:
        a = c.post("/api/v1/workers/w1/installs", json={"variant": "siglip2-so400m-384@onnx-fp16"}).json()
        _poll(lambda: c.get(f"/api/v1/operations/{a['operation_id']}").json()["status"] == "waiting")
        t0 = time.monotonic()  # noqa: TID251
        r = c.get("/api/v1/fs/browse", params={"root": "photos", "path": ""})
        assert r.status_code == 200 and time.monotonic() - t0 < 3  # noqa: TID251
        # a second download waits its turn instead of running concurrently
        b = c.post("/api/v1/workers/w1/installs", json={"variant": "siglip2-so400m-384@onnx-fp16"})
        if b.status_code == 202:
            time.sleep(1.5)  # noqa: TID251
            assert c.get(f"/api/v1/operations/{b.json()['operation_id']}").json()["status"] == "queued"
    finally:
        c.post(f"/api/v1/operations/{a['operation_id']}/cancel")
        stop.set()
        th.join(10)


@pytest.mark.integration
@pytest.mark.tc("DL-035")
def test_dl_035_resumed_before_the_worker_has_stopped_goes_on(env):
    """回歸：下載按暫停後一秒內又按繼續，Worker 才回報「已暫停」，工作就永遠停在進行中，沒有人接著下載。"""
    from opagent_db.schema import engine_for, worker_task
    from sqlalchemy import select

    c = env["client"]
    op_id = c.post("/api/v1/workers/w1/installs", json={"variant": "siglip2-so400m-384@onnx-fp16"}).json()[
        "operation_id"
    ]
    ui = {"X-OPA-UI": "1"}

    def lease():
        return c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui).json()

    task = lease()
    assert op_id in str(task["id"])
    assert c.post(f"/worker-api/v1/tasks/{task['id']}/progress", json={}, headers=ui).status_code == 200
    assert c.post(f"/api/v1/operations/{op_id}/pause").status_code in (200, 202)
    assert c.post(f"/api/v1/operations/{op_id}/resume").status_code in (200, 202)
    r = c.post(
        f"/worker-api/v1/tasks/{task['id']}/complete",
        json={"ok": True, "result": {"status": "paused", "installed": []}},
        headers=ui,
    )
    assert r.status_code == 200, r.text
    with engine_for(env["dsn"]).connect() as x:
        t = x.execute(
            select(worker_task.c.status, worker_task.c.lease_expires_at).where(worker_task.c.id == op_id)
        ).one()
    assert tuple(t) == ("pending", None)
    assert c.get(f"/api/v1/operations/{op_id}").json()["status"] == "running"
    again = lease()
    assert op_id in str(again["id"])  # someone takes it up again


@pytest.mark.integration
@pytest.mark.tc("DL-036")
def test_dl_036_a_queued_download_can_be_paused(env):
    """回歸：還在排隊的下載按暫停會回報成功，卻什麼都沒做，輪到它時照樣開始。"""
    c = env["client"]
    op_id = c.post("/api/v1/workers/w1/installs", json={"variant": "siglip2-so400m-384@onnx-fp16"}).json()[
        "operation_id"
    ]
    ui = {"X-OPA-UI": "1"}

    def op():
        o = c.get(f"/api/v1/operations/{op_id}").json()
        return o["status"], o["waiting_reason"]

    assert op()[0] == "queued"
    assert c.post(f"/api/v1/operations/{op_id}/pause").status_code in (200, 202)
    assert op() == ("paused", "PAUSED_BY_USER")
    assert c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui).status_code == 204
    assert c.post(f"/api/v1/operations/{op_id}/resume").status_code in (200, 202)
    r = c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui)
    assert r.status_code == 200 and op_id in str(r.json()["id"])


@pytest.mark.integration
@pytest.mark.parametrize("pressed", ["paused", "cancelling"])
@pytest.mark.tc("DL-039")
def test_dl_039_a_progress_report_does_not_undo_a_pause(env, pressed):
    """回歸：回報進度的當下按暫停，狀態先變「已暫停」，馬上又被改回「下載中」，下載照樣跑完（FACE-UI-093 在 CI 偶發失敗）。

    The press is held open until the report is waiting for it, so the order is the bad one every time."""
    from opagent_db.schema import engine_for, operation
    from sqlalchemy import text, update

    c, ui = env["client"], {"X-OPA-UI": "1"}
    op_id = c.post("/api/v1/workers/w1/installs", json={"variant": "siglip2-so400m-384@onnx-fp16"}).json()[
        "operation_id"
    ]
    task = c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui).json()
    url, body = f"/worker-api/v1/tasks/{task['id']}/progress", {"progress": {"done": 1, "total": 9, "unit": "bytes"}}
    assert c.post(url, json=body, headers=ui).json()["control"] is None
    out = []
    eng = engine_for(env["dsn"])
    with eng.connect() as press, eng.connect() as watch:
        press.execute(update(operation).where(operation.c.id == op_id).values(status=pressed))
        th = threading.Thread(target=lambda: out.append(c.post(url, json=body, headers=ui).json()), daemon=True)
        th.start()
        blocked = text(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
        )
        _poll(lambda: watch.execute(blocked).scalar() or watch.rollback())
        press.commit()
        th.join(10)
    assert c.get(f"/api/v1/operations/{op_id}").json()["status"] == pressed
    assert out[0]["control"] == {"paused": "pause", "cancelling": "cancel"}[pressed]  # the worker hears of it at once


@pytest.mark.integration
@pytest.mark.tc("DL-040")
def test_dl_040_resumed_at_the_moment_the_worker_says_it_has_stopped(env):
    """回歸：Worker 回報「已暫停」的同一刻按繼續，兩邊都沒看到對方：狀態是下載中，卻沒有人在下載，永遠卡住。

    繼續 is held open until the report is waiting for it, so the order is the bad one every time."""
    from opagent_db.schema import engine_for, operation, worker_task
    from sqlalchemy import select, text, update

    c, ui = env["client"], {"X-OPA-UI": "1"}
    op_id = c.post("/api/v1/workers/w1/installs", json={"variant": "siglip2-so400m-384@onnx-fp16"}).json()[
        "operation_id"
    ]
    task = c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui).json()
    c.post(f"/worker-api/v1/tasks/{task['id']}/progress", json={}, headers=ui)
    c.post(f"/api/v1/operations/{op_id}/pause")
    stopped = {"ok": True, "result": {"status": "paused", "installed": []}}
    eng = engine_for(env["dsn"])
    with eng.connect() as press, eng.connect() as watch:
        press.execute(update(operation).where(operation.c.id == op_id).values(status="running"))
        requeue = update(worker_task).where(worker_task.c.id == op_id, worker_task.c.status == "done")
        assert press.execute(requeue.values(status="pending")).rowcount == 0  # what resume does; nothing is done yet
        url = f"/worker-api/v1/tasks/{task['id']}/complete"
        th = threading.Thread(target=lambda: c.post(url, json=stopped, headers=ui), daemon=True)
        th.start()
        blocked = text(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
        )
        _poll(lambda: watch.execute(blocked).scalar() or watch.rollback())
        press.commit()
        th.join(10)
    with eng.connect() as x:
        assert x.execute(select(worker_task.c.status).where(worker_task.c.id == op_id)).scalar() == "pending"
    assert c.get(f"/api/v1/operations/{op_id}").json()["status"] == "running"
    assert op_id in str(c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui).json()["id"])


@pytest.mark.integration
@pytest.mark.tc("DL-044")
@pytest.mark.parametrize("said", ["done", "paused", "failed", "waiting"])
def test_dl_044_cancelled_as_the_worker_ends_is_cancelled(env, said):
    """回歸：下載剛好結束的那一刻按取消，狀態永遠停在「正在取消」，也不能再下載或移除。"""
    from opagent_db.schema import engine_for, worker_task
    from sqlalchemy import select

    c, ui = env["client"], {"X-OPA-UI": "1"}
    ask = {"variant": "siglip2-so400m-384@onnx-fp16"}
    op_id = c.post("/api/v1/workers/w1/installs", json=ask).json()["operation_id"]
    task = c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui).json()
    c.post(f"/worker-api/v1/tasks/{task['id']}/progress", json={}, headers=ui)
    assert c.post(f"/api/v1/operations/{op_id}/cancel").json()["status"] == "cancelling"
    result = {
        "done": {"status": "done", "installed": []},
        "paused": {"status": "paused", "installed": []},
        "failed": {"status": "failed", "error_code": "DL_CHECKSUM_MISMATCH"},
        "waiting": {"status": "paused", "waiting_reason": "DISK_FULL", "installed": []},
    }[said]
    url = f"/worker-api/v1/tasks/{task['id']}/complete"
    assert c.post(url, json={"ok": said != "failed", "result": result}, headers=ui).status_code == 200
    assert c.get(f"/api/v1/operations/{op_id}").json()["status"] == "cancelled"
    with engine_for(env["dsn"]).connect() as x:
        assert x.scalar(select(worker_task.c.status).where(worker_task.c.id == op_id)) in ("done", "failed")


@pytest.mark.integration
@pytest.mark.tc("DL-046")
def test_dl_046_resumed_while_another_downloads_still_waits_its_turn(env):
    """回歸：排隊中的下載按暫停再按繼續，還沒輪到它就寫「進行中」並開始計時。"""
    c, ui = env["client"], {"X-OPA-UI": "1"}
    ask = {"variant": "siglip2-so400m-384@onnx-fp16"}
    op_id = c.post("/api/v1/workers/w1/installs", json=ask).json()["operation_id"]
    c.post(f"/api/v1/operations/{op_id}/pause")
    assert c.post(f"/api/v1/operations/{op_id}/resume").json()["status"] == "queued"
    # stopped half-way and resumed: it waits as well, until the worker takes it
    task = c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui).json()
    assert c.get(f"/api/v1/operations/{op_id}").json()["status"] == "running"
    c.post(f"/api/v1/operations/{op_id}/pause")
    stopped = {"ok": True, "result": {"status": "paused", "installed": []}}
    c.post(f"/worker-api/v1/tasks/{task['id']}/complete", json=stopped, headers=ui)
    assert c.post(f"/api/v1/operations/{op_id}/resume").json()["status"] == "queued"
    assert op_id in str(c.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=ui).json()["id"])
    assert c.get(f"/api/v1/operations/{op_id}").json()["status"] == "running"
