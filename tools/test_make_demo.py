"""Demo safety and reproducibility. All output lives in pytest's private temporary directory."""

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from opagent_worker.scanner import read_meta
from PIL import Image, ImageChops, ImageStat

from tools import make_demo as demo

pytestmark = pytest.mark.unit


@pytest.mark.tc("DEMO-001")
@pytest.mark.parametrize("kind", ["file", "directory", "populated"])
def test_existing_target_is_always_rejected(tmp_path, kind):
    target = tmp_path / "preserve"
    if kind == "file":
        target.write_bytes(b"unchanged")
    else:
        target.mkdir()
        if kind == "populated":
            (target / "sentinel").write_bytes(b"unchanged")
    with pytest.raises(FileExistsError):
        demo.make_demo(target, videos="off")
    if kind == "file":
        assert target.read_bytes() == b"unchanged"
    elif kind == "populated":
        assert list(target.iterdir()) == [target / "sentinel"]
        assert (target / "sentinel").read_bytes() == b"unchanged"
    else:
        assert not list(target.iterdir())


@pytest.mark.tc("DEMO-001")
def test_never_overwrite_an_output_even_if_it_appears_during_generation(tmp_path, monkeypatch):
    new = tmp_path / "new"
    sentinel = new / "Library" / "01-coastal-train.jpg"
    real_mkdir = Path.mkdir

    def racing_mkdir(path, *a, **kw):
        result = real_mkdir(path, *a, **kw)
        if path == new / "Library":
            sentinel.write_bytes(b"someone else's file")
        return result

    monkeypatch.setattr(Path, "mkdir", racing_mkdir)
    with pytest.raises(FileExistsError):
        demo.make_demo(new, videos="off")
    assert sentinel.read_bytes() == b"someone else's file"


