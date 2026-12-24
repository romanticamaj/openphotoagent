"""Local-only video scan, decoder and embedding contracts (ADR-0059)."""

import io
import itertools
import json
import os
import shutil
import subprocess
import sys
from copy import deepcopy
from datetime import UTC, timedelta, timezone
from types import SimpleNamespace

import blake3
import pytest
from opagent_worker import videos
from opagent_worker.agent import WorkerAgent
from PIL import Image


class Progress:
    def __init__(self):
        self.posts = []

    def post(self, path, json):
        self.posts.append((path, json))
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {"status": "ok"})

    def task(self, w, kind):
        self.posts.clear()
        payload = {"root_alias": "photos", "sub_path": "旅行", "include": ["**/*"], "exclude": ["**/skip*"]}
        w._run_task({"id": "index", "kind": kind, "payload": payload})
        path, data = self.posts[-1]
        assert path.endswith("/complete") and data["ok"], data
        return data["result"]

    @property
    def entries(self):
        return [entry for _, body in self.posts for entry in body.get("entries", [])]


@pytest.mark.security
@pytest.mark.tc("VID-011")
def test_metadata_limit_is_enforced_before_the_child_finishes(tmp_path):
    # The reader must not wait for exit or accept a JSON document larger than the probe budget.
    def command(count, wait=0):
        code = f"import sys,threading; sys.stdout.buffer.write(b'x'*{count}); sys.stdout.flush(); threading.Event().wait({wait})"
        return [sys.executable, "-I", "-S", "-c", code, "-show_entries"]

    with (tmp_path / "source").open("w+b") as stream:
        assert len(videos._run(command(16384), stream)) == 16384
        assert videos._run(command(16385), stream) == b""
        assert videos._run(command(16385, 20), stream, timeout=2) == b""
        with pytest.raises(subprocess.TimeoutExpired):
            videos._run(command(1, 20), stream, timeout=0.25)
        assert not stream.closed and videos._run(command(5), stream) == b"xxxxx"


@pytest.mark.security
@pytest.mark.tc("VID-012")
@pytest.mark.parametrize(
    "tag",
    [
        "2025-04-12T10:00:00",
        "2025-04-12 10:00:00Z",
        "2025-02-29T23:45:00Z",
        "2025-01-01T00:00:00+14:01",
        "2025-04-12T10:00:00-00:00",
        "2025-04-12T10:00:00.1234567Z",
        "2025-04-12T10:00:00Z\n",
        "2025-04-12T10:00:00Z /private/file",
        "1904-01-01T00:00:00Z",
        "1970-01-01T00:00:00Z",
        "2026-11-03T00:00:00Z",
        "0001-01-01T00:00:00+14:00",
        "9999-12-31T23:59:59-14:00",
        "２０２５-01-01T00:00:00Z",
        ["2025-04-12T10:00:00Z"],
        20250412,
    ],
)
def test_invalid_creation_tags_keep_a_working_preview(video_worker, decoder, monkeypatch, tag):
    w, _ = video_worker
    _metadata(monkeypatch, tag)
    w.client.task(w, "video_index")
    row = w.client.entries[0]
    assert row.get("created_at") is None and row.get("created_source") is None
    assert row["modified_at"] and row["duration_ms"] == 3000 and len(row["frames"]) == 3
    probe = next(args for args, _ in decoder if "-show_entries" in args)
    assert "format_tags=creation_time" in probe[probe.index("-show_entries") + 1]


def _metadata(monkeypatch, container=None, track=None):
    run = videos._capture

    def with_tags(cmd, **kwargs):
        result = run(cmd, **kwargs)
        if "-show_entries" in cmd:
            data = json.loads(result.stdout)
            if container is not None:
                data["format"]["tags"] = {"creation_time": container, "title": "untrusted content"}
            if track is not None:
                data["streams"][0]["tags"] = {"creation_time": track}
            result.stdout = json.dumps(data).encode()
        return result

    monkeypatch.setattr(videos, "_capture", with_tags)


