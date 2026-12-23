"""OUT-EXE-024/025: one action the sandbox or the disk refuses costs that action, never the plan."""

import errno

import pytest
from opagent_fs.executor import Action
from opagent_testing.fakefs import Fault, FaultFs


def _act(env, i, dst, src=None):
    a = env.photo(f"{i}.jpg", b"photo %d" % i)
    return Action(f"a{i}", "copy", "photos", src or a.src_rel, "sorted", dst, a.src_hash)


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("OUT-EXE-024")
def test_out_exe_024_a_refused_path_fails_alone(env):
    acts = [
        _act(env, 0, "ok/0.jpg"),
        _act(env, 1, "CON/1.jpg"),
        _act(env, 2, "../2.jpg"),
        _act(env, 3, "ok/3.jpg", src="../../etc/passwd"),
        Action("a4", "copy", "photos", "0.jpg", "gone", "4.jpg", "x"),
        _act(env, 5, "ok/5.jpg"),
        Action("a6", "sidecar_json", "photos", "0.jpg", "sorted", "NUL/6.json", "", payload={}),
        Action("a7", "trash", "sorted", "a/../../x", "sorted", "x", "x"),
    ]
    rep = env.ex.apply("p", acts)
    assert rep.status == "partially_applied"
    got = {r.action_id: (r.status, r.error) for r in rep.results}
    assert got["a0"] == got["a5"] == ("done", None)
    assert {got[f"a{i}"] for i in (1, 2, 3, 6, 7)} == {("failed", "PATH_VIOLATION")}
    assert got["a4"] == ("failed", "FS_ROOT_NOT_ALLOWED")
    assert [r.status for r in env.ex.undo("p")] == ["undone", "undone"]
    assert not list(env.tree.sorted.rglob("*.jpg"))


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-025")
def test_out_exe_025_an_action_that_breaks_off_leaves_nothing_open(env):
    """The free name after a late collision is too long for the disk: refused with the copy already on it."""
    stem = "n" * 250
    a, b = _act(env, 0, f"ok/{stem}.jpg"), _act(env, 1, "ok/1.jpg")

    def taken(*_a, **_k):
        (env.tree.sorted / "ok" / f"{stem}.jpg").write_bytes(b"someone else's")

    env.ex.fs = FaultFs(env.fs, [Fault("rename_noreplace", nth=1, before=taken)])
    rep = env.ex.apply("p", [a, b])
    assert [(r.status, r.error) for r in rep.results] == [("failed", "PATH_VIOLATION"), ("done", None)]
    assert env.journal.open_intents() == []
    assert sorted(p.name for p in (env.tree.sorted / "ok").iterdir()) == ["1.jpg", f"{stem}.jpg"]
    assert (env.tree.sorted / "ok" / f"{stem}.jpg").read_bytes() == b"someone else's"


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-025")
def test_out_exe_025_a_photo_that_cannot_be_read_fails_alone(env):
    acts = [_act(env, i, f"ok/{i}.jpg") for i in range(3)]
    env.ex.fs = FaultFs(env.fs, [Fault("read_hash", nth=1, err=errno.EACCES)])
    rep = env.ex.apply("p", acts)
    assert [(r.status, r.error) for r in rep.results] == [
        ("failed", "COPY_FAILED"),
        ("done", None),
        ("done", None),
    ]
    assert env.journal.open_intents() == []
