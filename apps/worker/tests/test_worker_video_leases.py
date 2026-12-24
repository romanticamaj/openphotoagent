"""Real sandbox, real journal and a controlled transport, using synthetic bytes only."""

import threading
from types import SimpleNamespace

import blake3
import pytest
from opagent_worker.agent import WorkerAgent

pytestmark = [pytest.mark.integration, pytest.mark.security]
DATA = b"synthetic test video"
TASK = "task~epoch"


class Transport:
    def __init__(self):
        self.events = []
        self.status = "ok"
        self.control = None
        self.seen = threading.Event()
        self.foreground = threading.current_thread()

    def post(self, path, json):
        self.events.append((path, json))
        if path.endswith("/progress"):
            if self.foreground is not threading.current_thread():
                self.seen.set()
            if self.status == "offline":
                raise TimeoutError("no route to D:/private")
        code = 503 if self.status == "503" else 200
        result = {"status": self.status, "control": self.control}
        return SimpleNamespace(status_code=code, raise_for_status=lambda: None, json=lambda: result)

    def completed(self):
        return [data for path, data in self.events if path.endswith("/complete")]


@pytest.fixture
def local(sandbox_tree, tmp_path, clk):
    w = WorkerAgent(Transport(), sandbox_tree.roots, tmp_path / "work", worker_id="owner", clock=clk)
    src = sandbox_tree.photos / "day.mp4"
    src.write_bytes(DATA)
    yield w, src, sandbox_tree.sorted / "day.mp4"
    w.close()


def action(src):
    from opagent_worker import videos

    st = src.stat()
    identity = videos.file_identity(st)
    return {
        "action_id": "a",
        "op": "copy",
        "src_alias": "photos",
        "src_rel": "day.mp4",
        "dst_alias": "sorted",
        "dst_rel": "day.mp4",
        "src_hash": blake3.blake3(DATA).hexdigest(),
        "payload": {
            "media_kind": "video",
            "video_id": "v",
            "generation": "g",
            "source_id": "s",
            "file_identity": identity,
            "size_bytes": st.st_size,
            "mtime_ns": st.st_mtime_ns,
            "at_ms": 0,
            "frame_hash": "b" * 64,
        },
    }


def task(src, kind="apply", **extra):
    payload = {"actions": [action(src)]} if kind == "apply" else {"action_ids": ["a"]}
    payload.update(plan_id="plan", local_only=True, video_copy=True)
    return {"id": TASK, "kind": kind, "payload": {**payload, **extra}}


@pytest.mark.tc("VID-PREP-009")
@pytest.mark.parametrize("bad", ["identity", "size", "mtime", "hash"])
def test_mismatched_snapshot_is_never_reported_as_applied(local, bad):
    w, src, dst = local
    work = task(src)
    entry = work["payload"]["actions"][0]
    if bad == "hash":
        entry["src_hash"] = "0" * 64
    elif bad == "identity":
        entry["payload"]["file_identity"] = "0" * 64
    elif bad == "mtime":
        entry["payload"]["mtime_ns"] += 1
    else:
        entry["payload"]["size_bytes"] += 1
    w._run_task(work)
    reply = w.client.completed()[0]["result"]
    assert reply["status"] == "failed" and reply["results"][0]["error"] == "PLAN_STALE"
    assert not dst.exists() and src.read_bytes() == DATA
    assert not w.executor.journal.entries("plan")


@pytest.mark.tc("VID-PREP-009")
def test_replayed_copy_keeps_previous_result_and_rechecks_new_work(local):
    w, src, dst = local
    work = task(src)
    w._run_task(work)
    first = action(src)
    second = {**action(src), "action_id": "b", "src_rel": "second.mp4", "dst_rel": "second.mp4"}
    second["payload"] = {**second["payload"], "video_id": "v2", "file_identity": "0" * 64}
    src.with_name("second.mp4").write_bytes(DATA)
    w._run_task(task(src, output_epoch="next", actions=[first, second]))
    rep = w.client.completed()[-1]["result"]
    assert rep["status"] == "partially_applied"
    assert [(r["action_id"], r["status"]) for r in rep["results"]] == [("a", "done"), ("b", "failed")]
    assert list(dst.parent.iterdir()) == [dst] and dst.read_bytes() == src.read_bytes()


@pytest.mark.tc("VID-PREP-009")
def test_replacement_during_last_renewal_is_never_unlinked_or_published(local, monkeypatch):
    w, src, dst = local
    post = w.client.post
    replaced = []

    def renew(path, json):
        temp = next(dst.parent.glob(".opagent-tmp-*"), None)
        if temp is not None and path.endswith("/progress") and not replaced:
            other = temp.with_name("external")
            other.write_bytes(b"new user file")
            other.replace(temp)
            replaced.append(temp)
        return post(path, json)

    monkeypatch.setattr(w.client, "post", renew)
    w._run_task(task(src))
    assert not w.client.completed() and not dst.exists()
    assert len(replaced) == 1 and replaced[0].read_bytes() == b"new user file"
    assert src.read_bytes() == DATA


