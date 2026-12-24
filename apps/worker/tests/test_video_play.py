"""A playable copy of a local video, made by the Worker in the derived cache (ADR-0089).

The tests that really decode need ffmpeg. CI's Linux integration job installs it and sets OPAGENT_REQUIRE_FFMPEG=1,
where a missing tool is a failure and not a skip.
"""

import json
import os
import subprocess
from datetime import datetime
from types import SimpleNamespace

import blake3
import pytest
from opagent_core.video import play_key
from opagent_testing.e2e_videos import clip
from opagent_worker import video_play, videos
from opagent_worker.agent import WorkerAgent
from PIL import Image

H264 = ("-c:v", "libx264", "-c:a", "aac")
SECRET = "旅行"


class Api:
    """The API's side of a lease: remembers what was reported, and can ask to stop."""

    def __init__(self):
        self.progress, self.result, self.control, self.status = [], None, None, "ok"

    def post(self, path, json):
        if path.endswith("/complete"):
            self.result = json
        elif json.get("progress"):
            self.progress.append(json["progress"])
        reply = {"status": self.status, "control": self.control}
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: reply)


@pytest.fixture
def w(sandbox_tree, tmp_path):
    (sandbox_tree.photos / SECRET).mkdir()
    agent = WorkerAgent(Api(), sandbox_tree.roots, tmp_path / "work", worker_id="w")
    agent.dir = sandbox_tree.photos / SECRET
    yield agent
    agent.close()


@pytest.fixture
def tools():
    found = videos._decoder()
    if found is None:
        if os.environ.get("OPAGENT_REQUIRE_FFMPEG") == "1":
            pytest.fail("ffmpeg and ffprobe with the fd protocol must be on PATH here")
        pytest.skip("needs ffmpeg and ffprobe with the fd protocol")
    return found


def payload(w, path, duration=2000, **changes):
    st = path.stat()
    row = {
        "rel": f"{SECRET}/{path.name}",
        "size_bytes": st.st_size,
        "modified_at": datetime.fromtimestamp(st.st_mtime, tz=w.tz).isoformat(),
        "file_identity": videos.file_identity(st) if st.st_ino else None,
    }
    row.update({k: v for k, v in changes.items() if k in row})
    return {
        "local_only": True,
        "boot_id": w.boot_id,
        "video_id": "v1",
        "root_alias": "photos",
        "sub_path": SECRET,
        "duration_ms": duration,
        "key": play_key("photos", **row),
        **row,
        **changes,
    }


def play(w, p):
    w.client.result = None
    w._run_task({"id": "t1", "kind": "video_play", "payload": p})
    assert w.client.result is not None
    return w.client.result["result"]


def out(w, p):
    return w.home / "thumbs" / "videos" / f"{p['key']}.mp4"