@pytest.mark.unit
@pytest.mark.tc("VID-013")
@pytest.mark.parametrize(
    "container, track, expected",
    [
        ("2024-12-31T16:30:00.025000Z", None, "container"),
        (None, "2025-01-01T01:30:00.025+09:00", "stream"),
        ("2025-01-01T00:30:00.025+08:00", "2024-12-31T16:30:00.025Z", "container"),
        ("2025-01-01T00:30:00.025+08:00", "2021-01-01T12:00:00Z", None),
    ],
)
def test_utc_conversion_provenance_conflict_and_cache(video_worker, decoder, monkeypatch, container, track, expected):
    w, clip = video_worker
    w.tz = timezone(timedelta(hours=8))
    _metadata(monkeypatch, container, track)
    start = clip.stat().st_mtime_ns
    w.client.task(w, "video_index")
    row = w.client.entries[0]
    probe = next(args for args, _ in decoder if "-show_entries" in args)
    assert probe[probe.index("-show_entries") + 1].split(":") == [
        "stream=width,height,duration",
        "format=duration",
        "stream_tags=creation_time",
        "format_tags=creation_time",
    ]
    assert row.get("created_source") == expected
    assert row.get("created_at") == ("2025-01-01T00:30:00.025000+08:00" if expected else None)
    assert "untrusted" not in str(row) and clip.stat().st_mtime_ns == start
    assert len(row["frames"]) == 3
    decoder.clear()
    w.tz = UTC
    w.client.task(w, "video_index")
    assert w.client.entries[0].get("created_at") == ("2024-12-31T16:30:00.025000+00:00" if expected else None)
    assert not any("-show_entries" in args for args, _ in decoder)


@pytest.fixture
def video_worker(sandbox_tree, tmp_path, clk):
    base = sandbox_tree.photos / "旅行"
    base.mkdir()
    clip = base / "day 1.MOV"
    clip.write_bytes(b"fake footage")
    w = WorkerAgent(Progress(), sandbox_tree.roots, tmp_path / "work", worker_id="w", clock=clk)
    yield w, clip
    w.cache.close()


@pytest.mark.unit
@pytest.mark.tc("VID-001")
def test_video_only_scan_without_ffmpeg(video_worker, monkeypatch):
    w, clip = video_worker
    base = clip.parent
    for rel in ["skip.mp4", "holiday.jpg", "cloud.mkv", "bin.webm", ".opagent-trash/trashed.mp4", "../outside.mp4"]:
        file = base / rel
        file.parent.mkdir(exist_ok=True)
        file.write_bytes(b"clip")
    monkeypatch.setattr("opagent_worker.scanner._is_placeholder", lambda st, path: path.endswith("cloud.mkv"))
    monkeypatch.setattr(shutil, "which", lambda *a, **kw: None)
    monkeypatch.setattr(w.sb, "open_read", lambda *a: pytest.fail("no decoding without FFmpeg"))
    estimate = w.client.task(w, "video_estimate")
    assert estimate["expected_files"] == 2 and estimate["estimated_seconds"] > 0
    assert estimate["ffmpeg"] is False and estimate["embedding"] is False
    result = w.client.task(w, "video_index")
    assert result["indexed"] == 2
    assert [v["rel"] for v in w.client.entries] == ["旅行/bin.webm", "旅行/day 1.MOV"]
    assert all(v["frames"] == [] and v["duration_ms"] is None and v["modified_at"] for v in w.client.entries)
    assert w.client.entries[-1]["size_bytes"] == clip.stat().st_size
    assert w.client.posts[-2][1]["progress"] == {
        "done": 2,
        "total": 2,
        "unit": "files",
        "known": 0,
        "fraction": 1.0,
    }


def decoder_reply(args, seconds="3"):
    if "-protocols" in args:
        return SimpleNamespace(returncode=0, stdout=b"Supported file protocols:\nInput:\n fd\n")
    if "ffprobe" in args[0]:
        info = {"streams": [{"width": 160, "height": 90}], "format": {"duration": seconds}}
        return SimpleNamespace(returncode=0, stdout=json.dumps(info).encode())
    still = io.BytesIO()
    Image.new("RGB", (160, 90), "#183c46").save(still, "JPEG")
    return SimpleNamespace(returncode=0, stdout=still.getvalue())


@pytest.fixture
def decoder(monkeypatch):
    calls = []

    def run(args, **kw):
        calls.append((args, kw))
        return decoder_reply(args)

    monkeypatch.setattr(shutil, "which", lambda name, *a, **kw: f"/app/{name}")
    monkeypatch.setattr(videos, "_capture", run)
    return calls


