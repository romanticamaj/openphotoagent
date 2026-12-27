"""`trash` output action (09b TRASH-*; 02 output_rule.action, 11 D-2): the file moves to the same root's
`.opagent-trash/<plan_id>/<rel>` by an atomic rename, journaled, and undo puts it back."""

import errno
import os
from dataclasses import replace
from datetime import timedelta

import pytest
from opagent_fs.executor import Action, Executor
from opagent_testing.clock import FakeClock


def trash_action(tree, rel, data, helpers, alias="sorted"):
    root = tree.sorted if alias == "sorted" else tree.photos
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    return Action(f"t-{rel}", "trash", alias, rel, alias, rel, helpers.b3(p)), p


@pytest.mark.integration
@pytest.mark.tc("TRASH-001", "TRASH-002")
def test_trash_001_002_moves_into_the_roots_trash_by_rename(env, helpers):
    a, p = trash_action(env.tree, "dup/IMG_1.jpg", b"one", helpers)
    h = helpers.b3(p)
    rep = env.ex.apply("plan1", [a])
    assert [r.status for r in rep.results] == ["done"]
    t = env.tree.sorted / ".opagent-trash" / "plan1" / "dup" / "IMG_1.jpg"
    assert not p.exists() and t.exists() and helpers.b3(t) == h
    ops = [e for e in env.log if e.startswith(("rename", "copy", "write_tmp"))]
    assert ops and all(e.startswith("rename") for e in ops)  # same root: a rename, never a copy
    phases = [(e["op"], e["phase"]) for e in env.journal.entries("plan1")]
    assert ("trash_move", "intent") in phases and ("trash_move", "done") in phases


@pytest.mark.integration
@pytest.mark.tc("TRASH-003")
def test_trash_003_undo_restores_in_place(env, helpers):
    a, p = trash_action(env.tree, "x/IMG_2.jpg", b"two", helpers)
    before = helpers.b3(p)
    env.ex.apply("plan2", [a])
    res = env.ex.undo("plan2")
    assert [r.status for r in res] == ["undone"]
    assert p.exists() and helpers.b3(p) == before
    assert not list((env.tree.sorted / ".opagent-trash").rglob("*.jpg"))


@pytest.mark.integration
@pytest.mark.tc("TRASH-004")
def test_trash_004_read_only_root_is_refused_not_downgraded(env, helpers):
    a, p = trash_action(env.tree, "IMG_3.jpg", b"three", helpers, alias="photos")
    rep = env.ex.apply("plan3", [a])
    assert [(r.status, r.error) for r in rep.results] == [("failed", "FS_NOT_WRITABLE")]
    assert p.exists() and not (env.tree.photos / ".opagent-trash").exists()
    assert not list(env.tree.sorted.rglob("IMG_3.jpg"))  # not turned into a copy either


@pytest.mark.integration
@pytest.mark.tc("TRASH-006")
def test_trash_006_retention_purge_then_undo_reports_expired(env, helpers):
    clk = FakeClock()
    ex = Executor(env.sb, env.fs, env.journal, clock=clk)
    a, p = trash_action(env.tree, "y/IMG_4.jpg", b"four", helpers)
    b, q = trash_action(env.tree, "y/IMG_5.jpg", b"five", helpers)
    ex.apply("old", [a])
    clk.advance(timedelta(days=29).total_seconds())
    ex.apply("new", [b])
    assert ex.purge_trash(retention_days=30) == []  # nothing old enough yet: undo still possible
    clk.advance(timedelta(days=2).total_seconds())
    assert ex.purge_trash(retention_days=30) == ["old"]
    assert not (env.tree.sorted / ".opagent-trash" / "old").exists()
    assert [(r.status, r.error) for r in ex.undo("old")] == [("conflict", "UNDO_TRASH_EXPIRED")]
    assert [r.status for r in ex.undo("new")] == ["undone"] and q.exists()


