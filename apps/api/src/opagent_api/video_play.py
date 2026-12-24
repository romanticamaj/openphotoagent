"""Play a desktop's local videos from copies the Worker makes (ADR-0089). No original files in this process.

The page asks for a copy, the owning Worker makes it in the derived cache, and this process serves that file in
ranges. A ``<video>`` element sends no headers of its own, so the page, which is allowed to ask, gets an address that
opens this one copy for reading and nothing else.
"""

from __future__ import annotations

import math
import os
import re
import secrets
from datetime import timedelta
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from opagent_core.ids import uuid7
from opagent_core.video import FORMATS, PLAY_DIR, play_key
from opagent_db.schema import operation, perf_observation, source, video, worker, worker_task
from sqlalchemy import insert, select, update

from . import routes_public, video_copy, video_index
from .operations import ensure_operation, op_dict, set_op_status, with_clock
from .state import AppState

router = APIRouter()
KIND, OP_TYPE = "video_play", "video.play"
MEDIA = "/api/v1/videos/playback/"
TICKET_TTL = timedelta(hours=6)  # since it was last read: a long pause is fine, a forgotten address is not
MAX_TICKETS = 64
UNKNOWN_SPEED = 4000.0  # ms of video per second, when nobody has looked into the file
COPY_SPEED = 200e6  # bytes per second, until this computer has shown its own
ERRORS = {
    "VIDEO_DECODER_MISSING",
    "VIDEO_DECODER_UNSUPPORTED",
    "VIDEO_ENCODER_MISSING",
    "VIDEO_FORMAT_UNSUPPORTED",
    "VIDEO_UNREADABLE",
    "VIDEO_NO_SPACE",
    "VIDEO_TOO_LONG",
    "VIDEO_PLAY_TIMEOUT",
    "VIDEO_PLAY_INTERRUPTED",
    "VIDEO_SOURCE_CHANGED",
    "VIDEO_SOURCE_UNAVAILABLE",
}
FAILED = "VIDEO_PLAY_FAILED"


def _row(c: Any, vid: str) -> Any:
    sources = video_index.local_sources().subquery()
    row = c.execute(
        select(video, sources.c.root_alias, sources.c.sub_path, sources.c.worker_id)
        .join(sources, video.c.source_id == sources.c.id)
        .where(video.c.id == vid)
    ).first()
    if row is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    return row


def _key(v: Any) -> str:
    return play_key(v.root_alias, v.rel_path, v.size_bytes, v.modified_at, v.file_identity)


def _file(st: AppState, key: str) -> Path | None:
    """The finished copy, or nothing: never a link, a folder or a name from outside."""
    if st.thumbs_dir is None or not video_index.HASH.fullmatch(key):
        return None
    try:
        file = st.thumbs_dir.resolve(strict=True) / PLAY_DIR / f"{key}.mp4"
        return file if file.resolve(strict=True) == file and file.is_file() else None
    except (OSError, RuntimeError):
        return None


def _watched(st: AppState, file: Path) -> None:
    """The Worker removes the least recently watched copies first. The time is kept on the copy itself."""
    now = st.clock.now().timestamp()
    try:
        if abs(file.stat().st_mtime - now) > 60:
            os.utime(file, (now, now))
    except OSError:
        pass  # another program holds it: only its place in the queue is older


def ticket_ok(st: AppState, path: str) -> bool:
    """For the guard: is this a live address of one copy? (VID-PLAY-012)"""
    ticket = path.removeprefix(MEDIA)
    held = st.play_tickets.get(ticket)
    if not path.startswith(MEDIA) or held is None:
        return False
    if st.clock.now() - held[1] > TICKET_TTL:
        st.play_tickets.pop(ticket, None)
        return False
    return True


def _address(st: AppState, key: str) -> str:
    now = st.clock.now()
    for ticket, (held, seen) in list(st.play_tickets.items()):
        if held == key and now - seen <= TICKET_TTL:
            st.play_tickets[ticket] = (key, now)
            return MEDIA + ticket
    while len(st.play_tickets) >= MAX_TICKETS:
        st.play_tickets.pop(min(st.play_tickets, key=lambda t: st.play_tickets[t][1]), None)
    ticket = secrets.token_urlsafe(32)
    st.play_tickets[ticket] = (key, now)
    return MEDIA + ticket