@pytest.mark.tc("VID-PREP-009")
def test_different_file_same_content_during_temp_copy_disallows_publication(local, monkeypatch):
    w, src, dst = local
    copy = w.executor.fs.write_tmp_copy

    def swap(*args, **kwargs):
        tmp = copy(*args, **kwargs)
        other = src.with_name("another.mp4")
        other.write_bytes(DATA)
        other.replace(src)
        return tmp

    monkeypatch.setattr(w.executor.fs, "write_tmp_copy", swap)
    w._run_task(task(src))
    assert not dst.exists() and src.read_bytes() == DATA
    assert w.client.completed()[0]["result"]["status"] == "failed"


@pytest.mark.tc("VID-LEASE-001")
def test_capability_registration_is_local_only(local):
    w, _, _ = local
    w.register()
    assert w.client.events[0][1].get("video_copy_v1") is True
    w.remote = True
    w.client.events.clear()
    w.register()
    assert not w.client.events[0][1].get("video_copy_v1")


@pytest.mark.tc("VID-LEASE-005")
@pytest.mark.parametrize("kind", ["apply", "undo"])
def test_renews_during_blocking_io_without_overwriting_progress(local, monkeypatch, kind):
    from opagent_worker import agent

    w, src, dst = local
    if kind == "undo":
        w._run_task(task(src))
        assert dst.read_bytes() == DATA
        w.client.events.clear()
    monkeypatch.setattr(agent, "VIDEO_HEARTBEAT_S", 0.01, raising=False)
    read = w.executor.fs.read_hash
    observed = []

    def blocking(path):
        if not observed:
            w.client.seen.clear()
            observed.append(w.client.seen.wait(2))
        return read(path)

    monkeypatch.setattr(w.executor.fs, "read_hash", blocking)
    w._run_task(task(src, kind))
    assert observed == [True]
    assert any(path == f"/worker-api/v1/tasks/{TASK}/progress" and data == {} for path, data in w.client.events)
    assert w.client.completed()[0]["ok"] and dst.exists() == (kind == "apply")
    assert src.read_bytes() == DATA
    assert not any(t.name == f"video-lease-{TASK}" for t in threading.enumerate())


@pytest.mark.tc("VID-LEASE-006")
@pytest.mark.parametrize("status", ["offline", "503", "ignored", "", None])
def test_broken_control_channel_cannot_report_a_terminal_result(local, status):
    w, src, dst = local
    w.client.status = status
    w._run_task(task(src))
    assert not w.client.completed()
    assert not dst.exists() and src.read_bytes() == DATA


@pytest.mark.tc("VID-LEASE-007")
def test_expiry_between_tmp_and_publish_leaves_only_recoverable_intent(local, monkeypatch):
    w, src, dst = local
    copy = w.executor.fs.write_tmp_copy

    def lose(*args, **kwargs):
        tmp = copy(*args, **kwargs)
        w.client.status = "ignored"
        return tmp

    monkeypatch.setattr(w.executor.fs, "write_tmp_copy", lose)
    w._run_task(task(src))
    assert not w.client.completed() and not dst.exists()
    assert src.read_bytes() == DATA and any(e["phase"] == "intent" for e in w.executor.journal.entries("plan"))
    monkeypatch.setattr(w.executor.fs, "write_tmp_copy", copy)
    w.client.status = "ok"
    w._run_task(task(src, output_epoch="next"))
    assert w.client.completed()[-1]["result"]["status"] == "applied"
    assert list(dst.parent.iterdir()) == [dst] and src.read_bytes() == dst.read_bytes() == DATA


@pytest.mark.tc("VID-LEASE-008")
def test_undo_loses_lease_between_verification_and_unlink(local, monkeypatch):
    w, src, dst = local
    w._run_task(task(src))
    assert dst.read_bytes() == DATA
    w.client.events.clear()
    read = w.executor.fs.read_hash

    def lose(path):
        h = read(path)
        if path == dst:
            w.client.status = "ignored"
        return h

    monkeypatch.setattr(w.executor.fs, "read_hash", lose)
    w._run_task(task(src, "undo"))
    assert not w.client.completed()
    assert dst.read_bytes() == src.read_bytes() == DATA
    monkeypatch.setattr(w.executor.fs, "read_hash", read)
    w.client.status = "ok"
    w._run_task(task(src, "undo", output_epoch="next"))
    assert not dst.exists() and src.read_bytes() == DATA
    assert w.client.completed()[-1]["result"]["results"][0]["status"] == "undone"


