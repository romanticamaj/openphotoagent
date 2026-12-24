"""Create a reviewable snapshot of selected local videos. Never copy a file during preparation."""

from __future__ import annotations

import os
import re
import stat
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, BinaryIO

import blake3
from opagent_core.planner import suffixed
from opagent_core.video import FORMATS
from opagent_fs.fsops import CHUNK
from opagent_fs.safepath import PathViolation, RootNotAllowed, RootUnavailable, check_rel

from . import videos
from .agent import WorkerAgent, _InvalidVideoCopy
from .video_lease import Lease, require_local

DIGEST = re.compile("[0-9a-f]{64}")
CHANGED = "VIDEO_SOURCE_CHANGED"
UNAVAILABLE = "VIDEO_SOURCE_UNAVAILABLE"
NO_PREVIEW = "VIDEO_PREVIEW_UNAVAILABLE"


class _Problem(Exception):
    """Safe error code only, never a decoder or filesystem message."""


class _Stopped(Exception):
    pass


def _valid_item(agent: WorkerAgent, item: dict[str, Any]) -> bool:
    alias, rel, sub = item["root_alias"], item["rel"], item["sub_path"]
    if not all(isinstance(s, str) for s in (alias, rel, sub)):
        return False
    if not all(isinstance(item[key], str) and 0 < len(item[key]) <= 128 for key in ("generation", "video_id")):
        return False
    return bool(
        alias in agent.sb.roots
        and "/".join(check_rel(rel, alias)) == rel
        and "/".join(check_rel(sub, alias)) == sub
        and (not sub or rel.startswith(sub + "/"))
        and rel.lower().endswith(tuple(FORMATS))
        and type(item["size_bytes"]) is int
        and 0 < item["size_bytes"] < 2**63
        and type(item["at_ms"]) is int
        and 0 <= item["at_ms"] < 604_800_000
        and DIGEST.fullmatch(item["file_identity"])
        and DIGEST.fullmatch(item["frame_hash"])
        and datetime.fromisoformat(item["modified_at"]).tzinfo is not None
    )


def _selection(agent: WorkerAgent, p: dict[str, Any], task_id: str) -> list[dict[str, Any]]:
    require_local(agent, p, task_id)
    items = p.get("items")
    try:
        if (
            p.get("boot_id") != agent.boot_id
            or not isinstance(items, list)
            or not 1 <= len(items) <= 20
            or not all(isinstance(item, dict) and _valid_item(agent, item) for item in items)
            or len({item["video_id"] for item in items}) != len(items)
            or len({(item["root_alias"], item["rel"]) for item in items}) != len(items)
        ):
            raise _InvalidVideoCopy()
    except (KeyError, TypeError, ValueError, OverflowError, PathViolation) as exc:
        raise _InvalidVideoCopy() from exc
    return items


class _Progress:
    def __init__(self, lease: Lease, total: int) -> None:
        self.lease = lease
        self.total = total
        self.done = 0
        self.last = 0.0

    def update(self, count: int = 0) -> None:
        self.lease.check()
        self.done += count
        now = self.lease.agent.clock.monotonic()
        if count == 0 or now - self.last >= 0.25:
            self.last = now
            self.lease.poll({"unit": "bytes", "done": self.done, "total": self.total})
        if self.lease.control:
            raise _Stopped("cancelled" if self.lease.control == "cancel" else "paused")


def _same(item: dict[str, Any], st: os.stat_result) -> None:
    if not stat.S_ISREG(st.st_mode):
        raise _Problem(UNAVAILABLE)
    if (
        not st.st_ino
        or videos.file_identity(st) != item["file_identity"]
        or st.st_size != item["size_bytes"]
        or datetime.fromtimestamp(st.st_mtime, UTC) != datetime.fromisoformat(item["modified_at"])
    ):
        raise _Problem(CHANGED)


def _picture(
    agent: WorkerAgent, item: dict[str, Any], tools: tuple[str, str], stream: BinaryIO, args: list[str]
) -> bytes:
    """The chosen frame, decoded now. An HDR clip has two true ones: as an index made before ADR-0090 has it, and in
    ordinary colours. Only when the first is not the one that was seen is the clip asked whether it is HDR."""
    data = videos._still(stream, tools[1], args, item["at_ms"])
    if data and blake3.blake3(data).hexdigest() != item["frame_hash"]:
        about: dict[str, str] = {}
        videos._duration(stream, tools[0], args, about, agent.clock.now())
        if "transfer" in about:
            return videos._still(stream, tools[1], args, item["at_ms"], transfer=about["transfer"])
    return data


