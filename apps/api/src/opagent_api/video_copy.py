"""Copy-only drafts for a desktop's local videos (ADR-0079, ADR-0080). No original files in this process.

The person selects clips, the owning Worker re-reads every file and re-decodes the chosen frame, and only a
report that equals the selection becomes a draft. Approval, apply and undo then follow the ordinary plan path.
"""

from __future__ import annotations

import posixpath
import re
from datetime import datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from opagent_core.ids import uuid7
from opagent_core.planner import suffixed
from opagent_core.video import FORMATS
from opagent_db.schema import job, operation, output_action, output_plan, video, video_frame, worker, worker_task
from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator
from pydantic_core import PydanticCustomError
from sqlalchemy import insert, select, update

from . import video_index
from .operations import ensure_operation, set_op_status
from .preflight import OFFLINE_AFTER_S
from .state import DEFAULT_WS, AppState

router = APIRouter()
KIND = "video_copy_prepare"
OP_TYPE = "video.copy.prepare"
MAX_ITEMS = 20
FAILURES = ("VIDEO_COPY_INVALID", "VIDEO_SOURCE_CHANGED", "VIDEO_SOURCE_UNAVAILABLE", "VIDEO_PREVIEW_UNAVAILABLE")
CHANGED = "VIDEO_SOURCE_CHANGED"
SNAPSHOT_KEYS = ("video_id", "generation", "at_ms", "frame_hash", "size_bytes")
_WINDOWS_NAMES = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
_BAD_CHARS = re.compile(r'[\x00-\x1f<>:"|?*\\]')
_STATUS = {
    "queued": "pending",
    "paused": "paused",
    "succeeded": "done",
    "failed": "failed",
    "cancelled": "cancelled",
}


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Item(_Strict):
    video_id: str = Field(min_length=1, max_length=128)
    generation: str = Field(min_length=1, max_length=128)
    at_ms: StrictInt = Field(ge=0, lt=604_800_000)


class Target(_Strict):
    root_alias: str = Field(min_length=1, max_length=128)
    sub_path: str = Field(max_length=512)

    @field_validator("sub_path")
    @classmethod
    def _folder(cls, value: str) -> str:
        # The Worker's SafePath decides again. This only keeps a draft from naming a folder no desktop can make.
        for part in value.split("/") if value else ():
            if (
                part in ("", ".", "..")
                or part != part.strip()
                or part.endswith(".")
                or _BAD_CHARS.search(part)
                or part.split(".")[0].upper() in _WINDOWS_NAMES
            ):
                raise PydanticCustomError("folder", "not a folder this desktop can create")
        return value


class DraftIn(_Strict):
    items: list[Item] = Field(min_length=1, max_length=MAX_ITEMS)
    target: Target
    layout: Literal["by-date", "flat"]

    @field_validator("items")
    @classmethod
    def _distinct(cls, value: list[Item]) -> list[Item]:
        if len({item.video_id for item in value}) != len(value):
            raise PydanticCustomError("duplicate", "each video once")
        return value


def _conflict(code: str) -> HTTPException:
    return HTTPException(409, detail={"code": code})


