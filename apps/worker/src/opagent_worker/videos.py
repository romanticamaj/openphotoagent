"""Local video index (ADR-0059). The decoder receives only a sandbox-opened, seekable input fd.

Video indexing never sends movies to the photo scanner, face pipeline, remote worker or output executor.
A separate local action prepares selected copies for human review (ADR-0079).
A decoder or embedding failure costs only the corresponding layer of search.
"""

from __future__ import annotations

import asyncio
import io
import json
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, BinaryIO

import blake3
from opagent_core.config_hash import cache_key, config_hash
from opagent_core.video import FORMATS, MAX_SAMPLES, PAGE_SIZE, creation_time
from opagent_fs.safepath import PathViolation, SafePath
from opagent_inference.types import BatchRequest, ImageInput, LoadOptions
from PIL import Image

from .remote import EgressDenied
from .scanner import _walk

if TYPE_CHECKING:
    from .agent import WorkerAgent

MAX_PIXELS = 16_777_216
SIDE = 512
EMBED_CONFIG = config_hash({"task_type": "embed", "preprocess": {"video_frame": 1, "side": SIDE}})
FRAME_LIMIT = 48
MAX_DECODE_SECONDS = 40.0
SAMPLES = ((20_000, 3), (60_000, 5), (300_000, 13), (1_800_000, 21))  # clip length in ms -> frames
# What one video takes, in seconds: priors for the estimate, measured on the reference computer and rounded up
OPEN_S, STILL_S, EMBED_S, KNOWN_S = 0.1, 0.2, 0.05, 0.01
LEARN_FROM_S = 3.0  # of expected work
GUESSED_BYTES_PER_S = 1_500_000  # a phone's 12 Mbps, to guess the length of a clip nobody has opened


class VideoWaiting(Exception):
    pass


