"""OUT-EXE-024/025: one action the sandbox or the disk refuses costs that action, never the plan."""

import errno

import blake3
import pytest
from opagent_fs.executor import Action
from opagent_fs.safepath import PathViolation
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


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-025")
def test_out_exe_025_a_move_that_breaks_after_the_copy_is_in_place_is_finished(env):
    """The disk fails once while the new file is checked again: the journal closes it, as after a crash."""
    src = env.tree.sorted / "in" / "0.jpg"
    src.parent.mkdir()
    src.write_bytes(b"photo")
    a = Action("a0", "move", "sorted", "in/0.jpg", "sorted", "ok/0.jpg", blake3.blake3(b"photo").hexdigest())
    env.ex.fs = FaultFs(env.fs, [Fault("read_hash", nth=3, err=errno.EIO)])
    rep = env.ex.apply("p", [a, _act(env, 1, "ok/1.jpg")], move_confirmed=True)
    assert [(r.action_id, r.status, r.dst_rel, r.error) for r in rep.results] == [
        ("a0", "done", "ok/0.jpg", None),
        ("a1", "done", "ok/1.jpg", None),
    ]
    assert rep.status == "applied" and env.journal.open_intents() == [] and not src.exists()
    assert (env.tree.sorted / "ok/0.jpg").read_bytes() == b"photo"
    assert [r.status for r in env.ex.undo("p")] == ["undone", "undone"]
    assert src.read_bytes() == b"photo"


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-025")
def test_out_exe_025_a_redirected_copy_that_breaks_is_closed_too(env):
    """The name was taken, another one is written down, and then the disk stops answering for good reasons."""
    a = _act(env, 0, "ok/0.jpg")

    def taken(*_a, **_k):
        (env.tree.sorted / "ok" / "0.jpg").write_bytes(b"someone else's")

    faults = [Fault("rename_noreplace", nth=1, before=taken), Fault("rename_noreplace", nth=2, before=_violation)]
    env.ex.fs = FaultFs(env.fs, faults)
    rep = env.ex.apply("p", [a])
    assert [(r.status, r.error) for r in rep.results] == [("failed", "PATH_VIOLATION")]
    assert env.journal.open_intents() == [] and env.journal.entries("p")[-1]["phase"] == "rolled_back"
    assert sorted(p.name for p in (env.tree.sorted / "ok").iterdir()) == ["0.jpg"]


def _violation(*_a, **_k):
    raise PathViolation("symlink", "sorted", "ok")


def _moves(env, n):
    out = []
    for i in range(n):
        p = env.tree.sorted / "in" / f"{i}.jpg"
        p.parent.mkdir(exist_ok=True)
        p.write_bytes(b"photo %d" % i)
        digest = blake3.blake3(p.read_bytes()).hexdigest()
        out.append(Action(f"a{i}", "move", "sorted", f"in/{i}.jpg", "sorted", f"ok/{i}.jpg", digest))
    return out


class _Held:
    """Files another program holds open, as Windows has it: they can be read, not moved or removed."""

    def __init__(self, inner, *held):
        self._inner, self.held = inner, set(held)

    def __getattr__(self, name):
        return getattr(self._inner, name)

    def _check(self, p):
        if p.name in self.held or p.as_posix().endswith(tuple(self.held)):
            raise PermissionError(errno.EBUSY, "in use")

    def rename_noreplace(self, a, b):
        self._check(a)
        return self._inner.rename_noreplace(a, b)

    def unlink(self, p):
        self._check(p)
        return self._inner.unlink(p)


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-030")
def test_out_exe_030_a_source_in_use_is_left_as_it_was_and_the_rest_goes_on(env):
    acts = _moves(env, 4)
    env.ex.fs = _Held(env.fs, "in/1.jpg")
    rep = env.ex.apply("p", acts, move_confirmed=True)
    assert [(r.status, r.error) for r in rep.results] == [
        ("done", None),
        ("failed", "FS_FILE_LOCKED"),
        ("done", None),
        ("done", None),
    ]
    assert rep.status == "partially_applied" and env.journal.open_intents() == []
    assert (env.tree.sorted / "in/1.jpg").read_bytes() == b"photo 1"  # where it was, and in no second place
    assert sorted(p.name for p in (env.tree.sorted / "ok").iterdir()) == ["0.jpg", "2.jpg", "3.jpg"]
    env.ex.fs = env.fs
    assert {r.status for r in env.ex.undo("p")} == {"undone"}
    assert sorted(p.name for p in (env.tree.sorted / "in").iterdir()) == [f"{i}.jpg" for i in range(4)]


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-030")
def test_out_exe_030_what_cannot_be_taken_back_either_costs_only_itself(env):
    acts = _moves(env, 3)
    env.ex.fs = _Held(env.fs, "in/1.jpg", "ok/1.jpg")
    rep = env.ex.apply("p", acts, move_confirmed=True)
    assert [(r.status, r.error) for r in rep.results] == [
        ("done", None),
        ("failed", "APPLY_INTERRUPTED"),
        ("done", None),
    ]
    assert [aid for _p, aid, *_ in env.journal.open_intents()] == ["a1"]  # nobody says that nothing was written


@pytest.mark.chaos
@pytest.mark.tc("OUT-EXE-031")
def test_out_exe_031_recovery_closes_what_it_can(env):
    """One file still in use must not leave every later one open."""
    acts = _moves(env, 3)
    env.ex.fs = held = _Held(env.fs, "in/0.jpg", "ok/0.jpg", "in/2.jpg", "ok/2.jpg")
    env.ex.apply("p", acts, move_confirmed=True)
    assert [aid for _p, aid, *_ in env.journal.open_intents()] == ["a0", "a2"]
    held.held = {"in/0.jpg", "ok/0.jpg"}
    with pytest.raises(OSError):
        env.ex.recover(plan_id="p")
    assert [aid for _p, aid, *_ in env.journal.open_intents()] == ["a0"]
    held.held = set()
    env.ex.recover(plan_id="p")
    assert env.journal.open_intents() == [] and not list((env.tree.sorted / "in").iterdir())
    assert {r.status for r in env.ex.undo("p")} == {"undone"}
    assert len(list((env.tree.sorted / "in").iterdir())) == 3
