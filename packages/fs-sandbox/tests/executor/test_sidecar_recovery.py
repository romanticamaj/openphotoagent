"""Recovery cannot infer ownership of a user's sidecar from a filename alone."""

import inspect
from types import SimpleNamespace

import blake3
import pytest
from opagent_fs.executor import Action, Executor
from opagent_fs.fsops import RealFs
from opagent_fs.journal import Journal
from opagent_fs.safepath import RootConfig, Sandbox

pytestmark = pytest.mark.integration
OLD = b'{"title":"keep this original"}'
XMP = (
    b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    b'<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="5"/>'
    b"</rdf:RDF></x:xmpmeta>"
)


class PowerLoss(BaseException):
    pass


@pytest.fixture
def lab(tmp_path):
    root = tmp_path / "sample"
    root.mkdir()
    sb = Sandbox([RootConfig("local", str(root), "rw")])
    fs = RealFs()
    j = Journal(tmp_path / "journal.db")
    original = root / "lake.jpg"
    original.write_bytes(b"fake jpeg")
    ex = Executor(sb, fs, j)

    def prepare(kind="json", plan="p"):
        rel = f"lake-{plan}." + ("opagent.json" if kind == "json" else kind)
        dst = root / rel
        old = XMP if kind == "xmp" else OLD
        dst.write_bytes(old)
        backup = root / ".opagent-trash" / plan / "sidecar-backup" / rel
        act = Action(
            "note-" + plan,
            f"sidecar_{kind}",
            "local",
            original.name,
            "local",
            rel,
            "",
            payload={"subject": ["new"], "text": "line"},
        )
        return SimpleNamespace(dst=dst, old=old, backup=backup, mtime=dst.stat().st_mtime_ns, act=act)

    return SimpleNamespace(root=root, fs=fs, ex=ex, j=j, prepare=prepare)


def crash_after(lab, destination, monkeypatch):
    rename = lab.fs.rename_noreplace

    def crash(src, dst):
        rename(src, dst)
        if dst == destination:
            raise PowerLoss()

    monkeypatch.setattr(lab.fs, "rename_noreplace", crash)


@pytest.mark.tc("OUT-SIDE-001")
@pytest.mark.parametrize("kind", ["json", "xmp", "csv"])
def test_journal_precedes_moving_an_existing_sidecar(lab, monkeypatch, kind):
    note = lab.prepare(kind)
    crash_after(lab, note.backup, monkeypatch)
    with pytest.raises(PowerLoss):
        lab.ex.apply("p", [note.act])
    assert len(lab.j.open_intents()) == 1
    intent = lab.j.entries("p")[0]
    assert intent["pre_state"]["dst"] == {
        "exists": True,
        "hash": blake3.blake3(note.old).hexdigest(),
        "mtime": note.mtime,
    }
    assert intent["args"]["backup_rel"] == note.backup.relative_to(lab.root).as_posix()
    assert "keep this original" not in str(intent)


@pytest.mark.tc("OUT-SIDE-002")
@pytest.mark.parametrize("external", [True, False])
def test_crash_after_backup_does_not_lose_existing_file(lab, monkeypatch, external):
    note = lab.prepare()
    with monkeypatch.context() as m:
        crash_after(lab, note.backup, m)
        with pytest.raises(PowerLoss):
            lab.ex.apply("p", [note.act])
    if external:
        note.dst.write_bytes(b"another program")
    lab.ex.recover()
    lab.ex.recover()
    assert note.dst.exists()
    if external:
        assert note.dst.read_bytes() == b"another program"
        assert note.backup.read_bytes() == note.old
    else:
        assert note.dst.read_bytes() == note.old and note.dst.stat().st_mtime_ns == note.mtime
        assert not note.backup.exists()
    assert not lab.j.open_intents()


@pytest.mark.tc("OUT-SIDE-003")
def test_committed_xmp_recovery_can_restore_the_previous_rating(lab, monkeypatch):
    note = lab.prepare("xmp")
    with monkeypatch.context() as m:
        crash_after(lab, note.dst, m)
        with pytest.raises(PowerLoss):
            lab.ex.apply("p", [note.act])
    assert lab.ex.recover()["completed"] == ["note-p"]
    assert lab.ex.undo("p")[0].status == "undone"
    assert note.dst.exists() and note.dst.read_bytes() == XMP
    assert note.dst.stat().st_mtime_ns == note.mtime
    assert not note.backup.exists()


