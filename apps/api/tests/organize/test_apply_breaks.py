"""An apply that cannot be carried out ends somewhere: with a code, undoable, never "applying" for ever
(OUT-EXE-026..028)."""

import json

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_db.schema import engine_for
from opagent_fs.executor import Executor
from opagent_worker.agent import WorkerAgent
from sqlalchemy import text

from .test_apply_control import _plan, _setup


def _sql(dsn, q, **p):
    eng = engine_for(dsn)
    with eng.begin() as c:
        r = c.execute(text(q), p)
        rows = r.all() if r.returns_rows else []
    eng.dispose()
    return rows


def _photos(tree):
    return sorted(p.name for p in tree.sorted.rglob("*") if p.is_file())


def _idle(w):
    while w.run_once():
        pass


def _ready(pg, tree, tmp, n=4):
    client, w, src = _setup(pg.dsn, tree.roots, tree.photos, tmp / "w", n=n)
    jid, pid = _plan(client, w, src)
    return client, w, jid, pid


def _state(client, jid, pid):
    return client.get(f"/api/v1/output-plans/{pid}").json(), client.get(f"/api/v1/jobs/{jid}").json()


def _undo(client, w, pid, tree):
    assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    _idle(w)
    assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "undone"
    assert _photos(tree) == []


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("OUT-EXE-026")
def test_out_exe_026_a_plan_with_a_refused_path_ends_and_undoes(embedded_pg, sandbox_tree, tmp_path):
    """A plan made before templates were checked still holds such a path."""
    client, w, jid, pid = _ready(embedded_pg, sandbox_tree, tmp_path)
    _sql(embedded_pg.dsn, "update output_action set dst_rel='CON/x.jpg' where plan_id=:p and seq=1", p=pid)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    _idle(w)
    plan, job = _state(client, jid, pid)
    assert (plan["status"], job["status"]) == ("partially_applied", "completed")
    assert [(a["status"], a["error"]) for a in plan["actions"]].count(("failed", "PATH_VIOLATION")) == 1
    assert plan["outcome"]["done"] == 3 == len(_photos(sandbox_tree))
    _undo(client, w, pid, sandbox_tree)


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-026")
def test_out_exe_026_a_plan_that_did_nothing_says_failed(embedded_pg, sandbox_tree, tmp_path):
    client, w, jid, pid = _ready(embedded_pg, sandbox_tree, tmp_path, n=2)
    _sql(embedded_pg.dsn, "update output_action set dst_rel='CON/' || seq || '.jpg' where plan_id=:p", p=pid)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    _idle(w)
    plan, job = _state(client, jid, pid)
    assert (plan["status"], job["status"], job["error"]) == ("failed", "completed", "PATH_VIOLATION")
    op = client.get("/api/v1/operations", params={"status": "all", "type": "output.apply"}).json()[0]
    assert op["status"] == "failed" and op["error"]["code"] == "PATH_VIOLATION"


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-027")
def test_out_exe_027_what_was_done_before_the_worker_broke_is_known(embedded_pg, sandbox_tree, tmp_path, monkeypatch):
    client, w, jid, pid = _ready(embedded_pg, sandbox_tree, tmp_path)
    one, seen = Executor._one, []

    def breaks(self, *a, **k):
        seen.append(1)
        if len(seen) == 3:
            raise RuntimeError("anything nobody thought of, C:\\Users\\me\\secret.jpg")
        return one(self, *a, **k)

    monkeypatch.setattr(Executor, "_one", breaks)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    _idle(w)
    plan, job = _state(client, jid, pid)
    assert (plan["status"], job["status"]) == ("partially_applied", "completed")
    assert [a["status"] for a in plan["actions"]] == ["done", "done", "failed", "failed"]
    assert {a["error"] for a in plan["actions"][2:]} == {"APPLY_INTERRUPTED"}
    assert "secret" not in json.dumps([plan, job])
    assert len(_photos(sandbox_tree)) == 2
    _undo(client, w, pid, sandbox_tree)


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-029")
@pytest.mark.parametrize("report", ["journal unreadable", "journal does not match"])
def test_out_exe_029_what_may_have_been_written_can_be_undone(embedded_pg, sandbox_tree, tmp_path, monkeypatch, report):
    """Files are there and the worker could not say so: "failed, nothing to undo" would leave them with no way back."""
    client, w, jid, pid = _ready(embedded_pg, sandbox_tree, tmp_path)
    one, entries, seen = Executor._one, w.executor.journal.entries, []

    def breaks(self, *a, **k):
        seen.append(1)
        if len(seen) == 3:
            raise RuntimeError("the disk with the journal is gone")
        return one(self, *a, **k)

    def unreadable(*a, **k):
        raise OSError("journal")

    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    if report == "journal unreadable":
        monkeypatch.setattr(Executor, "_one", breaks)
        monkeypatch.setattr(
            w.executor.journal, "entries", lambda *a, **k: unreadable() if len(seen) >= 3 else entries(*a, **k)
        )
        _idle(w)
        monkeypatch.setattr(w.executor.journal, "entries", entries)
        code = "APPLY_INTERRUPTED"
    else:  # what ``resume_apply`` answers when it cannot match an open intent to the plan
        head = {"worker_id": w.worker_id, "boot_id": w.boot_id}
        task = client.post("/worker-api/v1/lease", json=head).json()
        acts = [_action(a) for a in task["payload"]["actions"]]
        w.executor.apply(pid, acts[:2])
        code = "PLAN_STALE"
        rows = [{"action_id": a.action_id, "status": "failed", "error": code} for a in acts]
        done = {"ok": True, "result": {"results": rows, "status": "failed", "waiting_reason": None}}
        assert client.post(f"/worker-api/v1/tasks/{task['id']}/complete", json=done).status_code == 200
    monkeypatch.setattr(Executor, "_one", one)
    assert len(_photos(sandbox_tree)) == 2
    plan, job = _state(client, jid, pid)
    assert {a["error"] for a in plan["actions"]} == {code}
    assert (plan["status"], job["status"], job["error"]) == ("partially_applied", "completed", code)
    _undo(client, w, pid, sandbox_tree)


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-029")
@pytest.mark.parametrize("answer", [{"results": []}, {"results": [], "unsure_checked": False}])
def test_out_exe_029_a_worker_that_did_not_look_does_not_say_undone(embedded_pg, sandbox_tree, tmp_path, answer):
    client, w, jid, pid = _ready(embedded_pg, sandbox_tree, tmp_path, n=2)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    head = {"worker_id": w.worker_id, "boot_id": w.boot_id}
    for body in ({"ok": False, "result": {}}, {"ok": True, "result": answer}):
        task = client.post("/worker-api/v1/lease", json=head).json()
        assert client.post(f"/worker-api/v1/tasks/{task['id']}/complete", json=body).status_code == 200
        if task["kind"] == "apply":
            assert client.post(f"/api/v1/output-plans/{pid}/undo").status_code == 200
    assert task["kind"] == "undo" and len(task["payload"]["unsure_ids"]) == 2
    plan, _job = _state(client, jid, pid)
    assert plan["status"] == "undoing" and {a["status"] for a in plan["actions"]} == {"conflict"}


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-027")
def test_out_exe_027_a_task_reported_as_failed_closes_the_plan(embedded_pg, sandbox_tree, tmp_path):
    client, w, jid, pid = _ready(embedded_pg, sandbox_tree, tmp_path, n=2)
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    head = {"worker_id": w.worker_id, "boot_id": w.boot_id}
    task = client.post("/worker-api/v1/lease", json=head).json()
    assert task["kind"] == "apply"
    bad = {"ok": False, "result": {"error": "KeyError", "detail": "'C:\\\\Users\\\\me'"}}
    client.post(f"/worker-api/v1/tasks/{task['id']}/complete", json=bad)
    plan, job = _state(client, jid, pid)
    assert (plan["status"], job["status"], job["error"]) == ("partially_applied", "completed", "APPLY_INTERRUPTED")
    assert {(a["status"], a["error"]) for a in plan["actions"]} == {("failed", "APPLY_INTERRUPTED")}
    op = client.get(f"/api/v1/operations/{task['id']}").json()
    assert op["status"] == "failed" and op["error"]["code"] == "APPLY_INTERRUPTED"
    _undo(client, w, pid, sandbox_tree)  # nobody knows whether a file was written: the way back stays open


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-028")
def test_out_exe_028_a_plan_stuck_by_an_older_version_is_closed(embedded_pg, sandbox_tree, tmp_path):
    client, w, jid, pid = _ready(embedded_pg, sandbox_tree, tmp_path)
    w.apply_throttle_s = 0
    real = w.executor.apply

    def two_then_break(plan_id, actions, **kw):
        real(plan_id, actions[:2], **kw)
        raise RuntimeError("boom")

    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    head = {"worker_id": w.worker_id, "boot_id": w.boot_id}
    task = client.post("/worker-api/v1/lease", json=head).json()
    with pytest.raises(RuntimeError):
        two_then_break(pid, [_action(a) for a in task["payload"]["actions"]])
    # how the older version left it: the task is over, everything else still says it is going on
    _sql(embedded_pg.dsn, "update worker_task set status='failed' where id=:t", t=task["id"])
    _sql(embedded_pg.dsn, "update operation set status='failed' where id=:t", t=task["id"])
    assert _state(client, jid, pid)[0]["status"] == "applying" and len(_photos(sandbox_tree)) == 2
    w.close()
    again = WorkerAgent(TestClient(create_app(dsn=embedded_pg.dsn)), roots=sandbox_tree.roots, home=tmp_path / "w")
    again.register()
    _idle(again)
    plan, job = _state(client, jid, pid)
    assert (plan["status"], job["status"]) == ("partially_applied", "completed")
    assert len(_photos(sandbox_tree)) == 2  # nothing more was copied: only what had happened was read back
    _undo(client, again, pid, sandbox_tree)