@pytest.mark.integration
@pytest.mark.tc("TRASH-003")
def test_trash_003_undo_never_overwrites_a_new_file_in_the_old_place(env, helpers):
    a, p = trash_action(env.tree, "z/IMG_6.jpg", b"six", helpers)
    env.ex.apply("plan6", [a])
    p.write_bytes(b"someone put a new file here")
    res = env.ex.undo("plan6")
    assert [(r.status, r.error, r.dst_rel) for r in res] == [("conflict", "UNDO_SOURCE_OCCUPIED", "z/IMG_6.jpg")]
    assert p.read_bytes() == b"someone put a new file here"
    assert (env.tree.sorted / ".opagent-trash" / "plan6" / "z" / "IMG_6.jpg").read_bytes() == b"six"


@pytest.mark.integration
@pytest.mark.tc("TRASH-006")
def test_trash_006_undo_after_purge_names_the_photo(env, helpers):
    clk = FakeClock()
    ex = Executor(env.sb, env.fs, env.journal, clock=clk)
    a, _ = trash_action(env.tree, "w/IMG_7.jpg", b"seven", helpers)
    ex.apply("p7", [a])
    clk.advance(timedelta(days=31).total_seconds())
    ex.purge_trash(retention_days=30)
    assert [(r.status, r.error, r.dst_rel) for r in ex.undo("p7")] == [
        ("conflict", "UNDO_TRASH_EXPIRED", "w/IMG_7.jpg")
    ]


class _SyncFailsAfterRename:
    """The rename reached the disk, then the directory sync reported an error (a flaky USB or network volume)."""

    def __init__(self, inner, into):
        self._inner, self._into, self.armed = inner, into, False

    def __getattr__(self, name):
        return getattr(self._inner, name)

    def rename_noreplace(self, src, dst):
        self._inner.rename_noreplace(src, dst)
        self.armed = self.armed or self._into in dst.parts

    def fsync_dir(self, p):
        if self.armed:
            self.armed = False
            raise OSError(5, "injected EIO")
        self._inner.fsync_dir(p)


@pytest.mark.integration
@pytest.mark.tc("TRASH-021")
def test_trash_021_a_sync_error_after_the_rename_is_not_recorded_as_rolled_back(env, helpers):
    """回歸：檔案已在垃圾區，目錄同步失敗卻記成已回滾，復原清單漏掉這個檔案。"""
    a, p = trash_action(env.tree, "dup/IMG_9.jpg", b"nine", helpers)
    before = helpers.b3(p)
    ex = Executor(env.sb, _SyncFailsAfterRename(env.fs, ".opagent-trash"), env.journal)
    [r] = ex.apply("plan21", [a]).results
    t = env.tree.sorted / ".opagent-trash" / "plan21" / "dup" / "IMG_9.jpg"
    assert t.exists() and not p.exists()
    assert r.status == "done" and r.dst_rel == ".opagent-trash/plan21/dup/IMG_9.jpg"
    phases = [e["phase"] for e in env.journal.entries("plan21") if e["op"] == "trash_move"]
    assert phases == ["intent", "done"]
    assert [u.status for u in env.ex.undo("plan21")] == ["undone"]
    assert p.exists() and helpers.b3(p) == before and not t.exists()


@pytest.mark.integration
@pytest.mark.tc("TRASH-022")
def test_trash_022_a_move_whose_trash_step_could_not_be_synced_still_undoes(sandbox_tree, tmp_path, helpers):
    """回歸：移動的最後一步（原檔進垃圾區）同步失敗時，日誌仍要記得原檔在哪裡。"""
    from opagent_fs.fsops import RealFs
    from opagent_fs.journal import Journal
    from opagent_fs.safepath import RootConfig, Sandbox

    sb = Sandbox(
        [RootConfig("photos", str(sandbox_tree.photos), "rw"), RootConfig("sorted", str(sandbox_tree.sorted), "rw")]
    )
    journal = Journal(tmp_path / "move.db")
    src = sandbox_tree.photos / "m" / "a.jpg"
    src.parent.mkdir(parents=True, exist_ok=True)
    src.write_bytes(b"moving")
    a = Action("mv", "move", "photos", "m/a.jpg", "sorted", "out/a.jpg", helpers.b3(src))
    ex = Executor(sb, _SyncFailsAfterRename(RealFs(), ".opagent-trash"), journal)
    [r] = ex.apply("plan22", [a], move_confirmed=True).results
    assert r.status == "done", r
    assert (sandbox_tree.sorted / "out/a.jpg").read_bytes() == b"moving" and not src.exists()
    [done] = [e for e in journal.entries("plan22") if e["phase"] == "done"]
    assert done["post_state"]["trash_rel"] == ".opagent-trash/plan22/m/a.jpg"
    assert [u.status for u in Executor(sb, RealFs(), journal).undo("plan22")] == ["undone"]
    assert src.read_bytes() == b"moving" and not (sandbox_tree.sorted / "out/a.jpg").exists()