@pytest.mark.tc("DEMO-002")
def test_twelve_distinct_cells_keep_composition_and_fixed_capture_dates(tmp_path, monkeypatch):
    new = tmp_path / "合成教學"
    monkeypatch.setattr(demo, "_tools", lambda: pytest.fail("photo-only mode must not probe external tools"))
    with monkeypatch.context() as quiet:
        quiet.setattr(Path, "rglob", lambda *args: pytest.fail("do not scan a library"))
        demo.make_demo(new, videos="off")
    crops = sorted((new / "Library").glob("*.jpg"))
    assert len(crops) == 12
    assert [p.name for p in crops][::6] == ["01-coastal-train.jpg", "07-window-cat.jpg"]
    assert not list((new / "Sorted").iterdir())
    assert not list((new / "Library").rglob("*.mp4"))
    data = json.loads((new / "demo.json").read_text(encoding="utf-8"))
    assert data["video_status"] == "off" and len(data["photos"]) == 12
    assert str(tmp_path) not in str(data)
    with Image.open(demo.ATLAS) as atlas:
        for i, path in enumerate(crops):
            x, y = (i % 4) * 362, (i // 4) * 362
            expected = atlas.crop((x, y, x + 362, y + 362))
            with Image.open(path) as image:
                assert image.size == (362, 362) and image.format == "JPEG"
                assert max(ImageStat.Stat(ImageChops.difference(image, expected)).rms) < 8
                assert not image.getexif().get_ifd(0x8825)
            mtime = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
            meta = read_meta(path, mtime, UTC)
            assert meta.date_source == "exif_offset" and meta.taken_at == mtime
            assert mtime.strftime("%Y-%m") == ("2025-04", "2025-08", "2025-12")[i // 4]


@pytest.mark.tc("DEMO-002")
def test_unexpected_atlas_bytes_stop_before_creating_destination(tmp_path, monkeypatch):
    fixture = tmp_path / "invalid.webp"
    fixture.write_bytes(b"not the repository fixture")
    monkeypatch.setattr(demo, "ATLAS", fixture)
    with pytest.raises(ValueError):
        demo.make_demo(tmp_path / "new", videos="off")
    assert not (tmp_path / "new").exists()


@pytest.mark.tc("DEMO-003")
@pytest.mark.parametrize("issue", ["decoder_missing", "decoder_unsupported"])
def test_optional_decoder_fallback_has_no_incomplete_movies(tmp_path, monkeypatch, issue):
    monkeypatch.setattr(demo, "_tools", lambda: (None, issue))
    with pytest.raises(RuntimeError, match=issue):
        demo.make_demo(tmp_path / "required", videos="on")
    assert not (tmp_path / "required").exists()
    new = tmp_path / "optional"
    report = demo.make_demo(new, videos="auto")
    assert report["video_status"] == issue and report["videos"] == []
    assert len(list((new / "Library").glob("*.jpg"))) == 12
    assert not list(new.rglob("*.mp4"))


@pytest.mark.tc("DEMO-003")
def test_encoder_failure_leaves_no_partial_set(tmp_path, monkeypatch):
    monkeypatch.setattr(demo, "_tools", lambda: (("ffprobe", "ffmpeg"), None))
    once = [b"first clip"]

    def fail(*args):
        if once:
            return once.pop()
        raise OSError("synthetic encoding error")

    monkeypatch.setattr(demo, "_encode", fail)
    new = tmp_path / "optional"
    report = demo.make_demo(new, videos="auto")
    assert report["video_status"] == "encode_failed" and report["videos"] == []
    assert not list(new.rglob("*.mp4"))
    with pytest.raises(RuntimeError, match="encode_failed"):
        demo.make_demo(tmp_path / "required", videos="on")
    assert not (tmp_path / "required").exists()


@pytest.mark.tc("DEMO-004")
def test_video_input_is_only_bundled_frames_and_known_colours(tmp_path, monkeypatch):
    monkeypatch.setattr(demo, "_tools", lambda: (("ffprobe", "ffmpeg"), None))
    delivered = []
    created = []

    def encode(frames, tools, stamp=None):
        assert tools == ("ffprobe", "ffmpeg")
        delivered.append(frames)
        created.append(stamp)
        return b"synthetic" + bytes([len(delivered)])

    monkeypatch.setattr(demo, "_encode", encode)
    new = tmp_path / "scenario"
    report = demo.make_demo(new, videos="on")
    assert report["video_status"] == "ready"
    assert len(report["videos"]) == len(delivered) == 3
    assert len(list((new / "Library" / "Clips").glob("*.mp4"))) == 3
    with Image.open(demo.ATLAS) as atlas:
        for frames, cells in zip(delivered[:2], ((4, 6, 7), (2, 0, 9)), strict=True):
            assert len(frames) == 3
            for frame, i in zip(frames, cells, strict=True):
                x, y = (i % 4) * 362, (i // 4) * 362
                assert frame == atlas.crop((x, y, x + 362, y + 362)).tobytes()
    assert delivered[2] is None
    for entry in report["videos"]:
        assert entry["duration_ms"] == 6000 and entry["samples_ms"] == [600, 3000, 5400]
        assert (new / entry["file"]).is_file()
    assert report["videos"][0]["subjects"][1] == "window-cat"
    assert report["videos"][1]["subjects"][1] == "coastal-train"
    assert created == ["2024-04-12T12:00:00Z", "2024-08-12T12:00:00Z", None]
    assert [entry["created_at"] for entry in report["videos"]] == created
    assert [entry["modified_at"][:7] for entry in report["videos"]] == ["2025-04", "2025-08", "2025-12"]


@pytest.mark.tc("DEMO-011")
def test_only_the_showcase_replaces_the_decoder_colour_chart_with_scenes(tmp_path, monkeypatch):
    monkeypatch.setattr(demo, "_tools", lambda: (("ffprobe", "ffmpeg"), None))
    delivered = []

    def encode(frames, tools, created):
        delivered.append(frames)
        return b"clip-" + bytes([len(delivered)])

    monkeypatch.setattr(demo, "_encode", encode)
    report = demo.make_demo(tmp_path / "demo", videos="on", showcase=True)
    assert report["videos"][2]["subjects"] == ["red-car", "forest-trail", "cherry-blossom"]
    assert all(frames and len(frames) == 3 for frames in delivered)
    assert len({frame for clip in delivered for frame in clip}) == 9