def _selection(w):
    w.client.task(w, "video_index")
    items = []
    for n, entry in enumerate(w.client.entries):
        frame = entry["frames"][1]
        items.append(
            {
                "video_id": f"v{n}",
                "generation": "g",
                "root_alias": "photos",
                "sub_path": "旅行",
                "rel": entry["rel"],
                "size_bytes": entry["size_bytes"],
                "modified_at": entry["modified_at"],
                "file_identity": entry["file_identity"],
                "at_ms": frame["at_ms"],
                "frame_hash": frame["hash"],
            }
        )
    return {"video_copy": True, "local_only": True, "items": items, "boot_id": w.boot_id}


def _prepare(w, payload):
    w.client.posts.clear()
    w._run_task({"kind": "video_copy_prepare", "id": "prepare~first", "payload": payload})
    return [body["result"] for path, body in w.client.posts if path.endswith("/complete")]


@pytest.mark.tc("VID-PREP-001")
def test_windows_path_and_open_descriptor_can_report_different_ctime(monkeypatch):
    monkeypatch.setattr(videos, "sys", SimpleNamespace(platform="win32"))
    fields = {"st_dev": 1, "st_ino": 2, "st_birthtime_ns": 3, "st_mtime_ns": 4, "st_size": 5}
    path_stat = SimpleNamespace(st_ctime_ns=3, **fields)
    handle_stat = SimpleNamespace(st_ctime_ns=4, **fields)
    assert videos.file_identity(path_stat) == videos.file_identity(handle_stat)
    handle_stat.st_ino += 1
    assert videos.file_identity(path_stat) != videos.file_identity(handle_stat)


@pytest.mark.tc("VID-PREP-001")
def test_index_uses_opaque_identity_and_invalidates_a_replaced_files_preview(video_worker, decoder):
    w, clip = video_worker
    first = _selection(w)["items"][0]
    assert w.client.entries[0].get("file_identity") == first["file_identity"]
    assert len(first["file_identity"]) == 64 and first["file_identity"] != blake3.blake3(clip.read_bytes()).hexdigest()
    assert _selection(w)["items"][0] == first
    original_time = clip.stat().st_mtime_ns
    replacement = clip.with_suffix(".tmp")
    replacement.write_bytes(b"1" * first["size_bytes"])
    os.utime(replacement, ns=(original_time, original_time))
    replacement.replace(clip)
    decoder.clear()
    second = _selection(w)["items"][0]
    assert first["modified_at"] == second["modified_at"] and first["size_bytes"] == second["size_bytes"]
    assert first["file_identity"] != second["file_identity"]
    assert any("fd:" in args for args, _ in decoder)


@pytest.mark.tc("VID-PREP-003")
def test_prepare_from_one_handle_per_selection_returns_full_hash_and_byte_progress(video_worker, decoder, monkeypatch):
    w, clip = video_worker
    other = clip.with_name("two.mp4")
    other.write_bytes(b"other bytes")
    payload = _selection(w)
    opened = []
    original = w.sb.open_read

    def track(safe):
        stream = original(safe)
        opened.append(stream)
        return stream

    monkeypatch.setattr(w.sb, "open_read", track)
    decoder.clear()
    [result] = _prepare(w, payload)
    assert result["status"] == "done"
    assert len(opened) == len(result["items"]) == 2
    found = [(args, kw) for args, kw in decoder if "fd:" in args]
    assert [kw["stdin"] for _, kw in found] == opened and all(f.closed for f in opened)
    assert all(args[args.index("-ss") + 1] == "1.500" for args, _ in found)
    total = 0
    for original, row in zip(payload["items"], result["items"], strict=True):
        chosen = other if original["rel"].endswith("two.mp4") else clip
        total += chosen.stat().st_size
        assert row == {
            "video_id": original["video_id"],
            "generation": original["generation"],
            "file_identity": original["file_identity"],
            "at_ms": 1500,
            "frame_hash": original["frame_hash"],
            "src_hash": blake3.blake3(chosen.read_bytes()).hexdigest(),
            "size_bytes": chosen.stat().st_size,
            "mtime_ns": chosen.stat().st_mtime_ns,
        }
    progress = [body["progress"] for _, body in w.client.posts if "progress" in body]
    assert progress[0] == {"done": 0, "total": total, "unit": "bytes"}
    assert progress[-1] == {"done": total, "total": total, "unit": "bytes"}
    assert not any(text in json.dumps(w.client.posts, ensure_ascii=False) for text in ("day 1", "旅行", str(clip)))