def child_env() -> dict[str, str]:
    return {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG") if k in os.environ}


def _capture(
    cmd: list[str], *, stdin: BinaryIO | int, timeout: float, limit: int
) -> subprocess.CompletedProcess[bytes]:
    """Drain only limit+1 bytes, then stop this child. A stalled writer also has a hard deadline."""
    with subprocess.Popen(
        cmd,
        stdin=stdin,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=child_env(),
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ) as process:
        assert process.stdout is not None
        expired = threading.Event()

        def deadline() -> None:
            if process.poll() is None:
                expired.set()
                process.kill()

        watchdog = threading.Timer(timeout, deadline)
        watchdog.start()
        try:
            output = process.stdout.read(limit + 1)
            if len(output) > limit:
                process.kill()
                output = b""
            code = process.wait()
        finally:
            watchdog.cancel()
            watchdog.join()
            if process.poll() is None:
                process.kill()
        if expired.is_set():
            raise subprocess.TimeoutExpired(cmd, timeout)
        return subprocess.CompletedProcess(cmd, code, output)


def _run(cmd: list[str], stream: BinaryIO | None = None, timeout: float = 10) -> bytes:
    # The program and all arguments are ours. No shell, path, embedded title or user-provided filter.
    if stream is not None:
        stream.seek(0)
    limit = 16_384 if "-show_entries" in cmd else 65_536 if "-protocols" in cmd else 2_000_000
    process = _capture(
        cmd,
        stdin=stream if stream is not None else subprocess.DEVNULL,
        timeout=timeout if stream is not None else 3,
        limit=limit,
    )
    if process.returncode or len(process.stdout) > limit:
        return b""
    return process.stdout


def _tools() -> tuple[tuple[str, str] | None, str | None]:
    # Never resolve a binary relative to the working directory. GUI apps may lack a login shell's PATH.
    directories = [d for d in os.get_exec_path() if os.path.isabs(d) and Path(d) != Path.cwd()]
    if sys.platform == "darwin":
        directories.extend(("/opt/homebrew/bin", "/usr/local/bin"))
    path = os.pathsep.join(directories)
    ext = ".exe" if sys.platform == "win32" else ""
    probe = shutil.which("ffprobe" + ext, path=path)
    ffmpeg = shutil.which("ffmpeg" + ext, path=path)
    if not probe or not ffmpeg:
        return None, "decoder_missing"
    try:
        for tool, name in ((probe, "ffprobe"), (ffmpeg, "ffmpeg")):
            if not os.path.isabs(tool) or Path(tool).name.lower() != name + ext or Path(tool).parent == Path.cwd():
                return None, "decoder_unsupported"
            protocols = _run([tool, "-hide_banner", "-protocols"]).split(b"Output:")[0].split()
            if b"fd" not in protocols:
                return None, "decoder_unsupported"  # no fallback to the unrestricted file: protocol
    except (OSError, subprocess.SubprocessError):
        return None, "decoder_unsupported"
    return (probe, ffmpeg), None


def _decoder() -> tuple[str, str] | None:
    return _tools()[0]


HDR_TRANSFERS = ("arib-std-b67", "smpte2084")
LEFT_OUT = {"video_format": "format", "cloud_placeholder": "cloud"}
NAMED = 50  # of the files left out


def _candidates(
    agent: WorkerAgent, p: dict[str, Any], limited: bool = False
) -> tuple[list[tuple[str, os.stat_result]], bool, list[dict[str, str]]]:
    if agent.remote:
        raise EgressDenied("local video index")
    files, skipped = _walk(
        agent.sb,
        p["root_alias"],
        p.get("sub_path", ""),
        p["include"],
        p["exclude"],
        [],
        videos_only=True,
        visit_limit=20_000 if limited else None,
    )
    if any(s.reason == "FS_PERMISSION_DENIED" for s in skipped):
        raise PermissionError("cannot enumerate video source")
    found = [(rel, st) for rel, st in files if stat.S_ISREG(st.st_mode)]
    left_out = [{"rel": s.rel, "reason": LEFT_OUT[s.reason]} for s in skipped if s.reason in LEFT_OUT]
    return found, any(s.reason == "truncated" for s in skipped), left_out


def _local_embedder(agent: WorkerAgent) -> Any:
    emb = agent.embedder
    return emb if emb is not None and emb.describe().adapter_key == "onnx" else None


def _cost(agent: WorkerAgent, path: SafePath, ffmpeg: bool, fp: str | None) -> tuple[float, bool]:
    """(seconds this video is likely to take, whether everything about it is known from an earlier index)"""
    try:
        st = path.real.stat(follow_symlinks=False)
    except OSError:
        return KNOWN_S, False
    if not ffmpeg:
        return KNOWN_S, agent.cache.get(_cache_key(agent, path, st)) is not None
    saved = agent.cache.get(_cache_key(agent, path, st))
    if saved and _all_sampled(saved):
        if fp is None:
            return KNOWN_S, True
        missing = sum(not agent.cache.get(_vector_key(f["hash"], fp)) for f in saved["frames"])
        return KNOWN_S + missing * EMBED_S, not missing
    frames = len(_sample_times(1000 * st.st_size // GUESSED_BYTES_PER_S))
    return OPEN_S + frames * (STILL_S + (EMBED_S if fp else 0)), False


def _pace_key(embedding: bool) -> str:
    return "video-index-pace:" + ("embed" if embedding else "frames")


def _pace(agent: WorkerAgent, embedding: bool) -> float:
    """How this computer's own runs compare with the priors above (VID-IDX-008)."""
    saved = agent.cache.get(_pace_key(embedding))
    return float(saved["ratio"]) if saved else 1.0


def _learn(agent: WorkerAgent, embedding: bool, expected: float, took: float) -> None:
    """After a run: half what was known, half what this one showed. A handful of clips says too little."""
    if expected < LEARN_FROM_S or took <= 0:
        return
    ratio = min(20.0, max(0.05, took / expected))
    if agent.cache.get(_pace_key(embedding)):
        ratio = (ratio + _pace(agent, embedding)) / 2
    agent.cache.put(_pace_key(embedding), {"ratio": ratio})


def _costs(agent: WorkerAgent, alias: str, files: list[tuple[str, os.stat_result]], ffmpeg: bool) -> dict[str, Any]:
    """What is indexed already passes in an instant, so it must not count as work that was done (VID-IDX-003)."""
    emb = _local_embedder(agent) if ffmpeg else None
    fp = emb.describe().model_fingerprint if emb is not None else None
    out: dict[str, Any] = {"known": 0, "each": {}, "fresh": {}}  # fresh: the priors alone, to compare with
    pace = _pace(agent, fp is not None)
    for rel, _ in files:
        try:
            seconds, known = _cost(agent, agent.sb.resolve(alias, rel), ffmpeg, fp)
        except PathViolation:
            continue
        out["each"][rel] = seconds if known else seconds * pace
        if not known:
            out["fresh"][rel] = seconds
        out["known"] += known
    return out


def estimate(agent: WorkerAgent, p: dict[str, Any]) -> dict[str, Any]:
    files, truncated, left_out = _candidates(agent, p, limited=True)
    tools, issue = _tools()
    ffmpeg = tools is not None
    embedding = ffmpeg and _local_embedder(agent) is not None
    # An incomplete directory listing must never be reported as the full count.
    costs = _costs(agent, p["root_alias"], [] if truncated else files, ffmpeg)
    return {
        "expected_files": None if truncated else len(files),
        "skipped_files": len(left_out),
        "known_files": None if truncated else costs["known"],
        "estimated_seconds": None if truncated else math.ceil(sum(costs["each"].values())),
        "ffmpeg": ffmpeg,
        "decoder_issue": issue,
        "embedding": embedding,
    }


def _input(path: SafePath) -> list[str]:
    # Force a movie demuxer. In particular an .m3u8/.ffconcat renamed to .mp4 never gets a playlist parser.
    fmt = FORMATS[path.real.suffix.lower()]
    args = [
        "-v",
        "error",
        "-threads",
        "1",
        "-max_alloc",
        "67108864",
        "-max_pixels",
        str(MAX_PIXELS),
        "-probesize",
        "8388608",
        "-analyzeduration",
        "5000000",
        "-max_streams",
        "64",
        "-protocol_whitelist",
        "fd",
        "-f",
        fmt,
    ]
    if fmt == "mov":
        args += ["-enable_drefs", "0", "-use_absolute_path", "0"]
    return args


def _creation_metadata(info: dict[str, Any], track: dict[str, Any], now: datetime) -> dict[str, str]:
    # The container normally describes the whole clip. A conflicting track is not a safe date to guess.
    found = {}
    for source, record in (("container", info.get("format")), ("stream", track)):
        tags = record.get("tags") if isinstance(record, dict) else None
        if isinstance(tags, dict) and "creation_time" in tags:
            instant = creation_time(tags["creation_time"], now)
            if instant is None:
                return {}
            found[source] = instant.astimezone(UTC)
    if not found or (len(found) == 2 and abs(found["container"] - found["stream"]) > timedelta(seconds=1)):
        return {}
    chosen = next(iter(found))
    return {"created_at": found[chosen].isoformat(), "created_source": chosen}


def _duration(
    stream: BinaryIO, probe: str, args: list[str], metadata: dict[str, str] | None = None, now: datetime | None = None
) -> int | None:
    data = _run(
        [
            probe,
            *args,
            "-select_streams",
            "V:0",
            "-show_entries",
            "stream=width,height,duration:format=duration:stream_tags=creation_time:format_tags=creation_time",
            "-show_entries",  # adds to the above
            "stream=color_transfer",
            "-of",
            "json",
            "fd:",
        ],
        stream,
    )
    if not data:
        return None
    info = json.loads(data)
    tracks = info.get("streams")
    if not tracks:
        return None
    track = tracks[0]
    pixels = int(track.get("width", 0)) * int(track.get("height", 0))
    if not 0 < pixels <= MAX_PIXELS:
        return None
    if metadata is not None and now is not None:
        metadata.update(_creation_metadata(info, track, now))
        if track.get("color_transfer") in HDR_TRANSFERS:
            metadata["transfer"] = track["color_transfer"]
    for val in (track.get("duration"), info.get("format", {}).get("duration")):
        if val not in (None, "N/A") and 0 < float(val) <= 7 * 86400:
            return max(1, round(1000 * float(val)))
    return None


def to_sdr(tool: str, transfer: str | None, end: str) -> str:
    """Filters that give a phone's HDR picture (HLG, PQ) the colours of an ordinary one (ADR-0090). Empty for all other
    clips, and when this ffmpeg was built without the filters: then the clip is shown as it was before."""
    if transfer not in HDR_TRANSFERS:
        return ""
    names = {line.split()[1] for line in _run([tool, "-hide_banner", "-filters"]).splitlines() if b" " in line.strip()}
    if not {b"zscale", b"tonemap"} <= names:
        return ""
    # What is white in an ordinary video is 203 nits here (BT.2408); only what is brighter is compressed.
    return (
        f",format=yuv444p10le,zscale=tin={transfer}:pin=bt2020:min=bt2020nc:t=linear:npl=203,format=gbrpf32le"
        f",zscale=p=bt709,tonemap=tonemap=mobius:param=0.7:desat=0,zscale=t=bt709:{end}"
    )


def _still(
    stream: BinaryIO, tool: str, args: list[str], at: int, timeout: float = 10, transfer: str | None = None
) -> bytes:
    scale = f"scale='min({SIDE},iw)':'min({SIDE},ih)':force_original_aspect_ratio=decrease"
    scale += to_sdr(tool, transfer, "m=gbr:r=pc,format=gbrp")
    jpeg = _run(
        [
            tool,
            "-nostdin",
            *args,
            "-ss",
            f"{at / 1000:.3f}",
            "-i",
            "fd:",
            "-map",
            "0:V:0",
            "-map_metadata",
            "-1",
            "-an",
            "-sn",
            "-dn",
            "-frames:v",
            "1",
            "-vf",
            scale,
            "-threads",
            "1",
            "-c:v",
            "mjpeg",
            "-q:v",
            "3",
            "-f",
            "image2pipe",
            "pipe:1",
        ],
        stream,
        timeout,
    )
    if not jpeg:
        return b""
    buf = io.BytesIO()
    with Image.open(io.BytesIO(jpeg), formats=["JPEG"]) as im:
        if max(im.size) > SIDE:
            return b""
        im.convert("RGB").save(buf, "WEBP", quality=84)
    return buf.getvalue()


def _thumb(agent: WorkerAgent, h: str) -> Path:
    if not re.fullmatch("[0-9a-f]{64}", h):
        raise ValueError("invalid derivative key")
    target = agent.home.resolve() / "thumbs" / h[:2] / f"{h}.video.webp"
    if target.resolve() != target:
        raise OSError("unsafe derivative path")
    return target


def _valid_thumb(agent: WorkerAgent, h: str) -> bool:
    target = _thumb(agent, h)
    if not target.is_file() or target.stat().st_size > 2_000_000:
        return False
    return blake3.blake3(target.read_bytes()).hexdigest() == h


def _put_thumb(agent: WorkerAgent, h: str, data: bytes) -> None:
    if _valid_thumb(agent, h):
        return
    target = _thumb(agent, h)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(data)
            f.close()
            temp.replace(target)
        finally:
            temp.unlink(missing_ok=True)


def _sample_times(duration: int | None) -> tuple[int, ...]:
    if duration is None or duration < 1000:
        return (0,)
    # A long clip has more to find in it (ADR-0089). The first three seeks cover the middle and both ends, and each
    # later one goes where the widest gap is, so a slow disk that exhausts the time budget still leaves an even spread.
    count = next((n for limit, n in SAMPLES if duration <= limit), MAX_SAMPLES)
    picked = [duration // 2, duration // 10, duration * 9 // 10]
    rest = [duration * (count - 1 + 8 * i) // (10 * (count - 1)) for i in range(1, count - 1)]
    rest = [at for at in rest if at not in picked]
    while rest:
        picked.append(max(rest, key=lambda at: min(abs(at - p) for p in picked)))
        rest.remove(picked[-1])
    return tuple(picked)


def file_identity(st: os.stat_result) -> str:
    """Opaque change detector, not the full hash that binds a reviewed copy to the selected bytes."""
    # On Windows, path stat and fstat can disagree about whether ctime is creation or change time.
    # The explicit birth time and file index are stable across both views of the same file.
    stamp = getattr(st, "st_birthtime_ns", st.st_ctime_ns) if sys.platform == "win32" else st.st_ctime_ns
    fields = (st.st_dev, st.st_ino, stamp, st.st_mtime_ns, st.st_size)
    return blake3.blake3(("video-v1:" + ":".join(map(str, fields))).encode("ascii")).hexdigest()


def _cache_key(agent: WorkerAgent, path: SafePath, st: os.stat_result) -> str:
    return f"video-v5:{file_identity(st)}:{agent.cache.key(path.real, st)}"


def _vector_key(frame_hash: str, fingerprint: str) -> str:
    return "video-vec:" + cache_key(frame_hash, EMBED_CONFIG, fingerprint)


def _all_sampled(saved: dict[str, Any]) -> bool:
    """An index made before clips were sampled more densely lacks some moments."""
    return {f["at_ms"] for f in saved["frames"]} >= set(_sample_times(saved["duration_ms"]))


def _extract(
    agent: WorkerAgent,
    path: SafePath,
    st: os.stat_result,
    tools: tuple[str, str] | None,
    issue: str | None = None,
) -> dict[str, Any]:
    key = _cache_key(agent, path, st)
    saved = agent.cache.get(key)
    kept = {f["at_ms"]: f["hash"] for f in saved["frames"] if _valid_thumb(agent, f["hash"])} if saved else {}
    if saved and len(kept) == len(saved["frames"]) and (not tools or _all_sampled(saved)):
        return saved
    if not tools:
        return {"preview_issue": issue}
    args = _input(path)
    frames: list[dict[str, Any]] = []
    deadline = agent.clock.monotonic() + MAX_DECODE_SECONDS
    failure = "decode_failed"
    metadata: dict[str, str] = {}
    with agent.sb.open_read(path) as stream:
        duration = _duration(stream, tools[0], args, metadata, agent.clock.now())
        points = _sample_times(duration)
        hdr = metadata.pop("transfer", None)
        for at in points:
            if at in kept:  # decoded by an earlier index of this very file
                frames.append({"at_ms": at, "hash": kept[at]})
                continue
            remaining = deadline - agent.clock.monotonic()
            if remaining <= 0:
                failure = "decode_timeout"
                break
            try:
                data = _still(stream, tools[1], args, at, min(remaining, 10), hdr)
            except subprocess.TimeoutExpired:
                failure = "decode_timeout"
                break
            if not data:
                continue
            digest = blake3.blake3(data).hexdigest()
            try:
                _put_thumb(agent, digest, data)
            except OSError:
                failure = "cache_unavailable"
                break
            frames.append({"at_ms": at, "hash": digest})
    frames.sort(key=lambda f: f["at_ms"])
    complete = len(frames) == len(points)
    result = {
        **metadata,
        "frames": frames,
        "duration_ms": duration,
        "sample_target": len(points),
        "preview_issue": None if complete else "partial" if frames else failure,
    }
    if complete:
        agent.cache.put(key, result)
    return result


async def _encode(agent: WorkerAgent, emb: Any, frames: list[dict[str, Any]]) -> None:
    fp = emb.describe().model_fingerprint
    keys = {f["hash"]: _vector_key(f["hash"], fp) for f in frames}
    cached = {h: agent.cache.get(key) for h, key in keys.items()}
    missing = [ImageInput(h, h, _thumb(agent, h).read_bytes()) for h in keys if not cached[h]]
    if missing:
        await emb.load(LoadOptions())
        batch = max(1, emb.describe().max_batch)
        for pos in range(0, len(missing), batch):
            request = BatchRequest(task_type="embed", items=missing[pos : pos + batch], deadline_s=15)
            for item in await emb.run_batch(request):
                vec = [float(x) for x in item.embedding or []]
                if not vec or not all(map(math.isfinite, vec)) or not any(vec):
                    continue
                cached[item.item_id] = {"vec": vec}
                agent.cache.put(keys[item.item_id], {"vec": vec})
    for f in frames:
        stored = cached[f["hash"]]
        if stored:
            f["vec"] = stored["vec"]


def _entry(
    agent: WorkerAgent, path: SafePath, st: os.stat_result, tools: tuple[str, str] | None, emb: Any, issue: str | None
) -> dict[str, Any]:
    # Windows DirEntry.stat can omit the file index. Use a fresh non-following stat for the
    # snapshot; a filesystem with no stable file ID can still be searched, but never copied.
    identity = None
    try:
        current = path.real.stat(follow_symlinks=False)
        if stat.S_ISREG(current.st_mode):
            st = current
            if st.st_ino:
                identity = file_identity(st)
    except OSError:
        pass
    entry: dict[str, Any] = {
        "rel": path.rel,
        "file_identity": identity,
        "size_bytes": st.st_size,
        "modified_at": datetime.fromtimestamp(st.st_mtime, tz=agent.tz).isoformat(),
        "duration_ms": None,
        "frames": [],
        "sample_target": 0,
        "preview_issue": None,
        "visual_issue": None,
    }
    try:
        entry.update(_extract(agent, path, st, tools, issue))
        if "created_at" in entry:
            # Cache the UTC instant, but emit dates in the same source calendar as modified_at on every scan.
            created = creation_time(entry["created_at"], agent.clock.now())
            if created is None:
                entry.pop("created_at", None)
                entry.pop("created_source", None)
            else:
                entry["created_at"] = created.astimezone(agent.tz).isoformat()
    except subprocess.TimeoutExpired:
        entry["preview_issue"] = "decode_timeout"
        return entry
    except (OSError, ValueError, subprocess.SubprocessError, OverflowError):
        entry["preview_issue"] = "decode_failed"
        return entry
    if emb is None and entry["frames"]:
        entry["visual_issue"] = "model_unavailable"
    if emb is not None and entry["frames"]:
        try:
            asyncio.run(_encode(agent, emb, entry["frames"]))
            if any(f.get("vec") for f in entry["frames"]):
                entry["fingerprint"] = emb.describe().model_fingerprint
            if not all(f.get("vec") for f in entry["frames"]):
                entry["visual_issue"] = "model_failed"
        except Exception:  # a local model failure must not hide filenames, durations or previews
            entry["visual_issue"] = "model_failed"
            for f in entry["frames"]:
                f.pop("vec", None)
    return entry


def index(agent: WorkerAgent, p: dict[str, Any], task_id: str) -> dict[str, Any]:
    files, _, left_out = _candidates(agent, p)
    tools, issue = _tools()
    emb = _local_embedder(agent)
    total = len(files)
    page: list[dict[str, Any]] = []
    costs = _costs(agent, p["root_alias"], files, tools is not None)
    work = sum(costs["each"].values())
    spent = expected = took = 0.0

    def send(done: int) -> str | None:
        body = {
            "entries": page[:],
            "progress": {
                "done": done,
                "total": total,
                "unit": "files",
                "known": costs["known"],
                "fraction": 1.0 if done == total else round(min(spent / work, 0.999), 4) if work else 0.0,
            },
            "cursor": p.get("generation"),
        }
        r = agent.client.post(f"/worker-api/v1/tasks/{task_id}/progress", json=body)
        r.raise_for_status()
        page.clear()
        response = r.json()
        if response.get("status") == "ignored":
            return "cancelled"
        control = response.get("control")
        if control in ("cancel", "pause"):
            return "cancelled" if control == "cancel" else "paused"
        if agent.policy is not None and (reason := agent.policy.paused_reason()):
            raise VideoWaiting(reason)
        return None

    if stopped := send(0):
        return {"status": stopped}
    last = agent.clock.monotonic()
    count = 0
    try:
        for done, (rel, st) in enumerate(files, 1):
            spent += costs["each"].get(rel, 0.0)
            try:
                path = agent.sb.resolve(p["root_alias"], rel)
                begun = agent.clock.monotonic()
                page.append(_entry(agent, path, st, tools, emb, issue))
                count += 1
                if rel in costs["fresh"]:
                    expected += costs["fresh"][rel]
                    took += agent.clock.monotonic() - begun
            except PathViolation:  # invalid names or a symlink swapped into the tree
                left_out.append({"rel": rel, "reason": "name"})
            if (
                done == total
                or len(page) >= PAGE_SIZE
                or sum(len(e["frames"]) for e in page) >= FRAME_LIMIT
                or agent.clock.monotonic() - last >= 1
            ):
                if stopped := send(done):
                    return {"status": stopped}
                last = agent.clock.monotonic()
    finally:  # also when it is stopped: what it showed until then counts
        _learn(agent, tools is not None and emb is not None, expected, took)
        agent.cache.flush()
    return {"indexed": count, "skipped": {"total": len(left_out), "items": left_out[:NAMED]}}