def _snapshot(agent: WorkerAgent, item: dict[str, Any], tools: tuple[str, str], progress: _Progress) -> dict[str, Any]:
    alias, rel = item["root_alias"], item["rel"]
    path = agent.sb.resolve(alias, rel)
    _same(item, path.real.stat(follow_symlinks=False))
    with agent.sb.open_read(path) as stream:
        initial = os.fstat(stream.fileno())
        _same(item, initial)
        h = blake3.blake3()
        remaining = initial.st_size
        while remaining:
            chunk = stream.read(min(CHUNK, remaining))
            if not chunk:
                raise _Problem(CHANGED)
            h.update(chunk)
            remaining -= len(chunk)
            progress.update(len(chunk))
        _same(item, os.fstat(stream.fileno()))
        # Do not reuse a cached thumbnail as evidence. Decode the exact frame from this same open file.
        try:
            data = _picture(agent, item, tools, stream, videos._input(path))
        except (OSError, ValueError, OverflowError, subprocess.SubprocessError) as exc:
            raise _Problem(NO_PREVIEW) from exc
        _same(item, os.fstat(stream.fileno()))
        _same(item, agent.sb.resolve(alias, rel).real.stat(follow_symlinks=False))
    if not data:
        raise _Problem(NO_PREVIEW)
    if blake3.blake3(data).hexdigest() != item["frame_hash"]:
        raise _Problem(CHANGED)
    try:
        videos._put_thumb(agent, item["frame_hash"], data)
    except (OSError, ValueError) as exc:
        raise _Problem(NO_PREVIEW) from exc
    return {
        "video_id": item["video_id"],
        "generation": item["generation"],
        "file_identity": item["file_identity"],
        "src_hash": h.hexdigest(),
        "size_bytes": initial.st_size,
        "mtime_ns": initial.st_mtime_ns,
        "at_ms": item["at_ms"],
        "frame_hash": item["frame_hash"],
    }


def _digest(agent: WorkerAgent, path: Path, progress: _Progress) -> str:
    h = blake3.blake3()
    with path.open("rb") as stream:
        while chunk := stream.read(CHUNK):
            h.update(chunk)
            progress.lease.check()
            if progress.lease.control:
                progress.update()  # raises
    return h.hexdigest()


def _wanted(agent: WorkerAgent, p: dict[str, Any], count: int) -> list[str]:
    names, target = p.get("destinations"), p.get("target")
    if names is None:  # asked by an API from before this was looked at
        return []
    try:
        alias = target["root_alias"]  # type: ignore[index]
        if len(names) != count or alias not in agent.sb.roots:
            raise ValueError
        if any(not isinstance(n, str) or "/".join(check_rel(n, alias)) != n for n in names):
            raise ValueError
    except (KeyError, TypeError, ValueError, PathViolation) as exc:
        raise _InvalidVideoCopy() from exc
    return list(names)


def _foresee(
    agent: WorkerAgent, p: dict[str, Any], names: list[str], ready: list[dict[str, Any]], progress: _Progress
) -> list[dict[str, str]]:
    """What the executor will meet at the destination, so the draft can say it (VID-PREP-011). Only looks. The
    executor decides again when it copies; whatever cannot be read now is left to it."""
    taken = {n.casefold() for n in names}
    out = []
    for name, item in zip(names, ready, strict=True):
        found = {"dst_rel": name, "conflict": "none"}
        out.append(found)
        try:
            real = agent.sb.open_write(p["target"]["root_alias"], name).real
            if not os.path.lexists(real):
                continue
            st = real.stat(follow_symlinks=False)
            if (
                stat.S_ISREG(st.st_mode)
                and st.st_size == item["size_bytes"]
                and _digest(agent, real, progress) == item["src_hash"]
            ):
                found["conflict"] = "exists_same"
                continue
            n = 1
            while (free := suffixed(name, n)).casefold() in taken or os.path.lexists(
                agent.sb.open_write(p["target"]["root_alias"], free).real
            ):
                n += 1
            taken.add(free.casefold())
            found.update(dst_rel=free, conflict="name_collision")
        except (OSError, PathViolation, RootNotAllowed, RootUnavailable):
            continue
    return out


def prepare(agent: WorkerAgent, p: dict[str, Any], task_id: str) -> dict[str, Any]:
    try:
        items = _selection(agent, p, task_id)
        names = _wanted(agent, p, len(items))
        with Lease(agent, task_id).running() as lease:
            progress = _Progress(lease, sum(item["size_bytes"] for item in items))
            progress.update()
            tools, _ = videos._tools()
            if not tools:
                raise _Problem(NO_PREVIEW)
            ready = [_snapshot(agent, item, tools, progress) for item in items]
            progress.update()
            # The first file may have changed while the remaining large files were hashed.
            for item in items:
                current = agent.sb.resolve(item["root_alias"], item["rel"])
                _same(item, current.real.stat(follow_symlinks=False))
            if not names:
                return {"status": "done", "items": ready}
            return {"status": "done", "items": ready, "destinations": _foresee(agent, p, names, ready, progress)}
    except _Stopped as signal:
        return {"status": str(signal)}
    except _InvalidVideoCopy:
        return {"status": "failed", "error": "VIDEO_COPY_INVALID"}
    except _Problem as problem:
        return {"status": "failed", "error": str(problem)}
    except (OSError, PathViolation, RootNotAllowed, RootUnavailable, OverflowError, ValueError):
        return {"status": "failed", "error": UNAVAILABLE}
