"""Create a new, disposable OpenPhotoAgent sample library from the bundled contact sheet."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import subprocess
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, BinaryIO, cast

from PIL import Image

ATLAS = Path(__file__).resolve().parents[1] / "apps/web/src/features/onboarding/travel.webp"
ATLAS_SHA256 = "ae021f75e649f185aef30308611c09485372712dbbe88cc1119b3559d53fc2f3"
CELL = 362
SUBJECTS = (
    "coastal-train",
    "orange-grove",
    "surf",
    "red-car",
    "coffee",
    "mountain-sunrise",
    "window-cat",
    "lanterns",
    "cherry-blossom",
    "sailboat",
    "noodles",
    "forest-trail",
)
Clip = tuple[str, tuple[int, int, int] | None, str | None]
CLIPS: tuple[Clip, ...] = (
    ("Morning", (4, 6, 7), "2024-04-12T12:00:00Z"),
    ("Coast", (2, 0, 9), "2024-08-12T12:00:00Z"),
    ("Colours", None, None),
)
SHOWCASE: tuple[Clip, ...] = (*CLIPS[:2], ("Colours", (3, 11, 8), None))
SAMPLES = [600, 3000, 5400]


def _tiles() -> list[bytes]:
    # No input path or directory walking. Copy RGB pixels only, never the fixture's metadata.
    if ATLAS.is_symlink() or not ATLAS.is_file() or ATLAS.stat().st_size > 2_000_000:
        raise ValueError("Missing or invalid bundled travel fixture")
    raw = ATLAS.read_bytes()
    if hashlib.sha256(raw).hexdigest() != ATLAS_SHA256:
        raise ValueError("Unexpected bundled travel fixture")
    with Image.open(io.BytesIO(raw), formats=["WEBP"]) as atlas:
        if atlas.size != (CELL * 4, CELL * 3) or atlas.mode != "RGB":
            raise ValueError("Expected the bundled 4 x 3 contact sheet")
        return [
            atlas.crop((x, y, x + CELL, y + CELL)).tobytes()
            for y in range(0, atlas.height, CELL)
            for x in range(0, atlas.width, CELL)
        ]


def _jpeg(pixels: bytes, taken: datetime) -> bytes:
    exif = Image.Exif()
    exif[0x8769] = {0x9003: taken.strftime("%Y:%m:%d %H:%M:%S"), 0x9011: "+00:00"}
    with Image.frombytes("RGB", (CELL, CELL), pixels) as image, io.BytesIO() as buf:
        image.save(buf, "JPEG", quality=95, subsampling=0, exif=exif)
        return buf.getvalue()


def _tools() -> tuple[tuple[str, str] | None, str | None]:
    from opagent_worker.videos import _tools as find_tools

    return find_tools()


def _encode(frames: tuple[bytes, ...] | None, tools: tuple[str, str], created: str | None) -> bytes:
    """Only known raw RGB cells or a fixed colour chart. No user paths are passed to external programs."""
    from opagent_worker.videos import _duration, _still

    probe, ffmpeg = tools
    if frames:
        data = b"".join(frames)
        inputs = [
            "-protocol_whitelist",
            "pipe",
            "-f",
            "rawvideo",
            "-pixel_format",
            "rgb24",
            "-video_size",
            f"{CELL}x{CELL}",
            "-framerate",
            "1/2",
            "-i",
            "pipe:0",
        ]
    else:
        data = b""
        inputs = [
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=362x362:r=10:d=2[r];color=c=lime:s=362x362:r=10:d=2[g];"
            "color=c=blue:s=362x362:r=10:d=2[b];[r][g][b]concat=n=3:v=1:a=0",
        ]
    cmd = [
        ffmpeg,
        "-nostdin",
        "-hide_banner",
        "-v",
        "error",
        "-n",
        "-filter_threads",
        "1",
        *inputs,
        *(["-metadata", f"creation_time={created}"] if created else []),
        "-an",
        "-vf",
        "fps=10",
        "-threads",
        "1",
        "-frames:v",
        "60",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "mpeg4",
        "-q:v",
        "3",
        "-f",
        "mp4",
        "-fd",
        "1",
        "fd:",
    ]
    args = [
        "-v",
        "error",
        "-threads",
        "1",
        "-protocol_whitelist",
        "fd",
        "-f",
        "mov",
        "-enable_drefs",
        "0",
        "-use_absolute_path",
        "0",
    ]
    with tempfile.TemporaryFile() as stream:
        subprocess.run(
            cmd,
            input=data,
            stdout=stream,
            stderr=subprocess.PIPE,
            timeout=30,
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            env={k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG") if k in os.environ},
        )
        # On Windows TemporaryFile is a transparent wrapper around a binary file.
        binary = cast(BinaryIO, stream)
        metadata: dict[str, str] = {}
        if _duration(binary, probe, args, metadata, datetime.now(UTC)) != 6000:
            raise ValueError("Expected a six-second sample")
        expected = datetime.fromisoformat(created).isoformat() if created else None
        if metadata.get("created_at") != expected:
            raise ValueError("Unexpected creation timestamp")
        previews = {_still(binary, ffmpeg, args, at) for at in SAMPLES}
        if b"" in previews or len(previews) != 3:
            raise ValueError("Expected three distinct decodable samples")
        stream.seek(0)
        return stream.read()


def _movies(tiles: list[bytes], mode: str, clips: tuple[Clip, ...]) -> tuple[str, list[bytes]]:
    if mode == "off":
        return "off", []
    tools, issue = _tools()
    if tools:
        try:
            return "ready", [
                _encode(tuple(tiles[i] for i in cells) if cells else None, tools, created)
                for _, cells, created in clips
            ]
        except (OSError, ValueError, subprocess.SubprocessError) as e:
            if mode == "on":
                raise RuntimeError("encode_failed") from e
            return "encode_failed", []
    if mode == "on":
        raise RuntimeError(issue or "decoder_missing")
    return issue or "decoder_missing", []


def _write(path: Path, data: bytes, taken: datetime | None = None) -> None:
    if path.parent.is_symlink() or path.parent.is_junction():
        raise FileExistsError("Unexpected linked directory")
    with path.open("xb") as f:
        f.write(data)
        if taken:
            f.flush()
            timestamp = taken.timestamp()
            if os.utime in os.supports_fd:
                os.utime(f.fileno(), (timestamp, timestamp))
            elif os.name == "nt":
                # CPython on Windows cannot pass a file descriptor to utime. Keep using the exclusive handle
                # so that a replaced path cannot point this metadata update at a different file.
                import ctypes
                import msvcrt
                from ctypes import wintypes

                set_time = ctypes.WinDLL("kernel32", use_last_error=True).SetFileTime
                set_time.argtypes = [wintypes.HANDLE, *([ctypes.POINTER(wintypes.FILETIME)] * 3)]
                set_time.restype = wintypes.BOOL
                ticks = (int(timestamp) + 11_644_473_600) * 10_000_000
                ft = wintypes.FILETIME(ticks & 0xFFFFFFFF, ticks >> 32)
                if not set_time(msvcrt.get_osfhandle(f.fileno()), None, None, ctypes.byref(ft)):
                    raise ctypes.WinError(ctypes.get_last_error())
            else:
                if not os.path.samestat(path.lstat(), os.fstat(f.fileno())):
                    raise FileExistsError("Output changed while being created")
                os.utime(path, (timestamp, timestamp), follow_symlinks=False)


def make_demo(destination: Path, videos: str = "auto", *, showcase: bool = False) -> dict[str, Any]:
    if videos not in ("auto", "on", "off"):
        raise ValueError("Expected auto, on or off")
    if destination.is_symlink() or destination.exists() or destination.is_junction():
        raise FileExistsError("Choose a new directory name. No existing path will be reused.")
    if not destination.parent.is_dir():
        raise FileNotFoundError("Create the parent directory first.")
    tiles = _tiles()
    specs = SHOWCASE if showcase else CLIPS
    status, movies = _movies(tiles, videos, specs)
    # mkdir and every write are exclusive. A race can leave a partial demo, never an overwritten file.
    destination.mkdir(mode=0o700)
    library = destination / "Library"
    library.mkdir()
    (destination / "Sorted").mkdir()
    photos = []
    for i, (name, pixels) in enumerate(zip(SUBJECTS, tiles, strict=True)):
        taken = datetime(2025, 4 + 4 * (i // 4), 12, 9 + i % 4, tzinfo=UTC)
        rel = f"Library/{i + 1:02d}-{name}.jpg"
        _write(destination / rel, _jpeg(pixels, taken), taken)
        photos.append({"file": rel, "captured_at": taken.isoformat()})
    clips = []
    if movies:
        (library / "Clips").mkdir()
        for i, ((name, cells, created), data) in enumerate(zip(specs, movies, strict=True)):
            rel = f"Library/Clips/{name}.mp4"
            modified = datetime(2025, 4 + 4 * i, 12, 12, tzinfo=UTC)
            _write(destination / rel, data, modified)
            subjects = [SUBJECTS[j] for j in cells] if cells else ["red", "green", "blue"]
            clips.append(
                {
                    "file": rel,
                    "created_at": created,
                    "modified_at": modified.isoformat(),
                    "duration_ms": 6000,
                    "samples_ms": SAMPLES,
                    "subjects": subjects,
                }
            )
    report = {"format": "opagent.demo/1", "synthetic": True, "photos": photos, "videos": clips, "video_status": status}
    _write(destination / "demo.json", (json.dumps(report, indent=2) + "\n").encode())
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="A new directory. Existing paths are never reused.")
    parser.add_argument("--videos", choices=("auto", "on", "off"), default="auto")
    args = parser.parse_args()
    try:
        report = make_demo(args.destination, args.videos)
    except (OSError, ValueError, RuntimeError) as e:
        parser.exit(1, f"Cannot create the sample library: {e}\n")
    print(
        f"DEMO-OK   photos={len(report['photos'])}   videos={len(report['videos'])}   video_status={report['video_status']}"
    )
    print("Import   ", args.destination / "Library")
    print("Copy to  ", args.destination / "Sorted")
    print("Guide     docs/testing/quick-demo.md")


if __name__ == "__main__":
    main()
