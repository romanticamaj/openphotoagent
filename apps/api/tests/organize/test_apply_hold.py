"""What happens to a paused or running plan when a report is lost or the worker dies (OUT-EXE-035..038, ADR-0093).
Every sequence here was found by an independent review of the pause."""

import pytest
from opagent_worker.agent import WorkerAgent
from sqlalchemy import text

from .test_apply_control import _plan, _setup


class Died(Exception):
    pass


def _op(client):
    return client.get("/api/v1/operations", params={"status": "all", "type": "output.apply"}).json()[0]["id"]


def _files(tree):
    return sorted(p.relative_to(tree.sorted).as_posix() for p in tree.sorted.rglob("*") if p.is_file())


def _run(client, w, at, then, dies=False):
    """Runs the worker; at its ``at``-th look at the control channel ``then`` happens first. ``dies``: before it can
    say what it did."""
    real, seen = w.client.post, [0]

    def post(url, **kw):
        if "/tasks/" in url and url.endswith("/progress"):
            seen[0] += 1
            if seen[0] == at:
                then()
        if dies and "/tasks/" in url and url.endswith("/complete"):
            raise Died
        return real(url, **kw)

    w.client.post = post
    try:
        if dies:
            with pytest.raises(Died):
                w.run_once()
        else:
            w.run_once()
    finally:
        w.client.post = real


def _again(client, tree, home):
    """The worker's next process."""
    w = WorkerAgent(client, roots=tree.roots, home=home)
    w.register()
    return w


def _drain(w):
    while w.run_once():
        pass