def _learned(c: Any, mode: str) -> float | None:
    """The middle of this computer's last five: bytes a second for a copy, ms of work a second for a conversion."""
    seen = perf_observation.c
    rate = seen.bytes_per_s if mode == "copy" else seen.items_per_s
    last = c.execute(
        select(rate).where(seen.op_type == OP_TYPE, seen.variant == mode, rate > 0).order_by(seen.id.desc()).limit(5)
    ).scalars()
    speeds = sorted(last)
    return float(speeds[len(speeds) // 2]) if speeds else None


def _estimate(c: Any, v: Any, probe: dict[str, Any] | None) -> int | None:
    if probe is None:  # nobody has looked into the file: the length alone, as if it had to be converted
        return math.ceil(int(v.duration_ms) / (_learned(c, "convert") or UNKNOWN_SPEED)) if v.duration_ms else None
    if probe["mode"] == "copy":
        return math.ceil(int(v.size_bytes) / (_learned(c, "copy") or COPY_SPEED))
    return math.ceil(int(probe["work_ms"]) / (_learned(c, "convert") or float(probe["speed"])))


def _probe(st: AppState, v: Any, caps: dict[str, Any]) -> dict[str, Any] | None:
    """Whether the file can be copied or has to be converted, from the Worker: the index does not know. A short
    question outside any transaction; no answer means the estimate says less (VID-PLAY-020)."""
    if caps.get("video_probe_v1") is not True or not caps.get("boot_id"):
        return None
    try:
        out = routes_public.worker_rpc(
            st, v.worker_id, "video_play_probe", _payload(v, caps["boot_id"]), timeout_s=2.0, transient=True
        )
    except HTTPException:
        return None
    numbers = [out.get(k) for k in ("work_ms", "speed")] if isinstance(out, dict) else []
    if not numbers or out.get("mode") not in ("copy", "convert") or not all(type(n) is int and n > 0 for n in numbers):
        return None
    return out  # type: ignore[no-any-return]


def ready(st: AppState, ids: list[str]) -> set[str]:
    """Which of these can be watched at once. Looking at a list is not watching."""
    if not ids:
        return set()
    with st.engine.begin() as c:
        rows = c.execute(
            select(video, source.c.root_alias).join(source, video.c.source_id == source.c.id).where(video.c.id.in_(ids))
        ).all()
    return {v.id for v in rows if _file(st, _key(v)) is not None}


def _payload(v: Any, boot: str) -> dict[str, Any]:
    return {
        "local_only": True,
        "boot_id": boot,
        "video_id": v.id,
        "root_alias": v.root_alias,
        "sub_path": (v.sub_path or "").strip("/"),
        "rel": v.rel_path,
        "size_bytes": v.size_bytes,
        "modified_at": v.modified_at,
        "file_identity": v.file_identity,
        "duration_ms": v.duration_ms,
        "key": _key(v),
    }


def _latest(c: Any, v: Any, key: str) -> Any:
    """The last time a copy of this very file was asked for."""
    return c.execute(
        select(operation)
        .where(
            operation.c.type == OP_TYPE,
            operation.c.subject["video_id"].astext == v.id,
            operation.c.subject["key"].astext == key[:16],
        )
        .order_by(operation.c.created_at.desc(), operation.c.id.desc())
        .limit(1)
    ).first()


def _state(st: AppState, c: Any, v: Any, probe: dict[str, Any] | None = None) -> dict[str, Any]:
    key = _key(v)
    out: dict[str, Any] = {
        "status": "none",
        "url": None,
        "operation": None,
        "error": None,
        "mode": probe["mode"] if probe else None,
        "estimate_s": _estimate(c, v, probe),
        "duration_ms": v.duration_ms,
    }
    if (file := _file(st, key)) is not None:
        _watched(st, file)
        return {**out, "status": "ready", "url": _address(st, key)}
    op = _latest(c, v, key)
    if op is None or op.status in ("cancelled", "succeeded"):  # made once and since removed: made again on request
        return out
    if op.status == "failed":
        return {**out, "status": "failed", "error": (op.error or {}).get("code") or FAILED}
    return {**out, "status": "preparing", "operation": with_clock(c, st.clock, [op_dict(op)])[0]}


@router.get("/videos/{video_id}/playback")
def playback(video_id: str, req: Request) -> dict[str, Any]:
    st = video_index.local_ui(req)
    with st.engine.begin() as c:
        v = _row(c, video_id)
        now = _state(st, c, v)
        caps = c.scalar(select(worker.c.capabilities).where(worker.c.id == v.worker_id)) or {}
    if now["status"] != "none" or (probe := _probe(st, v, caps)) is None:
        return now
    with st.engine.begin() as c:
        return _state(st, c, v, probe)


@router.post("/videos/{video_id}/playback", status_code=202)
def prepare(video_id: str, req: Request) -> dict[str, Any]:
    st = video_index.local_ui(req)
    with st.engine.begin() as c:
        v = _row(c, video_id)
        c.execute(select(video.c.id).where(video.c.id == v.id).with_for_update())  # two clicks, one piece of work
        now = _state(st, c, v)
        if now["status"] in ("ready", "preparing"):
            return now
        w = video_copy.capable(c, st, v.worker_id, needs=("video_play_v1",), code="VIDEO_PLAY_UNSUPPORTED")
        oid, key = uuid7(st.clock), _key(v)
        c.execute(
            insert(worker_task).values(
                id=oid,
                kind=KIND,
                lane="interactive",
                worker_id=v.worker_id,
                payload=_payload(v, w.capabilities["boot_id"]),
            )
        )
        subject = {"kind": "task", "id": oid, "video_id": v.id, "key": key[:16]}
        ensure_operation(c, st.clock, oid, OP_TYPE, subject)
        c.execute(update(operation).where(operation.c.id == oid).values(worker_id=v.worker_id))
        return _state(st, c, v)


@router.get(
    "/videos/playback/{ticket}",
    response_class=FileResponse,
    responses={200: {"content": {"video/mp4": {}}}, 206: {"content": {"video/mp4": {}}}},
)
def media(ticket: str, req: Request) -> FileResponse:
    st: AppState = req.app.state.opa
    here = req.client is not None and req.client.host in video_index.LOOPBACK
    if st.multi_user or not here or not ticket_ok(st, MEDIA + ticket):
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    key, _ = st.play_tickets[ticket]
    file = _file(st, key)
    if file is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    st.play_tickets[ticket] = (key, st.clock.now())
    _watched(st, file)
    headers = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
    return FileResponse(file, media_type="video/mp4", headers=headers)


def control(c: Any, st: AppState, oid: str, action: str) -> None:
    video_copy.control(
        c, st, oid, action, kind=KIND, ready=lambda wid: video_copy.capable(c, st, wid, needs=("video_play_v1",))
    )


def finish(st: AppState, c: Any, task: Any, ok: bool, result: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
    """Worker report -> ready, or a safe reason. Called under the task lock, before the Operation closes."""
    if result.get("status") in ("paused", "cancelled"):
        return ok, {"status": result["status"]}
    if ok and result.get("status") == "done" and _file(st, task.payload["key"]) is not None:
        _remember(st, c, task, result)
        return True, {"status": "done"}
    code = result.get("error")
    c.execute(
        update(operation).where(operation.c.id == task.id).values(error={"code": code if code in ERRORS else FAILED})
    )
    return False, {"status": "failed"}


def _remember(st: AppState, c: Any, task: Any, result: dict[str, Any]) -> None:
    """How long it took, by kind of work, for the next estimate. Also when it was too short for a progress bar."""
    mode, work = result.get("mode"), result.get("work_ms")
    if mode not in ("copy", "convert") or type(work) is not int or work <= 0:
        return
    op = c.execute(select(operation).where(operation.c.id == task.id)).one()
    seconds = with_clock(c, st.clock, [op_dict(op)])[0]["active_ms"] / 1000
    if seconds <= 0:
        return
    rate = {"bytes_per_s": task.payload["size_bytes"] / seconds} if mode == "copy" else {"items_per_s": work / seconds}
    row = {"worker_id": task.worker_id, "variant": mode, "op_type": OP_TYPE, "at": st.clock.now()}
    c.execute(insert(perf_observation).values(**row, **rate))


def recover(c: Any, clock: Any, worker_id: str, boot: str | None) -> None:
    """The process that was making a copy is gone and so is the person's page: say so, and make it again on request."""
    lost = c.execute(
        select(worker_task)
        .where(
            worker_task.c.kind == KIND,
            worker_task.c.worker_id == worker_id,
            worker_task.c.status.in_(("pending", "leased")),
            worker_task.c.payload["boot_id"].astext.is_distinct_from(boot),
        )
        .with_for_update()
    ).all()
    for task in lost:
        c.execute(update(worker_task).where(worker_task.c.id == task.id).values(status="failed", lease_expires_at=None))
        c.execute(update(operation).where(operation.c.id == task.id).values(error={"code": "VIDEO_PLAY_INTERRUPTED"}))
        set_op_status(c, clock, task.id, "running")
        set_op_status(c, clock, task.id, "failed")


def sweep(st: AppState, c: Any) -> None:
    """After an index: copies of videos that are no longer in any index go with it (previews are shared, these are
    not). Only finished copies under their own names are looked at."""
    if st.thumbs_dir is None:
        return
    here = (st.thumbs_dir / PLAY_DIR).glob("*.mp4")
    found = {f.stem: f for f in here if re.fullmatch("[0-9a-f]{64}", f.stem)}
    if not found:
        return
    for v in c.execute(select(video, source.c.root_alias).join(source, video.c.source_id == source.c.id)):
        if v.rel_path.lower().endswith(tuple(FORMATS)):
            found.pop(_key(v), None)
    for f in found.values():
        try:
            f.unlink()
        except OSError:
            continue  # being watched on Windows: the next index, or the size limit, removes it
