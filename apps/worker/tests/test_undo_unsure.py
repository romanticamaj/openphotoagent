"""What nobody could tell the outcome of is settled by the journal when the plan is undone (OUT-EXE-029)."""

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