@pytest.mark.security
@pytest.mark.tc("VID-PREP-004")
def test_rejects_invalid_selections_before_reading_a_single_file(video_worker, decoder, monkeypatch):
    w, _ = video_worker
    valid = _selection(w)
    [item] = valid["items"]
    monkeypatch.setattr(w.sb, "open_read", lambda p: pytest.fail("invalid input must not open any media"))
    many = [{**item, "video_id": f"i{i}"} for i in range(21)]
    bad = [
        {"items": []},
        {"items": [item, item]},
        {"items": many},
        {"boot_id": "old"},
        {"video_copy": False},
        {"local_only": False},
    ]
    for delta in (
        {"rel": "旅行外/other.mov"},
        {"rel": "旅行/day.jpg"},
        {"rel": "旅行/../other.mp4"},
        {"rel": "旅行//tmp.mp4"},
        {"rel": "c:/secret.mp4"},
        {"frame_hash": None},
        {"at_ms": -1},
        {"at_ms": True},
        {"file_identity": "F" * 64},
        {"generation": ""},
        {"size_bytes": 0},
        {"modified_at": "2025-01-01"},
    ):
        bad.append({"items": [item, {**item, "video_id": "other", **delta}]})
    invalid = [{"status": "failed", "error": "VIDEO_COPY_INVALID"}]
    for delta in bad:
        assert _prepare(w, {**deepcopy(valid), **delta}) == invalid, delta
    w.remote = True
    assert _prepare(w, valid) == invalid


@pytest.mark.security
@pytest.mark.tc("VID-PREP-005")
def test_changed_input_before_or_during_decode_never_returns_partial_results(video_worker, decoder, monkeypatch):
    w, clip = video_worker
    clip.with_name("a.mp4").write_bytes(b"first")
    payload = _selection(w)
    chosen = next(item for item in payload["items"] if item["rel"].endswith(clip.name))
    mismatch = [{"status": "failed", "error": "VIDEO_SOURCE_CHANGED"}]
    for key, value in (("size_bytes", 2), ("modified_at", "2000-01-01T00:00:00Z"), ("file_identity", "0" * 64)):
        old = chosen[key]
        chosen[key] = value
        assert _prepare(w, payload) == mismatch
        chosen[key] = old
    still = videos._still

    def change(*args, **kwargs):
        result = still(*args, **kwargs)
        clip.write_bytes(b"edited after the hash")
        return result

    monkeypatch.setattr(videos, "_still", change)
    assert _prepare(w, payload) == mismatch


@pytest.mark.tc("VID-PREP-006")
def test_preview_is_decoded_even_on_a_cache_hit_and_missing_cache_is_repaired(video_worker, decoder, monkeypatch):
    w, _ = video_worker
    payload = _selection(w)
    [item] = payload["items"]
    key = item["frame_hash"]
    target = videos._thumb(w, key)
    original = target.read_bytes()
    target.unlink()
    assert _prepare(w, payload)[0]["status"] == "done"
    assert target.read_bytes() == original
    monkeypatch.setattr(videos, "_still", lambda *a, **kw: b"another picture")
    assert _prepare(w, payload) == [{"status": "failed", "error": "VIDEO_SOURCE_CHANGED"}]
    assert target.read_bytes() == original

    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired("ffmpeg", 10)

    unavailable = [{"status": "failed", "error": "VIDEO_PREVIEW_UNAVAILABLE"}]
    monkeypatch.setattr(videos, "_still", timeout)
    assert _prepare(w, payload) == unavailable
    monkeypatch.setattr(videos, "_tools", lambda: (None, "decoder_missing"))
    assert _prepare(w, payload) == unavailable


@pytest.mark.security
@pytest.mark.tc("VID-PREP-007")
@pytest.mark.parametrize("signal", ["cancel", "pause", "ignored"])
def test_stop_during_hash_never_returns_a_partial_result(video_worker, decoder, monkeypatch, signal):
    w, clip = video_worker
    clip.write_bytes(b"a" * (4 * 1024 * 1024 + 1))
    payload = _selection(w)
    decoder.clear()
    original = w.client.post

    def control(path, json):
        result = original(path, json)
        p = json.get("progress")
        if p and 0 < p["done"] < p["total"]:
            result.json = lambda: {"status": "ignored" if signal == "ignored" else "ok", "control": signal}
        return result

    monkeypatch.setattr(w.client, "post", control)
    times = iter(range(200))
    monkeypatch.setattr(w.clock, "monotonic", lambda: next(times))
    expected = [] if signal == "ignored" else [{"status": "cancelled" if signal == "cancel" else "paused"}]
    assert _prepare(w, payload) == expected
    assert not any("fd:" in args for args, _ in decoder)