@pytest.mark.tc("OUT-SIDE-004")
@pytest.mark.parametrize("missing", [True, False])
def test_do_not_destroy_merged_xmp_if_the_backup_cannot_be_verified(lab, missing):
    note = lab.prepare("xmp")
    lab.ex.apply("p", [note.act])
    merged = note.dst.read_bytes()
    if missing:
        note.backup.unlink()
    else:
        note.backup.write_bytes(b"unverified")
    [r] = lab.ex.undo("p")
    assert r.status == "conflict"
    assert r.error == ("UNDO_BACKUP_MISSING" if missing else "UNDO_BACKUP_CHANGED")
    assert note.dst.read_bytes() == merged
    if not missing:
        assert note.backup.read_bytes() == b"unverified"


@pytest.mark.tc("OUT-SIDE-004")
def test_missing_backup_of_generated_json_is_not_reported_as_a_full_restore(lab):
    note = lab.prepare()
    lab.ex.apply("p", [note.act])
    generated = note.dst.read_bytes()
    note.backup.unlink()
    [r] = lab.ex.undo("p")
    assert (r.status, r.error) == ("undone", "UNDO_BACKUP_MISSING")
    assert not note.dst.exists()
    assert lab.j.entries("p")[-1]["post_state"]["error"] == r.error
    assert (lab.root / ".opagent-trash/p/undo-sidecar" / note.dst.name).read_bytes() == generated


@pytest.mark.tc("OUT-SIDE-004")
def test_unverified_legacy_backup_needs_manual_review(lab):
    note = lab.prepare()
    note.backup.parent.mkdir(parents=True)
    note.dst.rename(note.backup)
    note.dst.write_bytes(b"generated")
    sha = lab.fs.read_hash(note.dst)
    seq = lab.j.intent("p", "old", "write_sidecar", {"dst": ["local", note.dst.name], "digest": sha}, {})
    lab.j.done(
        seq, {"dst_rel": note.dst.name, "dst_hash": sha, "backup_rel": note.backup.relative_to(lab.root).as_posix()}
    )
    [r] = lab.ex.undo("p")
    assert r.status == "conflict" and r.error == "UNDO_BACKUP_CHANGED"
    assert note.backup.read_bytes() == OLD and note.dst.read_bytes() == b"generated"


@pytest.mark.tc("OUT-SIDE-005")
def test_an_edit_between_intent_and_backup_stays_in_place(lab, monkeypatch):
    note = lab.prepare()
    intent = lab.j.intent

    def edit(*args, **kwargs):
        seq = intent(*args, **kwargs)
        assert note.dst.exists() and note.dst.read_bytes() == note.old
        note.dst.write_bytes(b"new edit")
        return seq

    monkeypatch.setattr(lab.j, "intent", edit)
    [r] = lab.ex.apply("p", [note.act]).results
    assert (r.status, r.error) == ("failed", "PLAN_STALE")
    assert note.dst.read_bytes() == b"new edit" and not note.backup.exists()
    assert not lab.j.open_intents()


@pytest.mark.tc("OUT-SIDE-006")
def test_recover_is_scoped_to_one_approved_plan(lab):
    for plan in ("p", "q"):
        rel = plan + ".jpg"
        (lab.root / rel).write_bytes(plan.encode())
        lab.j.intent(plan, plan, "copy", {"dst": ["local", rel], "src_hash": lab.fs.read_hash(lab.root / rel)}, {})
    before = lab.j.entries("q")
    scoped = {"plan_id": "p"} if "plan_id" in inspect.signature(lab.ex.recover).parameters else {}
    assert lab.ex.recover(**scoped)["completed"] == ["p"]
    assert lab.j.entries("q") == before
    assert lab.ex.recover()["completed"] == ["q"]


