"""A copy of a local video that a browser can play, in the derived cache (ADR-0089).

The original is read through the same guarded descriptor as the index uses and is never written. Streams that already
fit are copied; anything else becomes H.264 + AAC of at most 1080p. The finished file appears in one step.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import stat
import subprocess
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, BinaryIO

from opagent_core.video import FORMATS, MAX_VIDEO_MS, PLAY_DIR, play_key, play_work
from opagent_fs.safepath import PathViolation, RootNotAllowed, RootUnavailable, check_rel

from . import videos
from .video_lease import Lease

if TYPE_CHECKING:
    from .agent import WorkerAgent

MAX_PARALLEL = 2  # someone who opens a second clip does not wait for the first, long one
CACHE_BYTES = 10 * 1024**3
RESERVE_BYTES = 1024**3  # left free for the rest of the computer
STALL_S = 60.0  # no picture for this long: the decoder hangs
MAX_SECONDS = 4 * 3600.0
VIDEO_BPS, AUDIO_BPS = 8_000_000, 160_000
# In this order: quality first, then what the operating system brings along.
ENCODERS: dict[str, tuple[str, ...]] = {
    "libx264": ("-preset", "veryfast", "-crf", "21", "-maxrate", str(VIDEO_BPS), "-bufsize", str(2 * VIDEO_BPS)),
    "h264_videotoolbox": ("-b:v", str(VIDEO_BPS)),
    "h264_mf": ("-b:v", str(VIDEO_BPS)),
    "libopenh264": ("-b:v", str(VIDEO_BPS)),
}
DIGEST = re.compile("[0-9a-f]{64}")
# The longer side at most 1920 and the shorter at most 1080, whichever way the picture stands. Never larger.
SCALE = (
    "scale='if(gte(iw,ih),min(1920,iw),min(1080,iw))':'if(gte(iw,ih),min(1080,ih),min(1920,ih))'"
    ":force_original_aspect_ratio=decrease:force_divisible_by=2"
)


class _Problem(Exception):
    pass


class _Stopped(Exception):
    pass


def folder(agent: WorkerAgent) -> Path:
    path = agent.home.resolve() / "thumbs" / PLAY_DIR
    path.mkdir(parents=True, exist_ok=True)
    if path.resolve() != path:
        raise _Problem("VIDEO_PLAY_FAILED")
    return path


def _checked(agent: WorkerAgent, p: dict[str, Any]) -> None:
    try:
        alias, rel, sub, duration = p["root_alias"], p["rel"], p["sub_path"], p["duration_ms"]
        identity = p["file_identity"]
        ok = (
            not agent.remote
            and p["local_only"] is True
            and p["boot_id"] == agent.boot_id
            and all(isinstance(s, str) for s in (alias, rel, sub, p["modified_at"], p["key"]))
            and alias in agent.sb.roots
            and "/".join(check_rel(rel, alias)) == rel
            and "/".join(check_rel(sub, alias)) == sub
            and (not sub or rel.startswith(sub + "/"))
            and rel.lower().endswith(tuple(FORMATS))
            and type(p["size_bytes"]) is int
            and (duration is None or (type(duration) is int and 0 < duration <= MAX_VIDEO_MS))
            and (identity is None or (isinstance(identity, str) and DIGEST.fullmatch(identity)))
            and p["key"] == play_key(alias, rel, p["size_bytes"], p["modified_at"], identity)
            and datetime.fromisoformat(p["modified_at"]).tzinfo is not None
        )
    except (KeyError, TypeError, ValueError, PathViolation):
        ok = False
    if not ok:
        raise _Problem("VIDEO_PLAY_INVALID")


def _same(p: dict[str, Any], st: os.stat_result) -> None:
    if (
        not stat.S_ISREG(st.st_mode)
        or st.st_size != p["size_bytes"]
        or datetime.fromtimestamp(st.st_mtime, UTC) != datetime.fromisoformat(p["modified_at"])
        or (p["file_identity"] is not None and videos.file_identity(st) != p["file_identity"])
    ):
        raise _Problem("VIDEO_SOURCE_CHANGED")


def _probe(tool: str, args: list[str], stream: BinaryIO) -> tuple[dict[str, Any], dict[str, Any] | None, int | None]:
    entries = "stream=codec_type,codec_name,pix_fmt,width,height,field_order,duration,color_transfer"
    entries += ":stream_disposition=attached_pic:format=duration"
    data = videos._run([tool, *args, "-show_entries", entries, "-of", "json", "fd:"], stream)
    info = json.loads(data) if data else {}
    tracks = info.get("streams") or []
    if not tracks:
        raise _Problem("VIDEO_UNREADABLE")
    pictures = [
        t for t in tracks if t.get("codec_type") == "video" and not (t.get("disposition") or {}).get("attached_pic")
    ]
    if not pictures:
        raise _Problem("VIDEO_FORMAT_UNSUPPORTED")
    picture = pictures[0]
    if not 0 < int(picture.get("width") or 0) * int(picture.get("height") or 0) <= videos.MAX_PIXELS:
        raise _Problem("VIDEO_FORMAT_UNSUPPORTED")
    length = None
    for value in (picture.get("duration"), (info.get("format") or {}).get("duration")):
        if value not in (None, "N/A") and 0 < float(value) * 1000 <= MAX_VIDEO_MS:
            length = max(1, round(1000 * float(value)))
            break
    return picture, next((t for t in tracks if t.get("codec_type") == "audio"), None), length


def _fits(picture: dict[str, Any], fmt: str) -> bool:
    """What every WebView plays as it is. AVI has no presentation times for reordered pictures: converted."""
    short, long = sorted((int(picture["width"]), int(picture["height"])))
    return (
        fmt != "avi"
        and picture.get("codec_name") == "h264"
        and picture.get("pix_fmt") in ("yuv420p", "yuvj420p")
        and picture.get("field_order") in (None, "unknown", "progressive")
        and long <= 1920
        and short <= 1088
    )


def _encoder(tool: str) -> str:
    names = {
        line.split()[1] for line in videos._run([tool, "-hide_banner", "-encoders"]).splitlines() if b" " in line[1:]
    }
    for name in ENCODERS:
        if name.encode() in names:
            return name
    raise _Problem("VIDEO_ENCODER_MISSING")


def _command(tool: str, args: list[str], target: Path, limit: int, video: list[str], audio: list[str]) -> list[str]:
    return [
        *(tool, "-nostdin", *args, "-i", "fd:", "-map", "0:V:0", "-map", "0:a:0?"),
        *("-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn", *video, *audio),
        *("-movflags", "+faststart", "-fs", str(limit), "-progress", "pipe:1", "-nostats", "-f", "mp4", "-y"),
        str(target),
    ]


def _convert(cmd: list[str], stream: BinaryIO, target: Path, on_time: Callable[[int], None], clock: Any) -> int:
    """Run to the end, telling where the picture is. ``on_time`` raises to stop; a decoder that hangs is stopped."""
    stream.seek(0)
    with subprocess.Popen(
        cmd,
        stdin=stream,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=videos.child_env(),
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ) as process:
        at = [0]

        def listen() -> None:
            assert process.stdout is not None
            for line in process.stdout:
                name, _, value = line.strip().partition(b"=")
                if name == b"out_time_us" and value.isdigit():
                    at[0] = int(value) // 1000

        ear = threading.Thread(target=listen, daemon=True)
        ear.start()
        started = moved = clock.monotonic()
        last: tuple[int, int] = (0, 0)
        try:
            while True:
                try:
                    return process.wait(0.1)
                except subprocess.TimeoutExpired:
                    pass
                on_time(at[0])
                now = clock.monotonic()
                seen = at[0], target.stat().st_size if target.exists() else 0
                if seen != last:
                    last, moved = seen, now
                if now - moved > STALL_S or now - started > MAX_SECONDS:
                    raise _Problem("VIDEO_PLAY_TIMEOUT")
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            ear.join(5)


def _make_room(where: Path, limit: int, need: int, keep: Path) -> None:
    """The least recently watched first (the API marks a watched copy with its time). One that is being played cannot
    be removed on Windows, and stays."""
    seen = []
    for f in where.glob("*.mp4"):
        try:
            st = f.stat()
        except OSError:
            continue
        if f != keep:
            seen.append((st.st_mtime, f, st.st_size))
    total = sum(size for *_, size in seen)
    for _, f, size in sorted(seen):
        if total + need <= limit and shutil.disk_usage(where).free >= need + RESERVE_BYTES:
            break
        try:
            f.unlink()
        except OSError:
            continue
        total -= size
    if shutil.disk_usage(where).free < need + RESERVE_BYTES:
        raise _Problem("VIDEO_NO_SPACE")


def _leftovers(agent: WorkerAgent, where: Path) -> None:
    for f in where.glob("*.part"):
        if f.name.split(".")[0] not in agent.playing:
            f.unlink(missing_ok=True)


def _looked(
    agent: WorkerAgent, p: dict[str, Any], tools: tuple[str, str], args: list[str], stream: BinaryIO, path: Any
) -> Any:
    """(sound track, length, fits as it is, ms of work, the filters for HDR)"""
    picture, sound, length = _probe(tools[0], args, stream)
    sdr = videos.to_sdr(tools[1], picture.get("color_transfer"), "m=bt709:r=tv")
    length = length or p["duration_ms"]
    as_is = (
        not sdr and _fits(picture, FORMATS[path.real.suffix.lower()]) and p["size_bytes"] <= agent.play_cache_bytes // 2
    )
    work = play_work(length or 60_000, int(picture["width"]), int(picture["height"]))
    return sound, length, as_is, work * 2 if sdr else work, sdr  # measured: twice as long


def probe(agent: WorkerAgent, p: dict[str, Any]) -> dict[str, Any]:
    """Asked before anything starts: a copy or a conversion, and how much work (VID-PLAY-020). Makes nothing."""
    try:
        _checked(agent, p)
        tools, _ = videos._tools()
        if tools is None:
            raise _Problem("VIDEO_DECODER_MISSING")
        path = agent.sb.resolve(p["root_alias"], p["rel"])
        with agent.sb.open_read(path) as stream:
            _same(p, os.fstat(stream.fileno()))
            _, _, as_is, work, _ = _looked(agent, p, tools, videos._input(path), stream, path)
        # until this computer has shown its own: measured 11 to 14 times real time with 24 threads
        speed = max(3000, min(12_000, 500 * (os.cpu_count() or 2)))
        return {"mode": "copy" if as_is else "convert", "work_ms": max(1, work), "speed": speed}
    except _Problem as problem:
        return {"error": str(problem)}
    except (OSError, ValueError, OverflowError, PathViolation, RootUnavailable, subprocess.SubprocessError):
        return {"error": "VIDEO_PLAY_FAILED"}


def _make(agent: WorkerAgent, p: dict[str, Any], lease: Lease) -> dict[str, Any]:
    tools, issue = videos._tools()
    if tools is None:
        raise _Problem("VIDEO_DECODER_MISSING" if issue == "decoder_missing" else "VIDEO_DECODER_UNSUPPORTED")
    path = agent.sb.resolve(p["root_alias"], p["rel"])
    _same(p, path.real.stat(follow_symlinks=False))
    where = folder(agent)
    _leftovers(agent, where)
    final, part = where / f"{p['key']}.mp4", where / f"{p['key']}.part"
    limit = agent.play_cache_bytes
    args = videos._input(path)
    try:
        with agent.sb.open_read(path) as stream:
            _same(p, os.fstat(stream.fileno()))
            sound, length, as_is, work, sdr = _looked(agent, p, tools, args, stream, path)
            video, need = ["-c:v", "copy"], p["size_bytes"]
            if not as_is:
                name = _encoder(tools[1])
                video = ["-vf", "yadif=deint=interlaced," + SCALE + sdr, "-fpsmax", "60", "-c:v", name, *ENCODERS[name]]
                video += ["-pix_fmt", "yuv420p", "-force_key_frames", "expr:gte(t,n_forced*2)"]
                # half of the highest rate: what clips come to in practice. The free space is looked at again at the end
                need = min(limit, (length or 60_000) * (VIDEO_BPS // 2 + AUDIO_BPS) // 8000)
                # one thread is the index's share, in the background; here a person is waiting
                args[args.index("-threads") + 1] = str(max(1, min(8, (os.cpu_count() or 2) // MAX_PARALLEL)))
            keep_sound = sound is not None and sound.get("codec_name") == "aac"
            audio = ["-c:a", "copy"] if keep_sound else ["-c:a", "aac", "-b:a", str(AUDIO_BPS), "-ac", "2"]
            _make_room(where, limit, need, final)
            state: dict[str, Any] = {"done": 0, "total": length, "unit": "ms", "mode": "copy" if as_is else "convert"}
            told = [agent.clock.monotonic()]
            lease.poll(state)

            def on_time(ms: int, last: bool = False) -> None:
                lease.check()
                now = agent.clock.monotonic()
                if last or now - told[0] >= 0.5 or (ms and not state["done"]):  # the first movement is told at once
                    told[0] = now
                    state["done"] = max(state["done"], min(ms, length) if length else ms)
                    lease.poll(state)
                if lease.control or agent.play_stop.is_set():
                    raise _Stopped("paused" if lease.control == "pause" else "cancelled")

            cmd = _command(tools[1], args, part, limit, video, audio)
            code = _convert(cmd, stream, part, on_time, agent.clock)
            made = part.stat().st_size if part.exists() else 0
            if code or made < 1000:
                raise _Problem(
                    "VIDEO_NO_SPACE" if shutil.disk_usage(where).free < RESERVE_BYTES // 8 else "VIDEO_UNREADABLE"
                )
            if made >= limit - 1_000_000 and made > limit // 2:
                raise _Problem("VIDEO_TOO_LONG")
            _same(p, os.fstat(stream.fileno()))
            on_time(length or state["done"], last=True)
        part.replace(final)
        _make_room(where, limit, made, final)
        return {"status": "done", "mode": state["mode"], "size_bytes": made, "work_ms": max(1, work)}
    finally:
        part.unlink(missing_ok=True)


def play(agent: WorkerAgent, p: dict[str, Any], task_id: str) -> dict[str, Any]:
    try:
        _checked(agent, p)
        with Lease(agent, task_id).running() as lease:
            agent.playing.add(p["key"])
            try:
                return _make(agent, p, lease)
            finally:
                agent.playing.discard(p["key"])
    except _Stopped as signal:
        return {"status": str(signal)}
    except _Problem as problem:
        return {"status": "failed", "error": str(problem)}
    except (FileNotFoundError, PermissionError, PathViolation, RootNotAllowed, RootUnavailable):
        return {"status": "failed", "error": "VIDEO_SOURCE_UNAVAILABLE"}
    except subprocess.TimeoutExpired:
        return {"status": "failed", "error": "VIDEO_PLAY_TIMEOUT"}
    except (OSError, ValueError, OverflowError, subprocess.SubprocessError):
        return {"status": "failed", "error": "VIDEO_PLAY_FAILED"}