@pytest.mark.security
@pytest.mark.tc("VID-PREP-008")
def test_unavailable_or_invalid_source_is_sanitized(video_worker, decoder, monkeypatch):
    from opagent_fs.safepath import PathViolation

    w, clip = video_worker
    payload = _selection(w)
    unavailable = [{"status": "failed", "error": "VIDEO_SOURCE_UNAVAILABLE"}]
    clip.unlink()
    assert _prepare(w, payload) == unavailable
    clip.mkdir()
    assert _prepare(w, payload) == unavailable

    def refuse(*args, **kw):
        raise PathViolation("symlink", "photos", str(clip))

    monkeypatch.setattr(w.sb, "resolve", refuse)
    assert _prepare(w, payload) == unavailable


@pytest.mark.security
@pytest.mark.tc("VID-002")
def test_video_reads_only_the_open_descriptor(video_worker, decoder, monkeypatch):
    w, clip = video_worker
    start = clip.stat()
    old_open = w.sb.open_read
    opened = []

    def checked_open(p):
        opened.append(p.rel)
        return old_open(p)

    monkeypatch.setattr(w.sb, "open_read", checked_open)
    w.client.task(w, "video_index")
    assert opened and set(opened) == {"旅行/day 1.MOV"}
    assert clip.read_bytes() == b"fake footage" and clip.stat().st_mtime_ns == start.st_mtime_ns
    reads = [(args, kw) for args, kw in decoder if "-protocols" not in args]
    assert len(reads) == 4
    for args, kw in reads:
        assert "fd:" in args and args[args.index("-protocol_whitelist") + 1] == "fd"
        assert args[args.index("-f") + 1] == "mov"
        assert args[args.index("-enable_drefs") + 1] == args[args.index("-use_absolute_path") + 1] == "0"
        assert "-max_alloc" in args and "-max_pixels" in args
        assert "day 1" not in " ".join(args) and "旅行" not in " ".join(args)
        assert kw["stdin"].closed and 0 < kw["timeout"] <= 15 and not kw.get("shell")
    entry = w.client.entries[0]
    assert entry["duration_ms"] == 3000
    assert [f["at_ms"] for f in entry["frames"]] == [300, 1500, 2700]
    for f in entry["frames"]:
        h = f["hash"]
        with Image.open(w.home / "thumbs" / h[:2] / f"{h}.video.webp") as im:
            assert im.format == "WEBP" and not im.getexif()
    decoder.clear()
    w.client.task(w, "video_index")
    assert not [args for args, _ in decoder if "fd:" in args]


class Embed:
    def __init__(self):
        self.info = SimpleNamespace(adapter_key="onnx", model_fingerprint="a@1", max_batch=4)
        self.calls = []

    def describe(self):
        return self.info

    async def load(self, opts):
        pass

    async def run_batch(self, req):
        self.calls.extend([i.content_hash for i in req.items])
        return [SimpleNamespace(item_id=i.item_id, embedding=[0.6, 0.8]) for i in req.items]


@pytest.mark.unit
@pytest.mark.tc("VID-003")
def test_video_embedding_reuse_and_only_local(video_worker, decoder):
    w, _ = video_worker
    model = w.embedder = Embed()
    assert w.client.task(w, "video_estimate")["embedding"] is True
    w.client.task(w, "video_index")
    assert model.calls
    count = len(model.calls)
    assert w.client.entries[0]["fingerprint"] == "a@1"
    assert all(f["vec"] == [0.6, 0.8] for f in w.client.entries[0]["frames"])
    w.client.task(w, "video_index")
    assert len(model.calls) == count
    model.info.model_fingerprint = "a@2"
    w.client.task(w, "video_index")
    assert len(model.calls) == 2 * count
    assert w.client.entries[0]["fingerprint"] == "a@2"
    model.info.adapter_key = "external"
    w.client.task(w, "video_index")
    assert len(model.calls) == 2 * count
    assert not w.client.entries[0].get("fingerprint")
    assert not any(f.get("vec") for f in w.client.entries[0]["frames"])