@pytest.mark.tc("VID-LEASE-009")
@pytest.mark.parametrize("signal, outcome", [("pause", "paused"), ("cancel", "cancelled")])
def test_stop_at_an_action_boundary(local, signal, outcome):
    w, src, dst = local
    w.client.control = signal
    w._run_task(task(src))
    assert w.client.completed()[0]["result"]["status"] == outcome
    assert not dst.exists() and src.read_bytes() == DATA
    w.client.control = None
    w._run_task(task(src))
    w.client.control = signal
    w._run_task(task(src, "undo"))
    rows = w.client.completed()[-1]["result"]["results"]
    assert rows == [{"action_id": "a", "status": "conflict", "error": "UNDO_INTERRUPTED"}]
    assert src.read_bytes() == dst.read_bytes() == DATA


@pytest.mark.tc("VID-LEASE-010")
@pytest.mark.parametrize("case", ["remote", "no_local", "move", "unmarked", "sidecar", "duplicate"])
def test_reject_unsupported_video_output_before_any_action(local, case):
    w, src, dst = local
    work = task(src)
    p = work["payload"]
    if case == "remote":
        w.remote = True
    elif case == "no_local":
        del p["local_only"]
    elif case == "unmarked":
        del p["video_copy"]
    elif case == "duplicate":
        p["actions"] *= 2
    else:
        p["actions"].append({**action(src), "action_id": "second", "op": "move" if case == "move" else "sidecar_json"})
    w._run_task(work)
    assert not dst.exists() and src.read_bytes() == DATA
    assert not w.executor.journal.entries("plan")
    assert w.client.completed()[0]["ok"] is False and "detail" not in w.client.completed()[0]["result"]


@pytest.mark.tc("VID-COPY-021")
def test_a_large_copy_says_how_many_bytes_are_there(local, monkeypatch):
    """回歸：4.6 GB 的兩支影片複製時，只寫「0／2 個檔案」直到第一支做完。"""
    from opagent_worker import video_lease

    w, src, dst = local
    big = b"x" * (3 << 20)
    src.write_bytes(big)
    work = task(src)
    work["payload"]["actions"][0]["src_hash"] = blake3.blake3(big).hexdigest()
    monkeypatch.setattr(video_lease, "TELL_S", 0.01)
    crash = "opagent_fs.fsops.crash_point"
    waited = []

    def half_way(name):
        if name == "tmp_partial" and not waited:  # half of the first MB is on the disk
            w.client.seen.clear()
            waited.append(w.client.seen.wait(2))

    monkeypatch.setattr(crash, half_way)
    w._run_task(work)
    told = [d["progress"] for path, d in w.client.events if path.endswith("/progress") and "progress" in d]
    assert waited == [True] and dst.read_bytes() == big
    assert told[0] == {
        "done": 0,
        "total": 1,
        "unit": "files",
        "bytes_done": 0,
        "bytes_total": len(big),
        "fraction": 0.0,
    }
    middle = [t for t in told if 0 < t["bytes_done"] < len(big)]
    assert middle and all(t["done"] == 0 and 0 < t["fraction"] < 1 for t in middle)
    assert [t["bytes_done"] for t in told] == sorted(t["bytes_done"] for t in told)


@pytest.mark.tc("VID-COPY-022")
def test_a_copy_that_goes_on_after_a_restart_counts_from_where_it_was(local):
    w, src, dst = local
    w._run_task(task(src))
    src.with_name("second.mp4").write_bytes(DATA * 3)
    from opagent_worker import videos

    st = src.with_name("second.mp4").stat()
    second = {**action(src), "action_id": "b", "src_rel": "second.mp4", "dst_rel": "second.mp4"}
    second["src_hash"] = blake3.blake3(DATA * 3).hexdigest()
    second["payload"] = {
        **second["payload"],
        "video_id": "v2",
        "file_identity": videos.file_identity(st),
        "size_bytes": st.st_size,
        "mtime_ns": st.st_mtime_ns,
    }
    w.client.events.clear()
    w._run_task(task(src, output_epoch="next", actions=[action(src), second]))
    assert w.client.completed()[-1]["result"]["status"] == "applied"
    told = [d["progress"] for path, d in w.client.events if path.endswith("/progress") and "progress" in d]
    assert {t["done"] for t in told} == {1} and {t["total"] for t in told} == {2}  # one was there before
    assert told[0]["bytes_done"] == len(DATA) and told[0]["bytes_total"] == 4 * len(DATA)