def _pair(env, helpers, alias="sorted"):
    """b/x.jpg goes, a/x.jpg is the copy the plan promised to keep."""
    a, extra = trash_action(env.tree, "b/x.jpg", b"same", helpers)
    kept = (env.tree.sorted if alias == "sorted" else env.tree.photos) / "a/x.jpg"
    kept.parent.mkdir(parents=True, exist_ok=True)
    kept.write_bytes(b"same")
    return replace(a, payload={"keep": {"alias": alias, "rel": "a/x.jpg", "hash": helpers.b3(kept)}}), extra, kept


@pytest.mark.integration
@pytest.mark.tc("TRASH-023")
@pytest.mark.parametrize("alias", ["sorted", "photos"])
def test_trash_023_an_extra_copy_goes_while_the_kept_one_is_there(env, helpers, alias):
    a, extra, kept = _pair(env, helpers, alias)  # the kept one may be in a read-only folder
    assert [r.status for r in env.ex.apply("p", [a]).results] == ["done"]
    assert not extra.exists() and kept.read_bytes() == b"same"


@pytest.mark.integration
@pytest.mark.tc("TRASH-023")
@pytest.mark.parametrize(
    "what", ["gone", "changed", "in the trash", "same file", "recycle bin", "outside", "nas bin", "nonsense"]
)
def test_trash_023_the_last_copy_never_goes(env, helpers, what):
    """回歸：要保留的那張已經不在，清理計畫仍把另一張移到垃圾桶，圖庫裡一份都不剩。"""
    a, extra, kept = _pair(env, helpers)
    if what == "gone":
        kept.unlink()
    elif what == "changed":
        kept.write_bytes(b"another photo now")
    elif what == "in the trash":
        other = Action("t-kept", "trash", "sorted", "a/x.jpg", "sorted", "a/x.jpg", helpers.b3(kept))
        assert [r.status for r in env.ex.apply("other", [other]).results] == ["done"]
    elif what == "same file":  # two names, one file on the disk
        kept.unlink()
        os.link(extra, kept)
    elif what == "recycle bin":  # the system's own trash is not a place where a photo is kept
        bin_ = env.tree.sorted / "$RECYCLE.BIN/S-1-5/$R1.jpg"
        bin_.parent.mkdir(parents=True)
        kept.rename(bin_)
        a = replace(a, payload={"keep": {**a.payload["keep"], "rel": "$RECYCLE.BIN/S-1-5/$R1.jpg"}})
    elif what == "outside":
        a = replace(a, payload={"keep": {**a.payload["keep"], "rel": "../x.jpg"}})
    else:
        a = replace(a, payload={"keep": "a/x.jpg"})
    rep = env.ex.apply("p", [a])
    why = "KEPT_COPY_SAME_FILE" if what == "same file" else "KEPT_COPY_MISSING"
    assert [(r.status, r.error) for r in rep.results] == [("failed", why)]
    assert extra.read_bytes() == b"same" and not (env.tree.sorted / ".opagent-trash/p").exists()
    assert not env.journal.entries("p")


@pytest.mark.integration
@pytest.mark.tc("TRASH-023")
def test_trash_023_two_plans_that_keep_opposite_copies_leave_one(env, helpers):
    a, extra, kept = _pair(env, helpers)
    b = Action(
        "t-b",
        "trash",
        "sorted",
        "a/x.jpg",
        "sorted",
        "a/x.jpg",
        a.src_hash,
        payload={"keep": {"alias": "sorted", "rel": "b/x.jpg", "hash": a.src_hash}},
    )
    assert [r.status for r in env.ex.apply("one", [a]).results] == ["done"]
    assert [(r.status, r.error) for r in env.ex.apply("two", [b]).results] == [("failed", "KEPT_COPY_MISSING")]
    assert kept.exists() and not extra.exists()