@pytest.mark.unit
@pytest.mark.tc("VID-003")
def test_video_failed_probe_and_remote_refusal(video_worker, decoder, monkeypatch):
    w, clip = video_worker
    (clip.parent / "bad.mp4").write_bytes(b"broken")

    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired("ffprobe", 2)

    monkeypatch.setattr(videos, "_capture", timeout)
    w.client.task(w, "video_index")
    assert len(w.client.entries) == 2 and all(not row["frames"] for row in w.client.entries)
    w.remote = True
    for kind in ("video_index", "video_estimate"):
        w._run_task({"id": "remote", "kind": kind, "payload": {"root_alias": "photos", "sub_path": ""}})
        _, result = w.client.posts[-1]
        assert not result["ok"] and result["result"]["error"] == "EGRESS_POLICY_DENIED"
        assert os.fspath(clip.parent) not in str(result)


@pytest.mark.unit
@pytest.mark.tc("VID-009")
@pytest.mark.parametrize("duration, expected", [(0.4, 1), (20, 3), (60, 5), (300, 13), (1800, 21), (1801, 25)])
def test_bounded_samples_across_the_movie(video_worker, decoder, monkeypatch, duration, expected):
    w, _ = video_worker
    monkeypatch.setattr("opagent_worker.videos._duration", lambda *a: int(duration * 1000))
    w.client.task(w, "video_index")
    entry = w.client.entries[0]
    times = [frame["at_ms"] for frame in entry["frames"]]
    assert len(times) == expected and entry.get("sample_target") == expected
    assert times == sorted(set(times)) and all(0 <= t < duration * 1000 for t in times)
    assert entry["preview_issue"] is None and entry["visual_issue"] == "model_unavailable"
    if expected > 1:
        assert times[0] == int(duration * 100) and times[-1] == int(duration * 900)
        assert times[expected // 2] == int(duration * 500)


@pytest.mark.security
@pytest.mark.tc("VID-009")
def test_unsafe_decoder_is_never_executed(video_worker, decoder, monkeypatch):
    w, _ = video_worker
    for tool in ("ffmpeg", "local/path", "./ffprobe", "/tools/fake.bat", "/tools/cmd.cmd"):
        monkeypatch.setattr(shutil, "which", lambda *a, tool=tool, **kw: tool)
        estimate = w.client.task(w, "video_estimate")
        assert not decoder and estimate["ffmpeg"] is False
        assert estimate["decoder_issue"] == "decoder_unsupported"
    monkeypatch.setattr(shutil, "which", lambda *a, **kw: None)
    assert w.client.task(w, "video_estimate")["decoder_issue"] == "decoder_missing"
    w.client.task(w, "video_index")
    assert w.client.entries[0]["preview_issue"] == "decoder_missing"


@pytest.mark.unit
@pytest.mark.tc("VID-009")
def test_partial_decode_keeps_earlier_samples_and_retry_fixes_cache(video_worker, decoder, monkeypatch):
    w, _ = video_worker
    monkeypatch.setattr("opagent_worker.videos._duration", lambda *a: 2_000_000)
    run = videos._capture
    points = []

    def slow(args, **kw):
        if "-ss" in args:
            points.append(float(args[args.index("-ss") + 1]))
            w.clock.advance(10)
        return run(args, **kw)

    monkeypatch.setattr(videos, "_capture", slow)
    w.client.task(w, "video_index")
    entry = w.client.entries[0]
    assert len(points) == 4 and points[:3] == [1000, 200, 1800]
    assert entry["preview_issue"] == "partial" and entry["sample_target"] == 25
    assert len(entry["frames"]) == 4
    monkeypatch.setattr(videos, "_capture", run)
    w.client.task(w, "video_index")
    assert len(w.client.entries[0]["frames"]) == 25 and w.client.entries[0]["preview_issue"] is None
    h = w.client.entries[0]["frames"][0]["hash"]
    thumbnail = w.home / "thumbs" / h[:2] / f"{h}.video.webp"
    thumbnail.write_bytes(b"bad cache")
    w.client.task(w, "video_index")
    with Image.open(thumbnail) as im:
        assert im.format == "WEBP"
    monkeypatch.setattr(shutil, "which", lambda *a, **kw: None)
    w.client.task(w, "video_index")
    assert len(w.client.entries[0]["frames"]) == 25


@pytest.mark.unit
@pytest.mark.tc("VID-009")
def test_decode_timeouts_and_model_errors_are_visible_and_local(video_worker, decoder, monkeypatch):
    w, _ = video_worker
    run = videos._capture

    def timeout(args, **kw):
        if "fd:" in args:
            raise subprocess.TimeoutExpired("probe", 10)
        return run(args, **kw)

    monkeypatch.setattr(videos, "_capture", timeout)
    w.client.task(w, "video_index")
    assert w.client.entries[0].get("preview_issue") == "decode_timeout"
    monkeypatch.setattr(videos, "_capture", run)

    class Broken(Embed):
        async def load(self, opts):
            raise RuntimeError("model failed: do not show this string")

    w.embedder = Broken()
    w.client.task(w, "video_index")
    entry = w.client.entries[0]
    assert entry.get("visual_issue") == "model_failed" and entry["preview_issue"] is None
    assert "do not show" not in str(entry)


@pytest.mark.unit
@pytest.mark.tc("VID-009")
def test_extra_samples_are_spread_and_frames_that_are_there_are_not_decoded_again(video_worker, decoder, monkeypatch):
    """The first three cover both ends; whatever the time allows next is spread, not one minute after another."""
    points = videos._sample_times(1_800_000)
    assert points[:3] == (900_000, 180_000, 1_620_000)
    for n in (7, 11, 21):
        seen = sorted(points[:n])
        assert max(b - a for a, b in itertools.pairwise(seen)) <= 2.6 * 1_440_000 / (n - 1), n
    w, _ = video_worker
    monkeypatch.setattr(videos, "_duration", lambda *a: 60_000)
    monkeypatch.setattr(videos, "_sample_times", lambda ms: (30_000, 6_000, 54_000))  # as it was indexed before
    w.client.task(w, "video_index")
    monkeypatch.undo()
    monkeypatch.setattr(shutil, "which", lambda name, *a, **kw: f"/app/{name}")
    again = []

    def run(args, **kw):
        again.append(args)
        return decoder_reply(args, "60")

    monkeypatch.setattr(videos, "_capture", run)
    w.client.task(w, "video_index")
    asked = [float(a[a.index("-ss") + 1]) for a in again if "-ss" in a]
    assert asked == [18, 42]
    assert [f["at_ms"] for f in w.client.entries[0]["frames"]] == [6000, 18_000, 30_000, 42_000, 54_000]


@pytest.mark.unit
@pytest.mark.tc("VID-IDX-003")
def test_what_is_indexed_already_is_known_beforehand_and_does_not_count_into_the_rate(
    video_worker, decoder, monkeypatch
):
    """回歸（影片對抗審查）：已索引的影片一瞬間就過去，也算進速率，剩餘時間因此低得離譜。"""
    w, clip = video_worker
    before = w.client.task(w, "video_estimate")
    assert (before["expected_files"], before["known_files"]) == (1, 0)
    w.client.task(w, "video_index")
    known = w.client.task(w, "video_estimate")
    assert (known["expected_files"], known["known_files"]) == (1, 1)
    assert 0 < known["estimated_seconds"] <= before["estimated_seconds"]
    for name in ("a new.mp4", "z new.mp4"):
        clip.with_name(name).write_bytes(b"new footage")
    mixed = w.client.task(w, "video_estimate")
    assert (mixed["expected_files"], mixed["known_files"]) == (3, 1)
    clip.with_name("zz new.mp4").write_bytes(b"newer footage")
    w.clock.advance(1)
    entry = videos._entry

    def slow(*a, **kw):  # every file is reported
        w.clock.advance(2)
        return entry(*a, **kw)

    monkeypatch.setattr(videos, "_entry", slow)
    w.client.task(w, "video_index")
    sent = [b["progress"] for _, b in w.client.posts if "progress" in b]
    assert [p["done"] for p in sent] == [0, 1, 2, 3, 4] and sent[-1]["fraction"] == 1
    assert sent[0]["known"] == 1
    assert sent[2]["fraction"] - sent[1]["fraction"] < 0.02  # the known one
    assert sent[1]["fraction"] == pytest.approx(1 / 3, abs=0.02)


@pytest.mark.unit
@pytest.mark.tc("VID-PREP-011")
def test_the_draft_knows_what_is_at_the_destination_already(video_worker, decoder, sandbox_tree):
    """回歸（影片對抗審查）：計畫寫 beach.mp4，實際複製成 beach (1).mp4；兩支都已經在那裡，仍說會複製 2 支。"""
    w, clip = video_worker
    for name in ("same.mp4", "other.mp4", "folder.mp4"):
        clip.with_name(name).write_bytes(name.encode() * 9)
    payload = _selection(w)
    names = [i["rel"].rsplit("/", 1)[-1] for i in payload["items"]]
    out = sandbox_tree.sorted / "Trip"
    out.mkdir()
    (out / "same.mp4").write_bytes(clip.with_name("same.mp4").read_bytes())
    (out / "other.mp4").write_bytes(b"x" * clip.with_name("other.mp4").stat().st_size)  # as long, not the same
    (out / "other (1).mp4").write_bytes(b"y")
    (out / "folder.mp4").mkdir()
    payload.update(target={"root_alias": "sorted", "sub_path": "Trip"}, destinations=[f"Trip/{n}" for n in names])
    before = sorted(p.name for p in out.iterdir())
    [result] = _prepare(w, payload)
    assert result["status"] == "done"
    assert dict(zip(names, result["destinations"], strict=True)) == {
        "day 1.MOV": {"dst_rel": "Trip/day 1.MOV", "conflict": "none"},
        "same.mp4": {"dst_rel": "Trip/same.mp4", "conflict": "exists_same"},
        "other.mp4": {"dst_rel": "Trip/other (2).mp4", "conflict": "name_collision"},
        "folder.mp4": {"dst_rel": "Trip/folder (1).mp4", "conflict": "name_collision"},
    }
    assert sorted(p.name for p in out.iterdir()) == before  # looking writes nothing
    for bad in (["../x.mp4"] * 4, ["Trip/a.mp4"], [1, 2, 3, 4]):
        [refused] = _prepare(w, {**payload, "destinations": bad})
        assert refused == {"status": "failed", "error": "VIDEO_COPY_INVALID"}, bad


@pytest.mark.unit
@pytest.mark.tc("VID-IDX-007")
def test_video_files_that_are_left_out_are_counted_and_named(video_worker, decoder, monkeypatch):
    """回歸（影片對抗審查）：.wmv 等檔案默默消失，沒有數量也沒有名稱。"""
    w, clip = video_worker
    for name in ("tape.dv", "stream.RMVB", "cloud.mp4", "skipped by rule.dv", "notes.txt", "photo.jpg"):
        clip.with_name(name).write_bytes(b"data")
    clip.with_name("skipped by rule.dv").rename(clip.with_name("skip this.dv"))
    monkeypatch.setattr("opagent_worker.scanner._is_placeholder", lambda st, path: path.endswith("cloud.mp4"))
    assert w.client.task(w, "video_estimate")["skipped_files"] == 3
    result = w.client.task(w, "video_index")
    assert result["skipped"] == {
        "total": 3,
        "items": [
            {"rel": "旅行/cloud.mp4", "reason": "cloud"},
            {"rel": "旅行/stream.RMVB", "reason": "format"},
            {"rel": "旅行/tape.dv", "reason": "format"},
        ],
    }
    for n in range(80):
        clip.with_name(f"n{n:02}.dv").write_bytes(b"data")
    many = w.client.task(w, "video_index")["skipped"]
    assert many["total"] == 83 and len(many["items"]) == 50


@pytest.mark.unit
@pytest.mark.tc("VID-IDX-008")
def test_the_estimate_learns_from_this_computers_own_runs(video_worker, decoder, monkeypatch):
    """回歸：新影片的預估約為實際的兩倍。"""
    w, clip = video_worker
    entry, pace = videos._entry, 0.5

    def timed(*a, **kw):
        w.clock.advance(pace)
        return entry(*a, **kw)

    monkeypatch.setattr(videos, "_entry", timed)

    def fresh(batch):
        for n in range(40):
            clip.with_name(f"{batch}{n}.mp4").write_bytes(f"{batch}{n}".encode())
        return w.client.task(w, "video_estimate")["estimated_seconds"]

    fresh("a")
    w.client.task(w, "video_index")
    assert fresh("b") == pytest.approx(20, abs=2)  # 40 new ones at half a second; the known ones cost next to nothing
    pace = 2.0  # a slower disk: it follows, not all at once
    w.client.task(w, "video_index")
    assert 30 < fresh("c") < 80
    pace = 0.0  # nothing was measured: nothing is learned
    w.client.task(w, "video_index")
    assert 30 < fresh("d") < 80
