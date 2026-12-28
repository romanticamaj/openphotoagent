"""Cancel while applying, and an approved move really moving (backs E2E-B-005/008)."""

import shutil
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_worker.agent import WorkerAgent

FX = Path(__file__).resolve().parents[4] / "fixtures/photos/basic"


def _setup(dsn, roots, photos, home, n=20):
    for f in sorted(FX.glob("*.jpg"))[:n]:
        shutil.copyfile(f, photos / f.name)
    client = TestClient(create_app(dsn=dsn))
    w = WorkerAgent(client, roots=roots, home=home)
    w.register()
    src = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": ""}).json()["id"]
    return client, w, src


def _plan(client, w, src, **extra):
    j = client.post(
        "/api/v1/jobs",
        json={"source_id": src, "preset": "by-date", "target": {"root_alias": "sorted", "sub_path": ""}, **extra},
    ).json()
    while w.run_once():
        pass
    return j["id"], client.get(f"/api/v1/jobs/{j['id']}").json()["plan_id"]


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-017")
def test_cancel_during_apply_leaves_a_partially_applied_plan_that_undoes(embedded_pg, sandbox_tree, tmp_path):
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w")
    jid, pid = _plan(client, w, src)
    w.apply_throttle_s = 0.05  # test hook: slow enough to press cancel mid-apply
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    th = threading.Thread(target=w.run_once)
    th.start()
    for _ in range(200):
        if any(a["status"] == "done" for a in client.get(f"/api/v1/output-plans/{pid}").json()["actions"]) or any(
            p.is_file() for p in sandbox_tree.sorted.rglob("*")
        ):
            break
        threading.Event().wait(0.02)
    client.post(f"/api/v1/jobs/{jid}/cancel")
    th.join(20)
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "partially_applied"
    ops = client.get("/api/v1/operations", params={"status": "all", "type": "output.apply"}).json()
    assert [o["status"] for o in ops] == ["cancelled"]
    copied = [p for p in sandbox_tree.sorted.rglob("*") if p.is_file()]
    assert 0 < len(copied) < 20 and plan["outcome"]["done"] == len(copied)
    assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    while w.run_once():
        pass
    assert [p for p in sandbox_tree.sorted.rglob("*") if p.is_file()] == []


@pytest.mark.integration
@pytest.mark.tc("ORG-004")
def test_an_approved_move_moves(embedded_pg, sandbox_tree, tmp_path):
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=3)
    # the photos root is read-only in the fixture; moving needs a writable source: use the sorted root as source
    for p in list(sandbox_tree.photos.glob("*.jpg")):
        shutil.move(p, sandbox_tree.sorted / p.name)
    src = client.post("/api/v1/sources", json={"root_alias": "sorted", "sub_path": ""}).json()["id"]
    _jid, pid = _plan(client, w, src, action="move", advanced={"allow_move": True})
    r = client.post(f"/api/v1/output-plans/{pid}/approve", json={"move_confirmed": True})
    assert r.status_code == 200, r.text
    while w.run_once():
        pass
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "applied" and plan["outcome"]["done"] == 3
    assert list(sandbox_tree.sorted.glob("*.jpg")) == []  # originals moved away (after copy + hash verify)
    placed = [p for p in sandbox_tree.sorted.rglob("*.jpg") if ".opagent-trash" not in p.parts]
    assert len(placed) == 3  # (moved originals are kept in .opagent-trash/ for undo, 04 §3.2)


def _files(tree):
    return sorted(p.relative_to(tree.sorted).as_posix() for p in tree.sorted.rglob("*") if p.is_file())


