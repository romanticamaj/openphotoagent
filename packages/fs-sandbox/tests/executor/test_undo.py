import json
import os
from datetime import timedelta
from pathlib import Path

import blake3
import pytest
from opagent_fs.executor import Action, Executor
from opagent_fs.fsops import RealFs
from opagent_fs.journal import Journal
from opagent_fs.safepath import RootConfig, Sandbox
from opagent_testing.clock import FakeClock


def b3(p: Path) -> str:
    return blake3.blake3(p.read_bytes()).hexdigest()


@pytest.fixture
def lab(sandbox_tree, tmp_path):
    class L:
        clk = FakeClock()
        roots = [
            {"alias": "photos", "path": str(sandbox_tree.photos), "mode": "rw"},
            {"alias": "sorted", "path": str(sandbox_tree.sorted), "mode": "rw"},
        ]
        sb = Sandbox([RootConfig(**r) for r in roots])
        ex = Executor(sb, RealFs(), Journal(tmp_path / "j.db"), clock=clk)
        t = sandbox_tree

        def acts(self, n, op="copy"):
            out = []
            for i in range(n):
                p = self.t.photos / f"src/{i}.jpg"
                p.parent.mkdir(exist_ok=True)
                p.write_bytes(os.urandom(40) + bytes([i]))
                out.append(Action(f"a{i}", op, "photos", f"src/{i}.jpg", "sorted", f"o/{i}.jpg", b3(p)))
            return out

    return L()


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-002")
def test_out_undo_002_modified_targets_are_conflicts(lab):
    acts = lab.acts(4)
    lab.ex.apply("p", acts)
    for i in (1, 3):
        (lab.t.sorted / f"o/{i}.jpg").write_bytes(b"user edited")
    res = {r.action_id: r for r in lab.ex.undo("p")}
    assert [res[f"a{i}"].status for i in range(4)] == ["undone", "conflict", "undone", "conflict"]
    assert res["a1"].error == "UNDO_TARGET_MODIFIED"
    assert sorted(os.listdir(lab.t.sorted / "o")) == ["1.jpg", "3.jpg"]


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-003")
def test_out_undo_003_undo_move_restores_source(lab):
    acts = lab.acts(2, op="move")
    hashes = [a.src_hash for a in acts]
    lab.ex.apply("p", acts, move_confirmed=True)
    assert not (lab.t.photos / "src/0.jpg").exists()
    assert [r.status for r in lab.ex.undo("p")] == ["undone", "undone"]
    assert [b3(lab.t.photos / f"src/{i}.jpg") for i in range(2)] == hashes
    assert not (lab.t.sorted / "o").exists()


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-004")
def test_out_undo_004_original_location_occupied(lab):
    acts = lab.acts(1, op="move")
    lab.ex.apply("p", acts, move_confirmed=True)
    (lab.t.photos / "src/0.jpg").write_bytes(b"new file at the old place")
    [r] = lab.ex.undo("p")
    assert r.status == "conflict"
    assert (lab.t.photos / "src/0.jpg").read_bytes() == b"new file at the old place"


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-005")
def test_out_undo_005_partially_applied(lab):
    acts = lab.acts(10)
    rep = lab.ex.apply("p", acts, control=iter(["run"] * 3 + ["cancel"]).__next__)
    assert rep.status == "partially_applied"
    assert [r.action_id for r in lab.ex.undo("p")] == ["a0", "a1", "a2"]


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-006")
def test_out_undo_006_idempotent(lab):
    lab.ex.apply("p", lab.acts(3))
    assert len(lab.ex.undo("p")) == 3
    assert lab.ex.undo("p") == []


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-007")
def test_out_undo_007_trash_expired(lab):
    moved = lab.acts(1, op="move")
    lab.ex.apply("p", moved, move_confirmed=True)
    copy = Action("c0", "copy", "photos", "src/extra.jpg", "sorted", "o/extra.jpg", "")
    (lab.t.photos / "src/extra.jpg").write_bytes(b"extra")
    copy = Action("c0", "copy", "photos", "src/extra.jpg", "sorted", "o/extra.jpg", b3(lab.t.photos / "src/extra.jpg"))
    lab.ex.apply("p", [copy])
    lab.clk.advance(timedelta(days=31).total_seconds())
    purged = lab.ex.purge_trash(retention_days=30)
    assert purged == ["p"] and not (lab.t.photos / ".opagent-trash/p").exists()
    res = {r.action_id: r for r in lab.ex.undo("p")}
    assert (res["a0"].status, res["a0"].error) == ("conflict", "UNDO_TRASH_EXPIRED")
    assert res["c0"].status == "undone"
    assert b3(lab.t.sorted / "o/0.jpg") == moved[0].src_hash


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-008")
def test_out_undo_008_undo_is_a_phased_pausable_operation(lab):
    lab.ex.apply("p", lab.acts(5))
    events: list[tuple[str, object]] = []

    class Rep:
        def start(self, op_type, total=None, unit="items"):
            events.append(("start", op_type))

        def phase(self, name):
            events.append(("phase", name))

        def progress(self, done, total=None):
            events.append(("progress", done))

        def finish(self, status):
            events.append(("finish", status))

    res = lab.ex.undo("p", reporter=Rep(), control=iter(["run", "run", "pause"]).__next__)
    assert len(res) == 2
    assert events[0] == ("start", "output.undo")
    assert [e for e in events if e[0] == "phase"] == [("phase", "verify"), ("phase", "revert")]
    assert events[-1] == ("finish", "paused")
    assert lab.ex.UNDO_PHASE_WEIGHTS == {"verify": 20, "revert": 80}
    assert len(lab.ex.undo("p")) == 3  # resume finishes the rest


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-009")
def test_out_undo_009_sidecar_delete_or_restore_backup(lab):
    acts = lab.acts(2)
    lab.ex.apply("p0", acts)
    (lab.t.sorted / "o/1.opagent.json").write_text('{"user": "kept"}', encoding="utf-8")
    side = [
        Action(
            f"s{i}",
            "sidecar_json",
            "photos",
            f"src/{i}.jpg",
            "sorted",
            f"o/{i}.opagent.json",
            "",
            payload={"schema_version": 1, "i": i},
        )
        for i in range(2)
    ]
    assert [r.status for r in lab.ex.apply("p1", side).results] == ["done", "done"]
    assert json.loads((lab.t.sorted / "o/1.opagent.json").read_text(encoding="utf-8"))["i"] == 1
    lab.ex.undo("p1")
    assert not (lab.t.sorted / "o/0.opagent.json").exists()
    assert json.loads((lab.t.sorted / "o/1.opagent.json").read_text(encoding="utf-8")) == {"user": "kept"}


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-010")
@pytest.mark.parametrize("change", ["missing", "replaced"])
def test_copy_undo_keeps_last_intact_copy(lab, change):
    [action] = lab.acts(1)
    lab.ex.apply("p", [action])
    src, dst = lab.t.photos / action.src_rel, lab.t.sorted / action.dst_rel
    original = src.read_bytes()
    if change == "missing":
        src.unlink()
    else:
        src.write_bytes(b"new version")
    [out] = lab.ex.undo("p")
    assert (out.status, out.error) == ("conflict", "UNDO_SOURCE_CHANGED")
    assert dst.read_bytes() == original
    assert not any(e["phase"] == "undone" for e in lab.ex.journal.entries("p"))
    src.write_bytes(original)
    assert [r.status for r in lab.ex.undo("p")] == ["undone"]
    assert src.read_bytes() == original and not dst.exists()


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-011")
@pytest.mark.parametrize("case", ["occupied", "expired", "expired_and_replaced", "changed_backup"])
def test_move_undo_never_starts_by_unlinking_the_last_intact_file(lab, case):
    [action] = lab.acts(1, op="move")
    lab.ex.apply("p", [action], move_confirmed=True)
    src, dst = lab.t.photos / action.src_rel, lab.t.sorted / action.dst_rel
    trash = lab.t.photos / ".opagent-trash/p" / action.src_rel
    if case.startswith("expired"):
        trash.unlink()
    if case in ("occupied", "expired_and_replaced"):
        src.write_bytes(b"unrelated replacement")
    if case == "changed_backup":
        trash.write_bytes(b"corrupted backup")
    before = {p: p.read_bytes() if p.exists() else None for p in (src, dst, trash)}
    [out] = lab.ex.undo("p")
    assert out.status == "conflict"
    assert dst.exists() and b3(dst) == action.src_hash
    assert {p: p.read_bytes() if p.exists() else None for p in (src, dst, trash)} == before
    assert not any(e["phase"] == "undone" for e in lab.ex.journal.entries("p"))


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-012")
@pytest.mark.parametrize("change", ["src", "dst", "stop", "occupied"])
def test_move_restores_before_removing_output_and_rechecks_both(lab, monkeypatch, change):
    [action] = lab.acts(1, op="move")
    lab.ex.apply("p", [action], move_confirmed=True)
    src, dst = lab.t.photos / action.src_rel, lab.t.sorted / action.dst_rel
    rename = lab.ex.fs.rename_noreplace

    def during_restore(old, new):
        assert new == src
        assert dst.exists() and b3(dst) == action.src_hash
        if change == "occupied":
            src.write_bytes(b"someone else")
        rename(old, new)
        if change == "stop":
            raise InterruptedError
        (src if change == "src" else dst).write_bytes(b"someone else")

    monkeypatch.setattr(lab.ex.fs, "rename_noreplace", during_restore)
    if change == "stop":
        with pytest.raises(InterruptedError):
            lab.ex.undo("p")
        assert b3(src) == b3(dst) == action.src_hash
        assert lab.ex.undo("p")[0].status == "undone"
        assert b3(src) == action.src_hash and not dst.exists()
    else:
        [result] = lab.ex.undo("p")
        assert result.status == "conflict"
        assert (dst if change == "dst" else src).read_bytes() == b"someone else"
        assert b3(src if change == "dst" else dst) == action.src_hash


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-013")
@pytest.mark.parametrize("change", ["changed_trash", "unrelated_src"])
def test_trash_restore_checks_the_intended_content(lab, change):
    [action] = lab.acts(1, op="trash")
    lab.ex.apply("p", [action])
    src, trash = lab.t.photos / action.src_rel, lab.t.photos / ".opagent-trash/p" / action.src_rel
    if change == "changed_trash":
        trash.write_bytes(b"different")
    else:
        trash.unlink()
        src.write_bytes(b"different")
    [result] = lab.ex.undo("p")
    assert result.status == "conflict"
    if change == "changed_trash":
        assert not src.exists() and trash.read_bytes() == b"different"
    else:
        assert src.read_bytes() == b"different"


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-010")
def test_original_and_output_alias_can_later_resolve_to_the_same_file(lab):
    [a] = lab.acts(1)
    same_name = Action("a", "copy", "photos", a.src_rel, "sorted", a.src_rel, a.src_hash)
    lab.ex.apply("p", [same_name])
    lab.ex.sb = Sandbox([RootConfig(alias=alias, path=str(lab.t.sorted), mode="rw") for alias in ("photos", "sorted")])
    [out] = lab.ex.undo("p")
    assert out.status == "conflict"
    assert b3(lab.t.sorted / a.src_rel) == a.src_hash


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-014")
@pytest.mark.parametrize("change", ["replaced", "gone"])
def test_recovery_does_not_move_a_replacement_into_trash(lab, change):
    [a] = lab.acts(1, op="move")
    src, dst = lab.t.photos / a.src_rel, lab.t.sorted / a.dst_rel
    lab.ex.journal.intent(
        "p",
        a.action_id,
        "move",
        {
            "src": [a.src_alias, a.src_rel],
            "dst": [a.dst_alias, a.dst_rel],
            "src_hash": a.src_hash,
            "planned_dirs": ["o"],
        },
        {},
    )
    dst.parent.mkdir()
    dst.write_bytes(src.read_bytes())
    if change == "replaced":
        src.write_bytes(b"different")
    else:
        src.unlink()
    lab.ex.recover()
    assert not (lab.t.photos / ".opagent-trash/p" / a.src_rel).exists()
    if change == "replaced":
        assert src.read_bytes() == b"different"
    assert lab.ex.journal.entries("p")[-1]["post_state"].get("restore_conflict")
    assert lab.ex.undo("p")[0].status == "conflict"
    assert b3(dst) == a.src_hash


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-010")
@pytest.mark.parametrize(
    ("subtree", "reason"), [("photos", "UNDO_SOURCE_UNAVAILABLE"), ("sorted", "UNDO_TARGET_UNAVAILABLE")]
)
def test_unavailable_roots_are_recoverable_conflicts(lab, subtree, reason):
    [a] = lab.acts(1)
    lab.ex.apply("p", [a])
    root = getattr(lab.t, subtree)
    parked = root.with_name(root.name + "-offline")
    root.rename(parked)
    try:
        [result] = lab.ex.undo("p")
        assert (result.status, result.error) == ("conflict", reason)
    finally:
        parked.rename(root)
    assert b3(lab.t.sorted / a.dst_rel) == a.src_hash
    assert lab.ex.undo("p")[0].status == "undone"


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-014")
@pytest.mark.parametrize("changed", ["src", "dst"])
def test_move_never_trashes_after_either_file_changes(lab, monkeypatch, changed):
    [a] = lab.acts(1, op="move")
    src, dst = lab.t.photos / a.src_rel, lab.t.sorted / a.dst_rel
    rename = lab.ex.fs.rename_noreplace

    def replaced_during_copy(old, new):
        rename(old, new)
        if new == dst:
            (src if changed == "src" else dst).write_bytes(b"replacement")

    monkeypatch.setattr(lab.ex.fs, "rename_noreplace", replaced_during_copy)
    [r] = lab.ex.apply("p", [a], move_confirmed=True).results
    assert src.exists() and dst.exists()
    assert r.error == "PLAN_STALE"
    if changed == "src":
        assert src.read_bytes() == b"replacement" and b3(dst) == a.src_hash
        assert r.status == "done" and r.downgraded
        assert lab.ex.undo("p")[0].status == "conflict"
    else:
        assert r.status == "failed" and b3(src) == a.src_hash
        assert dst.read_bytes() == b"replacement"
    assert not lab.ex.journal.open_intents()


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-022")
@pytest.mark.parametrize("op", ["copy", "move"])
@pytest.mark.parametrize("when", ["after_intent", "after_tmp", "after_rename", "done"])
def test_matching_bytes_do_not_prove_ownership(lab, monkeypatch, op, when):
    [a] = lab.acts(1, op=op)
    src, dst = lab.t.photos / a.src_rel, lab.t.sorted / a.dst_rel
    original = src.read_bytes()

    class PowerLoss(BaseException):
        pass

    def stop(step):
        if step == when:
            raise PowerLoss

    if when == "done":
        lab.ex.apply("p", [a], move_confirmed=True)
    else:
        with monkeypatch.context() as patch:
            patch.setattr("opagent_fs.executor.crash_point", stop)
            with pytest.raises(PowerLoss):
                lab.ex.apply("p", [a], move_confirmed=True)
    dst.parent.mkdir(exist_ok=True)
    if dst.exists():
        dst.rename(dst.with_name("kept-by-user.jpg"))
    dst.write_bytes(original)
    identity = dst.stat()
    lab.ex.recover(plan_id="p")
    if when != "done":
        assert src.is_file() and src.read_bytes() == original
    results = lab.ex.undo("p")
    assert dst.is_file() and dst.read_bytes() == original and os.path.samestat(identity, dst.stat())
    assert not any(r.status == "undone" for r in results)
    assert src.is_file() and src.read_bytes() == original
    assert not lab.ex.journal.open_intents()


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-023")
def test_move_undo_recovers_original_even_when_output_was_edited(lab):
    [a] = lab.acts(1, op="move")
    src, dst = lab.t.photos / a.src_rel, lab.t.sorted / a.dst_rel
    lab.ex.apply("p", [a], move_confirmed=True)
    dst.write_bytes(b"edit to keep")
    for _ in range(2):
        [result] = lab.ex.undo("p")
        assert (result.status, result.error) == ("conflict", "UNDO_TARGET_MODIFIED")
        assert src.exists() and b3(src) == a.src_hash
        assert dst.read_bytes() == b"edit to keep"
    lab.clk.advance(timedelta(days=31).total_seconds())
    lab.ex.purge_trash()
    assert b3(src) == a.src_hash


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-022")
def test_move_never_trashes_if_output_was_exchanged_during_commit(lab, monkeypatch):
    [a] = lab.acts(1, op="move")
    src, dst = lab.t.photos / a.src_rel, lab.t.sorted / a.dst_rel
    rename = lab.ex.fs.rename_noreplace

    def replace(old, new):
        rename(old, new)
        if new == dst:
            dst.rename(dst.with_name("original-copy.jpg"))
            dst.write_bytes(src.read_bytes())

    monkeypatch.setattr(lab.ex.fs, "rename_noreplace", replace)
    [result] = lab.ex.apply("p", [a], move_confirmed=True).results
    assert src.exists() and b3(src) == a.src_hash
    assert (result.status, result.error) == ("failed", "PLAN_STALE")
    assert not lab.ex.undo("p") and b3(dst) == a.src_hash


@pytest.mark.integration
@pytest.mark.tc("OUT-UNDO-023")
def test_move_after_trash_recovery_does_not_orphan_the_original(lab, monkeypatch):
    [a] = lab.acts(1, op="move")
    src, dst = lab.t.photos / a.src_rel, lab.t.sorted / a.dst_rel

    def stop(step):
        if step == "after_trash":
            raise InterruptedError

    with monkeypatch.context() as patch:
        patch.setattr("opagent_fs.executor.crash_point", stop)
        with pytest.raises(InterruptedError):
            lab.ex.apply("p", [a], move_confirmed=True)
    assert not src.exists()
    dst.write_bytes(b"replacement")
    lab.ex.recover(plan_id="p")
    lab.ex.undo("p")
    assert src.exists() and b3(src) == a.src_hash
    assert dst.read_bytes() == b"replacement"
    assert not lab.ex.journal.open_intents()
