"""What nobody could tell the outcome of is settled by the journal when the plan is undone (OUT-EXE-029)."""

import sqlite3

import pytest
from opagent_fs.executor import Action, Executor
from opagent_worker.undo import reverse_all


def _files(root):
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}


@pytest.fixture
def moved(sandbox_tree, tmp_path):
    """Two photos of a writable root moved, a third planned and never begun."""
    from opagent_fs.fsops import RealFs
    from opagent_fs.journal import Journal
    from opagent_fs.safepath import RootConfig, Sandbox

    root = sandbox_tree.sorted
    for i in range(3):
        (root / f"in{i}.jpg").write_bytes(b"photo %d" % i)
    fs = RealFs()
    ex = Executor(Sandbox([RootConfig(alias="sorted", path=root, mode="rw")]), fs, Journal(tmp_path / "j.db"))
    acts = [
        Action(f"a{i}", "move", "sorted", f"in{i}.jpg", "sorted", f"out/{i}.jpg", fs.read_hash(root / f"in{i}.jpg"))
        for i in range(3)
    ]
    before = _files(root)
    did = ex.apply("p", acts[:2], move_confirmed=True).results
    assert [(r.status, r.error) for r in did] == [("done", None)] * 2
    return ex, root, before


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-029")
def test_out_exe_029_a_move_nobody_could_tell_of_comes_back(moved):
    ex, root, before = moved
    out = reverse_all(ex, "p", [], ["a0", "a1", "a2"], lambda: None)
    assert out["unsure_checked"] is True
    assert {(r["action_id"], r["status"]) for r in out["results"]} == {("a0", "undone"), ("a1", "undone")}
    now = _files(root)
    assert {k: now[k] for k in before} == before and not any(k.startswith("out/") for k in now)


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-029")
def test_out_exe_029_an_action_that_cannot_be_closed_is_not_called_undone(moved, monkeypatch):
    ex, _root, _before = moved
    ex.journal.intent("p", "a2", "move", {"src": ["sorted", "in2.jpg"], "dst": ["sorted", "out/2.jpg"]}, {})

    def broken(**_k):
        raise OSError("disk")

    monkeypatch.setattr(ex, "recover", broken)
    out = reverse_all(ex, "p", ["a0", "a1"], ["a2"], lambda: None)
    assert ("a2", "conflict", "UNDO_INTERRUPTED") in {(r["action_id"], r["status"], r["error"]) for r in out["results"]}


def _open_intent(ex, root, i):
    """What a move that broke off after its copy was in place leaves: both files, and an intent nobody closed."""
    src = root / f"in{i}.jpg"
    digest = ex.fs.read_hash(src)
    a = Action(f"a{i}", "move", "sorted", f"in{i}.jpg", "sorted", f"out/{i}.jpg", digest)
    trash, ex._trash = ex._trash, lambda *_a: (_ for _ in ()).throw(RuntimeError("gone"))
    with pytest.raises(RuntimeError):
        ex.apply("p", [a], move_confirmed=True)
    ex._trash = trash


@pytest.mark.chaos
@pytest.mark.tc("OUT-UNDO-024")
def test_out_undo_024_a_retry_closes_what_the_first_undo_could_not(moved, monkeypatch):
    """回歸（複查 N2）：第一次復原時檔案仍被佔用；關檔後重試卻說沒有紀錄，永遠不能再試。"""
    ex, root, before = moved
    _open_intent(ex, root, 2)
    recover = ex.recover

    def in_use(**_k):
        raise PermissionError("in use")

    monkeypatch.setattr(ex, "recover", in_use)
    first = reverse_all(ex, "p", ["a0", "a1"], ["a2"], lambda: None)["results"]
    assert {r["action_id"]: r["error"] for r in first} == {"a0": None, "a1": None, "a2": "UNDO_INTERRUPTED"}
    monkeypatch.setattr(ex, "recover", recover)
    # the application now calls it a conflict, not an uncertain one
    again = reverse_all(ex, "p", ["a2"], None, lambda: None)["results"]
    assert [(r["action_id"], r["status"], r["error"]) for r in again] == [("a2", "undone", None)]
    now = _files(root)
    assert {k: now[k] for k in before} == before and not any(k.startswith("out/") for k in now)


@pytest.mark.chaos
@pytest.mark.tc("OUT-UNDO-024")
def test_out_undo_024_what_was_taken_back_already_is_undone(moved):
    ex, root, before = moved
    seq = ex.journal.intent("p", "a2", "move", {"src": ["sorted", "in2.jpg"], "dst": ["sorted", "out/2.jpg"]}, {})
    assert seq
    ex.journal.record("p", "a2", "move", "rolled_back", {"error": "RECOVERED_ROLLBACK"})
    rows = reverse_all(ex, "p", ["a0", "a1", "a2"], None, lambda: None)["results"]
    assert {(r["action_id"], r["status"], r["error"]) for r in rows} == {(f"a{i}", "undone", None) for i in range(3)}
    now = _files(root)
    assert {k: now[k] for k in before} == before


@pytest.mark.chaos
@pytest.mark.tc("OUT-UNDO-025")
def test_out_undo_025_a_journal_that_is_busy_can_be_tried_again(moved, monkeypatch):
    """回歸（複查 N3）：復原時 journal 被別的程式鎖住，結果是不能重試的錯誤，原檔留在垃圾桶。"""
    ex, root, before = moved
    record = ex.journal.record

    def locked(*a, **k):
        raise sqlite3.OperationalError("database is locked, C:\\Users\\me")

    monkeypatch.setattr(ex.journal, "record", locked)
    rows = reverse_all(ex, "p", ["a0", "a1"], None, lambda: None)["results"]
    assert {(r["action_id"], r["status"], r["error"]) for r in rows} == {
        ("a0", "conflict", "UNDO_INTERRUPTED"),
        ("a1", "conflict", "UNDO_INTERRUPTED"),
    }
    monkeypatch.setattr(ex.journal, "record", record)
    rows = reverse_all(ex, "p", ["a0", "a1"], None, lambda: None)["results"]
    assert {(r["action_id"], r["status"], r["error"]) for r in rows} == {("a0", "undone", None), ("a1", "undone", None)}
    now = _files(root)
    assert {k: now[k] for k in before} == before and not any(k.startswith("out/") for k in now)