@pytest.mark.integration
@pytest.mark.tc("TRASH-029")
def test_trash_029_a_kept_copy_that_cannot_be_read_now_stops_that_file_only(env, helpers):
    """回歸：保留的那張所在的磁碟沒接上，整份計畫就結束，後面不相干的檔案也沒處理。"""
    a, extra, kept = _pair(env, helpers, "photos")
    b, other = trash_action(env.tree, "c/z.jpg", b"unrelated", helpers)
    env.tree.photos.rename(env.tree.photos.with_name("unplugged"))
    try:
        rep = env.ex.apply("p", [a, b])
    finally:
        env.tree.photos.with_name("unplugged").rename(env.tree.photos)
    assert [(r.status, r.error) for r in rep.results] == [("failed", "FS_ROOT_UNAVAILABLE"), ("done", None)]
    assert extra.exists() and not other.exists()


@pytest.mark.integration
@pytest.mark.tc("TRASH-029")
def test_trash_029_a_kept_copy_in_use_is_not_said_to_be_gone(env, helpers, monkeypatch):
    a, extra, kept = _pair(env, helpers)
    read = env.fs.read_hash

    def locked(p):
        if p.name == "x.jpg" and p.parent.name == "a":
            raise PermissionError(errno.EACCES, "in use")
        return read(p)

    monkeypatch.setattr(env.fs, "read_hash", locked)
    assert [(r.status, r.error) for r in env.ex.apply("p", [a]).results] == [("failed", "FS_FILE_LOCKED")]
    assert extra.exists()


def _near_chain(env, helpers):
    """y goes because x stays, x goes because z stays; y and z are not alike."""
    files = {}
    for n in "xyz":
        a, p = trash_action(env.tree, f"{n}.jpg", n.encode(), helpers)
        files[n] = (a, p, helpers.b3(p))

    def goes(n, for_):
        a, _p, _h = files[n]
        return replace(a, payload={"keep": {"alias": "sorted", "rel": f"{for_}.jpg", "hash": files[for_][2]}})

    return goes("y", "x"), goes("x", "z"), {n: p for n, (_a, p, _h) in files.items()}


@pytest.mark.integration
@pytest.mark.tc("TRASH-032")
@pytest.mark.parametrize("restarted", [False, True])
def test_trash_032_a_photo_kept_for_one_in_the_trash_stays(env, helpers, restarted):
    """回歸：兩份計畫都先核准：第一份留 x 移走 y，第二份留 z 移走 x；y 與 z 並不相近，那張照片就不見了。"""
    y, x, at = _near_chain(env, helpers)
    assert [r.status for r in env.ex.apply("one", [y]).results] == ["done"]
    ex = Executor(env.sb, env.fs, env.journal) if restarted else env.ex  # what the journal says, not what is remembered
    assert [(r.status, r.error) for r in ex.apply("two", [x]).results] == [("failed", "KEPT_FOR_ANOTHER")]
    assert at["x"].exists() and at["z"].exists()
    assert [r.status for r in ex.undo("one")] == ["undone"]  # y is back: x is free again
    assert [r.status for r in ex.apply("three", [x]).results] == ["done"]


@pytest.mark.integration
@pytest.mark.tc("TRASH-032")
def test_trash_032_exact_copies_may_go_one_after_the_other(env, helpers):
    for n in "abc":
        trash_action(env.tree, f"{n}/s.jpg", b"same", helpers)

    def goes(n, for_):
        a, _p = trash_action(env.tree, f"{n}/s.jpg", b"same", helpers)
        return replace(a, payload={"keep": {"alias": "sorted", "rel": f"{for_}/s.jpg", "hash": a.src_hash}})

    assert [r.status for r in env.ex.apply("one", [goes("a", "b")]).results] == ["done"]
    assert [r.status for r in env.ex.apply("two", [goes("b", "c")]).results] == ["done"]
    assert (env.tree.sorted / "c/s.jpg").exists()