def streams(tools, path):
    cmd = [tools[0], "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)]
    info = json.loads(subprocess.run(cmd, capture_output=True, check=True, timeout=30).stdout)
    return {s["codec_type"]: s for s in info["streams"]}, float(info["format"]["duration"])


@pytest.mark.integration
@pytest.mark.tc("VID-PLAY-001")
def test_streams_that_already_fit_are_copied_and_the_original_is_untouched(w, tools):
    src = w.dir / "a b.mp4"
    clip(tools[1], src, ["red", "blue"], "640x360", *H264, seconds=1)
    before = (src.read_bytes(), src.stat().st_mtime_ns)
    p = payload(w, src)
    assert play(w, p)["status"] == "done"
    made = out(w, p)
    found, seconds = streams(tools, made)
    assert (found["video"]["codec_name"], found["audio"]["codec_name"]) == ("h264", "aac")
    assert seconds == pytest.approx(2, abs=0.2)
    data = made.read_bytes()
    assert data.index(b"moov") < data.index(b"mdat")  # it can start before it is loaded to the end
    assert w.client.progress[0]["mode"] == "copy" and w.client.progress[0]["unit"] == "ms"
    assert (src.read_bytes(), src.stat().st_mtime_ns) == before
    assert [f.name for f in made.parent.iterdir()] == [made.name]
    assert SECRET not in json.dumps([w.client.progress, w.client.result], ensure_ascii=False)


@pytest.mark.integration
@pytest.mark.tc("VID-PLAY-002")
@pytest.mark.parametrize(
    "size, expected, codec",
    [
        ("2560x1440", (1920, 1080), H264),
        ("1440x2560", (1080, 1920), H264),
        ("640x360", (640, 360), ("-c:v", "mpeg4", "-c:a", "mp3")),
        ("641x361", (640, 360), ("-c:v", "libx264", "-pix_fmt", "yuv444p", "-an")),
    ],
)
def test_the_rest_is_converted_to_h264_and_aac_of_at_most_1080p(w, tools, size, expected, codec):
    src = w.dir / "other.mp4"
    clip(tools[1], src, ["red", "blue"], size, *codec, seconds=0.5)
    p = payload(w, src, 1000)
    assert play(w, p)["status"] == "done"
    found, _ = streams(tools, out(w, p))
    v = found["video"]
    assert (v["codec_name"], v["pix_fmt"]) == ("h264", "yuv420p")
    assert (abs(v["width"] - expected[0]) <= 2) and (abs(v["height"] - expected[1]) <= 2)
    assert ("audio" in found) == ("-an" not in codec)
    if "audio" in found:
        assert found["audio"]["codec_name"] == "aac"
    assert w.client.progress[0]["mode"] == "convert"
    assert w.client.progress[-1]["done"] == w.client.progress[-1]["total"] == 1000


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-PLAY-003")
def test_a_playlist_or_a_broken_file_opens_nothing_else_and_says_why(w, tools):
    clip(tools[1], w.dir / "real.mp4", ["red"], "320x180", *H264, seconds=0.5)
    for name, data in (
        ("list.mp4", b"#EXTM3U\n#EXTINF:1,\nreal.mp4\n"),
        ("concat.mkv", b"ffconcat version 1.0\nfile real.mp4\n"),
        ("broken.mov", b"\0" * 5000),
    ):
        bad = w.dir / name
        bad.write_bytes(data)
        p = payload(w, bad, None)
        assert play(w, p) == {"status": "failed", "error": "VIDEO_UNREADABLE"}, name
        assert not out(w, p).exists() and not list((w.home / "thumbs" / "videos").glob("*.part"))


@pytest.fixture
def fake(w, monkeypatch):
    """No ffmpeg: what is asked of it, and what comes back."""
    info = {
        "streams": [
            {"codec_type": "video", "codec_name": "hevc", "pix_fmt": "yuv420p10le", "width": 3840, "height": 2160},
            {"codec_type": "audio", "codec_name": "ac3"},
        ],
        "format": {"duration": "2.0"},
    }
    state = SimpleNamespace(calls=[], info=info, encoders=b" V....D libx264 x\n A....D aac x\n", code=0, during=None)
    monkeypatch.setattr(videos, "_tools", lambda: (("/app/ffprobe", "/app/ffmpeg"), None))

    def run(cmd, stream=None, timeout=10):
        state.calls.append(cmd)
        return state.encoders if "-encoders" in cmd or "-filters" in cmd else json.dumps(state.info).encode()

    def convert(cmd, stream, target, on_time, clock):
        state.calls.append(cmd)
        if state.during:
            state.during()
        on_time(1000)
        target.write_bytes(b"movie" * 1000)
        return state.code

    monkeypatch.setattr(videos, "_run", run)
    monkeypatch.setattr(video_play, "_convert", convert)
    state.clip = w.dir / "phone.mov"
    state.clip.write_bytes(b"x" * 4000)
    return state


@pytest.mark.security
@pytest.mark.tc("VID-PLAY-004")
def test_ffmpeg_gets_the_open_file_only_a_forced_format_and_fixed_arguments(w, fake):
    p = payload(w, fake.clip)
    assert play(w, p)["status"] == "done"
    cmd = fake.calls[-1]
    at = cmd.index("-i")
    assert cmd[at + 1] == "fd:" and cmd.count("-i") == 1
    before = cmd[:at]
    assert before[before.index("-protocol_whitelist") + 1] == "fd" and before[before.index("-f") + 1] == "mov"
    assert before[before.index("-enable_drefs") + 1] == "0" and "-max_alloc" in before and "-max_pixels" in before
    assert "-nostdin" in cmd and "-fs" in cmd[at:]
    assert not any(SECRET in part or "phone" in part for part in cmd)
    assert cmd[-1].endswith(".part") and str(w.home) in cmd[-1]


@pytest.mark.tc("VID-PLAY-005")
@pytest.mark.parametrize("issue", ["missing", "old", "encoder", "pixels", "space", "gone", "changed", "sound-only"])
def test_every_reason_it_cannot_play_has_its_own_code_and_leaves_no_file(w, fake, monkeypatch, issue):
    p = payload(w, fake.clip)
    if issue in ("missing", "old"):
        code = "decoder_missing" if issue == "missing" else "decoder_unsupported"
        monkeypatch.setattr(videos, "_tools", lambda: (None, code))
    elif issue == "encoder":
        fake.encoders = b" A....D aac x\n V....D mpeg4 x\n"
    elif issue == "pixels":
        fake.info["streams"][0].update(width=20_000, height=10_000)
    elif issue == "space":
        monkeypatch.setattr(video_play.shutil, "disk_usage", lambda _: SimpleNamespace(free=100_000, total=1))
    elif issue == "gone":
        fake.clip.unlink()
    elif issue == "changed":
        fake.clip.write_bytes(b"y" * 4000)
        os.utime(fake.clip, (1, 1))
    else:
        fake.info["streams"].pop(0)
    expected = {
        "missing": "VIDEO_DECODER_MISSING",
        "old": "VIDEO_DECODER_UNSUPPORTED",
        "encoder": "VIDEO_ENCODER_MISSING",
        "pixels": "VIDEO_FORMAT_UNSUPPORTED",
        "space": "VIDEO_NO_SPACE",
        "gone": "VIDEO_SOURCE_UNAVAILABLE",
        "changed": "VIDEO_SOURCE_CHANGED",
        "sound-only": "VIDEO_FORMAT_UNSUPPORTED",
    }[issue]
    assert play(w, p) == {"status": "failed", "error": expected}
    folder = w.home / "thumbs" / "videos"
    assert not folder.exists() or not list(folder.iterdir())


@pytest.mark.tc("VID-PLAY-006")
def test_cancel_or_a_lost_lease_stops_the_conversion_and_removes_what_was_written(w, fake):
    p = payload(w, fake.clip)

    fake.during = lambda: setattr(w.client, "control", "cancel")
    assert play(w, p) == {"status": "cancelled"}
    folder = w.home / "thumbs" / "videos"
    assert not list(folder.iterdir())
    w.client.control = None
    fake.during = lambda: setattr(w.client, "status", "ignored")
    w.client.result = None
    w._run_task({"id": "t2", "kind": "video_play", "payload": p})
    assert w.client.result is None and not list(folder.iterdir())


@pytest.mark.tc("VID-PLAY-007")
def test_the_least_recently_watched_copies_go_first_when_the_cache_is_full(w, fake):
    folder = w.home / "thumbs" / "videos"
    folder.mkdir(parents=True)
    for n, name in enumerate("abcd"):
        f = folder / f"{name * 64}.mp4"
        f.write_bytes(b"0" * 3000)
        os.utime(f, (1000 + n, 1000 + n))
    os.utime(folder / f"{'a' * 64}.mp4", (5000, 5000))  # watched again
    (folder / "leftover.part").write_bytes(b"0" * 9000)  # of a process that is gone
    w.play_cache_bytes = 12_000
    fake.info["format"]["duration"] = "0.008"  # expected to come to about 4,000 bytes
    p = payload(w, fake.clip, 1)
    assert play(w, p)["status"] == "done"  # 5,000 bytes more than the four copies leave room for
    assert sorted(f.name[0] for f in folder.iterdir() if f != out(w, p)) == ["a", "d"]
    assert sum(f.stat().st_size for f in folder.iterdir()) <= 12_000


@pytest.mark.security
@pytest.mark.tc("VID-PLAY-008")
def test_only_the_local_task_for_this_process_names_a_file_inside_the_root(w, fake, monkeypatch):
    good = payload(w, fake.clip)
    monkeypatch.setattr(w.sb, "open_read", lambda *_: pytest.fail("a refused task opens nothing"))
    for change in (
        {"local_only": False},
        {"boot_id": "other"},
        {"rel": "../phone.mov"},
        {"rel": f"{SECRET}/../../x.mov"},
        {"rel": f"{SECRET}/phone.jpg"},
        {"root_alias": "nowhere"},
        {"key": "../../evil"},
        {"key": "0" * 64},
        {"duration_ms": -1},
    ):
        assert play(w, {**good, **change}) == {"status": "failed", "error": "VIDEO_PLAY_INVALID"}, change


@pytest.mark.tc("VID-PLAY-009")
def test_a_person_waiting_to_watch_does_not_wait_for_an_index_or_block_browsing(w, monkeypatch):
    """The quick loop hands a conversion to a thread of its own; the main loop never takes one."""
    asked = []

    def post(path, json):
        asked.append(json)
        return SimpleNamespace(status_code=204, raise_for_status=lambda: None, json=dict)

    monkeypatch.setattr(w.client, "post", post)
    w.run_once(background_downloads=True)
    assert "video_play" in asked[-1]["exclude_kinds"]
    assert "video_play" in w._quick_lease()["only_kinds"] and "browse" in w._quick_lease()["only_kinds"]
    started, release = [], video_play.threading.Event()
    monkeypatch.setattr(w, "_run_task", lambda task: (started.append(task["id"]), release.wait(5)))
    try:
        for n in range(video_play.MAX_PARALLEL):
            w._quick_task({"id": str(n), "kind": "video_play", "payload": {}})
        assert "video_play" not in w._quick_lease()["only_kinds"] and "browse" in w._quick_lease()["only_kinds"]
    finally:
        release.set()
    for t in list(w._play_threads):
        t.join(5)
    assert sorted(started) == [str(n) for n in range(video_play.MAX_PARALLEL)]
    assert "video_play" in w._quick_lease()["only_kinds"]


@pytest.mark.integration
@pytest.mark.tc("VID-021")
@pytest.mark.parametrize(
    "name, codec",
    [
        ("a.wmv", ("-c:v", "wmv2", "-c:a", "wmav2")),
        ("a.mpg", ("-c:v", "mpeg2video", "-c:a", "mp2")),
        ("a.flv", ("-c:v", "flv", "-c:a", "mp3")),
        ("a.webm", ("-c:v", "libvpx-vp9", "-deadline", "realtime", "-c:a", "libopus")),
    ],
)
def test_older_formats_are_indexed_and_played_through_the_same_guards(w, tools, name, codec):
    src = w.dir / name
    clip(tools[1], src, ["red", "blue", "green"], "320x180", *codec, seconds=1)
    entry = videos._entry(w, w.sb.resolve("photos", f"{SECRET}/{name}"), src.stat(), tools, None, None)
    assert entry["preview_issue"] is None and len(entry["frames"]) == 3
    assert entry["duration_ms"] == pytest.approx(3000, abs=300)
    p = payload(w, src, entry["duration_ms"])
    assert play(w, p)["status"] == "done"
    found, _ = streams(tools, out(w, p))
    assert found["video"]["codec_name"] == "h264" and found["audio"]["codec_name"] == "aac"
    # a playlist under the same name is still only a broken file
    src.write_bytes(b"#EXTM3U\n#EXTINF:3,\na b.mp4\n")
    entry = videos._entry(w, w.sb.resolve("photos", f"{SECRET}/{name}"), src.stat(), tools, None, None)
    assert entry["frames"] == [] and entry["preview_issue"] == "decode_failed"


@pytest.mark.tc("VID-PLAY-020")
def test_before_it_starts_the_worker_can_tell_a_copy_from_a_conversion(w, fake):
    """回歸：直接複製的影片寫「最多約 1 分 45 秒」，實際不到 1 秒。"""

    def ask(**changes):
        w.client.result = None
        w._run_task({"id": "q", "kind": "video_play_probe", "payload": {**payload(w, fake.clip), **changes}})
        return w.client.result["result"]

    heavy = ask()
    assert heavy["mode"] == "convert" and heavy["speed"] > 0
    fake.info["streams"][0].update(codec_name="h264", pix_fmt="yuv420p", width=1920, height=1080)
    same = ask()
    assert same["mode"] == "copy" and heavy["work_ms"] > same["work_ms"] == 2000  # 4K is more work than 1080p
    assert ask(rel="../x.mov") == {"error": "VIDEO_PLAY_INVALID"}
    fake.info["streams"] = []
    assert ask() == {"error": "VIDEO_UNREADABLE"}
    assert not (w.home / "thumbs" / "videos").exists()  # looking makes nothing
    assert "video_play_probe" in w._quick_lease()["only_kinds"]


BARS = {"0xC04030": (192, 64, 48), "0x30A050": (48, 160, 80), "0x3050C0": (48, 80, 192), "0xB0B0B0": (176, 176, 176)}


def hdr_clip(tool, path, transfer, size="160x240"):
    """What a phone calls HDR: four known colours at the brightness of an ordinary video, in HLG or PQ."""
    bars = "".join(f"color=c={c}:s={size}:r=10:d=1[c{i}];" for i, c in enumerate(BARS))
    chain = (
        f"{bars}[c0][c1][c2][c3]hstack=4,format=yuv444p,scale=out_color_matrix=bt709:out_range=tv,"
        "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,"
        "zscale=t=linear:npl=203,format=gbrpf32le,"
        f"zscale=p=bt2020:t={transfer}:m=bt2020nc:r=tv:npl=203,format=yuv420p10le"
    )
    tags = f"colorprim=bt2020:transfer={transfer}:colormatrix=bt2020nc"
    cmd = [tool, "-v", "error", "-y", "-filter_complex", chain, "-c:v", "libx264", "-crf", "10", "-x264-params", tags]
    subprocess.run([*cmd, str(path)], check=True, timeout=60)


def assert_true_colours(im):
    im = im.convert("RGB")
    for i, want in enumerate(BARS.values()):
        seen = im.getpixel((im.width * (2 * i + 1) // 8, im.height // 2))
        assert max(abs(a - b) for a, b in zip(seen, want, strict=True)) <= 14, (seen, want)


@pytest.mark.integration
@pytest.mark.tc("VID-PLAY-022")
@pytest.mark.parametrize("transfer", ["arib-std-b67", "smpte2084"])
def test_an_hdr_clip_keeps_its_colours_when_it_plays(w, tools, transfer):
    """回歸：Edge／WebView2 量到灰階 176 顯示成 126，整體暗了三分之一。"""
    src = w.dir / "phone.mov"
    hdr_clip(tools[1], src, transfer)
    p = payload(w, src, 1000)
    assert play(w, p)["status"] == "done"
    v = streams(tools, out(w, p))[0]["video"]
    assert (v["pix_fmt"], v["color_transfer"], v["color_primaries"], v["color_space"]) == ("yuv420p", *["bt709"] * 3)
    picture = w.home / "seen.png"
    subprocess.run([tools[1], "-v", "error", "-y", "-i", str(out(w, p)), "-frames:v", "1", str(picture)], check=True)
    with Image.open(picture) as im:
        assert_true_colours(im)


@pytest.mark.integration
@pytest.mark.tc("VID-IDX-009")
@pytest.mark.parametrize("transfer", ["arib-std-b67", "smpte2084"])
def test_the_stills_of_an_hdr_clip_are_not_washed_out(w, tools, transfer):
    """回歸：縮圖與搜尋用的影格把紅色 (192,64,48) 存成 (138,73,51)。"""
    src = w.dir / "phone.mov"
    hdr_clip(tools[1], src, transfer, "342x574")  # scaled to an odd height
    found = videos._extract(w, w.sb.resolve("photos", f"{SECRET}/phone.mov"), src.stat(), tools)
    assert found["preview_issue"] is None and found["frames"]
    with Image.open(videos._thumb(w, found["frames"][0]["hash"])) as im:
        assert im.height % 2 == 1
        assert_true_colours(im)


@pytest.mark.tc("VID-PLAY-023")
def test_a_decoder_without_the_colour_filters_still_plays_hdr(w, fake):
    """The distribution's ffmpeg may lack zscale: then as before, and never a failure."""
    fake.info["streams"][0]["color_transfer"] = "arib-std-b67"
    p = payload(w, fake.clip)
    assert play(w, p)["status"] == "done"
    assert "tonemap" not in fake.calls[-1][fake.calls[-1].index("-vf") + 1]
    fake.encoders += b" ... zscale V->V x\n .S. tonemap V->V x\n"
    assert play(w, p)["status"] == "done"
    assert "tonemap" in fake.calls[-1][fake.calls[-1].index("-vf") + 1]
    # HDR in a stream that would otherwise be copied as it is
    fake.info["streams"][0].update(codec_name="h264", pix_fmt="yuv420p", width=1920, height=1080)
    assert play(w, p)["mode"] == "convert"
    fake.info["streams"][0]["color_transfer"] = "bt709"
    assert play(w, p)["mode"] == "copy"


@pytest.mark.integration
@pytest.mark.tc("VID-PREP-012")
@pytest.mark.parametrize("indexed", ["now", "before the colours were mapped"])
def test_an_hdr_clip_can_be_copied_and_a_changed_picture_still_cannot(w, tools, indexed):
    """回歸：複製前重算影格雜湊時沒有同樣轉換顏色，每支 HDR 影片都被當成已變更。"""
    src = w.dir / "phone.mov"
    hdr_clip(tools[1], src, "arib-std-b67")
    path, st = w.sb.resolve("photos", f"{SECRET}/phone.mov"), src.stat()
    frame = videos._extract(w, path, st, tools)["frames"][0]
    if indexed != "now":
        with src.open("rb") as f:
            old = videos._still(f, tools[1], videos._input(path), frame["at_ms"])
        assert blake3.blake3(old).hexdigest() != frame["hash"]
        frame = {**frame, "hash": blake3.blake3(old).hexdigest()}

    def prepare(frame_hash):
        p = payload(w, src)
        item = {k: p[k] for k in ("video_id", "root_alias", "sub_path", "rel", "size_bytes", "modified_at")}
        item |= {"file_identity": p["file_identity"], "generation": "g"}
        item |= {"at_ms": frame["at_ms"], "frame_hash": frame_hash}
        request = {"video_copy": True, "local_only": True, "boot_id": w.boot_id, "items": [item]}
        w._run_task({"id": "prep", "kind": "video_copy_prepare", "payload": request})
        return w.client.result["result"]

    good = prepare(frame["hash"])
    assert good["status"] == "done" and good["items"][0]["frame_hash"] == frame["hash"]
    assert prepare("0" * 64) == {"status": "failed", "error": "VIDEO_SOURCE_CHANGED"}