@pytest.mark.tc("OUT-SIDE-007")
@pytest.mark.parametrize("scope", [None, "p"])
def test_only_owned_temps_are_removed_after_power_loss(lab, monkeypatch, scope):
    notes = [lab.prepare(plan=p) for p in ("p", "q")]
    foreign = lab.root / ".opagent-tmp-not-mine"
    foreign.write_bytes(b"user content")
    temps = []

    def stop(path):
        temps.append(path)
        raise PowerLoss()

    with monkeypatch.context() as m:
        m.setattr(lab.fs, "fsync_file", stop)
        for p, note in zip(("p", "q"), notes, strict=True):
            with pytest.raises(PowerLoss):
                lab.ex.apply(p, [note.act])
    result = lab.ex.recover(plan_id=scope)
    assert foreign.exists() and foreign.read_bytes() == b"user content"
    assert not temps[0].exists()
    assert temps[1].exists() == bool(scope)
    assert result["tmp_removed"] == (1 if scope else 2)


@pytest.mark.tc("OUT-SIDE-007")
def test_old_full_recovery_quarantines_unknown_scratch_instead_of_deleting_it(lab):
    (lab.root / "out").mkdir()
    stray = lab.root / "out/.opagent-tmp-some-name"
    stray.write_bytes(b"unidentified")
    lab.j.intent("p", "c", "copy", {"dst": ["local", "out/a.jpg"], "src_hash": "absent", "planned_dirs": ["out"]}, {})
    assert lab.ex.recover()["tmp_removed"] == 1
    assert not stray.exists()
    assert [p.read_bytes() for p in lab.root.rglob(stray.name)] == [b"unidentified"]


@pytest.mark.tc("OUT-SIDE-008")
@pytest.mark.parametrize("method", ["write_tmp_copy", "write_tmp_bytes"])
def test_an_exclusive_create_failure_cannot_delete_a_collision(lab, monkeypatch, method):
    monkeypatch.setattr("opagent_fs.fsops.uuid.uuid4", lambda: SimpleNamespace(hex="duplicate"))
    old = lab.root / ".opagent-tmp-duplicate"
    old.write_bytes(b"someone else's file")
    with pytest.raises(FileExistsError):
        getattr(lab.fs, method)(lab.root / "lake.jpg" if method == "write_tmp_copy" else b"mine", lab.root)
    assert old.exists() and old.read_bytes() == b"someone else's file"


@pytest.mark.tc("OUT-SIDE-008")
def test_an_unrelated_file_replacing_a_temp_is_not_unlinked(lab, monkeypatch):
    note = lab.prepare()
    temp = []

    def stop(path):
        temp.append(path)
        raise PowerLoss()

    with monkeypatch.context() as m:
        m.setattr(lab.fs, "fsync_file", stop)
        with pytest.raises(PowerLoss):
            lab.ex.apply("p", [note.act])
    temp[0].rename(lab.root / "original-temp")
    temp[0].write_bytes(b"not mine")
    assert lab.ex.recover(plan_id="p")["tmp_removed"] == 0
    assert temp[0].read_bytes() == b"not mine"


@pytest.mark.tc("OUT-SIDE-009")
@pytest.mark.parametrize("moment", ["staged", "restored"])
def test_repeating_interrupted_xmp_undo_is_idempotent(lab, monkeypatch, moment):
    note = lab.prepare("xmp")
    lab.ex.apply("p", [note.act])
    staged = lab.root / ".opagent-trash/p/undo-sidecar" / note.dst.name
    with monkeypatch.context() as m:
        crash_after(lab, staged if moment == "staged" else note.dst, m)
        with pytest.raises(PowerLoss):
            lab.ex.undo("p")
    [result] = lab.ex.undo("p")
    assert result.status == "undone"
    assert note.dst.read_bytes() == XMP
    assert lab.ex.undo("p") == []


@pytest.mark.tc("OUT-SIDE-010")
@pytest.mark.parametrize("crash", [True, False])
def test_a_same_content_replacement_sidecar_belongs_to_its_new_owner(lab, monkeypatch, crash):
    note = lab.prepare()
    if crash:
        with monkeypatch.context() as patch:
            crash_after(lab, note.dst, patch)
            with pytest.raises(PowerLoss):
                lab.ex.apply("p", [note.act])
    else:
        lab.ex.apply("p", [note.act])
    data = note.dst.read_bytes()
    note.dst.rename(note.dst.with_suffix(".kept"))
    note.dst.write_bytes(data)
    lab.ex.recover(plan_id="p")
    assert not any(row.status == "undone" for row in lab.ex.undo("p"))
    assert note.dst.read_bytes() == data and note.backup.read_bytes() == note.old