def _pause_midway(client, w, src, tree):
    """Approves a plan of 20 and pauses it once some files are there. Returns (job, plan, operation, files copied)."""
    jid, pid = _plan(client, w, src)
    w.apply_throttle_s = 0.05
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    th = threading.Thread(target=w.run_once)
    th.start()
    for _ in range(400):
        if len(_files(tree)) >= 3:
            break
        threading.Event().wait(0.02)
    op = client.get("/api/v1/operations", params={"type": "output.apply"}).json()[0]["id"]
    assert client.post(f"/api/v1/operations/{op}/pause").status_code == 200
    th.join(20)
    w.apply_throttle_s = 0.0
    return jid, pid, op, _files(tree)


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-032")
def test_out_exe_032_a_paused_plan_goes_on_where_it_stopped(embedded_pg, sandbox_tree, tmp_path):
    """回歸：後端收到暫停就把計畫當成做完（部分完成），剩下的檔案再也不能接著做。"""
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w")
    jid, pid, op, some = _pause_midway(client, w, src, sandbox_tree)
    assert 3 <= len(some) < 20
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "applying"
    assert plan["run"] == {"operation_id": op, "status": "paused"}
    assert sum(a["status"] == "done" for a in plan["actions"]) == len(some)  # the page says what is on the disk
    assert w.run_once() is False and _files(sandbox_tree) == some  # nobody goes on until 「繼續」
    assert client.post(f"/api/v1/operations/{op}/resume").status_code == 200
    while w.run_once():
        pass
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "applied" and plan["outcome"]["done"] == 20 and "run" not in plan
    every = _files(sandbox_tree)
    assert len(every) == 20 and set(some) <= set(every) and not any("(1)" in f for f in every)  # none twice
    assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    while w.run_once():
        pass
    assert _files(sandbox_tree) == []


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-033")
@pytest.mark.parametrize("by", ["job", "operation"])
def test_out_exe_033_a_paused_plan_can_be_ended_and_undone(embedded_pg, sandbox_tree, tmp_path, by):
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w")
    jid, pid, op, some = _pause_midway(client, w, src, sandbox_tree)
    url = f"/api/v1/jobs/{jid}/cancel" if by == "job" else f"/api/v1/operations/{op}/cancel"
    assert client.post(url).status_code == 200
    while w.run_once():
        pass
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "partially_applied" and plan["outcome"]["done"] == len(some)
    assert client.get(f"/api/v1/operations/{op}").json()["status"] == "cancelled"
    assert client.get(f"/api/v1/jobs/{jid}").json()["status"] == "completed"
    assert _files(sandbox_tree) == some
    assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    while w.run_once():
        pass
    assert _files(sandbox_tree) == []


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-034")
def test_out_exe_034_resume_pressed_before_the_worker_had_stopped(embedded_pg, sandbox_tree, tmp_path):
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w")
    _jid, pid = _plan(client, w, src)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    real, op = w.client.post, []

    def post(url, **kw):
        if url.endswith("/complete") and not op[1:]:  # it has stopped, and has not said so yet
            op.append("resumed")
            client.post(f"/api/v1/operations/{op[0]}/resume")
        r = real(url, **kw)
        if url.endswith("/progress") and not op:
            op.append(client.get("/api/v1/operations", params={"type": "output.apply"}).json()[0]["id"])
            client.post(f"/api/v1/operations/{op[0]}/pause")
        return r

    w.client.post = post
    try:
        while w.run_once():
            pass
    finally:
        w.client.post = real
    assert op[1:] == ["resumed"]
    assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "applied"
    assert len(_files(sandbox_tree)) == 20


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-034")
def test_out_exe_034_pause_pressed_on_the_last_file(embedded_pg, sandbox_tree, tmp_path):
    """Everything was copied by then: the plan is done, and its row does not say 「已暫停」 for ever."""
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=3)
    _jid, pid = _plan(client, w, src)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    real, seen = w.client.post, []

    def post(url, **kw):
        r = real(url, **kw)
        if url.endswith("/progress"):
            seen.append(client.get("/api/v1/operations", params={"type": "output.apply"}).json()[0]["id"])
            if len(seen) == 3:
                client.post(f"/api/v1/operations/{seen[0]}/pause")
        return r

    w.client.post = post
    try:
        while w.run_once():
            pass
    finally:
        w.client.post = real
    assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "applied"
    assert client.get(f"/api/v1/operations/{seen[0]}").json()["status"] == "succeeded"


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-042")
def test_files_that_were_not_written_are_not_counted_as_written(embedded_pg, sandbox_tree, tmp_path):
    """回歸：核准後有來源檔不見了，執行中的頁面把略過的也算成已寫入，活動列寫「20 張 → sorted 已完成」，其實只複製了幾張。"""
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w")
    jid, pid = _plan(client, w, src)
    actions = client.get(f"/api/v1/output-plans/{pid}").json()["actions"]
    gone = [2, 3, 7]
    for i in gone:
        (sandbox_tree.photos / actions[i]["src_rel"]).unlink()
    seen, post = [], w.client.post

    def watch(url, **kw):
        if url.endswith("/progress"):
            seen.append(kw["json"]["progress"])
        return post(url, **kw)

    w.client.post = watch
    try:
        client.post(f"/api/v1/output-plans/{pid}/approve", json={})
        while w.run_once():
            pass
    finally:
        w.client.post = post
    at = {p["done"]: p for p in seen if p.get("unit") == "files" and p["total"] == len(actions)}
    assert "left" not in at[2]  # nothing was left out yet: the report is as it was
    assert (at[3]["left"], at[3]["left_n"]) == ([2], 1)
    assert (at[19]["left"], at[19]["left_n"]) == (gone, 3)
    assert client.get(f"/api/v1/output-plans/{pid}").json()["outcome"]["done"] == 17
    row = next(
        o["subject"]
        for o in client.get("/api/v1/operations", params={"status": "all"}).json()
        if (o.get("subject") or {}).get("id") == jid
    )
    assert (row["photos"], row["written"]) == (20, 17)