def _selection(c: Any, items: list[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    """The live index rows behind a selection, on the one desktop that owns them. Raises a safe code only."""
    sources = video_index.local_sources().subquery()
    rows = {
        r.id: r
        for r in c.execute(
            select(video, sources.c.root_alias, sources.c.sub_path, sources.c.worker_id)
            .join(sources, video.c.source_id == sources.c.id)
            .where(video.c.id.in_([item["video_id"] for item in items]))
        )
    }
    out: list[dict[str, Any]] = []
    owners: set[str] = set()
    for item in items:
        v = rows.get(item["video_id"])
        if v is None:
            raise _conflict("VIDEO_SOURCE_UNAVAILABLE")
        sub = (v.sub_path or "").strip("/")
        if (
            v.generation != item["generation"]
            or not v.file_identity
            or not video_index.HASH.fullmatch(v.file_identity)
            or (sub and not v.rel_path.startswith(sub + "/"))
            or not v.rel_path.lower().endswith(tuple(FORMATS))
            or v.size_bytes <= 0
        ):
            raise _conflict(CHANGED)
        frame = c.scalar(
            select(video_frame.c.content_hash).where(
                video_frame.c.video_id == v.id, video_frame.c.at_ms == item["at_ms"]
            )
        )
        if not frame or not video_index.HASH.fullmatch(frame) or item["at_ms"] not in (v.frames_ms or []):
            raise _conflict("VIDEO_PREVIEW_UNAVAILABLE")
        owners.add(v.worker_id)
        out.append(
            {
                "video_id": v.id,
                "generation": v.generation,
                "root_alias": v.root_alias,
                "sub_path": sub,
                "rel": v.rel_path,
                "size_bytes": v.size_bytes,
                "modified_at": v.modified_at,
                "file_identity": v.file_identity,
                "at_ms": item["at_ms"],
                "frame_hash": frame,
            }
        )
    if len(owners) != 1:
        raise _conflict("MULTIPLE_WORKERS")
    if len({(item["root_alias"], item["rel"]) for item in out}) != len(out):
        raise _conflict(CHANGED)
    return owners.pop(), out


def capable(
    c: Any,
    st: AppState,
    wid: str,
    *,
    lock: bool = False,
    needs: tuple[str, ...] = ("video_copy_v1", "output_replay"),
    code: str = "VIDEO_COPY_UNSUPPORTED",
) -> Any:
    """Only the same local desktop process family may prepare, apply and undo a video copy."""
    stmt = select(worker).where(worker.c.id == wid)
    w = c.execute(stmt.with_for_update() if lock else stmt).first()
    caps = (w.capabilities or {}) if w is not None else {}
    if (
        st.multi_user
        or w is None
        or caps.get("deployment") != "desktop"
        or any(caps.get(need) is not True for need in needs)
        or not caps.get("boot_id")
    ):
        raise _conflict(code)
    hb = w.last_heartbeat_at
    if hb is not None and hb.tzinfo is None:
        from datetime import UTC

        hb = hb.replace(tzinfo=UTC)
    if hb is None or st.clock.now() - hb > timedelta(seconds=OFFLINE_AFTER_S):
        raise _conflict("WORKER_OFFLINE")
    return w


@router.post("/videos/copy-drafts", status_code=202)
def prepare(body: DraftIn, req: Request) -> dict[str, str]:
    st = video_index.local_ui(req)
    with st.engine.begin() as c:
        wid, items = _selection(c, [item.model_dump() for item in body.items])
        w = capable(c, st, wid)
        if not any(r.get("alias") == body.target.root_alias and r.get("mode") == "rw" for r in w.roots or []):
            raise _conflict("TARGET_NOT_WRITABLE")
        ids = [item["video_id"] for item in items]
        rows = {r.id: dict(r._mapping) for r in c.execute(select(video).where(video.c.id.in_(ids)))}
        try:
            wanted = _destinations(body.target.model_dump(), body.layout, [rows[i] for i in ids])
        except (ValueError, TypeError):
            raise _conflict(CHANGED) from None
        oid = uuid7(st.clock)
        c.execute(
            insert(worker_task).values(
                id=oid,
                kind=KIND,
                lane="interactive",
                worker_id=wid,
                payload={
                    "video_copy": True,
                    "local_only": True,
                    "boot_id": w.capabilities["boot_id"],
                    "items": items,
                    "target": body.target.model_dump(),
                    "layout": body.layout,
                    "destinations": wanted,
                },
            )
        )
        ensure_operation(c, st.clock, oid, OP_TYPE, {"kind": "task", "id": oid})
        total = sum(item["size_bytes"] for item in items)
        c.execute(
            update(operation)
            .where(operation.c.id == oid)
            .values(worker_id=wid, progress={"done": 0, "total": total, "unit": "bytes"})
        )
    return {"operation_id": oid}


@router.get("/videos/copy-drafts/{op_id}")
def draft_status(op_id: str, req: Request) -> dict[str, Any]:
    st = video_index.local_ui(req)
    with st.engine.begin() as c:
        op = c.execute(select(operation).where(operation.c.id == op_id, operation.c.type == OP_TYPE)).first()
        task = c.execute(select(worker_task).where(worker_task.c.id == op_id, worker_task.c.kind == KIND)).first()
    if op is None or task is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    progress = op.progress or {}
    total = sum(item["size_bytes"] for item in task.payload["items"])
    status = _STATUS.get(op.status, "running")
    plan_id = (op.result or {}).get("plan_id") if status == "done" else None
    error = None
    if status == "failed" or (status == "done" and not plan_id):
        status, error = "failed", (op.error or {}).get("code") or "VIDEO_COPY_INVALID"
    done = progress.get("done")
    return {
        "status": status,
        "done": min(done, total) if type(done) is int and done > 0 else 0,
        "total": total,
        "unit": "bytes",
        "plan_id": plan_id,
        "error": error,
    }


def control(c: Any, st: AppState, oid: str, action: str, *, kind: str = KIND, ready: Any = None) -> None:
    """Same lock order as Worker progress and completion. A held lease must acknowledge a stop itself."""
    ready = ready or (lambda wid: capable(c, st, wid))
    task = c.execute(
        select(worker_task).where(worker_task.c.id == oid, worker_task.c.kind == kind).with_for_update()
    ).first()
    op = c.execute(select(operation).where(operation.c.id == oid).with_for_update()).one()
    if task is None or action not in ("pause", "resume", "cancel"):
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    if op.status in ("succeeded", "failed", "cancelled"):
        return
    held = task.status == "leased"

    def park(status: str) -> None:
        c.execute(update(worker_task).where(worker_task.c.id == oid).values(status=status, lease_expires_at=None))

    if action == "cancel":
        if held:
            if op.status != "pausing":
                set_op_status(c, st.clock, oid, "cancelling")
            return
        # Nobody is reading: a swept lease or a queue entry has no Worker left to confirm.
        if op.status == "pausing":
            set_op_status(c, st.clock, oid, "paused", "PAUSED_BY_USER")
        elif op.status == "running":
            set_op_status(c, st.clock, oid, "cancelling")
        set_op_status(c, st.clock, oid, "cancelled")
        park("cancelled")
    elif action == "pause" and op.status in ("queued", "running", "waiting"):
        if held:
            set_op_status(c, st.clock, oid, "pausing")
            return
        if op.status == "queued":
            set_op_status(c, st.clock, oid, "waiting", "PAUSED_BY_USER")
        else:
            set_op_status(c, st.clock, oid, "pausing")
        set_op_status(c, st.clock, oid, "paused", "PAUSED_BY_USER")
        park("done")
    elif action == "resume" and op.status == "paused" and not held:
        ready(task.worker_id)
        set_op_status(c, st.clock, oid, "queued")
        park("pending")


def _month(v: dict[str, Any]) -> str:
    stamp = datetime.fromisoformat(v["created_at"] or v["modified_at"])
    return f"{stamp.year:04d}/{stamp.month:02d}"


_SUFFIX = re.compile(r" \((\d{1,3})\)(?:\.[^.]*)?$")


def _foreseen(dsts: list[str], report: Any) -> list[tuple[str, str]]:
    """(name, conflict) per clip. The Worker looked at the destination while it prepared (VID-COPY-018). It may add
    the suffix the executor would add, or say the same file is there; any other name is not taken from it."""
    rows = report if isinstance(report, list) and len(report) == len(dsts) else [None] * len(dsts)
    out = []
    for dst, row in zip(dsts, rows, strict=True):
        name, conflict = (row.get("dst_rel"), row.get("conflict")) if isinstance(row, dict) else (None, None)
        n = _SUFFIX.search(name) if isinstance(name, str) else None
        if conflict == "exists_same" and name == dst:
            out.append((dst, conflict))
        elif conflict == "name_collision" and n is not None and name == suffixed(dst, int(n[1])):
            out.append((str(name), conflict))
        else:
            out.append((dst, "none"))
    return out


def _destinations(target: dict[str, str], layout: str, clips: list[dict[str, Any]]) -> list[str]:
    taken: set[str] = set()
    out: list[str] = []
    for v in clips:
        folder = posixpath.join(*(p for p in (target["sub_path"], _month(v) if layout == "by-date" else "") if p), "")
        stem, ext = posixpath.splitext(v["name"])
        n, rel = 1, folder + v["name"]
        while rel.casefold() in taken:  # two folders may each hold a clip with this name
            n += 1
            rel = f"{folder}{stem} ({n}){ext}"
        taken.add(rel.casefold())
        out.append(rel)
    return out


def _verified(c: Any, task: Any, result: dict[str, Any]) -> list[tuple[dict[str, Any], dict[str, Any], dict[str, Any]]]:
    """(selection, proof, live row) per clip, in the order the person chose. Raises ValueError on any difference."""
    items = task.payload["items"]
    proofs = result.get("items")
    if not isinstance(proofs, list) or len(proofs) != len(items) or not all(isinstance(p, dict) for p in proofs):
        raise ValueError
    by_id = {p.get("video_id"): p for p in proofs}
    if len(by_id) != len(items):
        raise ValueError
    try:
        wid, live = _selection(c, items)
    except HTTPException:
        raise ValueError from None
    if wid != task.worker_id:
        raise ValueError
    rows = {
        r.id: dict(r._mapping) for r in c.execute(select(video).where(video.c.id.in_([i["video_id"] for i in items])))
    }
    out = []
    for item, now in zip(items, live, strict=True):
        p = by_id.get(item["video_id"])
        if p is None or now != item:  # the index moved on while the Worker was reading
            raise ValueError
        if any(p.get(k) != item[k] for k in ("generation", "file_identity", "at_ms", "frame_hash", "size_bytes")):
            raise ValueError
        if not isinstance(p.get("src_hash"), str) or not video_index.HASH.fullmatch(p["src_hash"]):
            raise ValueError
        if type(p.get("mtime_ns")) is not int or not 0 < p["mtime_ns"] < 2**63:
            raise ValueError
        out.append((item, p, rows[item["video_id"]]))
    return out


def finish(st: AppState, c: Any, task: Any, ok: bool, result: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
    """Worker report -> draft, or a safe failure code. Called under the task lock, before the Operation closes."""
    oid = task.id
    op_status = c.scalar(select(operation.c.status).where(operation.c.id == oid).with_for_update())
    reported = result.get("status")
    if reported in ("paused", "cancelled"):
        return ok, {"status": reported}
    if op_status == "cancelling":
        return ok, {"status": "cancelled"}
    if op_status in ("pausing", "paused"):
        return ok, {"status": "paused"}

    def failed(code: str) -> tuple[bool, dict[str, Any]]:
        c.execute(update(operation).where(operation.c.id == oid).values(error={"code": code}))
        return False, {"status": "failed", "error": code}

    if not ok or reported != "done":
        code = result.get("error")
        return failed(code if code in FAILURES else "VIDEO_COPY_INVALID")
    try:
        clips = _verified(c, task, result)
    except (ValueError, KeyError, TypeError):
        return failed(CHANGED)
    target, layout = task.payload["target"], task.payload["layout"]
    try:
        dsts = _destinations(target, layout, [row for _, _, row in clips])
    except (ValueError, TypeError):
        return failed(CHANGED)
    places = _foreseen(dsts, result.get("destinations"))
    same = sum(conflict == "exists_same" for _, conflict in places)
    jid, pid = uuid7(st.clock), uuid7(st.clock)
    folders = len({posixpath.dirname(d) for d, conflict in places if conflict != "exists_same"})
    c.execute(
        insert(job).values(
            id=jid,
            workspace_id=DEFAULT_WS,
            kind="video_copy",
            status="awaiting_approval",
            params={"origin": "video", "worker_id": task.worker_id, "target": target, "layout": layout},
            plan_id=pid,
        )
    )
    # the same keys as a photo plan's summary: the plan page and 活動 both count with ``total`` (VID-COPY-017)
    summary = {"kind": "video-copy", "copy": len(clips) - same, "folders": folders, "total": len(clips)}
    if same:
        summary["same"] = same  # there already: said beforehand, and skipped by the executor
    c.execute(insert(output_plan).values(id=pid, job_id=jid, status="draft", summary=summary))
    c.execute(
        insert(output_action),
        [
            {
                "id": uuid7(st.clock),
                "plan_id": pid,
                "seq": seq,
                "asset_id": None,
                "video_ref": item["video_id"],
                "action": "copy",
                "src_alias": item["root_alias"],
                "src_rel": item["rel"],
                "dst_alias": target["root_alias"],
                "dst_rel": dst,
                "conflict": conflict,
                "src_hash": proof["src_hash"],
                "payload": {
                    "media_kind": "video",
                    "video_id": item["video_id"],
                    "generation": item["generation"],
                    "file_identity": item["file_identity"],
                    "size_bytes": item["size_bytes"],
                    "mtime_ns": proof["mtime_ns"],
                    "at_ms": item["at_ms"],
                    "frame_hash": item["frame_hash"],
                },
            }
            for seq, ((item, proof, _), (dst, conflict)) in enumerate(zip(clips, places, strict=True))
        ],
    )
    c.execute(update(operation).where(operation.c.id == oid).values(result={"plan_id": pid}))
    return True, {"status": "done", "plan_id": pid}


def is_video(j: Any) -> bool:
    return (j.params or {}).get("origin") == "video"


def public_action(item: dict[str, Any]) -> dict[str, Any]:
    """What the plan page may show: the approved moment, never the file identity or the full-file hash."""
    if item.get("video_ref") is None:
        item.pop("video_ref", None)
        return item
    snap = item.get("payload") or {}
    for key in ("payload", "src_hash", "video_ref"):
        item.pop(key, None)
    item["video"] = {k: snap.get(k) for k in SNAPSHOT_KEYS}
    return item


def task_flags(c: Any, st: AppState, j: Any, wid: str) -> dict[str, Any]:
    """Extra payload that binds an apply or undo to the local Worker (the lease query requires both)."""
    if not is_video(j):
        return {}
    capable(c, st, wid, lock=True)
    return {"video_copy": True, "local_only": True}