def _moves(embedded_pg, tree, home):
    client, w, _src = _setup(embedded_pg.dsn, tree.roots, tree.sorted, home, n=8)
    src = client.post("/api/v1/sources", json={"root_alias": "sorted", "sub_path": ""}).json()["id"]
    before = _files(tree)
    jid, pid = _plan(client, w, src, action="move", advanced={"allow_move": True})
    assert client.post(f"/api/v1/output-plans/{pid}/approve", json={"move_confirmed": True}).status_code == 200
    return client, w, jid, pid, before


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-035")
@pytest.mark.parametrize("held_before", [False, True])
def test_out_exe_035_a_lost_report_never_hides_moved_files(embedded_pg, sandbox_tree, tmp_path, held_before):
    """P0：暫停後 Worker 還沒回報就當掉，再按取消：3 張已搬走，計畫卻寫「已取消」，也不能復原。"""
    client, w, jid, pid, before = _moves(embedded_pg, sandbox_tree, tmp_path / "w")

    def pause():
        client.post(f"/api/v1/operations/{_op(client)}/pause")

    if held_before:  # paused once and gone on: what was written down then is not all there is now
        _run(client, w, 2, pause)
        client.post(f"/api/v1/operations/{_op(client)}/resume")
    _run(client, w, 4, pause, dies=True)
    assert client.post(f"/api/v1/jobs/{jid}/cancel").status_code == 200
    w = _again(client, sandbox_tree, tmp_path / "w")
    _drain(w)
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    gone = [f for f in before if f not in _files(sandbox_tree)]
    assert gone and plan["status"] == "partially_applied" and plan["outcome"]["done"] == len(gone)
    assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    _drain(w)
    assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "undone"
    assert set(before) <= set(_files(sandbox_tree))


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-036")
def test_out_exe_036_cancel_right_after_pause_is_not_lost(embedded_pg, sandbox_tree, tmp_path):
    """回歸：按下暫停、檔案還在複製時按取消，取消被忽略，計畫停在「已暫停」。"""
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=8)
    jid, pid = _plan(client, w, src)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})

    def both():
        client.post(f"/api/v1/operations/{_op(client)}/pause")
        client.post(f"/api/v1/jobs/{jid}/cancel")

    _run(client, w, 3, both)
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "partially_applied" and plan["outcome"]["done"] == len(_files(sandbox_tree)) > 0
    assert client.get(f"/api/v1/operations/{_op(client)}").json()["status"] == "cancelled"


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-037")
def test_out_exe_037_a_plan_goes_on_after_the_worker_died(embedded_pg, sandbox_tree, tmp_path):
    """回歸：整理途中 Worker 當掉，重新啟動後沒有人接手，計畫永遠停在「整理中」。"""
    client, w, jid, pid, before = _moves(embedded_pg, sandbox_tree, tmp_path / "w")
    _run(client, w, 99, lambda: None, dies=True)  # every file moved, and nobody was told
    w = _again(client, sandbox_tree, tmp_path / "w")
    _drain(w)
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "applied" and plan["outcome"]["done"] == 8
    assert client.get(f"/api/v1/jobs/{jid}").json()["status"] == "completed"
    # and so does an undo
    client.post(f"/api/v1/output-plans/{pid}/undo")
    _run(client, w, 99, lambda: None, dies=True)
    _drain(_again(client, sandbox_tree, tmp_path / "w"))
    assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "undone"
    assert set(before) <= set(_files(sandbox_tree))


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-037")
def test_out_exe_037_registering_again_takes_nothing_from_a_live_worker(embedded_pg, sandbox_tree, tmp_path):
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=4)
    _jid, pid = _plan(client, w, src)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    _run(client, w, 2, w.register)  # the same process says hello again while it copies
    assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "applied"
    assert len(_files(sandbox_tree)) == 4
    with client.app.state.opa.engine.begin() as c:
        assert c.execute(text("select count(*) from worker_task where kind='apply' and status<>'done'")).scalar() == 0


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-038")
def test_out_exe_038_one_open_file_costs_only_itself(embedded_pg, sandbox_tree, tmp_path, monkeypatch):
    """回歸：一個檔案的紀錄收不了尾，繼續之後 8 個檔案全部變成失敗，做完的也是。"""
    from opagent_fs.executor import Executor

    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=8)
    _jid, pid = _plan(client, w, src)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    written, seen = w.executor.journal.done, []

    def done(seq, post):
        seen.append(seq)
        if len(seen) == 2:
            raise OSError("in use")
        return written(seq, post)

    def stuck(self, *a, **k):
        raise OSError("in use")

    monkeypatch.setattr(w.executor.journal, "done", done)
    monkeypatch.setattr(Executor, "_close", stuck)
    _run(client, w, 5, lambda: client.post(f"/api/v1/operations/{_op(client)}/pause"))
    client.post(f"/api/v1/operations/{_op(client)}/resume")
    _drain(w)
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    states = [(a["status"], a["error"]) for a in plan["actions"]]
    assert states.count(("done", None)) == 7 and states.count(("failed", "APPLY_INTERRUPTED")) == 1
    assert plan["status"] == "partially_applied"  # undo stays open


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-038")
def test_out_exe_038_the_count_never_goes_back(embedded_pg, sandbox_tree, tmp_path):
    """Identical files are skipped, and a skip is not in the journal: 5 of 8 became 2 of 8 after 「繼續」."""
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=8)
    _plan_id = _plan(client, w, src)[1]
    for a in client.get(f"/api/v1/output-plans/{_plan_id}").json()["actions"][:3]:  # already there
        dst = sandbox_tree.sorted / a["dst_rel"]
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes((sandbox_tree.photos / a["src_rel"]).read_bytes())
    client.post(f"/api/v1/output-plans/{_plan_id}/approve", json={})
    _run(client, w, 6, lambda: client.post(f"/api/v1/operations/{_op(client)}/pause"))
    held = client.get(f"/api/v1/operations/{_op(client)}").json()["progress"]["done"]
    client.post(f"/api/v1/operations/{_op(client)}/resume")
    seen = []
    real = w.client.post

    def post(url, **kw):
        if "/tasks/" in url and url.endswith("/progress"):
            seen.append(kw["json"]["progress"]["done"])
        return real(url, **kw)

    w.client.post = post
    _drain(w)
    w.client.post = real
    assert held == 5 and seen == sorted(seen) and seen[0] >= held and seen[-1] <= 8


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-039")
@pytest.mark.parametrize("then", ["resume", "cancel"])
def test_out_exe_039_a_drive_that_comes_back_finishes_the_plan(embedded_pg, sandbox_tree, tmp_path, then):
    """回歸：輸出的磁碟中途拔掉（或滿了），計畫就結束了，接回來按「繼續」也沒有人做。"""
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=8)
    jid, pid = _plan(client, w, src)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    away = sandbox_tree.sorted.with_name("unplugged")
    _run(client, w, 4, lambda: sandbox_tree.sorted.rename(away))
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "applying" and plan["run"]["status"] == "paused"
    assert plan["run"]["reason"] == "FS_ROOT_UNAVAILABLE"
    assert not w.run_once()  # nobody tries again and again
    away.rename(sandbox_tree.sorted)
    some = len(_files(sandbox_tree))
    assert 0 < some < 8
    if then == "resume":
        assert client.post(f"/api/v1/operations/{_op(client)}/resume").status_code == 200
        _drain(w)
        plan = client.get(f"/api/v1/output-plans/{pid}").json()
        assert plan["status"] == "applied" and plan["outcome"]["done"] == len(_files(sandbox_tree)) == 8
    else:
        assert client.post(f"/api/v1/jobs/{jid}/cancel").status_code == 200
        _drain(w)
        plan = client.get(f"/api/v1/output-plans/{pid}").json()
        assert plan["status"] == "partially_applied" and plan["outcome"]["done"] == some
    assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    _drain(w)
    assert _files(sandbox_tree) == []


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-040")
@pytest.mark.parametrize("back", [True, False])
def test_out_exe_040_cancel_after_a_drive_went_leaves_nothing_unsaid(embedded_pg, sandbox_tree, tmp_path, back):
    """回歸：移動到一半（副本已寫好、原檔還沒移走）磁碟不見，再按取消：計畫寫「已取消」，那份副本留著也不能復原。"""
    client, w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=6)
    jid, pid = _plan(client, w, src)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    away = sandbox_tree.sorted.with_name("unplugged")
    _run(client, w, 3, lambda: sandbox_tree.sorted.rename(away))
    if back:
        away.rename(sandbox_tree.sorted)
    assert client.post(f"/api/v1/jobs/{jid}/cancel").status_code == 200
    _drain(w)
    if not back:
        away.rename(sandbox_tree.sorted)
        w = _again(client, sandbox_tree, tmp_path / "w")
        _drain(w)
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "partially_applied" and plan["outcome"]["done"] == len(_files(sandbox_tree)) > 0
    assert client.get(f"/api/v1/operations/{_op(client)}").json()["status"] == "cancelled"
    assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    _drain(w)
    assert _files(sandbox_tree) == []


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-040")
@pytest.mark.parametrize("then", ["cancel", "resume while away"])
def test_out_exe_040_a_move_cut_between_its_two_steps(embedded_pg, sandbox_tree, tmp_path, then, monkeypatch):
    client, w, jid, pid, before = _moves(embedded_pg, sandbox_tree, tmp_path / "w")
    from opagent_fs.executor import Executor
    from opagent_fs.safepath import RootUnavailable

    real, cut = Executor._trash, [False]

    def gone(self, plan_id, src):
        if cut[0]:
            raise RootUnavailable("sorted")
        return real(self, plan_id, src)

    monkeypatch.setattr(Executor, "_trash", gone)
    recover = Executor.recover

    def cannot(self, *a, **kw):
        if cut[0]:
            raise RootUnavailable("sorted")
        return recover(self, *a, **kw)

    monkeypatch.setattr(Executor, "recover", cannot)
    _run(
        client, w, 8, lambda: cut.__setitem__(0, True)
    )  # the last file: its copy is written, its original is not moved
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert plan["status"] == "applying" and plan["run"]["reason"] == "FS_ROOT_UNAVAILABLE"
    if then == "cancel":
        cut[0] = False
        client.post(f"/api/v1/jobs/{jid}/cancel")
        _drain(w)
        assert client.get(f"/api/v1/operations/{_op(client)}").json()["status"] == "cancelled"  # nothing left hanging
    else:
        client.post(f"/api/v1/operations/{_op(client)}/resume")
        _drain(w)
        plan = client.get(f"/api/v1/output-plans/{pid}").json()
        assert plan["status"] == "applying" and plan["run"]["status"] == "paused"  # still away: still waiting
        cut[0] = False
        client.post(f"/api/v1/operations/{_op(client)}/resume")
        _drain(w)
        assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "applied"
    assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    _drain(w)
    assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "undone"
    now = _files(sandbox_tree)
    assert set(before) <= set(now) and not [f for f in now if f not in before and ".opagent-trash" not in f]