def _action(a):
    from opagent_fs.executor import Action

    return Action(**a)


@pytest.mark.integration
@pytest.mark.tc("CORE-TPL-026")
def test_core_tpl_026_a_persons_own_template_is_checked_before_any_work(embedded_pg, sandbox_tree, tmp_path):
    client, _w, src = _setup(embedded_pg.dsn, sandbox_tree.roots, sandbox_tree.photos, tmp_path / "w", n=2)
    ui = {"X-OPA-UI": "1"}
    doc = client.get("/api/v1/presets/by-date/export").text
    good = client.post("/api/v1/presets/import", json={"text": doc, "rename": True}, headers=ui)
    assert good.status_code == 201, good.text
    key = good.json()["key"]
    bad = doc.replace("{stem}", "CON/{stem}", 1)
    assert bad != doc
    r = client.post("/api/v1/presets/import", json={"text": bad, "rename": True}, headers=ui)
    assert r.status_code == 422 and r.json()["params"]["reason"] == "TEMPLATE_NAME_INVALID"
    # one imported by an older version: refused when the job is asked for, not when its plan is half carried out
    for table, col in _sql(
        embedded_pg.dsn,
        "select table_name, column_name from information_schema.columns where column_name='doc'"
        " and table_name like '%preset%'",
    ):
        _sql(embedded_pg.dsn, f"update {table} set {col}=replace({col}::text, '{{stem}}', 'CON/{{stem}}')::jsonb")
    body = {"source_id": src, "preset": key, "target": {"root_alias": "sorted", "sub_path": ""}}
    r = client.post("/api/v1/jobs", json=body)
    assert r.status_code == 422 and r.json()["code"] == "TEMPLATE_INVALID", r.text
    for sub in ("CON", "a/.opagent-trash", "x:y", "a/../b"):
        r = client.post(
            "/api/v1/jobs", json={**body, "preset": "by-date", "target": {**body["target"], "sub_path": sub}}
        )
        assert r.status_code == 422 and r.json()["code"] == "PATH_INVALID", (sub, r.text)
    pre = {"source_id": src, "preset": key}
    r = client.post("/api/v1/previews", json=pre)
    assert r.status_code == 422 and r.json()["code"] == "TEMPLATE_INVALID", r.text
    ok = client.post("/api/v1/previews", json={**pre, "preset": "by-date"})
    assert ok.status_code == 201, ok.text
    for tpl in ("CON/{stem}{ext}", "a\u202e/{stem}{ext}"):
        r = client.post(f"/api/v1/previews/{ok.json()['id']}/rerender", json={"path_template": tpl})
        assert r.status_code == 422 and r.json()["code"] == "TEMPLATE_INVALID" and "CON" in r.json()["params"]["detail"]
    cat = {"key": "x", "name": "美\u202e食"}
    r = client.post("/api/v1/jobs", json={**body, "preset": "custom", "categories": [cat]})
    assert r.status_code == 422 and r.json()["code"] == "TEMPLATE_INVALID", r.text
    assert _sql(embedded_pg.dsn, "select count(*) from job where kind <> 'preview'")[0][0] == 0
